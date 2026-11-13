import assert from 'node:assert/strict';
import test from 'node:test';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { JSDOM, VirtualConsole } from 'jsdom';
import type { OpenSheetMusicDisplay, VexFlowGraphicalNote } from 'opensheetmusicdisplay';
import { importScoreDocument } from '../../../src/score/document.js';
import type { ScoreDocument, ScoreNote } from '../../../src/score/types.js';
import type { createScoreCanvas, ScoreCanvasOptions } from '../../../src/ui/client/score/canvas.js';
import { createScoreEditor } from '../../../src/score/editor.js';
import type { createScoreWorkspace } from '../../../src/ui/client/score/workspace.js';
import type { ScoreCanvasSelection } from '../../../src/ui/client/score/workspace.js';
import { annotatedScore } from '../../score/support/musicxml.js';
import { installNotationDom } from '../tools/support/notation-dom.js';

const bundle = (await build({ stdin: { contents: `export * from './src/ui/client/score/canvas.ts'; export * from './src/ui/client/score/workspace.ts';`, resolveDir: resolve('.') }, bundle: true, platform: 'browser', format: 'iife', globalName: 'ScoreCanvas', write: false,
  plugins: [{ name: 'observe-real-score-engraver', setup(build) {
    build.onResolve({ filter: /^opensheetmusicdisplay$/ }, () => ({ path: 'score-engine', namespace: 'controlled-score' }));
    build.onLoad({ filter: /.*/, namespace: 'controlled-score' }, () => ({ contents: `
      import { OpenSheetMusicDisplay as Engine } from ${JSON.stringify(resolve('node_modules/opensheetmusicdisplay/build/opensheetmusicdisplay.min.js'))};
      export * from ${JSON.stringify(resolve('node_modules/opensheetmusicdisplay/build/opensheetmusicdisplay.min.js'))};
      export class OpenSheetMusicDisplay extends Engine {
        constructor(...args) { super(...args); globalThis.scoreEngines.push(this); }
        async load(...args) { globalThis.scoreLoads++; globalThis.scoreLoadStarted?.(); await globalThis.scoreLoadGate; return super.load(...args); }
        render(...args) { globalThis.scoreRenders++; return super.render(...args); }
        createOrRefreshRenderBackend(...args) {
          super.createOrRefreshRenderBackend(...args);
          const drawables = [...new Set(this.GraphicSheet.MeasureList.flatMap(staves => staves.flatMap(measure => [
            ...measure.staffEntries.flatMap(entry => entry.graphicalVoiceEntries.flatMap(voice => voice.notes.flatMap(note => note.vfnote?.[0].getModifiers() ?? []))),
            ...measure.vfTies,
          ])))];
          if (globalThis.scoreFailDraw && drawables.length) {
            globalThis.scoreFailDraw = false;
            drawables[0].draw = () => { throw new Error('Glyph draw failed'); };
            const drawSheet = this.Drawer.drawSheet;
            this.Drawer.drawSheet = function(sheet) { drawSheet.call(this, sheet); throw new Error('Glyph draw failed'); };
          }
          globalThis.scoreDrawState = { drawer: this.Drawer, drawSheet: this.Drawer.drawSheet, drawables: drawables.map(value => ({ value, draw: value.draw })) };
        }
      }
    `, loader: 'js', resolveDir: resolve('.') }));
  } }],
})).outputFiles[0]!.text;

const attributes = '<attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>';
function note(id: string, pitch = 'C', options: { voice?: string; staff?: number; chord?: boolean; grace?: boolean; extra?: string; hidden?: boolean; octave?: number; duration?: number; type?: string } = {}) {
  return `<note id="${id}"${options.hidden ? ' print-object="no"' : ''}>${options.grace ? '<grace/>' : ''}${options.chord ? '<chord/>' : ''}<pitch><step>${pitch}</step><octave>${options.octave ?? 4}</octave></pitch>${options.grace ? '' : `<duration>${options.duration ?? 4}</duration>`}<voice>${options.voice ?? '1'}</voice><type>${options.type ?? 'quarter'}</type><staff>${options.staff ?? 1}</staff>${options.extra ?? ''}</note>`;
}
function score(content: string, extraPart = '', customAttributes = attributes) {
  return importScoreDocument(`<?xml version="1.0"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>First</part-name></score-part>${extraPart ? '<score-part id="P2"><part-name>Second</part-name></score-part>' : ''}</part-list><part id="P1"><measure number="1">${customAttributes}${content}</measure></part>${extraPart ? `<part id="P2"><measure number="1">${attributes}${extraPart}</measure></part>` : ''}</score-partwise>`);
}
const chord = () => score(note('upper', 'G') + note('lower', 'C', { chord: true }) + note('middle', 'E', { chord: true }) + note('next', 'D'));

