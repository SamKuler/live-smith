import assert from 'node:assert/strict';
import test from 'node:test';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { JSDOM, VirtualConsole } from 'jsdom';
import type { OpenSheetMusicDisplay, VexFlowGraphicalNote } from 'opensheetmusicdisplay';
import { importScoreDocument } from '../../../src/score/document.js';
import type { ScoreDocument, ScoreNote } from '../../../src/score/types.js';
import type { createScoreCanvas, ScoreCanvasOptions } from '../../../src/ui/client/score/canvas.js';
import type { ScoreCanvasSelection } from '../../../src/ui/client/score/workspace.js';
import { annotatedScore } from '../../score/support/musicxml.js';
import { installNotationDom } from '../tools/support/notation-dom.js';

const bundle = (await build({ entryPoints: ['src/ui/client/score/canvas.ts'], bundle: true, platform: 'browser', format: 'iife', globalName: 'ScoreCanvas', write: false,
  plugins: [{ name: 'observe-real-score-engraver', setup(build) {
    build.onResolve({ filter: /^opensheetmusicdisplay$/ }, () => ({ path: 'score-engine', namespace: 'controlled-score' }));
    build.onLoad({ filter: /.*/, namespace: 'controlled-score' }, () => ({ contents: `
      import { OpenSheetMusicDisplay as Engine } from ${JSON.stringify(resolve('node_modules/opensheetmusicdisplay/build/opensheetmusicdisplay.min.js'))};
      export * from ${JSON.stringify(resolve('node_modules/opensheetmusicdisplay/build/opensheetmusicdisplay.min.js'))};
      export class OpenSheetMusicDisplay extends Engine {
        constructor(...args) { super(...args); globalThis.scoreEngines.push(this); }
        async load(...args) { globalThis.scoreLoads++; globalThis.scoreLoadStarted?.(); await globalThis.scoreLoadGate; return super.load(...args); }
        render(...args) { globalThis.scoreRenders++; return super.render(...args); }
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
  const globals = dom.window as unknown as { scoreEngines: OpenSheetMusicDisplay[]; scoreLoads: number; scoreRenders: number; scoreLoadGate?: Promise<void>; scoreLoadStarted(): void; ScoreCanvas: { createScoreCanvas: typeof createScoreCanvas } };
  globals.scoreEngines = []; globals.scoreLoads = 0; globals.scoreRenders = 0;
  if (gate) globals.scoreLoadGate = gate;
  globals.scoreLoadStarted = notifyLoad;
  Object.defineProperty(dom.window, 'ResizeObserver', { value: class { constructor(callback: () => void) { resize = callback; } observe() {} disconnect() {} } });
  dom.window.requestAnimationFrame = callback => { const id = ++frame; frames.set(id, callback); return id; };
  dom.window.cancelAnimationFrame = id => { frames.delete(id); };
  dom.window.eval(`${bundle}\nglobalThis.ScoreCanvas = ScoreCanvas;`);
  const selections: ScoreCanvasSelection[] = [], fallbacks: ScoreNote[][] = [];
  const canvas = globals.ScoreCanvas.createScoreCanvas(selection => selections.push({ ...selection }), { ...options,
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
  t.after(() => { canvas.dispose(); dom.window.close(); assert.deepEqual(errors, []); });
  return { dom, canvas, selections, fallbacks, globals, started, head, click, key, pointer, notes,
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
  assert.deepEqual(h.selections.map(selection => selection.noteId), ['alpha', 'numeric', 'otherStaff', 'otherPart']);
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
  assert.deepEqual(h.selections.map(selection => selection.noteId), ['melody', 'chord', 'bass', 'next']);
  assert.deepEqual(Array.from(h.canvas.unresolvedNotes(), note => note.id), ['rest']);
  assert.equal(h.head('melody').tagName.toLowerCase(), 'text');
});

test('written transposition and each segment of a tie retain separate canonical note identity', async t => {
  const h = harness(t);
  const start = '<tie type="start"/><notations><tied type="start"/></notations>', stop = '<tie type="stop"/><notations><tied type="stop"/></notations>';
  const document = score(note('start', 'C', { extra: start }), '', attributes.replace('</attributes>', '<transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes>'));
  document.xml = document.xml.replace('</measure></part>', `</measure><measure number="2">${note('end', 'C', { extra: stop })}</measure></part>`);
  await h.canvas.update(document, ['start']); h.click('start'); h.click('end');
  assert.deepEqual(h.selections.map(selection => selection.noteId), ['start', 'end']);
  const tie = h.notes().find(note => note.getTieSVGs().length > 0)!.getTieSVGs()[0]!;
  assert.ok([...tie.querySelectorAll<SVGElement>('path')].some(path => path.style.fill === 'rgb(255, 159, 26)'));
  await h.canvas.update(document, ['end']);
  assert.ok([...tie.querySelectorAll<SVGElement>('path')].some(path => path.style.fill === 'rgb(255, 159, 26)'));
  await h.canvas.update(document, []);
  assert.ok([...tie.querySelectorAll<SVGElement>('path')].every(path => path.style.fill === ''));
  assert.equal(h.canvas.unresolvedNotes().length, 0);
});

test('a selected beam member highlights its shared beam without assigning a beam click to an arbitrary note', async t => {
  const h = harness(t), document = score(note('first', 'C', { duration: 2, type: 'eighth' }) + note('second', 'D', { duration: 2, type: 'eighth' }));
  await h.canvas.update(document, ['second']);
  const beam = h.notes().flatMap(note => note.getBeamSVGs())[0]!; assert.ok(beam);
  const shapes = beam.matches('path') ? [beam] : [...beam.querySelectorAll<SVGElement>('path')];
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
  assert.deepEqual(h.selections.map(selection => selection.noteId), ['rest', 'next']); assert.equal(h.canvas.unresolvedNotes().length, 0);
});