function harness(t: test.TestContext, options: ScoreCanvasOptions = {}, gate?: Promise<void>) {
  const errors: Error[] = [], console = new VirtualConsole(); console.on('jsdomError', error => errors.push(error));
  const dom = new JSDOM('<!doctype html><html lang="en"><body></body></html>', { runScripts: 'outside-only', virtualConsole: console });
  installNotationDom(dom.window);
  let notifyLoad!: () => void, resize!: () => void, frame = 0;
  const frames = new Map<number, FrameRequestCallback>();
  const started = new Promise<void>(resolve => { notifyLoad = resolve; });
  const globals = dom.window as unknown as { scoreEngines: OpenSheetMusicDisplay[]; scoreLoads: number; scoreRenders: number; scoreLoadGate?: Promise<void>; scoreLoadStarted(): void; scoreFailDraw?: boolean; scoreDrawState?: { drawer: { drawSheet: unknown }; drawSheet: unknown; drawables: { value: { draw: unknown }; draw: unknown }[] }; ScoreCanvas: { createScoreCanvas: typeof createScoreCanvas; createScoreWorkspace: typeof createScoreWorkspace } };
  globals.scoreEngines = []; globals.scoreLoads = 0; globals.scoreRenders = 0;
  if (gate) globals.scoreLoadGate = gate;
  globals.scoreLoadStarted = notifyLoad;
  Object.defineProperty(dom.window, 'ResizeObserver', { value: class { constructor(callback: () => void) { resize = callback; } observe() {} disconnect() {} } });
  dom.window.requestAnimationFrame = callback => { const id = ++frame; frames.set(id, callback); return id; };
  dom.window.cancelAnimationFrame = id => { frames.delete(id); };
  dom.window.eval(`${bundle}\nglobalThis.ScoreCanvas = ScoreCanvas;`);
  const selections: ScoreCanvasSelection[] = [], fallbacks: ScoreNote[][] = [];
  let selectionHandler: ((selection: ScoreCanvasSelection) => void) | undefined;
  const canvas = globals.ScoreCanvas.createScoreCanvas(selection => { selections.push({ ...selection }); selectionHandler?.(selection); }, { ...options,
    onFallback(notes) { fallbacks.push([...notes]); options.onFallback?.(notes); },
  });
  dom.window.document.body.append(canvas.element);
  let width = 960;
  Object.defineProperty(canvas.element, 'clientWidth', { get: () => width });
  const head = (id: string) => [...canvas.element.querySelectorAll<SVGElement>('[data-note-id]')].find(element => element.dataset.noteId === id)!;
  const click = (id: string, flags: MouseEventInit = {}) => head(id).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, ...flags }));
  const key = (id: string, key: string, flags: KeyboardEventInit = {}) => {
    const event = new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...flags }); head(id).dispatchEvent(event); return event;
  };
  const pointer = (id: string, type: string, x: number, y: number) => {
    const event = new dom.window.MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y }); Object.defineProperty(event, 'pointerId', { value: 7 }); head(id).dispatchEvent(event);
  };
  const notes = () => globals.scoreEngines.at(-1)!.GraphicSheet.MeasureList.flatMap(staves => staves.flatMap(staff =>
    staff?.staffEntries.flatMap(entry => entry.graphicalVoiceEntries.flatMap(voice => voice.notes as VexFlowGraphicalNote[])) ?? []));
  const beforeClose: Array<() => void> = [];
  t.after(() => { for (const cleanup of beforeClose) cleanup(); canvas.dispose(); dom.window.close(); assert.deepEqual(errors, []); });
  return { dom, canvas, selections, fallbacks, globals, started, head, click, key, pointer, notes,
    beforeClose(cleanup: () => void) { beforeClose.unshift(cleanup); },
    routeSelection(handler: (selection: ScoreCanvasSelection) => void) { selectionHandler = handler; },
    resize(value: number) { width = value; resize(); },
    flushFrames() { const pending = [...frames.values()]; frames.clear(); for (const callback of pending) callback(1); },
    frames: () => frames.size,
  };
}

test('canonical IDs select independent chord heads and support modifier and roving keyboard events', async t => {
  const h = harness(t), document = chord(); await h.canvas.update(document, []);
  h.click('upper'); h.click('lower', { ctrlKey: true }); h.click('middle', { shiftKey: true });
  assert.deepEqual(h.selections, [
    { noteId: 'upper', additive: false, range: false }, { noteId: 'lower', additive: true, range: false }, { noteId: 'middle', additive: false, range: true },
  ]);
  assert.equal(h.head('upper').parentElement, h.head('lower').parentElement);
  assert.notEqual(h.head('upper'), h.head('lower'));
  h.head('upper').focus(); h.key('upper', 'ArrowRight');
  assert.equal(h.dom.window.document.activeElement, h.head('lower'));
  assert.equal(h.head('lower').getAttribute('tabindex'), '0');
  assert.equal(h.canvas.element.querySelectorAll('[tabindex="0"]').length, 1);
  h.key('lower', 'Enter', { metaKey: true }); h.key('lower', ' ', { shiftKey: true });
  assert.deepEqual(h.selections.slice(-2), [{ noteId: 'lower', additive: true, range: false }, { noteId: 'lower', additive: false, range: true }]);
  h.key('lower', 'End'); assert.equal(h.dom.window.document.activeElement, h.head('next'));
  h.key('next', 'Home'); assert.equal(h.dom.window.document.activeElement, h.head('upper'));
  let reachedParent = false; h.canvas.element.parentElement!.addEventListener('keydown', () => { reachedParent = true; });
  assert.equal(h.key('upper', 'ArrowUp').defaultPrevented, false); assert.equal(reachedParent, true);
  assert.equal(h.head('upper').getAttribute('role'), 'button'); assert.ok(h.head('upper').getAttribute('aria-label')?.includes('First'));
});

test('selection updates keep the same engraved DOM and paint only its exact head plus shared notation', async t => {
  const h = harness(t), document = chord(); await h.canvas.update(document, []);
  const upper = h.head('upper'), lower = h.head('lower');
  const originalUpper = upper.getAttribute('style'), originalLower = lower.getAttribute('style');
  const graphical = h.notes().find(note => note.sourceNote.Pitch?.FundamentalNote === 7)!;
  const stem = graphical.getStemSVG(); assert.ok(stem);
  const originalStem = stem.getAttribute('style');
  await h.canvas.update(document, ['upper']);
  assert.equal(h.globals.scoreLoads, 1); assert.equal(h.globals.scoreRenders, 1); assert.equal(h.head('upper'), upper);
  assert.equal(upper.getAttribute('aria-pressed'), 'true'); assert.equal(lower.getAttribute('aria-pressed'), 'false');
  assert.equal(upper.style.fill, 'rgb(255, 159, 26)'); assert.equal(lower.getAttribute('style'), originalLower);
  assert.equal(stem.style.stroke, 'rgb(255, 159, 26)');
  stem.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true })); assert.equal(h.selections.length, 0);
  await h.canvas.update(document, ['lower', 'middle']);
  assert.equal(upper.getAttribute('style'), originalUpper); assert.equal(lower.style.fill, 'rgb(255, 159, 26)');
  await h.canvas.update(document, []);
  assert.equal(lower.getAttribute('style'), originalLower); assert.equal(stem.getAttribute('style'), originalStem);
});

test('render-only voice normalization preserves exact string identity, part, staff and source XML', async t => {
  const h = harness(t);
  const document = score(note('alpha', 'C', { voice: 'alpha' }) + '<backup><duration>4</duration></backup>' + note('numeric', 'C', { voice: '01' })
    + '<backup><duration>4</duration></backup>' + note('otherStaff', 'C', { voice: 'alpha', staff: 2 }), note('otherPart', 'C', { voice: 'alpha' }));
  const original = document.xml; await h.canvas.update(document, []);
  for (const id of ['alpha', 'numeric', 'otherStaff', 'otherPart']) h.click(id);
  assert.deepEqual(h.selections.map(selection => 'noteId' in selection ? selection.noteId : undefined), ['alpha', 'numeric', 'otherStaff', 'otherPart']);
  assert.equal(h.canvas.unresolvedNotes().length, 0); assert.equal(document.xml, original);
  assert.ok(h.globals.scoreEngines[0]!.Sheet.Instruments.flatMap(part => part.Voices).every(voice => Number.isInteger(voice.VoiceId)));
  assert.ok(h.head('alpha').getAttribute('aria-label')?.includes('alpha'));
});

test('ambiguous chord and grace members, trailing grace, hidden notes and mixed unpitched buckets use fallback', async t => {
  const h = harness(t);
  const document = score(note('grace1', 'D', { grace: true }) + note('grace2', 'D', { grace: true }) + note('main')
    + note('duplicate', 'C', { chord: true }) + note('hidden', 'E', { hidden: true }) + note('percussionPeer', 'F')
    + '<note id="drum"><chord/><unpitched><display-step>F</display-step><display-octave>4</display-octave></unpitched><duration>4</duration><voice>1</voice><type>quarter</type><staff>1</staff></note>'
    + note('trailing', 'A', { grace: true }));
  await h.canvas.update(document, []);
  assert.deepEqual([...h.canvas.unresolvedNotes()].map(note => note.id).sort(), ['grace1', 'grace2', 'main', 'duplicate', 'hidden', 'percussionPeer', 'drum', 'trailing'].sort());
  assert.equal(h.canvas.element.querySelectorAll('[data-note-id]').length, 0);
  assert.equal(h.canvas.element.tabIndex, 0);
  assert.deepEqual(h.fallbacks.at(-1)!.map(note => note.id).sort(), Array.from(h.canvas.unresolvedNotes(), note => note.id).sort());
});

test('TAB, tuplets and exact relative measure positions bind the annotated canonical document', async t => {
  const h = harness(t), document = importScoreDocument(annotatedScore); await h.canvas.update(document, []);
  for (const id of ['melody', 'chord', 'bass', 'next']) h.click(id);
  assert.deepEqual(h.selections.map(selection => 'noteId' in selection ? selection.noteId : undefined), ['melody', 'chord', 'bass', 'next']);
  assert.deepEqual(Array.from(h.canvas.unresolvedNotes(), note => note.id), ['rest']);
  assert.equal(h.head('melody').tagName.toLowerCase(), 'text');
});

test('written transposition and each segment of a tie retain separate canonical note identity', async t => {
  const h = harness(t);
  const start = '<tie type="start"/><notations><tied type="start"/></notations>', stop = '<tie type="stop"/><notations><tied type="stop"/></notations>';
  const document = score(note('start', 'C', { extra: start }), '', attributes.replace('</attributes>', '<transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes>'));
  document.xml = document.xml.replace('</measure></part>', `</measure><measure number="2">${note('end', 'C', { extra: stop })}</measure></part>`);
  await h.canvas.update(document, ['start', 'end']); h.click('start'); h.click('end');
  assert.deepEqual(h.selections.map(selection => 'noteId' in selection ? selection.noteId : undefined), ['start', 'end']);
  const tie = h.notes().find(note => note.getTieSVGs().length > 0)!.getTieSVGs()[0]!;
  assert.ok([...tie.querySelectorAll<SVGElement>('path')].some(path => path.style.fill === 'rgb(255, 159, 26)'));
  await h.canvas.update(document, ['end']);
  assert.ok([...tie.querySelectorAll<SVGElement>('path')].every(path => path.style.fill === ''));
  assert.equal(h.head('start').getAttribute('aria-pressed'), 'false');
  await h.canvas.update(document, []);
  assert.ok([...tie.querySelectorAll<SVGElement>('path')].every(path => path.style.fill === ''));
  assert.equal(h.canvas.unresolvedNotes().length, 0);
});

test('a shared beam highlights only with all its events selected and keeps note hit targets independent', async t => {
  const h = harness(t), document = score(note('first', 'C', { duration: 2, type: 'eighth' }) + note('second', 'D', { duration: 2, type: 'eighth' }));
  await h.canvas.update(document, ['second']);
  const beam = h.notes().flatMap(note => note.getBeamSVGs())[0]!; assert.ok(beam);
  const shapes = beam.matches('path') ? [beam] : [...beam.querySelectorAll<SVGElement>('path')];
  assert.ok(shapes.every(shape => shape.style.fill !== 'rgb(255, 159, 26)'));
  assert.equal(h.notes()[1]!.getStemSVG()!.style.stroke, 'rgb(255, 159, 26)');
  await h.canvas.update(document, ['first', 'second']);
  assert.ok(shapes.some(shape => shape.style.fill === 'rgb(255, 159, 26)'));
  beam.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true })); assert.equal(h.selections.length, 0);
  await h.canvas.update(document, []); assert.ok(shapes.every(shape => shape.style.fill !== 'rgb(255, 159, 26)'));
});

test('queued XML replacements render the latest document and dispose invalidates an in-flight load', async t => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const h = harness(t, {}, gate), first = h.canvas.update(chord(), []); await h.started;
  const latest = h.canvas.update(score(note('latest', 'F')), ['latest']); release(); await first; await latest;
  assert.equal(h.globals.scoreLoads, 2); assert.equal(h.globals.scoreRenders, 1);
  assert.equal(h.canvas.element.querySelectorAll('[data-note-id]').length, 1); assert.equal(h.head('latest').getAttribute('aria-pressed'), 'true');
  let finish!: () => void; const pending = new Promise<void>(resolve => { finish = resolve; });
  h.globals.scoreLoadGate = pending;
  const update = h.canvas.update(score(note('retired', 'A')), []);
  await new Promise(resolve => setTimeout(resolve, 0)); h.canvas.dispose(); finish(); await update;
  assert.equal(h.canvas.element.querySelector('svg'), null); assert.equal(h.globals.scoreRenders, 1);
});

test('resize bursts schedule one frame, replace DOM once and preserve focused note and scroll state', async t => {
  const h = harness(t), document = chord(); await h.canvas.update(document, []);
  const old = h.head('lower'); old.focus(); h.canvas.element.scrollTop = 80; h.canvas.element.scrollLeft = 12;
  h.resize(700); h.resize(650); h.resize(620); assert.equal(h.frames(), 1); h.flushFrames(); await h.canvas.update(document, ['lower']);
  assert.equal(h.globals.scoreLoads, 1); assert.equal(h.globals.scoreRenders, 2);
  assert.equal(old.isConnected, false); assert.notEqual(h.head('lower'), old); assert.equal(h.dom.window.document.activeElement, h.head('lower'));
  assert.equal(h.canvas.element.scrollTop, 80); assert.equal(h.canvas.element.scrollLeft, 12);
  assert.equal(h.head('lower').getAttribute('aria-pressed'), 'true');
});

test('drag geometry is opt-in and reports the starting canonical identity without selecting on release', async t => {
  const drags: Array<{ noteId: string; deltaX: number; deltaY: number }> = [];
  const h = harness(t, { onDragEnd: event => drags.push({ ...event }) }); await h.canvas.update(chord(), []);
  h.pointer('lower', 'pointerdown', 20, 50); h.pointer('upper', 'pointerup', 22, 15); h.click('lower');
  assert.deepEqual(drags, [{ noteId: 'lower', deltaX: 2, deltaY: -35 }]); assert.equal(h.selections.length, 0);
  h.pointer('lower', 'pointerdown', 20, 50); h.pointer('lower', 'pointerup', 20, 50); h.click('lower');
  assert.deepEqual(h.selections, [{ noteId: 'lower', additive: false, range: false }]);
  const plain = harness(t); await plain.canvas.update(chord(), []);
  plain.pointer('lower', 'pointerdown', 20, 50); plain.pointer('upper', 'pointerup', 22, 15); plain.click('lower');
  assert.equal(plain.selections.length, 1); assert.equal(plain.canvas.element.hasAttribute('data-draggable-notes'), false);
});

test('omitted voices share their explicit MusicXML default and ordinary rests remain selectable', async t => {
  const h = harness(t), document: ScoreDocument = score('<note id="rest"><rest/><duration>4</duration><type>quarter</type></note>' + note('next', 'D', { voice: 'alpha' }));
  await h.canvas.update(document, []); h.click('rest'); h.click('next');
  assert.deepEqual(h.selections.map(selection => 'noteId' in selection ? selection.noteId : undefined), ['rest', 'next']); assert.equal(h.canvas.unresolvedNotes().length, 0);
});

type Modifier = { getIndex(): number; getCategory(): string; getAttribute(name: string): string };
function modifiers(note: VexFlowGraphicalNote): Modifier[] {
  return (note.vfnote[0] as unknown as { getModifiers(): Modifier[] }).getModifiers();
}
function glyphShapes(h: ReturnType<typeof harness>, modifier: Modifier) {
  const group = h.dom.window.document.getElementById(`vf-${modifier.getAttribute('id')}`)!;
  assert.ok(group); return [...group.querySelectorAll<SVGElement>('path,text,circle')];
}

test('chord accidentals and dots follow their actual VexFlow head index while the stem follows either selected tone', async t => {
  const h = harness(t);
  const document = score((note('upper', 'G', { extra: '<accidental>sharp</accidental><dot/>', duration: 3, type: 'eighth' })
    + note('lower', 'C', { chord: true, extra: '<accidental>sharp</accidental><dot/>', duration: 3, type: 'eighth' }))
    .replaceAll('</step>', '</step><alter>1</alter>'));
  await h.canvas.update(document, ['upper']);
  const upper = h.notes().find(note => (note.getNoteheadSVGs()[note.vfnoteIndex] as unknown as Element) === h.head('upper'))!;
  const lower = h.notes().find(note => (note.getNoteheadSVGs()[note.vfnoteIndex] as unknown as Element) === h.head('lower'))!;
  const marks = modifiers(upper).filter(modifier => ['accidentals', 'dots'].includes(modifier.getCategory()));
  assert.equal(marks.filter(modifier => modifier.getCategory() === 'accidentals').length, 2);
  for (const mark of marks) {
    const shapes = glyphShapes(h, mark); assert.ok(shapes.length);
    assert.equal(shapes.some(shape => shape.style.fill === 'rgb(255, 159, 26)'), mark.getIndex() === upper.vfnoteIndex);
  }
  assert.equal(upper.getStemSVG()!.style.stroke, 'rgb(255, 159, 26)');
  assert.equal(upper.getFlagSVG()!.style.fill, 'rgb(255, 159, 26)');
  assert.equal(h.head('lower').style.fill, '');
  await h.canvas.update(document, ['lower']);
  for (const mark of marks) assert.equal(glyphShapes(h, mark).some(shape => shape.style.fill === 'rgb(255, 159, 26)'), mark.getIndex() === lower.vfnoteIndex);
  await h.canvas.update(document, []);
  for (const mark of marks) assert.ok(glyphShapes(h, mark).every(shape => !shape.style.fill));
});

test('two tied chord tones keep separate tie glyph ownership', async t => {
  const h = harness(t);
  const start = '<tie type="start"/><notations><tied type="start"/></notations>', stop = '<tie type="stop"/><notations><tied type="stop"/></notations>';
  const document = score(note('c1', 'C', { extra: start }) + note('e1', 'E', { extra: start, chord: true })
    + note('c2', 'C', { extra: stop }) + note('e2', 'E', { extra: stop, chord: true }));
  await h.canvas.update(document, ['c1', 'c2']);
  const c = h.notes().find(note => (note.getNoteheadSVGs()[note.vfnoteIndex] as unknown as Element) === h.head('c1'))!;
  const ties = h.globals.scoreEngines.at(-1)!.GraphicSheet.MeasureList.flatMap(staves => staves.flatMap(measure => (measure as unknown as {
    vfTies: Array<Modifier & { first_indices: number[] }>;
  }).vfTies));
  assert.equal(ties.length, 2);
  for (const tie of ties) assert.equal(glyphShapes(h, tie).some(shape => shape.style.fill === 'rgb(255, 159, 26)'), tie.first_indices.includes(c.vfnoteIndex));
  assert.equal(h.head('e1').style.fill, ''); assert.equal(h.head('e2').style.fill, '');
  await h.canvas.update(document, ['e1', 'e2']);
  for (const tie of ties) assert.equal(glyphShapes(h, tie).some(shape => shape.style.fill === 'rgb(255, 159, 26)'), !tie.first_indices.includes(c.vfnoteIndex));
});

test('a failed modifier draw restores every instance method and the next render rebuilds clean ownership', async t => {
  const h = harness(t), document = score(note('sharp', 'F', { extra: '<accidental>sharp</accidental>' }).replace('</step>', '</step><alter>1</alter>'));
  h.globals.scoreFailDraw = true;
  await assert.rejects(h.canvas.update(document, ['sharp']), /Glyph draw failed/);
  const failed = h.globals.scoreDrawState!; assert.ok(failed.drawables.length);
  for (const { value, draw } of failed.drawables) assert.equal(value.draw, draw);
  assert.equal(failed.drawer.drawSheet, failed.drawSheet);
  assert.equal(h.canvas.element.querySelector('svg'), null);
  await h.canvas.update(document, ['sharp']);
  assert.equal(h.head('sharp').style.fill, 'rgb(255, 159, 26)');
  const mark = modifiers(h.notes()[0]!)[0]!;
  assert.ok(glyphShapes(h, mark).some(shape => shape.style.fill === 'rgb(255, 159, 26)'));
  const recovered = h.globals.scoreDrawState!;
  for (const { value, draw } of recovered.drawables) assert.equal(value.draw, draw);
  assert.equal(recovered.drawer.drawSheet, recovered.drawSheet);
});

test('the real workspace expands ties while slurs and triplets retain independent selection', async t => {
  const h = harness(t);
  const tieStart = '<tie type="start"/><notations><tied type="start"/></notations>', tieStop = '<tie type="stop"/><notations><tied type="stop"/></notations>';
  const triplet = (type?: string) => `<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>${type ? `<notations><tuplet type="${type}"/><slur type="${type}"/></notations>` : ''}`;
  const document = score(note('start', 'C', { duration: 3, extra: tieStart }) + note('end', 'C', { duration: 3, extra: tieStop })
    + note('triplet1', 'D', { duration: 1, type: 'eighth', extra: triplet('start') })
    + note('triplet2', 'E', { duration: 1, type: 'eighth', extra: triplet() })
    + note('triplet3', 'F', { duration: 1, type: 'eighth', extra: triplet('stop') }), '', attributes.replace('<divisions>4</divisions>', '<divisions>3</divisions>'));
  const editor = createScoreEditor(document), calls: unknown[][] = [];
  const snapshot = () => ({ document: editor.snapshot(), canUndo: editor.canUndo, canRedo: editor.canRedo });
  const workspace = h.globals.ScoreCanvas.createScoreWorkspace({ initial: snapshot(), canvas(select) { h.routeSelection(select); return h.canvas; }, actions: {
    async edit(edits, revision) { calls.push([...edits]); const edit = editor.apply(JSON.parse(JSON.stringify(edits)), revision); return { ...snapshot(), edit }; },
    async history(direction, revision) { editor[direction](revision); return snapshot(); },
  } });
  h.dom.window.document.body.append(workspace.element); h.beforeClose(() => workspace.dispose()); await workspace.whenIdle();
  h.click('end'); await workspace.whenIdle();
  assert.deepEqual([...workspace.selection()].sort(), ['end', 'start']);
  assert.equal(workspace.element.querySelector('output')!.textContent, '1 selected');
  assert.equal(h.head('start').style.fill, 'rgb(255, 159, 26)'); assert.equal(h.head('end').style.fill, 'rgb(255, 159, 26)');
  const tieShapes = [...h.canvas.element.querySelectorAll<SVGElement>('.vf-score-tie path')]; assert.ok(tieShapes.length);
  assert.ok(tieShapes.every(shape => shape.style.fill === 'rgb(255, 159, 26)'));
  h.key('end', 'ArrowUp'); await workspace.whenIdle(); assert.equal(calls.at(-1)!.length, 1);
  h.key('end', 'z', { ctrlKey: true }); await workspace.whenIdle();
  assert.deepEqual([...workspace.selection()].sort(), ['end', 'start']);
  assert.equal(workspace.element.querySelector<HTMLInputElement>('[name=cursor-beat]')!.value, '2');
  h.click('triplet2'); await workspace.whenIdle();
  assert.deepEqual([...workspace.selection()], ['triplet2']);
  assert.equal(h.head('triplet1').style.fill, ''); assert.equal(h.head('triplet3').style.fill, '');
  const slurs = h.notes().flatMap(note => note.getSlurSVGs()); assert.ok(slurs.length);
  assert.ok(slurs.every(slur => [...slur.querySelectorAll<SVGElement>('path')].every(path => !path.style.fill)));
});

test('saved read-only previews retain ordinary engraving without interaction drawing adapters', async t => {
  const h = harness(t), preview = h.globals.ScoreCanvas.createScoreCanvas();
  h.dom.window.document.body.append(preview.element); h.beforeClose(() => preview.dispose());
  await preview.update(score(note('note', 'C', { extra: '<accidental>sharp</accidental>' }).replace('</step>', '</step><alter>1</alter>')), []);
  assert.ok(preview.element.querySelector('svg')); assert.equal(preview.element.querySelector('[role=button]'), null);
  assert.equal(preview.element.querySelector('.vf-score-modifier'), null);
});

test('real annotation glyphs retain canonical candidates for merged words, numeric tempo, lyrics and chord symbols', async t => {
  const h = harness(t);
  const document = score('<direction><direction-type><words id="a-words">dolce</words><words id="b-words">cantabile</words></direction-type></direction>'
    + '<direction><direction-type><metronome id="tempo"><beat-unit>quarter</beat-unit><per-minute>96</per-minute></metronome></direction-type></direction>'
    + '<harmony id="harmony"><root><root-step>C</root-step></root><kind>major</kind></harmony>'
    + note('n1', 'C', { extra: '<lyric id="lyric1" number="1"><text>花</text></lyric><lyric id="lyric2" number="2"><text>la</text></lyric>' })
    + note('n2', 'D'), '', attributes.replace('<staves>2</staves>', '<staves>1</staves>'));
  await h.canvas.update(document, []);
  const glyph = (id: string) => h.canvas.annotationBindings().glyphs.find(value => value.ids.includes(id))!;
  for (const id of ['tempo', 'harmony', 'lyric1', 'lyric2']) { assert.ok(glyph(id), id); glyph(id).element.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true })); assert.deepEqual(Array.from((h.selections.at(-1)! as { annotationIds: string[] }).annotationIds), [id]); }
  assert.deepEqual(Array.from(glyph('a-words').ids), ['a-words', 'b-words']);
  glyph('a-words').element.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  assert.deepEqual(Array.from((h.selections.at(-1)! as { annotationIds: string[] }).annotationIds), ['a-words', 'b-words']);
  const engine = h.globals.scoreEngines[0]!, calculator = engine.GraphicSheet.GetCalculator as unknown as { createMetronomeMark: unknown }; const method = calculator.createMetronomeMark;
  h.resize(800); h.flushFrames(); await h.canvas.update(document, [], { annotationId: 'tempo' });
  assert.equal(calculator.createMetronomeMark, method);
  assert.equal(glyph('tempo').element.getAttribute('aria-pressed'), 'true'); assert.equal(h.head('n1').getAttribute('aria-pressed'), 'false');
});

test('cross-system slur and wedge glyphs select a complete span without painting endpoint notes', async t => {
  const h = harness(t); h.dom.window.document.documentElement.style.setProperty('--color-accent', '#abcdef');
  const document = score('<direction><direction-type><wedge id="w-start" type="crescendo" number="1"/></direction-type></direction>'
    + note('start', 'C', { duration: 16, type: 'whole', extra: '<notations><slur id="s-start" type="start" number="1"/></notations>' })
    + '</measure><measure number="2"><print new-system="yes"/>' + note('end', 'D', { duration: 16, type: 'whole', extra: '<notations><slur id="s-end" type="stop" number="1"/></notations>' })
    + '<direction><direction-type><wedge id="w-end" type="stop" number="1"/></direction-type></direction>', '', attributes.replace('<staves>2</staves>', '<staves>1</staves>'));
  await h.canvas.update(document, []);
  const slurs = h.canvas.annotationBindings().glyphs.filter(value => value.ids.includes('s-start'));
  assert.ok(slurs.length > 1);
  await h.canvas.update(document, [], { annotationId: 's-start' });
  for (const glyph of slurs) { assert.equal(glyph.element.getAttribute('aria-pressed'), 'true'); glyph.element.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true })); assert.deepEqual(Array.from((h.selections.at(-1)! as { annotationIds: string[] }).annotationIds), ['s-start']); }
  assert.equal(h.head('start').getAttribute('aria-pressed'), 'false'); assert.ok(!h.head('start').querySelector('[style*="#abcdef"]'));
  const wedges = h.canvas.annotationBindings().glyphs.filter(value => value.ids.includes('w-start')); assert.ok(wedges.length >= 4);
  await h.canvas.update(document, [], { annotationId: 'w-start' }); assert.ok(wedges.every(value => value.element.getAttribute('aria-pressed') === 'true'));
});

test('identical numeric tempi at different beats keep source timing and hidden or unpaired annotations stay in the list', async t => {
  const h = harness(t);
  const tempo = (id: string) => `<direction><direction-type><metronome id="${id}"><beat-unit>quarter</beat-unit><per-minute>96</per-minute></metronome></direction-type></direction>`;
  const document = score(tempo('early') + note('first', 'C', { extra: '<notations><slur id="orphan" type="stop" number="1"/></notations>' }) + tempo('late') + note('second', 'D'));
  await h.canvas.update(document, []);
  const bindings = h.canvas.annotationBindings();
  for (const id of ['early', 'late']) { const glyph = bindings.glyphs.find(value => value.ids.includes(id)); if (glyph) assert.deepEqual(Array.from(glyph.ids), [id]); else assert.ok(bindings.unrendered.includes(id)); }
  assert.ok(bindings.unresolved.includes('orphan')); assert.ok(bindings.unrendered.includes('orphan'));
});

test('lossy wedge end timing keeps both XML-ordered spans as candidates even when it equals another true endpoint', async t => {
  const h = harness(t);
  const start = (id: string) => `<direction><direction-type><wedge id="${id}" type="crescendo" number="1"/></direction-type><staff>1</staff></direction>`;
  const stop = (id: string) => `<direction><direction-type><wedge id="${id}" type="stop" number="1"/></direction-type><staff>1</staff></direction>`;
  const document = score(start('short') + note('short-note', 'C', { duration: 16, type: 'whole' }) + stop('short-stop') + '<backup><duration>16</duration></backup>'
    + start('long') + note('long-note', 'E', { duration: 16, type: 'whole', voice: '2' }) + '</measure><measure number="2"><print new-system="yes"/>'
    + note('tail-note', 'F', { duration: 16, type: 'whole', voice: '2' }) + stop('long-stop'), '', attributes.replace('<staves>2</staves>', '<staves>1</staves>'));
  await h.canvas.update(document, []);
  const spans = h.canvas.annotationBindings().glyphs.filter(value => value.ids.includes('long'));
  assert.ok(spans.length > 0);
  for (const glyph of spans) { assert.deepEqual(Array.from(glyph.ids), ['short', 'long']); glyph.element.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true })); assert.deepEqual(Array.from((h.selections.at(-1)! as { annotationIds: string[] }).annotationIds), ['short', 'long']); }
});

test('failed metronome creation restores its instance hook and a following render rebuilds annotation ownership', async t => {
  const h = harness(t), document = score('<direction><direction-type><metronome id="tempo"><beat-unit>quarter</beat-unit><per-minute>96</per-minute></metronome></direction-type></direction>' + note('first'));
  await h.canvas.update(document, []);
  const calculator = h.globals.scoreEngines[0]!.GraphicSheet.GetCalculator as unknown as { createMetronomeMark(...args: unknown[]): unknown };
  const original = calculator.createMetronomeMark; const failure = () => { throw new Error('Metronome layout failed'); }; calculator.createMetronomeMark = failure;
  h.resize(700); await assert.rejects(h.canvas.update(document, []), /Metronome layout failed/); assert.equal(calculator.createMetronomeMark, failure);
  assert.equal(h.canvas.annotationBindings().glyphs.length, 0); calculator.createMetronomeMark = original;
  await h.canvas.update(document, []); assert.ok(h.canvas.annotationBindings().glyphs.some(value => value.ids.includes('tempo')));
});
