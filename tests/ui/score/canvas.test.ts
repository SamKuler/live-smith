import { formatUiMessage } from '../../../src/i18n/ui-message.js';
import { boundaryRange, rangeBoundaryScore } from '../../score/support/instrument-range.js';
import { authorCrossStaffCues } from '../../score/support/cross-staff-cues.js';
import { assertBeamGeometry, beamFixture } from './support/beam-geometry.js';
import { serializeUiI18nData, uiCatalogs } from '../../../src/ui/i18n/messages.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { JSDOM, VirtualConsole } from 'jsdom';
import type { OpenSheetMusicDisplay, VexFlowGraphicalNote, VexFlowVoiceEntry, VexFlowMeasure } from 'opensheetmusicdisplay';
import Fraction from 'fraction.js';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import type { ScoreDocument, ScoreNote, ScoreEdit } from '../../../src/score/types.js';
import { prepareScoreEngraving } from '../../../src/ui/client/score/binding.js';
import { parseMusicXml, serializeMusicXml } from '../../../src/score/xml.js';
import type { createScoreCanvas, ScoreCanvasOptions } from '../../../src/ui/client/score/canvas.js';
import type { createSavedScorePreview } from '../../../src/ui/client/score/preview.js';
import { readNativeScoreDiffNote } from '../../../src/score/note-version-diff.js';
import { projectFromLeaf, scoreLayoutView, scoreOwnerView } from '../../../src/score/project.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../../src/score/editor.js';
import type { createPassagePreview } from '../../../src/ui/client/score/passage-preview.js';
import { scorePassagePreview } from '../../../src/score/passage-preview.js';
import { captureScorePassage, prepareScoreClipboard } from '../../../src/score/clipboard-fragment.js';
import type { createScoreWorkspace } from '../../../src/ui/client/score/workspace.js';
import type { ScoreCanvasSelection } from '../../../src/ui/client/score/workspace.js';
import { annotatedScore } from '../../score/support/musicxml.js';
import { installNotationDom } from '../tools/support/notation-dom.js';
import { workspaceWire } from './support/workspace-wire.js';

const bundle = (await build({ stdin: { contents: `export * from './src/ui/client/score/passage-preview.ts'; export * from './src/ui/client/score/canvas.ts'; export * from './src/ui/client/score/workspace.ts'; export * from './src/ui/client/score/preview.ts'; export * as TestLib from 'opensheetmusicdisplay'; export { OpenSheetMusicDisplay as TestEngine, VexFlowMeasure as TestMeasure } from 'opensheetmusicdisplay';`, resolveDir: resolve('.') }, bundle: true, platform: 'browser', format: 'iife', globalName: 'ScoreCanvas', write: false,
  plugins: [{ name: 'observe-real-score-engraver', setup(build) {
    build.onResolve({ filter: /^opensheetmusicdisplay$/ }, () => ({ path: 'score-engine', namespace: 'controlled-score' }));
    build.onLoad({ filter: /.*/, namespace: 'controlled-score' }, () => ({ contents: `
      import { OpenSheetMusicDisplay as Engine } from ${JSON.stringify(resolve('node_modules/opensheetmusicdisplay/build/opensheetmusicdisplay.min.js'))};
      export * from ${JSON.stringify(resolve('node_modules/opensheetmusicdisplay/build/opensheetmusicdisplay.min.js'))};
      export class OpenSheetMusicDisplay extends Engine {
        constructor(...args) { super(...args); globalThis.scoreEngines.push(this); }
        async load(...args) { globalThis.scoreLoads++; globalThis.scoreLoadStarted?.(); await globalThis.scoreLoadGate; return super.load(...args); }
        render(...args) { globalThis.scoreRenders++; globalThis.scoreRenderStarting?.(); return super.render(...args); }
        createOrRefreshRenderBackend(...args) {
          super.createOrRefreshRenderBackend(...args);
          const drawables = [...new Set(this.GraphicSheet.MeasureList.flatMap(staves => staves.filter(Boolean).flatMap(measure => [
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
  const globals = dom.window as unknown as { scoreEngines: OpenSheetMusicDisplay[]; scoreLoads: number; scoreRenders: number; scoreLoadGate?: Promise<void>; scoreLoadStarted(): void; scoreRenderStarting?(): void; scoreFailDraw?: boolean; scoreDrawState?: { drawer: { drawSheet: unknown }; drawSheet: unknown; drawables: { value: { draw: unknown }; draw: unknown }[] }; ScoreCanvas: { createPassagePreview:typeof createPassagePreview; createSavedScorePreview: typeof createSavedScorePreview; createScoreCanvas: typeof createScoreCanvas; createScoreWorkspace: typeof createScoreWorkspace; TestEngine: typeof OpenSheetMusicDisplay; TestLib: typeof import('opensheetmusicdisplay'); TestMeasure: typeof import('opensheetmusicdisplay').VexFlowMeasure } };
  globals.scoreEngines = []; globals.scoreLoads = 0; globals.scoreRenders = 0;
  if (gate) globals.scoreLoadGate = gate;
  globals.scoreLoadStarted = notifyLoad;
  Object.defineProperty(dom.window, 'ResizeObserver', { value: class { constructor(callback: () => void) { resize = callback; } observe() {} disconnect() {} } });
  dom.window.requestAnimationFrame = callback => { const id = ++frame; frames.set(id, callback); return id; };
  dom.window.cancelAnimationFrame = id => { frames.delete(id); };
  dom.window.eval(`${bundle}\nglobalThis.ScoreCanvas = ScoreCanvas;`);
  globals.ScoreCanvas = { ...globals.ScoreCanvas, createScoreWorkspace: workspaceWire(dom.window, globals.ScoreCanvas.createScoreWorkspace) };
  const selections: ScoreCanvasSelection[] = [], fallbacks: ScoreNote[][] = [];
  let selectionHandler: ((selection: ScoreCanvasSelection) => void) | undefined;
  const canvas = globals.ScoreCanvas.createScoreCanvas(selection => { selections.push(JSON.parse(JSON.stringify(selection))); selectionHandler?.(selection); }, { ...options,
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
  const pointer = (id: string, type: string, x: number, y: number, flags: MouseEventInit = {}) => {
    const event = new dom.window.MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y, ...flags }); Object.defineProperty(event, 'pointerId', { value: 7 }); head(id).dispatchEvent(event);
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

test('drawn note marks, octave lines and pedals select and highlight their canonical symbols independently', async t => {
  const h = harness(t), editor = await createScoreEditor(score(note('a', 'C') + note('b', 'D') + note('c', 'E') + note('d', 'F')));
  const start = { partId: 'P1', measureIndex: 0, offset: '0', staff: 1, voice: '1' }, end = { ...start, offset: '3' };
  const ids: string[] = [];
  for (const annotation of [
    { kind: 'note-mark', noteId: 'a', mark: { type: 'fermata', shape: 'normal' } },
    { kind: 'octave-shift', start, end, shift: 'down', size: 8, placement: 'above' },
    { kind: 'pedal', start, end, line: true, placement: 'below' },
  ] as const) {
    const result = await editor.apply([{ type: 'insert-annotation', annotation }], editor.snapshot().revision); ids.push(result.annotationSelection!);
  }
  const document = editor.snapshot(); await h.canvas.update(document, []);
  for (const id of ids) {
    const glyph = h.canvas.annotationBindings().glyphs.find(value => value.ids.includes(id)); assert.ok(glyph, id);
    glyph.element.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true }));
    assert.ok(h.selections.at(-1) && 'annotationIds' in h.selections.at(-1)!);
    await h.canvas.update(document, [], { annotationId: id });
    assert.equal(glyph.element.getAttribute('aria-pressed'), 'true');
    assert.equal(h.head('a').getAttribute('aria-pressed'), 'false');
  }
  assert.deepEqual(inspectScoreDocument(editor.snapshot()).notes.map(note => note.midiPitch), [60, 62, 64, 65]);
});

test('distinct VexFlow articulations on one note select only the canonical marks drawn by that glyph', async t => {
  const h = harness(t);
  const document = score(note('a', 'C', { extra: '<notations><fermata>normal</fermata><fermata>square</fermata>'
    + '<articulations><breath-mark/><staccato/></articulations><technical><down-bow/><open-string/><harmonic><natural/></harmonic></technical></notations>' }));
  await h.canvas.update(document, []);
  const marks = inspectScoreDocument(document).annotations.filter(value => value.kind === 'note-mark');
  const graphical = h.notes().find(note => !note.sourceNote.isRest())!;
  const rendered = modifiers(graphical).filter(modifier => modifier.getCategory() === 'articulations') as (Modifier & { type: string })[];
  const expected = new Map([
    ['a@a', ['fermata']], ['abr', ['breath-mark']], ['am', ['down-bow']], ['ah', ['harmonic', 'open-string']], ['a.', []],
  ]);
  assert.deepEqual(new Set(rendered.map(modifier => modifier.type)), new Set(expected.keys()));
  for (const modifier of rendered) {
    const shape = glyphShapes(h, modifier)[0]!;
    const ids = marks.filter(mark => mark.mark && expected.get(modifier.type)!.includes(mark.mark.type)).map(mark => mark.id);
    const before = h.selections.length;
    shape.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true }));
    assert.deepEqual(h.selections.slice(before), ids.length ? [{ annotationIds: ids }] : []);
    if (ids.length === 1) {
      await h.canvas.update(document, [], { annotationId: ids[0]! });
      const selected = h.canvas.annotationBindings().glyphs.filter(glyph => glyph.element.getAttribute('aria-pressed') === 'true');
      assert.deepEqual(Array.from(selected, glyph => [...glyph.ids]), [ids]);
    }
  }
  assert.equal(marks.filter(mark => mark.mark?.type === 'fermata').length, 2);
});

test('the printed ornament matches the native delayed variant while the other canonical ornament stays in the picker', async t => {
  const h = harness(t);
  const document = score(note('a', 'C', { extra: '<notations><ornaments><delayed-inverted-turn/><delayed-turn/></ornaments></notations>' }));
  await h.canvas.update(document, []);
  const ornaments = inspectScoreDocument(document).annotations.filter(value => value.kind === 'note-mark' && value.mark?.type === 'ornament');
  const visible = ornaments.find(value => value.kind === 'note-mark' && value.mark?.type === 'ornament' && value.mark.symbol === 'delayed-turn')!;
  const hidden = ornaments.find(value => value.id !== visible.id)!;
  const rendered = modifiers(h.notes().find(note => !note.sourceNote.isRest())!).find(modifier => modifier.getCategory() === 'ornaments')!;
  glyphShapes(h, rendered)[0]!.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true }));
  assert.deepEqual(h.selections, [{ annotationIds: [visible.id] }]);
  assert.ok(h.canvas.annotationBindings().unrendered.includes(hidden.id));
});

test('the labeled TAB hammer-on selects its span when a slide has the same endpoints', async t => {
  const h = harness(t);
  const tabAttributes = '<attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time>'
    + '<clef><sign>TAB</sign><line>5</line></clef><staff-details><staff-lines>6</staff-lines></staff-details></attributes>';
  const notation = (edge: 'start' | 'stop', fret: number) =>
    `<notations><slide type="${edge}" number="1"/><technical><string>2</string><fret>${fret}</fret><hammer-on type="${edge}" number="1">H</hammer-on></technical></notations>`;
  const document = score(note('a', 'C', { extra: notation('start', 1) }) + note('b', 'D', { extra: notation('stop', 3) }), '', tabAttributes);
  await h.canvas.update(document, []);
  const annotations = inspectScoreDocument(document).annotations;
  const hammer = annotations.find(value => value.kind === 'hammer-on')!;
  assert.ok(annotations.some(value => value.kind === 'slide'));
  const measure = h.globals.scoreEngines.at(-1)!.GraphicSheet.MeasureList[0]![0] as unknown as { vfTies: Modifier[] };
  const tie = measure.vfTies.find(value => value.getAttribute('type') === 'TabTie')!;
  const label = glyphShapes(h, tie).find(shape => shape.textContent === 'H')!;
  assert.ok(label);
  label.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true }));
  assert.deepEqual(h.selections, [{ annotationIds: [hammer.id] }]);
});

test('range warnings identify an individual engraved chord head and preserve note selection', async t => {
  const h = harness(t), editor = await createScoreEditor(chord());
  await editor.apply([{type:'set-part-range',partId:'P1',range:{playable:{low:{step:'C',octave:4},high:{step:'F',octave:4}},
    comfortable:{low:{step:'D',octave:4},high:{step:'F',octave:4}}}}],0);
  const doc = editor.snapshot();
  await h.canvas.update(doc,[]);
  assert.doesNotMatch(h.head('upper').getAttribute('aria-label')!, /range/);
  await h.canvas.update(doc,[],{showRangeWarnings:true});
  assert.match(h.head('upper').getAttribute('aria-label')!, /Outside the set reference range/);
  assert.match(h.head('lower').getAttribute('aria-label')!, /Outside the set comfortable range/);
  assert.doesNotMatch(h.head('middle').getAttribute('aria-label')!, /range/);
  h.click('upper'); assert.equal((h.selections.at(-1) as {noteId:string}).noteId,'upper');
  await h.canvas.update(doc,['upper'],{showRangeWarnings:true});
  assert.equal(h.head('upper').getAttribute('aria-pressed'),'true');
  assert.equal(h.head('lower').getAttribute('aria-pressed'),'false');
  await h.canvas.update(doc,['upper']);
  assert.doesNotMatch(h.head('upper').getAttribute('aria-label')!, /range/);
  assert.equal(h.globals.scoreLoads,1);
});

test('a selected concert note refreshes its native boundary warning when its printed pitch stays the same', async t => {
  const h = harness(t), editor = await createScoreEditor(rangeBoundaryScore());
  await editor.apply([{type:'set-part-range',partId:'P',range:boundaryRange}],0);
  const before = editor.documentView(undefined,'concert');
  await h.canvas.update(before,['edge'],{showRangeWarnings:true});
  assert.match(h.head('edge').getAttribute('aria-label')!,/Outside the set reference range/);
  assert.doesNotMatch(h.head('peer').getAttribute('aria-label')!,/range/);
  assert.equal(h.head('edge').getAttribute('aria-pressed'),'true');
  const exact = importScoreDocument(editor.snapshot().xml.replace('-0.00000000000000001','0'));
  const after = (await createScoreEditor(exact)).documentView(undefined,'concert');
  assert.equal(after.xml,before.xml);
  await h.canvas.update(after,['edge'],{showRangeWarnings:true});
  assert.doesNotMatch(h.head('edge').getAttribute('aria-label')!,/range/);
  assert.equal(h.head('edge').getAttribute('aria-pressed'),'true');
  assert.equal(h.globals.scoreLoads,1);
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
  const declaration = h.canvas.element.querySelector<SVGElement>('[tabindex="0"]')!;
  declaration.focus(); declaration.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  assert.ok(h.selections.at(-1) && 'declarationIds' in h.selections.at(-1)!);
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

test('returning from a saved version while its native engraving loads restores the canonical score and scroll position', async t => {
  const h = harness(t), current = score(note('current', 'D')), base = score(note('base', 'C'));
  const preview = h.globals.ScoreCanvas.createSavedScorePreview(scoreOwnerView(current), 'Study');
  h.dom.window.document.body.append(preview.element); h.beforeClose(() => preview.dispose());
  const view = preview.element.querySelector<HTMLElement>('.score-canvas-scroll')!;
  const pair = { sessionId: 'session-1', artifactRef: 'v2', baseArtifactRef: 'v1', version: 2, baseVersion: 1 };
  const location = (side: 'before' | 'after') => {
    const doc = side === 'before' ? base : current, id = side === 'before' ? 'base' : 'current';
    return { ...pair, side, document: scoreOwnerView(doc), note: readNativeScoreDiffNote(doc, undefined, id)! };
  };
  await h.started;
  const started = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
  h.globals.scoreLoadStarted = started.resolve; h.globals.scoreLoadGate = gate.promise;
  view.scrollTop = 94; view.scrollLeft = 12;
  const old = preview.showComparisonLocation(location('before'), () => 'v1', () => {});
  await started.promise;
  const next = preview.showComparisonLocation(location('after'), () => 'v2', () => {});
  gate.resolve(); await Promise.all([old, next]);
  assert.ok(view.querySelector('[data-note-id="current"]')); assert.equal(view.querySelector('[data-note-id="base"]'), null);
  const returned = Promise.withResolvers<void>(), late = Promise.withResolvers<void>();
  h.globals.scoreLoadGate = late.promise; h.globals.scoreLoadStarted = returned.resolve;
  const last = preview.showComparisonLocation(location('before'), () => 'v1', () => {});
  await returned.promise;
  assert.ok(view.querySelector('[data-note-id="current"]'));
  assert.equal(h.dom.window.getComputedStyle(view).visibility, 'hidden', 'Loading the base version still exposes the engraved current version');
  view.scrollTop = 240;
  preview.restoreCurrent(); preview.refresh(); late.resolve(); await last;
  for (let attempt = 0; attempt < 40 && view.scrollTop !== 94; attempt++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual([view.scrollTop, view.scrollLeft], [94, 12]);
  assert.ok(view.querySelector('[data-note-id="current"]')); assert.equal(view.querySelector('[data-note-id="base"]'), null);
  assert.equal(preview.element.querySelector<HTMLElement>('.score-export')!.hidden, false);
  assert.equal(h.dom.window.getComputedStyle(view).visibility, 'visible');
  assert.equal(h.globals.scoreEngines.length, 1);
});

test('resize bursts schedule one frame, replace DOM once and preserve focused note and scroll state', async t => {
  const h = harness(t), document = chord(); await h.canvas.update(document, []);
  Object.defineProperty(h.dom.window.document, 'hasFocus', { value: () => true });
  const old = h.head('lower'); old.focus(); h.canvas.element.scrollTop = 80; h.canvas.element.scrollLeft = 12;
  h.resize(700); h.resize(650); h.resize(620); assert.equal(h.frames(), 1); h.flushFrames(); await h.canvas.update(document, ['lower']);
  assert.equal(h.globals.scoreLoads, 1); assert.equal(h.globals.scoreRenders, 2);
  assert.equal(old.isConnected, false); assert.notEqual(h.head('lower'), old); assert.equal(h.dom.window.document.activeElement, h.head('lower'));
  assert.equal(h.canvas.element.scrollTop, 80); assert.equal(h.canvas.element.scrollLeft, 12);
  assert.equal(h.head('lower').getAttribute('aria-pressed'), 'true');
});

test('redraw leaves focus outside an inactive score document', async t => {
  const h = harness(t), document = chord(); await h.canvas.update(document, []);
  h.head('lower').focus(); Object.defineProperty(h.dom.window.document, 'hasFocus', { value: () => false });
  h.resize(700); h.flushFrames(); await h.canvas.update(document, ['lower']);
  assert.notEqual(h.dom.window.document.activeElement, h.head('lower'));
});

function previewForDrop(drop: import('../../../src/ui/client/score/workspace.js').ScoreTransformDrop) {
  const sharedAt = 'sharedAt' in drop ? drop.sharedAt : drop.offset;
  const position = { kind: 'shared' as const, partId: drop.partId, staff: drop.staff, voice: '1', sharedAt };
  return { target: position, notes: [{ sourceNoteId: 'start', position, sharedAt, ...(drop.writtenPitch ? { pitch: drop.writtenPitch } : {}) }], preserve: drop.pitchIntent === 'preserve' };
}

test('dragging freezes the bound identity, previews without writes and commits one semantic target on release', async t => {
  const committed: unknown[] = [], cancelled: unknown[] = [], previews: unknown[] = [];
  const initial = score(note('start', 'C') + '<note><rest/><duration>12</duration><voice>1</voice></note>', note('other', 'E'));
  const doc = { ...initial, xml: initial.xml.replaceAll('<measure number="1">', '<measure number="0012">').replace('<part-name>First</part-name>', '<part-name/>').replace('<part-name>Second</part-name>', '<part-name>Part 1</part-name>') };
  const ticket = { revision: 0, xml: doc.xml, noteIds: ['start'], anchorNoteId: 'start', mode: 'move' as const, snap: '1' };
  const h = harness(t, { transform: {
    begin(id, mode) { assert.equal(id, 'start'); assert.equal(mode, 'move'); return ticket; },
    preview(current, drop) {
      assert.equal(current, ticket); previews.push(drop);
      const preview = previewForDrop(drop);
      return { ...preview, target: { partId: drop.partId, measureIndex: 0, offset: '1', staff: drop.staff, voice: '1' } };
    },
    commit(current, drop) { committed.push({ current, drop }); }, cancel(current) { cancelled.push(current); },
  } });
  Object.defineProperty(h.dom.window, 'LiveSmithI18n', { value: { t: (text: string, values: Record<string, string> = {}) => Object.entries(values).reduce((result, [key, value]) => result.replaceAll(`{${key}}`, value), h.dom.window.document.documentElement.lang === 'zh-CN' ? uiCatalogs['zh-CN'][text] ?? text : text) } });
  Object.defineProperty(h.canvas.element.querySelector('.score-canvas'), 'offsetWidth', { value: 960 });
  await h.canvas.update(doc, ['start']);
  const svg = h.canvas.element.querySelector('svg')!;
  Object.defineProperty(svg, 'getScreenCTM', { value: () => ({ inverse: () => ({}) }) });
  Object.defineProperty(svg, 'createSVGPoint', { value: () => ({ x: 0, y: 0, matrixTransform() { return { x: this.x, y: this.y }; } }) });
  const gn = h.notes().find(note => !note.sourceNote.isRest())!, m = gn.parentVoiceEntry.parentStaffEntry.parentMeasure;
  const x = gn.PositionAndShape.AbsolutePosition.x * 10, y = gn.PositionAndShape.AbsolutePosition.y * 10;
  Object.defineProperty(h.head('start'), 'getBoundingClientRect', { value: () => ({ x: x - 5, y: y - 3, width: 10, height: 6 }) });
  const destination = (m.PositionAndShape.AbsolutePosition.x + m.PositionAndShape.BorderRight - m.endInstructionsWidth - 1) * 10;
  h.pointer('start', 'pointerdown', x, y);
  for (const dx of [5, 10, 20]) { h.pointer('start', 'pointermove', x + dx, y); h.flushFrames(); }
  assert.equal(committed.length, 0); assert.ok(previews.length); assert.ok(h.canvas.element.querySelector('.score-transform-preview'));
  assert.match(h.canvas.element.querySelector('.score-transform-status')!.textContent!, / · 1 · Part 1 · Measure 0012 · Beat 2 \(1\/4\)/);
  h.dom.window.document.documentElement.lang = 'zh-CN'; h.pointer('start', 'pointermove', x + 25, y); h.flushFrames();
  assert.match(h.canvas.element.querySelector('.score-transform-status')!.textContent!, /分部 1/);
  h.pointer('start', 'pointerup', destination, y); assert.equal(committed.length, 1); assert.equal(cancelled.length, 0);
  h.click('start'); assert.equal(h.selections.length, 0); assert.equal(h.canvas.element.querySelector('.score-transform-preview'), null);
  h.pointer('start', 'pointerdown', x, y); h.pointer('start', 'pointerup', x, y); h.click('start'); assert.equal(h.selections.length, 1);
  const plain = harness(t); await plain.canvas.update(doc, []); assert.equal(plain.canvas.element.hasAttribute('data-draggable-notes'), false);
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
  const editor = await createScoreEditor(document), calls: unknown[][] = [];
  const snapshot = () => ({ document: editor.documentView(), canUndo: editor.canUndo, canRedo: editor.canRedo });
  const workspace = h.globals.ScoreCanvas.createScoreWorkspace({ initial: snapshot(), canvas(select) { h.routeSelection(select); return h.canvas; }, actions: {
    async edit(edits, revision) { calls.push([...edits]); const edit = await editor.apply(JSON.parse(JSON.stringify(edits)), revision); return { ...snapshot(), edit }; },
    async history(direction, revision) { await editor[direction](revision); return snapshot(); },
  } });
  h.dom.window.document.body.append(workspace.element); h.beforeClose(() => workspace.dispose()); await workspace.whenIdle();
  h.click('end'); await workspace.whenIdle();
  assert.deepEqual([...workspace.selection()].sort(), ['end', 'start']);
  assert.equal(workspace.element.querySelector('.score-selection-count')!.textContent, '1 selected');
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

test('complete harmony labels use native chord layout and retain distinct selectable owners at empty and shared beats', async t => {
  const h = harness(t);
  const document = score('<harmony id="custom"><root><root-step>C</root-step></root><kind text="custom">other</kind><bass><bass-step>E</bass-step></bass><degree><degree-value>9</degree-value><degree-alter>1</degree-alter><degree-type>add</degree-type></degree><offset>2</offset></harmony>'
    + '<harmony id="slash"><root><root-step>F</root-step><root-alter>1</root-alter></root><kind text="7(b9)">dominant</kind><bass><bass-step>A</bass-step><bass-alter>1</bass-alter></bass><degree print-object="no"><degree-value>9</degree-value><degree-alter>-1</degree-alter><degree-type>add</degree-type></degree><offset>2</offset></harmony>'
    + '<harmony id="nc"><root><root-step text="">C</root-step></root><kind text="N.C.">none</kind><offset>5</offset></harmony>'
    + note('n', 'C', { duration: 16, type: 'whole' }), '', attributes.replace('<staves>2</staves>', '<staves>1</staves>'));
  await h.canvas.update(document, []);
  const labels = h.globals.scoreEngines.at(-1)!.GraphicSheet.MeasureList.flatMap(row => row.flatMap(measure => measure?.staffEntries.flatMap(entry => entry.graphicalChordContainers) ?? []));
  assert.deepEqual(Array.from(labels, label => label.GraphicalLabel.Label.text), ['Ccustom(add#9)/E', 'F#7(b9)/A#', 'N.C.']);
  for (const [index, id] of ['custom', 'slash', 'nc'].entries()) {
    const glyph = h.canvas.annotationBindings().glyphs.find(value => value.ids.includes(id)); assert.ok(glyph, id);
    assert.equal(glyph.element, labels[index]!.GraphicalLabel.SVGNode);
    glyph.element.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true }));
    assert.deepEqual((h.selections.at(-1)! as { annotationIds: string[] }).annotationIds, [id]);
  }
});

test('stacked harmony arrangements own native text rows, dividers and selection as one marking', async t => {
  const h = harness(t);
  for (const arrangement of ['vertical', 'horizontal', 'diagonal', undefined] as const) {
    const doc = score(`<harmony id="stack"${arrangement ? ` arrangement="${arrangement}"` : ''}><root><root-step>C</root-step></root><kind text="maj7">major-seventh</kind><root><root-step>D</root-step></root><kind>suspended-fourth</kind></harmony>` + note('n'), '', attributes.replace('<staves>2</staves>', '<staves>1</staves>'));
    await h.canvas.update(doc, []);
    const native = h.globals.scoreEngines.at(-1)!.GraphicSheet.MeasureList.flatMap(row => row.flatMap(measure => measure?.staffEntries.flatMap(entry => entry.graphicalChordContainers) ?? []))[0]!;
    const rows = Array.from(native.GraphicalLabel.TextLines).filter(row => row.text);
    assert.deepEqual(rows.map(row => row.text), arrangement === 'horizontal' ? ['Cmaj7 / Dsus4'] : ['Cmaj7', 'Dsus4']);
    if (arrangement === 'diagonal') assert.ok(rows[1]!.xOffset > rows[0]!.xOffset + rows[0]!.width);
    const glyph = h.canvas.annotationBindings().glyphs.find(value => value.ids.includes('stack'))!;
    assert.equal(glyph.element, native.GraphicalLabel.SVGNode);
    for (const text of glyph.element.querySelectorAll('text')) if (text.textContent) {
      text.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true }));
      assert.deepEqual(Array.from((h.selections.at(-1)! as { annotationIds: string[] }).annotationIds), ['stack']);
    }
  }
});

test('functional inversions, degree symbols and stacked degrees use the original selectable OSMD labels', async t => {
  const h = harness(t);
  const functional = '<harmony id="functional"><numeral><numeral-root text="V">5</numeral-root></numeral><kind text="">major</kind><inversion text="6">1</inversion></harmony>';
  const minorMajor = '<harmony id="minor-major"><root><root-step>C</root-step></root><kind use-symbols="yes" parentheses-degrees="no">major-minor</kind><degree><degree-value symbol="major" text="7">7</degree-value><degree-alter>0</degree-alter><degree-type text="">alter</degree-type></degree><offset>4</offset></harmony>';
  const stacked = '<root><root-step>D</root-step></root><kind text="7" stack-degrees="yes">dominant</kind><degree><degree-value>9</degree-value><degree-alter>-1</degree-alter><degree-type text="">add</degree-type></degree><degree><degree-value>11</degree-value><degree-alter>1</degree-alter><degree-type text="">add</degree-type></degree>';
  for (const arrangement of ['horizontal', 'vertical', 'diagonal'] as const) {
    const group = `<harmony id="stack" arrangement="${arrangement}">${stacked}<root><root-step>F</root-step></root><kind>minor</kind><offset>8</offset></harmony>`;
    await h.canvas.update(score(functional + minorMajor + group + note('n', 'C', { duration: 16, type: 'whole' })), []);
    const glyph = (id: string) => h.canvas.annotationBindings().glyphs.find(item => item.ids.includes(id))!.element;
    assert.equal(glyph('functional').querySelector('text')!.textContent, 'V6');
    assert.equal(glyph('minor-major').querySelector('text')!.textContent, 'C−△7');
    const stack = glyph('stack'), rows = [...stack.querySelectorAll('text')];
    const top = rows.find(row => row.textContent?.includes('b9'))!, second = rows.find(row => row.textContent === '#11)')!;
    assert.ok(Number(second.getAttribute('y')) > Number(top.getAttribute('y')));
    assert.ok(Number(second.getAttribute('x')) > Number(top.getAttribute('x')));
    const other = rows.find(row => row.textContent?.includes('Fm'))!;
    if (arrangement === 'horizontal') {
      assert.equal(other, top);
      assert.ok(Number(other.querySelector('tspan:last-child')!.getAttribute('x')) > Number(second.getAttribute('x')));
      assert.equal(stack.querySelectorAll('path').length, 0);
    } else {
      assert.ok(Number(other.getAttribute('y')) > Number(second.getAttribute('y')));
      assert.equal(stack.querySelectorAll('path').length, 1);
    }
    second.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true }));
    assert.deepEqual(Array.from((h.selections.at(-1)! as { annotationIds: string[] }).annotationIds), ['stack']);
  }
});

test('offbeat harmony uses an exact formatter tick while retaining whole notes and private anchor identity', async t => {
  const h = harness(t);
  for (const offset of ['15/4', '1/3']) for (const rest of [false, true]) for (const staff of [1, 2]) {
    const event = (id: string, staff: number) => rest ? `<note id="${id}"><rest measure="yes"/><duration>16</duration><voice>${staff}</voice><staff>${staff}</staff></note>` : note(id, 'C', { duration: 16, type: 'whole', staff, voice: String(staff) });
    const editor = await createScoreEditor(score(event('one', 1) + '<backup><duration>16</duration></backup>' + event('two', 2)));
    await editor.apply([{ type: 'insert-annotation', annotation: { kind: 'harmony', position: { partId: 'P1', measureIndex: 0, offset, staff }, placement: 'above', symbol: 'F#maj7b13b9b5/Gb' } }], 0);
    const document = editor.snapshot(), source = prepareScoreEngraving(document.xml);
    assert.deepEqual(source.index.notes.map(note => [note.id, note.duration]), [['one', '4'], ['two', '4']]);
    assert.deepEqual(source.renderIndex.notes.map(note => note.id), ['one', 'two']);
    const hidden = Array.from(parseMusicXml(source.xml).getElementsByTagName('note')).filter(note => !['one', 'two'].includes(note.getAttribute('id')!));
    assert.equal(hidden.length, 1); assert.equal(hidden[0]!.getAttribute('print-object'), 'no');
    await h.canvas.update(document, []);
    const measure = h.globals.scoreEngines.at(-1)!.GraphicSheet.MeasureList[0]![staff - 1]! as VexFlowMeasure;
    const entry = measure.staffEntries.find(entry => Math.abs(entry.relInMeasureTimestamp.RealValue - new Fraction(offset).div(4).valueOf()) < 1e-10)!;
    const vexNote = (entry.graphicalVoiceEntries[0] as VexFlowVoiceEntry).vfStaveNote;
    const voice = Object.values(measure.vfVoices).find(voice => voice.getTickables().includes(vexNote))!;
    let before = new Fraction(0);
    for (const tickable of voice.getTickables()) { if (tickable === vexNote) break; if (!tickable.shouldIgnoreTicks()) { const ticks = tickable.getTicks(); before = before.add(new Fraction(ticks.numerator, ticks.denominator)); } }
    assert.ok(before.equals(new Fraction(offset).mul(4096)), `${offset}/${rest}/${staff}`);
    const glyph = h.canvas.annotationBindings().glyphs[0]!; assert.equal(glyph.element.textContent, 'F#maj7b13b9b5/Gb');
    glyph.element.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true })); assert.deepEqual(Array.from((h.selections.at(-1)! as { annotationIds: string[] }).annotationIds), Array.from(glyph.ids));
    assert.equal(h.canvas.unresolvedNotes().length, 0);
  }
});

test('real annotation glyphs retain canonical candidates for merged words, numeric tempo, lyrics and chord symbols', async t => {
  const h = harness(t);
  const document = score('<direction><direction-type><words id="a-words">dolce</words><words id="b-words">cantabile</words></direction-type></direction>'
    + '<direction><direction-type><metronome id="tempo"><beat-unit>quarter</beat-unit><per-minute>96</per-minute></metronome></direction-type></direction>'
    + '<harmony id="harmony"><root><root-step>C</root-step></root><kind>major</kind></harmony>'
    + note('n1', 'C', { extra: '<lyric id="lyric1" number="1"><text>花</text></lyric><lyric id="lyric2" number="2"><text>la</text></lyric>' })
    + note('n2', 'D'), '', attributes.replace('<staves>2</staves>', '<staves>1</staves>'));
  document.xml = document.xml.replace('<measure number="1">', '<measure number="10">');
  await h.canvas.update(document, []);
  const glyph = (id: string) => h.canvas.annotationBindings().glyphs.find(value => value.ids.includes(id))!;
  for (const id of ['tempo', 'harmony', 'lyric1', 'lyric2']) { assert.ok(glyph(id), id); glyph(id).element.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true })); assert.deepEqual(Array.from((h.selections.at(-1)! as { annotationIds: string[] }).annotationIds), [id]); }
  const clef = h.canvas.declarationBindings!().glyphs.find(value => value.element.getAttribute('aria-label')?.includes('Treble clef'))!;
  for (const node of [h.head('n1'), glyph('a-words').element, glyph('lyric1').element, clef.element]) {
    assert.match(node.getAttribute('aria-label')!, /Measure 10 · Beat 1 \(1\/4\)/);
  }
  assert.deepEqual(Array.from(glyph('a-words').ids), ['a-words', 'b-words']);
  glyph('a-words').element.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  assert.deepEqual(Array.from((h.selections.at(-1)! as { annotationIds: string[] }).annotationIds), ['a-words', 'b-words']);
  const engine = h.globals.scoreEngines[0]!, calculator = engine.GraphicSheet.GetCalculator as unknown as { prepareMetronomePlacement: unknown }; const method = calculator.prepareMetronomePlacement;
  h.resize(800); h.flushFrames(); await h.canvas.update(document, [], { annotationId: 'tempo' });
  assert.equal(calculator.prepareMetronomePlacement, method);
  assert.equal(glyph('tempo').element.getAttribute('aria-pressed'), 'true'); assert.equal(h.head('n1').getAttribute('aria-pressed'), 'false');
});

test('carried tempo glyphs select the visible mark and keep hidden marks in the annotation picker', async t => {
  const h = harness(t), window = h.dom.window;
  const runtime = readFileSync('src/ui/client/i18n.script.html', 'utf8').replace('__UI_I18N__', serializeUiI18nData());
  window.eval(runtime + '\nwindow.LiveSmithI18n.configure("en");');
  const tempo = (id: string, hidden = false) =>
    '<direction-type><metronome id="' + id + '"' + (hidden ? ' print-object="no"' : '') + '><beat-unit>quarter</beat-unit><per-minute>137</per-minute></metronome></direction-type>';
  const native = score(
    '<direction placement="above"><direction-type><words id="tempo-sibling">Sul pont.</words></direction-type>' + tempo('hidden-tempo', true) + '</direction>' + note('first'),
    '<direction placement="above">' + tempo('visible-tempo') + '</direction>' + note('second'),
    attributes.replace('<staves>2</staves>', '<staves>1</staves>').replace('<clef number="2"><sign>F</sign><line>4</line></clef>', ''),
  );
  const owner = { ...native, layouts: [{ id: 'first', name: 'First', partIds: ['P1'] }] };
  const document = scoreLayoutView(owner, 'first');
  const initial = { document, canUndo: false, canRedo: false };
  const workspace = h.globals.ScoreCanvas.createScoreWorkspace({
    initial, canvas(select) { h.routeSelection(select); return h.canvas; },
    actions: {
      async edit() { assert.fail('Selecting a tempo must not edit it.'); },
      async history() { assert.fail('Selecting a tempo must not change history.'); },
    },
  });
  window.document.body.append(workspace.element);
  h.beforeClose(() => workspace.dispose());
  await workspace.whenIdle();
  const glyph = (id: string) => h.canvas.annotationBindings().glyphs.find(item => item.ids.includes(id))!.element;
  function clickGlyph(id: string) {
    glyph(id).dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  }
  clickGlyph('visible-tempo');
  assert.deepEqual(h.selections.at(-1), { annotationIds: ['visible-tempo'] });
  clickGlyph('tempo-sibling');
  assert.deepEqual(h.selections.at(-1), { annotationIds: ['tempo-sibling'] });

  workspace.element.querySelector<HTMLButtonElement>('[data-label="Select annotation…"]')!.click();
  const picker = workspace.element.querySelector<HTMLSelectElement>('[name=annotation-selection]')!;
  const tempoOptions = () => [...picker.options].filter(option => option.textContent!.includes('= 137'));
  assert.equal(tempoOptions().length, 2);
  assert.equal(tempoOptions().filter(option => option.textContent!.endsWith('Not displayed')).length, 1);
  window.eval('window.LiveSmithI18n.configure("zh-CN");');
  workspace.translate();
  await workspace.whenIdle();
  const hidden = tempoOptions().find(option => option.textContent!.endsWith('未显示'))!;
  assert.ok(hidden);
  picker.value = hidden.value;
  picker.dispatchEvent(new window.Event('change', { bubbles: true }));
  await workspace.whenIdle();
  assert.equal(glyph('visible-tempo').getAttribute('aria-pressed'), 'false');

  h.resize(840);
  h.flushFrames();
  await workspace.whenIdle();
  clickGlyph('visible-tempo');
  assert.deepEqual(h.selections.at(-1), { annotationIds: ['visible-tempo'] });

  await workspace.whenIdle();
  h.routeSelection(() => {});
  const bothVisible = parseMusicXml(document.xml);
  bothVisible.getElementById('hidden-tempo')!.removeAttribute('print-object');
  await h.canvas.update({ ...document, revision: 1, xml: serializeMusicXml(bothVisible) }, []);
  clickGlyph('visible-tempo');
  const selected = h.selections.at(-1)! as { annotationIds: string[] };
  assert.deepEqual(selected.annotationIds.sort(), ['hidden-tempo', 'visible-tempo']);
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

test('tremolo selection highlights both native marks and focuses the requested symbol', async t => {
  const h = harness(t);
  const tremolo = (id: string, type: string) => `<notations><ornaments><tremolo id="${id}" type="${type}">3</tremolo></ornaments></notations>`;
  const document = score(note('a', 'D', {extra:tremolo('single','single')})
    + note('b', 'C', {extra:tremolo('pair','start')}) + note('c', 'E', {extra:tremolo('stop','stop')}));
  await h.canvas.update(document, [], { annotationIds: ['single','pair'] });
  const bindings = h.canvas.annotationBindings();
  for (const id of ['single','pair']) {
    const glyph = bindings.glyphs.find(value => value.ids.includes(id));
    assert.ok(glyph,id);
    assert.ok([...glyph.element.querySelectorAll<SVGElement>('path')].some(path => path.style.fill === 'rgb(255, 159, 26)'), id);
    assert.equal(glyph.element.getAttribute('aria-pressed'),'true');
    assert.equal(h.canvas.focusAnnotation?.(id), true);
    assert.equal(h.dom.window.document.activeElement, glyph.element);
  }
  assert.equal(h.head('b').getAttribute('aria-pressed'),'false');
  assert.equal(h.canvas.focusAnnotation?.('stop'),false);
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

test('metronomes drawn on either side of their source measure select their original ID', async t => {
  const h = harness(t);
  const tempo = (id: string, offset: number, hidden = false) =>
    '<direction><direction-type><metronome id="' + id + '"' + (hidden ? ' print-object="no"' : '') +
    '><beat-unit>quarter</beat-unit><per-minute>109</per-minute></metronome></direction-type><offset sound="no">' +
    offset + '</offset><sound tempo="87"/></direction>';
  const document = score(tempo('forward', 20) + note('first', 'C', { duration: 16, type: 'whole' }) +
    '</measure><measure number="2">' + tempo('backward', -4) + tempo('hidden', -4, true) + note('second', 'D', { duration: 16, type: 'whole' }));
  await h.canvas.update(document, []);
  for (const id of ['forward', 'backward']) {
    const glyph = h.canvas.annotationBindings().glyphs.find(item => item.ids.includes(id));
    assert.ok(glyph, id);
    glyph.element.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true }));
    assert.deepEqual(h.selections.at(-1), { annotationIds: [id] });
  }
  assert.ok(h.canvas.annotationBindings().unrendered.includes('hidden'));
});

test('failed metronome placement restores its instance hook and a following render rebuilds annotation ownership', async t => {
  const h = harness(t), document = score('<direction><direction-type><metronome id="tempo"><beat-unit>quarter</beat-unit><per-minute>96</per-minute></metronome></direction-type></direction>' + note('first'));
  await h.canvas.update(document, []);
  const calculator = h.globals.scoreEngines[0]!.GraphicSheet.GetCalculator as unknown as { prepareMetronomePlacement(...args: unknown[]): unknown };
  const original = calculator.prepareMetronomePlacement; const failure = () => { throw new Error('Metronome layout failed'); }; calculator.prepareMetronomePlacement = failure;
  h.resize(700); await assert.rejects(h.canvas.update(document, []), /Metronome layout failed/); assert.equal(calculator.prepareMetronomePlacement, failure);
  assert.equal(h.canvas.annotationBindings().glyphs.length, 0); calculator.prepareMetronomePlacement = original;
  await h.canvas.update(document, []); assert.ok(h.canvas.annotationBindings().glyphs.some(value => value.ids.includes('tempo')));
});

for (const ending of ['Escape', 'pointercancel', 'lostpointercapture', 'permission', 'revision', 'xml', 'resize', 'dispose'] as const) test(`active transform ${ending} clears the preview and commits nothing`, async t => {
  let cancelled = 0, committed = 0;
  const doc = score(note('start', 'C') + '<note><rest/><duration>12</duration><voice>1</voice></note>');
  const h = harness(t, { transform: {
    begin() { return { revision: doc.revision, xml: doc.xml, noteIds: ['start'], anchorNoteId: 'start', mode: 'move', snap: '1' }; },
    preview(_ticket, drop) { return previewForDrop(drop); },
    commit() { committed++; }, cancel() { cancelled++; },
  } });
  Object.defineProperty(h.canvas.element.querySelector('.score-canvas'), 'offsetWidth', { value: 960 }); await h.canvas.update(doc, ['start']);
  const svg = h.canvas.element.querySelector('svg')!;
  Object.defineProperty(svg, 'getScreenCTM', { value: () => ({ inverse: () => ({}) }) });
  Object.defineProperty(svg, 'createSVGPoint', { value: () => ({ x: 0, y: 0, matrixTransform() { return { x: this.x, y: this.y }; } }) });
  const gn = h.notes().find(note => !note.sourceNote.isRest())!, x = gn.PositionAndShape.AbsolutePosition.x * 10, y = gn.PositionAndShape.AbsolutePosition.y * 10;
  const head = h.head('start'); Object.defineProperty(head, 'getBoundingClientRect', { value: () => ({ x: x - 5, y: y - 3, width: 10, height: 6 }) });
  let captured = false;
  head.setPointerCapture = () => { captured = true; }; head.hasPointerCapture = () => captured;
  head.releasePointerCapture = () => { captured = false; h.pointer('start', 'lostpointercapture', x, y); };
  h.pointer('start', 'pointerdown', x, y); h.pointer('start', 'pointermove', x + 20, y); h.flushFrames(); assert.ok(h.canvas.element.querySelector('.score-transform-preview'));
  if (ending === 'Escape') h.key('start', 'Escape');
  else if (ending === 'permission') h.canvas.cancelInteraction!();
  else if (ending === 'revision') await h.canvas.update({ ...doc, revision: 1 }, []);
  else if (ending === 'xml') await h.canvas.update({ ...doc, xml: doc.xml.replace('<step>C</step>', '<step>D</step>') }, []);
  else if (ending === 'resize') h.resize(700);
  else if (ending === 'dispose') h.canvas.dispose();
  else h.pointer('start', ending, x + 20, y);
  assert.equal(cancelled, 1); assert.equal(committed, 0); assert.equal(captured, false); assert.equal(h.canvas.element.querySelector('.score-transform-preview'), null); assert.equal(h.frames(), ending === 'resize' ? 1 : 0);
  head.dispatchEvent(new h.dom.window.MouseEvent('pointerup', { bubbles: true })); assert.equal(committed, 0);
});

test('a pending XML load rejects gestures on the still-visible old head before renderer busy is set', async t => {
  let began = 0;
  const h = harness(t, { transform: { begin() { began++; return undefined; }, preview() { return undefined; }, commit() {}, cancel() {} } });
  const doc = chord(); await h.canvas.update(doc, []);
  let release!: () => void; h.globals.scoreLoadGate = new Promise<void>(resolve => { release = resolve; });
  const next = h.canvas.update({ ...doc, revision: 1, xml: doc.xml.replace('<step>C</step>', '<step>D</step>') }, []);
  h.pointer('lower', 'pointerdown', 20, 50); assert.equal(began, 0);
  await new Promise(resolve => setTimeout(resolve, 0)); h.pointer('lower', 'pointerdown', 20, 50); assert.equal(began, 0);
  release(); await next;
  h.pointer('lower', 'pointerdown', 20, 50); assert.equal(began, 1);
});

for (const mode of ['move', 'copy'] as const) test(`the real workspace consumes the OSMD ${mode} gesture as one domain command and one history entry`, async t => {
  const h = harness(t), initial = score(note('start', 'C') + '<note><rest/><duration>12</duration><voice>1</voice></note>');
  const doc = importScoreDocument(initial.xml.replace('</measure></part>', '</measure><measure number="2"><note><rest measure="yes"/><duration>16</duration><voice>1</voice></note></measure></part>'));
  const editor = await createScoreEditor(doc), calls: Parameters<typeof editor.apply>[0][] = [];
  const snapshot = () => ({ document: editor.documentView(), canUndo: editor.canUndo, canRedo: editor.canRedo });
  const workspace = h.globals.ScoreCanvas.createScoreWorkspace({ initial: snapshot(), canvas(onSelect, options) {
    const canvas = h.globals.ScoreCanvas.createScoreCanvas(onSelect, options);
    Object.defineProperty(canvas.element, 'clientWidth', { value: 960 }); Object.defineProperty(canvas.element.querySelector('.score-canvas'), 'offsetWidth', { value: 960 }); return canvas;
  }, actions: {
    async edit(edits, revision) { calls.push(edits); const edit = await editor.apply(JSON.parse(JSON.stringify(edits)), revision); return { ...snapshot(), edit }; },
    async history(direction, revision) { await editor[direction](revision); return snapshot(); },
  } });
  h.dom.window.document.body.append(workspace.element); h.beforeClose(() => workspace.dispose()); await workspace.whenIdle();
  const head = workspace.element.querySelector<SVGElement>('[data-note-id=start]')!;
  head.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true })); await workspace.whenIdle();
  const snap = workspace.element.querySelector<HTMLSelectElement>('[name=score-snap]')!; snap.value = '1/2'; snap.dispatchEvent(new h.dom.window.Event('change'));
  for (const svg of workspace.element.querySelectorAll('svg')) {
    Object.defineProperty(svg, 'getScreenCTM', { value: () => ({ inverse: () => ({}) }) });
    Object.defineProperty(svg, 'createSVGPoint', { value: () => ({ x: 0, y: 0, matrixTransform() { return { x: this.x, y: this.y }; } }) });
  }
  const gn = h.notes().find(note => !note.sourceNote.isRest())!, x = gn.PositionAndShape.AbsolutePosition.x * 10, y = gn.PositionAndShape.AbsolutePosition.y * 10;
  Object.defineProperty(head, 'getBoundingClientRect', { value: () => ({ x: x - 5, y: y - 3, width: 10, height: 6 }) });
  const target = h.globals.scoreEngines.at(-1)!.GraphicSheet.MeasureList[1]![0]!;
  const left = target.PositionAndShape.AbsolutePosition.x + target.beginInstructionsWidth, right = target.PositionAndShape.AbsolutePosition.x + target.PositionAndShape.BorderRight - target.endInstructionsWidth;
  const destination = (left + (right - left) / 4) * 10;
  const pointer = (type: string, clientX: number, flags: MouseEventInit = {}) => { const event = new h.dom.window.MouseEvent(type, { bubbles: true, button: 0, clientX, clientY: y, ...flags }); Object.defineProperty(event, 'pointerId', { value: 9 }); head.dispatchEvent(event); };
  let captured = false; head.setPointerCapture = () => { captured = true; }; head.hasPointerCapture = () => captured;
  head.releasePointerCapture = () => { captured = false; pointer('lostpointercapture', destination); };
  pointer('pointerdown', x, { altKey: mode === 'copy' }); pointer('pointermove', destination - 3); h.flushFrames(); pointer('pointermove', destination); h.flushFrames();
  assert.equal(calls.length, 0); assert.ok(workspace.element.querySelector('.score-transform-preview'));
  pointer('pointerup', destination); await workspace.whenIdle(); assert.equal(calls.length, 1); assert.equal(captured, false);
  const command = JSON.parse(JSON.stringify(calls[0]![0])); assert.equal(command.type, 'transform-events'); assert.equal(command.mode, mode); assert.equal(command.pitch, undefined); assert.deepEqual(command.target, { partId: 'P1', measureIndex: 1, offset: '1' });
  const selected = [...workspace.selection()]; assert.ok(selected.length); assert.equal(selected[0] === 'start', mode === 'move');
  assert.equal(editor.snapshot().revision, 1);
  workspace.element.querySelector<HTMLButtonElement>('[data-icon-label=Undo]')!.click(); await workspace.whenIdle(); assert.equal(editor.snapshot().xml, doc.xml); assert.deepEqual([...workspace.selection()], ['start']);
  workspace.element.querySelector<HTMLButtonElement>('[data-icon-label=Redo]')!.click(); await workspace.whenIdle(); assert.deepEqual([...workspace.selection()], selected);
});

for (const clef of ['G', 'F', 'C', 'octave', 'TAB', '8va'] as const) test(`production drag geometry uses the effective ${clef} clef or preserves pitch safely`, async t => {
  const sign = clef === 'F' ? 'F' : clef === 'C' ? 'C' : clef === 'TAB' ? 'TAB' : 'G';
  const line = sign === 'F' ? 4 : sign === 'C' ? 3 : sign === 'TAB' ? 5 : 2;
  const customAttributes = `<attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>${sign}</sign><line>${line}</line>${clef === 'octave' ? '<clef-octave-change>1</clef-octave-change>' : ''}</clef></attributes>`;
  const content = `${clef === '8va' ? '<direction><direction-type><octave-shift type="down" size="8"/></direction-type></direction>' : ''}${note('start', 'C', { octave: clef === 'octave' || clef === '8va' ? 5 : 4, ...(clef === 'TAB' ? { extra: '<notations><technical><string>2</string><fret>1</fret></technical></notations>' } : {}) })}<note><rest/><duration>12</duration><voice>1</voice></note>`;
  const doc = score(content, '', customAttributes), drops: import('../../../src/ui/client/score/workspace.js').ScoreTransformDrop[] = [];
  const h = harness(t, { transform: {
    begin() { return { revision: 0, xml: doc.xml, noteIds: ['start'], anchorNoteId: 'start', mode: 'move', snap: '1' }; },
    preview(_ticket, drop) { drops.push(drop); return previewForDrop(drop); },
    commit() {}, cancel() {},
  } });
  Object.defineProperty(h.canvas.element.querySelector('.score-canvas'), 'offsetWidth', { value: 960 }); await h.canvas.update(doc, []);
  const svg = h.canvas.element.querySelector('svg')!;
  Object.defineProperty(svg, 'getScreenCTM', { value: () => ({ inverse: () => ({}) }) });
  Object.defineProperty(svg, 'createSVGPoint', { value: () => ({ x: 0, y: 0, matrixTransform() { return { x: this.x, y: this.y }; } }) });
  const gn = h.notes().find(note => !note.sourceNote.isRest())!, x = gn.PositionAndShape.AbsolutePosition.x * 10, y = gn.PositionAndShape.AbsolutePosition.y * 10;
  Object.defineProperty(h.head('start'), 'getBoundingClientRect', { value: () => ({ x: x - 5, y: y - 3, width: 10, height: 6 }) });
  h.pointer('start', 'pointerdown', x, y); h.pointer('start', 'pointermove', x + 10, y - 5); h.flushFrames();
  assert.ok(drops.length);
  if (clef === 'TAB' || clef === '8va') { assert.equal(drops.at(-1)!.pitchIntent, 'preserve'); assert.equal(drops.at(-1)!.writtenPitch, undefined); }
  else { assert.equal(drops.at(-1)!.writtenPitch!.step, 'D'); assert.equal(drops.at(-1)!.writtenPitch!.octave, clef === 'octave' ? 5 : 4); }
  h.pointer('start', 'pointercancel', x + 10, y - 5);
});

test('focusing an unresolved note leaves focus on the canvas rather than an unrelated note', async t => {
  const h = harness(t); await h.canvas.update(chord(), []);
  h.canvas.element.scrollTop = 42; h.canvas.element.scrollLeft = 17;
  h.canvas.focusNote?.('missing-note');
  assert.equal(h.dom.window.document.activeElement, h.canvas.element);
  assert.equal(h.canvas.element.scrollTop, 42); assert.equal(h.canvas.element.scrollLeft, 17);
});

test('engraving normalizes XML token group identities without changing the score', async t => {
  const h = harness(t);
  const original = score(note('one'), note('two'));
  original.xml = original.xml.replace('<score-part id="P1">', '<part-group type="start" number=" ensemble&#9;A "><group-name>Ensemble</group-name><group-symbol>bracket</group-symbol></part-group><score-part id="P1">').replace('</part-list>', '<part-group type="stop" number="ensemble A"/></part-list>');
  const xml = original.xml; await h.canvas.update(original, []);
  assert.ok(h.globals.scoreEngines[0]!.Sheet.InstrumentalGroups.some(group => group.Name === 'Ensemble' && group.PrintName)); assert.equal(original.xml, xml);
});

test('reveal targets the actual measure group in its own OSMD instance once', async t => {
  const h = harness(t), document = score('<note><rest measure="yes"/><duration>16</duration><voice>1</voice><staff>1</staff></note>', '', '<attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>TAB</sign><line>5</line></clef><staff-details><staff-lines>6</staff-lines></staff-details></attributes>');
  const other = h.globals.ScoreCanvas.createScoreCanvas(); h.dom.window.document.body.append(other.element); h.beforeClose(() => other.dispose());
  await h.canvas.update(document, []); await other.update(document, []);
  const first = h.globals.scoreEngines[0]!.GraphicSheet.MeasureList[0]![0]!.getSVGGElement(), second = h.globals.scoreEngines[1]!.GraphicSheet.MeasureList[0]![0]!.getSVGGElement();
  let firstCalls = 0, secondCalls = 0; first.scrollIntoView = () => { firstCalls++; }; second.scrollIntoView = () => { secondCalls++; };
  h.canvas.revealPosition!({partId:'P1',staff:1,voice:'1',measureIndex:0,offset:'0'});
  assert.equal(firstCalls,1); assert.equal(secondCalls,0);
  await h.canvas.update(document, []); assert.equal(firstCalls,1);
});

test('OSMD inherits grand-staff TAB and bass declarations through repeated and prefix measure insertion',async t=>{
  const h=harness(t),original=createScoreDocument({title:'Inherited declarations',parts:[{id:'P1',name:'Piano',presetId: 'piano'},{id:'P2',name:'Guitar',presetId: 'guitar-tab'},{id:'P3',name:'Bass',presetId: 'bass-staff'}],measures:4,meter:{beats:4,beatType:4}});
  const read=()=>h.globals.scoreEngines.at(-1)!.Sheet.SourceMeasures.map(measure=>({
    active:measure.ActiveTimeSignature.toString(),
    instructions:Array.from(measure.FirstInstructionsStaffEntries,entry=>entry?.Instructions.map(instruction=>{
      const value=instruction as unknown as {ClefType?:number;Line?:number;Rhythm?:{Numerator:number;Denominator:number};Key?:number};
      return value.ClefType!==undefined?{kind:'clef',clef:value.ClefType,line:value.Line}:value.Rhythm?{kind:'meter',numerator:value.Rhythm.Numerator,denominator:value.Rhythm.Denominator}:{kind:'key',fifths:value.Key};
    })??[]),
  }));
  await h.canvas.update(original,[]);const baseline=read();
  for(const position of [1,0]) {
    const command={type:'insert-measures' as const,partId:'P1',staff:1,beforeMeasureIndex:position};
    const result=(await (await createScoreEditor(original)).apply([command,command],0)).document;
    await h.canvas.update(result,[]);const rendered=read();
    assert.equal(rendered.length,6);assert.deepEqual(rendered[0]!.instructions,baseline[0]!.instructions);
    assert.ok(rendered.every(measure=>measure.active==='4/4'));
    assert.ok(rendered.slice(1).every(measure=>measure.instructions.every(staff=>staff.length===0)));
  }
});


test('asynchronous measures retain canonical ownership for every rendered fragment', async t => {
  const h = harness(t), original = importScoreDocument(readFileSync('tests/score/support/async-measures/async12.musicxml', 'utf8'));
  await h.canvas.update(original, []);
  const heads = [...h.canvas.element.querySelectorAll<SVGElement>('[data-note-id]')];
  assert.equal(heads.length, 12);
  const fragments = heads.filter(head => head.dataset.noteId === 'P1n0');
  assert.equal(fragments.length, 2);
  fragments[1]!.focus();
  assert.equal(heads.filter(head => head.getAttribute('tabindex') === '0').length, 1);
  assert.equal(h.dom.window.document.activeElement, fragments[1]);
  fragments[1]!.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true }));
  assert.equal((h.selections.at(-1) as { noteId: string }).noteId, 'P1n0');
  await h.canvas.update(original, ['P1n0']);
  assert.ok(fragments.every(head => head.getAttribute('aria-pressed') === 'true'));
  Object.defineProperty(h.dom.window.document, 'hasFocus', { value: () => true });
  h.resize(700); h.flushFrames(); await h.canvas.update(original, ['P1n0']);
  const rebuilt = [...h.canvas.element.querySelectorAll<SVGElement>('[data-note-id="P1n0"]')];
  assert.equal(h.dom.window.document.activeElement, rebuilt[1]);
  assert.equal(h.canvas.unresolvedNotes().length, 0);
  assert.deepEqual([...h.canvas.element.querySelectorAll('text')].map(value => value.textContent).sort(), ['P1-1', 'P1-2', 'P2-1', 'P2-2', 'P2-3', 'start', 'start'].sort());
  const rows = h.globals.scoreEngines.at(-1)!.GraphicSheet.MeasureList;
  const types = (part: string) => Array.from(rows, row => {
    const stave = (row.find(value => value.ParentStaff.ParentInstrument.IdString === part)! as import('opensheetmusicdisplay').VexFlowMeasure).getVFStave();
    const bars = stave.getModifiers().filter(value => value.getCategory() === 'barlines') as unknown as { getType(): number }[];
    return bars[1]!.getType();
  });
  assert.deepEqual(types('P1'), [7, 1, 7, 1, 7, 1]);
  assert.deepEqual(types('P2'), [1, 7, 1, 7, 1, 1]);
  assert.equal(original.revision, 0);
});

test('dragging a temporary second fragment moves its canonical event by the shared delta', async t => {
  const h = harness(t), doc = importScoreDocument(readFileSync('tests/score/support/async-measures/drag-target.musicxml', 'utf8'));
  const editor = await createScoreEditor(doc), calls: Parameters<typeof editor.apply>[0][] = [];
  const snapshot = () => ({ document: editor.documentView(), canUndo: editor.canUndo, canRedo: editor.canRedo });
  const workspace = h.globals.ScoreCanvas.createScoreWorkspace({ initial: snapshot(), canvas(onSelect, options) {
    const canvas = h.globals.ScoreCanvas.createScoreCanvas(onSelect, options);
    Object.defineProperty(canvas.element, 'clientWidth', { value: 960 }); Object.defineProperty(canvas.element.querySelector('.score-canvas'), 'offsetWidth', { value: 960 }); return canvas;
  }, actions: {
    async edit(edits, revision) { calls.push(edits); const edit = await editor.apply(JSON.parse(JSON.stringify(edits)), revision); return { ...snapshot(), edit }; },
    async history(direction, revision) { await editor[direction](revision); return snapshot(); },
  } });
  h.dom.window.document.body.append(workspace.element); h.beforeClose(() => workspace.dispose()); await workspace.whenIdle();
  const heads = [...workspace.element.querySelectorAll<SVGElement>('[data-note-id="P1n0"]')]; assert.equal(heads.length, 2);
  const head = heads[1]!; head.focus(); head.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true })); await workspace.whenIdle();
  for (const svg of workspace.element.querySelectorAll('svg')) {
    Object.defineProperty(svg, 'getScreenCTM', { value: () => ({ inverse: () => ({}) }) });
    Object.defineProperty(svg, 'createSVGPoint', { value: () => ({ x: 0, y: 0, matrixTransform() { return { x: this.x, y: this.y }; } }) });
  }
  const gn = h.notes().find(note => note.sourceNote.SourceMeasure.measureListIndex === 1 && note.sourceNote.ParentStaff.ParentInstrument.IdString === 'P1')!;
  const x = gn.PositionAndShape.AbsolutePosition.x * 10, y = gn.PositionAndShape.AbsolutePosition.y * 10;
  Object.defineProperty(head, 'getBoundingClientRect', { value: () => ({ x: x - 5, y: y - 3, width: 10, height: 6 }) });
  const target = h.globals.scoreEngines.at(-1)!.GraphicSheet.MeasureList[2]!.find(m => m.ParentStaff.ParentInstrument.IdString === 'P1')!;
  const destination = (target.PositionAndShape.AbsolutePosition.x + target.beginInstructionsWidth) * 10;
  const pointer = (type: string, clientX: number) => { const event = new h.dom.window.MouseEvent(type, { bubbles: true, button: 0, clientX, clientY: y }); Object.defineProperty(event, 'pointerId', { value: 9 }); head.dispatchEvent(event); };
  pointer('pointerdown', x); pointer('pointermove', destination); h.flushFrames();
  assert.equal(editor.snapshot().revision, 0); assert.ok(workspace.element.querySelector('.score-transform-preview'));
  pointer('pointerup', destination); await workspace.whenIdle();
  assert.equal(calls.length, 1); assert.equal(editor.snapshot().revision, 1);
  const command = calls[0]![0] as Extract<ScoreEdit, { type: 'transform-events' }>;
  assert.deepEqual(JSON.parse(JSON.stringify(command.target)), { partId: 'P1', measureIndex: 0, offset: '1' });
  const focusedId = (h.dom.window.document.activeElement as SVGElement).dataset.noteId;
  const focused = inspectScoreDocument(editor.snapshot()).notes.find(note => note.id === focusedId);
  assert.ok(focused); assert.equal(focused.measureIndex, 1);
  workspace.element.querySelector<HTMLButtonElement>('[data-icon-label=Undo]')!.click(); await workspace.whenIdle(); assert.equal(editor.snapshot().xml, doc.xml);
  workspace.element.querySelector<HTMLButtonElement>('[data-icon-label=Redo]')!.click(); await workspace.whenIdle(); assert.equal(editor.snapshot().revision, 3);
});

test('a zero-length controlling measure retains its grace owner and repeat in engraving', async t => {
  const h = harness(t), doc = importScoreDocument(readFileSync('tests/score/support/async-measures/zero-repeat.musicxml', 'utf8'));
  await h.canvas.update(doc, []);
  assert.ok(h.head('a')); assert.ok(h.head('g'));
  const rows = h.globals.scoreEngines.at(-1)!.GraphicSheet.MeasureList;
  assert.equal(rows.length, 2);
  const stave = (rows[1]![0] as import('opensheetmusicdisplay').VexFlowMeasure).getVFStave();
  const bars = stave.getModifiers().filter(value => value.getCategory() === 'barlines') as unknown as { getType(): number }[];
  assert.equal(bars[1]!.getType(), 5);
});

test('dragging a sliced continuation applies its fragment offset only once', async t => {
  const h = harness(t), doc = importScoreDocument(readFileSync('tests/score/support/async-measures/tied-drag-target.musicxml', 'utf8'));
  const editor = await createScoreEditor(doc), calls: Parameters<typeof editor.apply>[0][] = [];
  const snapshot = () => ({ document: editor.documentView(), canUndo: editor.canUndo, canRedo: editor.canRedo });
  const workspace = h.globals.ScoreCanvas.createScoreWorkspace({ initial: snapshot(), canvas(onSelect, options) {
    const canvas = h.globals.ScoreCanvas.createScoreCanvas(onSelect, options);
    Object.defineProperty(canvas.element, 'clientWidth', { value: 960 }); Object.defineProperty(canvas.element.querySelector('.score-canvas'), 'offsetWidth', { value: 960 }); return canvas;
  }, actions: {
    async edit(edits, revision) { calls.push(edits); const edit = await editor.apply(JSON.parse(JSON.stringify(edits)), revision); return { ...snapshot(), edit }; },
    async history(direction, revision) { await editor[direction](revision); return snapshot(); },
  } });
  h.dom.window.document.body.append(workspace.element); h.beforeClose(() => workspace.dispose()); await workspace.whenIdle();
  const heads = [...workspace.element.querySelectorAll<SVGElement>('[data-note-id="P1n1"]')]; assert.equal(heads.length, 2);
  const head = heads[1]!; head.focus(); head.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true })); await workspace.whenIdle();
  for (const svg of workspace.element.querySelectorAll('svg')) {
    Object.defineProperty(svg, 'getScreenCTM', { value: () => ({ inverse: () => ({}) }) });
    Object.defineProperty(svg, 'createSVGPoint', { value: () => ({ x: 0, y: 0, matrixTransform() { return { x: this.x, y: this.y }; } }) });
  }
  const gn = h.notes().find(note => note.sourceNote.SourceMeasure.measureListIndex === 3 && note.sourceNote.ParentStaff.ParentInstrument.IdString === 'P1')!;
  const x = gn.PositionAndShape.AbsolutePosition.x * 10, y = gn.PositionAndShape.AbsolutePosition.y * 10;
  Object.defineProperty(head, 'getBoundingClientRect', { value: () => ({ x: x - 5, y: y - 3, width: 10, height: 6 }) });
  const target = h.globals.scoreEngines.at(-1)!.GraphicSheet.MeasureList[4]!.find(m => m.ParentStaff.ParentInstrument.IdString === 'P1')!;
  const destination = (target.PositionAndShape.AbsolutePosition.x + target.beginInstructionsWidth) * 10;
  const pointer = (type: string, clientX: number) => { const event = new h.dom.window.MouseEvent(type, { bubbles: true, button: 0, clientX, clientY: y }); Object.defineProperty(event, 'pointerId', { value: 9 }); head.dispatchEvent(event); };
  pointer('pointerdown', x); pointer('pointermove', destination); h.flushFrames();
  assert.equal(editor.snapshot().revision, 0); assert.ok(workspace.element.querySelector('.score-transform-preview'));
  pointer('pointerup', destination); await workspace.whenIdle();
  assert.equal(calls.length, 1); assert.equal(editor.snapshot().revision, 1);
  const command = calls[0]![0] as Extract<ScoreEdit, { type: 'transform-events' }>;
  assert.deepEqual(JSON.parse(JSON.stringify(command.target)), { partId: 'P1', measureIndex: 1, offset: '2' });
  const focusedId = (h.dom.window.document.activeElement as SVGElement).dataset.noteId;
  const focused = inspectScoreDocument(editor.snapshot()).notes.find(note => note.id === focusedId);
  assert.ok(focused); assert.equal(focused.measureIndex, 2);
  workspace.element.querySelector<HTMLButtonElement>('[data-icon-label=Undo]')!.click(); await workspace.whenIdle(); assert.equal(editor.snapshot().xml, doc.xml);
  workspace.element.querySelector<HTMLButtonElement>('[data-icon-label=Redo]')!.click(); await workspace.whenIdle(); assert.equal(editor.snapshot().revision, 3);
});

test('asynchronous engraving retains annotation owners and span endpoints', async t => {
  const h = harness(t), doc = importScoreDocument(readFileSync('tests/score/support/async-measures/annotations.musicxml', 'utf8'));
  await h.canvas.update(doc, []);
  const index = inspectScoreDocument(doc), bound = h.canvas.annotationBindings();
  for (const kind of ['words', 'harmony', 'lyric', 'slur', 'wedge'] as const) {
    const annotation = index.annotations.find(value => value.kind === kind); assert.ok(annotation, kind);
    assert.ok(bound.glyphs.some(glyph => glyph.ids.includes(annotation.id)), `${kind} has an owning glyph`);
  }
  const lyric = index.annotations.find(value => value.kind === 'lyric')!;
  assert.equal(bound.glyphs.filter(glyph => glyph.ids.includes(lyric.id)).length, 1);
  const glyph = bound.glyphs.find(value => value.ids.includes(lyric.id))!; let reveals = 0;
  glyph.element.scrollIntoView = () => { reveals++; };
  glyph.element.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true }));
  assert.ok('annotationIds' in h.selections.at(-1)! && (h.selections.at(-1) as { annotationIds: string[] }).annotationIds.includes(lyric.id));
  await h.canvas.update(doc, [], { revealAnnotation: lyric.id }); assert.equal(reveals, 1);
});

test('successive zero-length controlling measures preserve distinct owners', async t => {
  const h = harness(t), xml = readFileSync('tests/score/support/async-measures/zero-repeat.musicxml', 'utf8');
  const zero = xml.match(/<measure number="2">.*?<\/measure>/)![0];
  const doc = importScoreDocument(xml.replace('</part>', `${zero.replace('number="2"', 'number="3"').replace('id="g"', 'id="g2"')}</part>`));
  await h.canvas.update(doc, []);
  assert.ok(h.head('g')); assert.ok(h.head('g2'));
  assert.equal(h.globals.scoreEngines.at(-1)!.GraphicSheet.MeasureList.length, 3);
});

test('a drag into a shared gap previews and commits the actual destination', async t => {
  const h = harness(t), doc = importScoreDocument(readFileSync('tests/score/support/async-measures/aligned.musicxml', 'utf8'));
  const editor = await createScoreEditor(doc), calls: Parameters<typeof editor.apply>[0][] = [];
  const snapshot = () => ({ document: editor.documentView(), canUndo: editor.canUndo, canRedo: editor.canRedo });
  const workspace = h.globals.ScoreCanvas.createScoreWorkspace({ initial: snapshot(), canvas(onSelect, options) {
    const canvas = h.globals.ScoreCanvas.createScoreCanvas(onSelect, options);
    Object.defineProperty(canvas.element, 'clientWidth', { value: 960 }); Object.defineProperty(canvas.element.querySelector('.score-canvas'), 'offsetWidth', { value: 960 }); return canvas;
  }, actions: {
    async edit(edits, revision) { calls.push(edits); const edit = await editor.apply(JSON.parse(JSON.stringify(edits)), revision); return { ...snapshot(), edit }; },
    async history(direction, revision) { await editor[direction](revision); return snapshot(); },
  } });
  h.dom.window.document.body.append(workspace.element); h.beforeClose(() => workspace.dispose()); await workspace.whenIdle();
  const head = workspace.element.querySelector<SVGElement>('[data-note-id="P2n1"]')!; head.focus(); head.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true })); await workspace.whenIdle();
  for (const svg of workspace.element.querySelectorAll('svg')) {
    Object.defineProperty(svg, 'getScreenCTM', { value: () => ({ inverse: () => ({}) }) });
    Object.defineProperty(svg, 'createSVGPoint', { value: () => ({ x: 0, y: 0, matrixTransform() { return { x: this.x, y: this.y }; } }) });
  }
  const gn = h.notes().find(note => note.sourceNote.SourceMeasure.measureListIndex === 2 && note.sourceNote.ParentStaff.ParentInstrument.IdString === 'P2')!;
  const x = gn.PositionAndShape.AbsolutePosition.x * 10, y = gn.PositionAndShape.AbsolutePosition.y * 10;
  Object.defineProperty(head, 'getBoundingClientRect', { value: () => ({ x: x - 5, y: y - 3, width: 10, height: 6 }) });
  const target = h.globals.scoreEngines.at(-1)!.GraphicSheet.MeasureList[1]!.find(m => m.ParentStaff.ParentInstrument.IdString === 'P2')!;
  const left = target.PositionAndShape.AbsolutePosition.x + target.beginInstructionsWidth, right = target.PositionAndShape.AbsolutePosition.x + target.PositionAndShape.BorderRight - target.endInstructionsWidth;
  const destination = (left + (right - left) / 2) * 10;
  const pointer = (type: string, clientX: number) => { const event = new h.dom.window.MouseEvent(type, { bubbles: true, button: 0, clientX, clientY: y }); Object.defineProperty(event, 'pointerId', { value: 9 }); head.dispatchEvent(event); };
  pointer('pointerdown', x); pointer('pointermove', destination); h.flushFrames();
  assert.equal(editor.snapshot().revision, 0); assert.ok(workspace.element.querySelector('.score-transform-preview'));
  pointer('pointerup', destination); await workspace.whenIdle(); assert.equal(editor.snapshot().revision, 1);
  const command = calls[0]![0] as Extract<ScoreEdit, { type: 'transform-events' }>;
  assert.deepEqual(JSON.parse(JSON.stringify(command.target)), { partId: 'P2', sharedAt: '3' });
});

test('padding a shared gap does not create a selectable continuation beyond the source note', async t => {
  const h = harness(t);
  let xml = readFileSync('tests/score/support/async-measures/aligned.musicxml', 'utf8');
  xml = xml.replace(/(<note id="P2n0"[^]*?<duration>2<\/duration>)/, '$1<tie type="start" time-only="2"/>')
    .replace(/(<note id="P2n1"[^]*?<duration>4<\/duration>)/, '$1<tie type="stop" time-only="2"/>');
  await h.canvas.update(importScoreDocument(xml), []);
  assert.equal(h.canvas.element.querySelectorAll('[data-note-id="P2n0"]').length, 1);
  assert.equal(h.canvas.element.querySelectorAll('[data-note-id="P2n1"]').length, 1);
});

test('zero-length non-controlling measures keep their separate repeat boundaries', async t => {
  const h = harness(t), xml = readFileSync('tests/score/support/async-measures/zero-repeat.musicxml', 'utf8');
  const zero = xml.match(/<measure number="2">.*?<\/measure>/)![0];
  const doc = importScoreDocument(xml.replace('</part>', `${zero.replace('number="2"', 'number="3" non-controlling="yes"').replace('id="g"', 'id="g2"')}</part>`));
  await h.canvas.update(doc, []);
  assert.ok(h.head('g')); assert.ok(h.head('g2'));
  const rows = h.globals.scoreEngines.at(-1)!.GraphicSheet.MeasureList; assert.equal(rows.length, 3);
  const visits: number[] = [];
  rows.forEach((row, i) => { const group = row[0]!.getSVGGElement(); if (group) group.scrollIntoView = () => { visits.push(i); }; });
  h.canvas.revealPosition!({ partId: 'P', measureIndex: 2, staff: 1, voice: '1', offset: '0' });
  assert.deepEqual(visits, [2]);
  for (const row of rows.slice(1)) {
    const stave = (row[0] as import('opensheetmusicdisplay').VexFlowMeasure).getVFStave();
    const bars = stave.getModifiers().filter(value => value.getCategory() === 'barlines') as unknown as { getType(): number }[];
    assert.equal(bars[1]!.getType(), 5);
  }
});

test('a shorter part receives an empty engraving column for an ordered zero-length measure', async t => {
  const h = harness(t), original = readFileSync('tests/score/support/async-measures/zero-repeat.musicxml', 'utf8');
  const zero = original.match(/<measure number="2">.*?<\/measure>/)![0];
  const secondPart = original.match(/<part id="P">.*?<\/part>/)![0].replace('id="P"', 'id="Q"').replace('id="a"', 'id="a2"').replace('id="g"', 'id="g3"');
  const xml = original.replace('</part-list>', '<score-part id="Q"><part-name>Q</part-name></score-part></part-list>')
    .replace('</part></score-partwise>', `${zero.replace('number="2"', 'number="3" non-controlling="yes"').replace('id="g"', 'id="g2"')}</part>${secondPart}</score-partwise>`);
  const doc = importScoreDocument(xml); await h.canvas.update(doc, []);
  assert.ok(h.head('g')); assert.ok(h.head('g2')); assert.ok(h.head('g3'));
  assert.equal(h.canvas.unresolvedNotes().length, 0);
  const rows = h.globals.scoreEngines.at(-1)!.GraphicSheet.MeasureList; assert.equal(rows.length, 3);
  assert.equal(rows[2]!.filter(value => value.ParentStaff.ParentInstrument.IdString === 'Q').length, 1);
});

test('a zero-length origin in one part preserves the other part meter and onset', async t => {
  const h = harness(t);
  const xml = `<score-partwise version="4.0"><part-list><score-part id="P"><part-name>P</part-name></score-part><score-part id="Q"><part-name>Q</part-name></score-part></part-list>
    <part id="P"><measure number="1"><attributes><divisions>1</divisions><time><senza-misura/></time><clef><sign>G</sign><line>2</line></clef></attributes><note id="g"><grace/><pitch><step>D</step><octave>4</octave></pitch><voice>1</voice><type>eighth</type></note></measure><measure number="2" non-controlling="yes"><note id="p"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type></note></measure></part>
    <part id="Q"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes><note id="q"><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type></note></measure></part></score-partwise>`;
  const doc = importScoreDocument(xml); await h.canvas.update(doc, []);
  assert.ok(h.head('g')); assert.ok(h.head('p')); assert.ok(h.head('q')); assert.equal(h.canvas.unresolvedNotes().length, 0);
  const rows = h.globals.scoreEngines.at(-1)!.GraphicSheet.MeasureList; assert.equal(rows.length, 2);
  assert.equal(rows[1]!.find(value => value.ParentStaff.ParentInstrument.IdString === 'Q')!.parentSourceMeasure.measureListIndex, 1);
});

test('cross-part drag keeps one shared-time displacement and maps the destination lane', async t => {
  const h = harness(t); let xml = readFileSync('tests/score/support/async-measures/async12.musicxml', 'utf8');
  for (const id of ['P2n1', 'P2n2']) xml = xml.replace(new RegExp(`<note id="${id}">.*?</note>`), `<note id="${id}"><rest/><duration>3</duration><voice>1</voice><type>half</type><dot/></note>`);
  const doc = importScoreDocument(xml), editor = await createScoreEditor(doc), calls: Parameters<typeof editor.apply>[0][] = [];
  const snapshot = () => ({ document: editor.documentView(), canUndo: editor.canUndo, canRedo: editor.canRedo });
  const workspace = h.globals.ScoreCanvas.createScoreWorkspace({ initial: snapshot(), canvas(onSelect, options) {
    const canvas = h.globals.ScoreCanvas.createScoreCanvas(onSelect, options);
    Object.defineProperty(canvas.element, 'clientWidth', { value: 960 }); Object.defineProperty(canvas.element.querySelector('.score-canvas'), 'offsetWidth', { value: 960 }); return canvas;
  }, actions: {
    async edit(edits, revision) { calls.push(edits); const edit = await editor.apply(JSON.parse(JSON.stringify(edits)), revision); return { ...snapshot(), edit }; },
    async history(direction, revision) { await editor[direction](revision); return snapshot(); },
  } });
  h.dom.window.document.body.append(workspace.element); h.beforeClose(() => workspace.dispose()); await workspace.whenIdle();
  const head = workspace.element.querySelector<SVGElement>('[data-note-id="P1n0"]')!; head.focus(); head.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true })); await workspace.whenIdle();
  for (const svg of workspace.element.querySelectorAll('svg')) {
    Object.defineProperty(svg, 'getScreenCTM', { value: () => ({ inverse: () => ({}) }) });
    Object.defineProperty(svg, 'createSVGPoint', { value: () => ({ x: 0, y: 0, matrixTransform() { return { x: this.x, y: this.y }; } }) });
  }
  const gn = h.notes().find(note => note.sourceNote.SourceMeasure.measureListIndex === 0 && note.sourceNote.ParentStaff.ParentInstrument.IdString === 'P1')!;
  const x = gn.PositionAndShape.AbsolutePosition.x * 10, y = gn.PositionAndShape.AbsolutePosition.y * 10;
  Object.defineProperty(head, 'getBoundingClientRect', { value: () => ({ x: x - 5, y: y - 3, width: 10, height: 6 }) });
  const target = h.globals.scoreEngines.at(-1)!.GraphicSheet.MeasureList[1]!.find(m => m.ParentStaff.ParentInstrument.IdString === 'P2')!;
  const dx = (target.PositionAndShape.AbsolutePosition.x + target.beginInstructionsWidth) * 10, dy = (target.ParentStaffLine.PositionAndShape.AbsolutePosition.y + 2) * 10;
  const pointer = (type: string, clientX: number, clientY: number) => { const event = new h.dom.window.MouseEvent(type, { bubbles: true, button: 0, clientX, clientY }); Object.defineProperty(event, 'pointerId', { value: 9 }); head.dispatchEvent(event); };
  pointer('pointerdown', x, y); pointer('pointermove', dx, dy); h.flushFrames(); assert.ok(workspace.element.querySelector('.score-transform-preview'));
  pointer('pointerup', dx, dy); await workspace.whenIdle(); assert.equal(editor.snapshot().revision, 1);
  const command = calls[0]![0] as Extract<ScoreEdit, { type: 'transform-events' }>;
  assert.deepEqual(JSON.parse(JSON.stringify(command.target)), { partId: 'P2', measureIndex: 1, offset: '0' });
  assert.deepEqual(JSON.parse(JSON.stringify(command.lanes)), [{ from: { partId: 'P1', voice: '1', staff: 1 }, to: { partId: 'P2', voice: '1', staff: 1 } }]);
});

test('a part-specific left repeat remains on its own original boundary', async t => {
  const h = harness(t), xml = readFileSync('tests/score/support/async-measures/async12.musicxml', 'utf8')
    .replace('<measure number="P1-1" non-controlling="yes">', '<measure number="P1-1" non-controlling="yes"><barline location="left"><repeat direction="forward"/></barline>');
  await h.canvas.update(importScoreDocument(xml), []);
  const row = h.globals.scoreEngines.at(-1)!.GraphicSheet.MeasureList[2]!;
  const beginning = (part: string) => {
    const stave = (row.find(value => value.ParentStaff.ParentInstrument.IdString === part)! as import('opensheetmusicdisplay').VexFlowMeasure).getVFStave();
    const bars = stave.getModifiers().filter(value => value.getCategory() === 'barlines') as unknown as { getType(): number }[];
    return bars[0]!.getType();
  };
  assert.equal(beginning('P1'), 4); assert.notEqual(beginning('P2'), 4);
});

test('rejoined control groups keep all canonical notes and their original XML', async t => {
  const h = harness(t), doc = importScoreDocument(readFileSync('tests/score/support/async-measures/rejoin.musicxml', 'utf8')), xml = doc.xml;
  await h.canvas.update(doc, []); assert.equal(h.canvas.unresolvedNotes().length, 0);
  const visible = new Set([...h.canvas.element.querySelectorAll<SVGElement>('[data-note-id]')].map(head => head.dataset.noteId));
  for (const note of inspectScoreDocument(doc).notes) assert.ok(visible.has(note.id), note.id);
  assert.equal(doc.xml, xml); assert.equal(doc.revision, 0);
});

test('asynchronous score canvases keep fragment focus and selection independent', async t => {
  const h = harness(t), doc = importScoreDocument(readFileSync('tests/score/support/async-measures/async12.musicxml', 'utf8'));
  const otherSelections: ScoreCanvasSelection[] = [], other = h.globals.ScoreCanvas.createScoreCanvas(value => otherSelections.push(value));
  h.dom.window.document.body.append(other.element); h.beforeClose(() => other.dispose());
  Object.defineProperty(other.element, 'clientWidth', { value: 960 }); Object.defineProperty(other.element.querySelector('.score-canvas'), 'offsetWidth', { value: 960 });
  await h.canvas.update(doc, []); await other.update(doc, []);
  const first = [...h.canvas.element.querySelectorAll<SVGElement>('[data-note-id="P1n0"]')];
  const second = [...other.element.querySelectorAll<SVGElement>('[data-note-id="P1n0"]')];
  assert.equal(first.length, 2); assert.equal(second.length, 2);
  first[1]!.focus(); first[1]!.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true })); await h.canvas.update(doc, ['P1n0']);
  assert.equal(otherSelections.length, 0); assert.ok(first.every(value => value.getAttribute('aria-pressed') === 'true'));
  assert.ok(second.every(value => value.getAttribute('aria-pressed') === 'false'));
  assert.equal(h.dom.window.document.activeElement, first[1]);
});

test('an empty TAB part reveals the render column for its original measure and beat', async t => {
  const h = harness(t); let xml = readFileSync('tests/score/support/async-measures/async12.musicxml', 'utf8');
  const split = xml.indexOf('<part id="P2">');
  let tab = xml.slice(split).replace('<clef><sign>G</sign><line>2</line></clef>', '<clef><sign>TAB</sign><line>5</line></clef><staff-details><staff-lines>6</staff-lines></staff-details>');
  for (const id of ['P2n0', 'P2n1', 'P2n2', 'P2n3']) tab = tab.replace(new RegExp(`<note id="${id}">.*?</note>`), `<note id="${id}"><rest/><duration>3</duration><voice>1</voice><type>half</type><dot/></note>`);
  const doc = importScoreDocument(xml.slice(0, split) + tab); await h.canvas.update(doc, []);
  const rows = h.globals.scoreEngines.at(-1)!.GraphicSheet.MeasureList, visits: number[] = [];
  rows.forEach((row, i) => { const measure = row.find(value => value.ParentStaff.ParentInstrument.IdString === 'P2'); const group = measure?.getSVGGElement(); if (group) group.scrollIntoView = () => { visits.push(i); }; });
  h.canvas.revealPosition!({ partId: 'P2', measureIndex: 1, staff: 1, voice: '1', offset: '2' });
  assert.deepEqual(visits, [2]);
});

test('a fragment drag into occupied music leaves the canonical score unchanged', async t => {
  const h = harness(t), doc = importScoreDocument(readFileSync('tests/score/support/async-measures/async12.musicxml', 'utf8'));
  const editor = await createScoreEditor(doc), calls: Parameters<typeof editor.apply>[0][] = [];
  const snapshot = () => ({ document: editor.documentView(), canUndo: editor.canUndo, canRedo: editor.canRedo });
  const workspace = h.globals.ScoreCanvas.createScoreWorkspace({ initial: snapshot(), canvas(onSelect, options) {
    const canvas = h.globals.ScoreCanvas.createScoreCanvas(onSelect, options);
    Object.defineProperty(canvas.element, 'clientWidth', { value: 960 }); Object.defineProperty(canvas.element.querySelector('.score-canvas'), 'offsetWidth', { value: 960 }); return canvas;
  }, actions: {
    async edit(edits, revision) { calls.push(edits); const edit = await editor.apply(JSON.parse(JSON.stringify(edits)), revision); return { ...snapshot(), edit }; },
    async history(direction, revision) { await editor[direction](revision); return snapshot(); },
  } });
  h.dom.window.document.body.append(workspace.element); h.beforeClose(() => workspace.dispose()); await workspace.whenIdle();
  const heads = [...workspace.element.querySelectorAll<SVGElement>('[data-note-id="P1n0"]')]; assert.equal(heads.length, 2);
  const head = heads[1]!; head.focus(); head.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true })); await workspace.whenIdle();
  for (const svg of workspace.element.querySelectorAll('svg')) {
    Object.defineProperty(svg, 'getScreenCTM', { value: () => ({ inverse: () => ({}) }) });
    Object.defineProperty(svg, 'createSVGPoint', { value: () => ({ x: 0, y: 0, matrixTransform() { return { x: this.x, y: this.y }; } }) });
  }
  const gn = h.notes().find(note => note.sourceNote.SourceMeasure.measureListIndex === 1 && note.sourceNote.ParentStaff.ParentInstrument.IdString === 'P1')!;
  const x = gn.PositionAndShape.AbsolutePosition.x * 10, y = gn.PositionAndShape.AbsolutePosition.y * 10;
  Object.defineProperty(head, 'getBoundingClientRect', { value: () => ({ x: x - 5, y: y - 3, width: 10, height: 6 }) });
  const target = h.globals.scoreEngines.at(-1)!.GraphicSheet.MeasureList[2]!.find(m => m.ParentStaff.ParentInstrument.IdString === 'P1')!;
  const destination = (target.PositionAndShape.AbsolutePosition.x + target.beginInstructionsWidth) * 10;
  const pointer = (type: string, clientX: number) => { const event = new h.dom.window.MouseEvent(type, { bubbles: true, button: 0, clientX, clientY: y }); Object.defineProperty(event, 'pointerId', { value: 9 }); head.dispatchEvent(event); };
  pointer('pointerdown', x); pointer('pointermove', destination); h.flushFrames();
  assert.equal(editor.snapshot().revision, 0); assert.ok(workspace.element.querySelector('.score-transform-preview'));
  pointer('pointerup', destination); await workspace.whenIdle();
  assert.equal(editor.snapshot().revision, 0); assert.equal(editor.snapshot().xml, doc.xml);
  assert.equal(calls.length, 1); assert.equal(workspace.element.querySelector<HTMLElement>('.score-error')!.hidden, false);

});

test('dragging a temporary fragment to its original position writes nothing', async t => {
  const h = harness(t), doc = importScoreDocument(readFileSync('tests/score/support/async-measures/drag-target.musicxml', 'utf8'));
  const editor = await createScoreEditor(doc), calls: Parameters<typeof editor.apply>[0][] = [];
  const snapshot = () => ({ document: editor.documentView(), canUndo: editor.canUndo, canRedo: editor.canRedo });
  const workspace = h.globals.ScoreCanvas.createScoreWorkspace({ initial: snapshot(), canvas(onSelect, options) {
    const canvas = h.globals.ScoreCanvas.createScoreCanvas(onSelect, options);
    Object.defineProperty(canvas.element, 'clientWidth', { value: 960 }); Object.defineProperty(canvas.element.querySelector('.score-canvas'), 'offsetWidth', { value: 960 }); return canvas;
  }, actions: {
    async edit(edits, revision) { calls.push(edits); const edit = await editor.apply(JSON.parse(JSON.stringify(edits)), revision); return { ...snapshot(), edit }; },
    async history(direction, revision) { await editor[direction](revision); return snapshot(); },
  } });
  h.dom.window.document.body.append(workspace.element); h.beforeClose(() => workspace.dispose()); await workspace.whenIdle();
  const heads = [...workspace.element.querySelectorAll<SVGElement>('[data-note-id="P1n0"]')]; assert.equal(heads.length, 2);
  const head = heads[1]!; head.focus(); head.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true })); await workspace.whenIdle();
  for (const svg of workspace.element.querySelectorAll('svg')) {
    Object.defineProperty(svg, 'getScreenCTM', { value: () => ({ inverse: () => ({}) }) });
    Object.defineProperty(svg, 'createSVGPoint', { value: () => ({ x: 0, y: 0, matrixTransform() { return { x: this.x, y: this.y }; } }) });
  }
  const gn = h.notes().find(note => note.sourceNote.SourceMeasure.measureListIndex === 1 && note.sourceNote.ParentStaff.ParentInstrument.IdString === 'P1')!;
  const x = gn.PositionAndShape.AbsolutePosition.x * 10, y = gn.PositionAndShape.AbsolutePosition.y * 10;
  Object.defineProperty(head, 'getBoundingClientRect', { value: () => ({ x: x - 5, y: y - 3, width: 10, height: 6 }) });
  const target = h.globals.scoreEngines.at(-1)!.GraphicSheet.MeasureList[1]!.find(m => m.ParentStaff.ParentInstrument.IdString === 'P1')!;
  const destination = (target.PositionAndShape.AbsolutePosition.x + target.beginInstructionsWidth) * 10;
  const pointer = (type: string, clientX: number) => { const event = new h.dom.window.MouseEvent(type, { bubbles: true, button: 0, clientX, clientY: y }); Object.defineProperty(event, 'pointerId', { value: 9 }); head.dispatchEvent(event); };
  pointer('pointerdown', x); pointer('pointermove', destination); h.flushFrames();
  assert.equal(editor.snapshot().revision, 0); assert.ok(workspace.element.querySelector('.score-transform-preview'));
  pointer('pointerup', destination); await workspace.whenIdle();
  assert.equal(calls.length, 0); assert.equal(editor.snapshot().revision, 0); assert.equal(editor.snapshot().xml, doc.xml);

});

test('hidden source notes remain hidden across temporary fragments in editable and read-only canvases', async t => {
  const h = harness(t), xml = readFileSync('tests/score/support/async-measures/async12.musicxml', 'utf8')
    .replace('<note id="P1n0">', '<note id="P1n0" print-object="no" print-spacing="no" print-dot="no" print-lyric="no" print-leger="no" color="#FF0000">');
  const doc = importScoreDocument(xml), source = prepareScoreEngraving(doc.xml), copy = parseMusicXml(source.xml);
  const fragments = [...source.fragments].filter(([, value]) => value.note.id === 'P1n0'); assert.equal(fragments.length, 2);
  for (const [id] of fragments) {
    const node = Array.from(copy.getElementsByTagName('note')).find(value => value.getAttribute('id') === id)!;
    for (const attr of ['print-object', 'print-spacing', 'print-dot', 'print-lyric', 'print-leger']) assert.equal(node.getAttribute(attr), 'no');
    assert.equal(node.getAttribute('color'), '#FF0000');
  }
  const readonly = h.globals.ScoreCanvas.createScoreCanvas(); h.dom.window.document.body.append(readonly.element); h.beforeClose(() => readonly.dispose());
  Object.defineProperty(readonly.element, 'clientWidth', { value: 960 }); Object.defineProperty(readonly.element.querySelector('.score-canvas'), 'offsetWidth', { value: 960 });
  await h.canvas.update(doc, []); await readonly.update(doc, []);
  for (const [index, canvas] of [h.canvas, readonly].entries()) {
    assert.equal(canvas.element.querySelectorAll('[data-note-id="P1n0"]').length, 0);
    const engine = h.globals.scoreEngines[index]!;
    const notes = engine.Sheet.SourceMeasures.slice(0, 2).flatMap(measure => measure.VerticalSourceStaffEntryContainers.flatMap(container => container.StaffEntries.flatMap(staff => staff?.VoiceEntries.flatMap(voice => voice.Notes) ?? []))).filter(note => note.ParentStaff.ParentInstrument.IdString === 'P1');
    assert.equal(notes.length, 2); assert.ok(notes.every(note => !note.isVisible()));
  }
  assert.ok(h.canvas.unresolvedNotes().some(note => note.id === 'P1n0')); assert.equal(doc.xml, importScoreDocument(xml).xml);
});

test('visible temporary fragments preserve source notehead and stem while retaining one-time lyrics', async t => {
  const h = harness(t); let xml = readFileSync('tests/score/support/async-measures/async12.musicxml', 'utf8');
  xml = xml.replace('<note id="P1n0">', '<note id="P1n0" color="#FF0000" print-leger="no">')
    .replace('<type>whole</type></note>', '<type>whole</type><stem>down</stem><notehead filled="no">diamond</notehead><lyric number="1"><text>first</text></lyric></note>');
  const doc = importScoreDocument(xml); await h.canvas.update(doc, []);
  const engine = h.globals.scoreEngines[0]!;
  const notes = engine.Sheet.SourceMeasures.slice(0, 2).flatMap(measure => measure.VerticalSourceStaffEntryContainers.flatMap(container => container.StaffEntries.flatMap(staff => staff?.VoiceEntries.flatMap(voice => voice.Notes) ?? []))).filter(note => note.ParentStaff.ParentInstrument.IdString === 'P1');
  assert.equal(notes.length, 2); assert.ok(notes.every(note => note.Notehead?.Shape === 1 && note.Notehead.Filled === false));
  assert.notEqual(notes[0]!.StemDirectionXml, undefined); assert.ok(notes.every(note => note.StemDirectionXml === notes[0]!.StemDirectionXml));
  const source = prepareScoreEngraving(doc.xml), copy = parseMusicXml(source.xml);
  const fragments = [...source.fragments].filter(([, value]) => value.note.id === 'P1n0');
  const rendered = fragments.map(([id]) => Array.from(copy.getElementsByTagName('note')).find(value => value.getAttribute('id') === id)!);
  assert.equal(rendered.filter(node => node.getElementsByTagName('lyric').length > 0).length, 1);
  assert.ok(rendered.every(node => node.getElementsByTagName('notehead')[0]?.textContent === 'diamond'));
  assert.ok(rendered.every(node => node.getAttribute('print-leger') === 'no'));
});

test('all MusicXML barline styles follow the OSMD mapping on their owning part', async t => {
  const h = harness(t), xml = readFileSync('tests/score/support/async-measures/async12.musicxml', 'utf8');
  const readonly = h.globals.ScoreCanvas.createScoreCanvas(); h.dom.window.document.body.append(readonly.element); h.beforeClose(() => readonly.dispose());
  Object.defineProperty(readonly.element, 'clientWidth', { value: 960 }); Object.defineProperty(readonly.element.querySelector('.score-canvas'), 'offsetWidth', { value: 960 });
  const bar = (engine: OpenSheetMusicDisplay, part: string) => {
    const measure = engine.GraphicSheet.MeasureList[1]!.find(value => value.ParentStaff.ParentInstrument.IdString === part)! as import('opensheetmusicdisplay').VexFlowMeasure;
    const lines = measure.getVFStave().getModifiers().filter(value => value.getCategory() === 'barlines') as unknown as { getType(): number }[];
    return lines[1]!.getType();
  };
  for (const style of ['regular', 'dotted', 'dashed', 'heavy', 'light-light', 'light-heavy', 'heavy-light', 'heavy-heavy', 'tick', 'short', 'none']) {
    const doc = importScoreDocument(xml.replace('</measure>', `<barline location="right"><bar-style>${style}</bar-style></barline></measure>`));
    await h.canvas.update(doc, []); await readonly.update(doc, []);
    const adapted = h.globals.scoreEngines[0]!, readOnlyEngine = h.globals.scoreEngines[1]!;
    const host = h.dom.window.document.createElement('div'); h.dom.window.document.body.append(host); Object.defineProperty(host, 'offsetWidth', { value: 960 });
    const engine = new h.globals.ScoreCanvas.TestEngine(host, { backend: 'svg', autoResize: false, drawTitle: false }); engine.setLogLevel('error');
    await engine.load(prepareScoreEngraving(doc.xml).xml); engine.render();
    const expected = bar(engine, 'P1');
    assert.equal(bar(adapted, 'P1'), expected, style); assert.equal(bar(readOnlyEngine, 'P1'), expected, style);
    assert.equal(bar(adapted, 'P2'), 7, style); assert.equal(bar(readOnlyEngine, 'P2'), 7, style);
    engine.dispose(); host.remove();
  }
});

test('asynchronous parts use their own time signatures during OSMD layout', async t => {
  const h = harness(t), xml = readFileSync('tests/score/support/async-measures/async12.musicxml', 'utf8');
  const recorded: { part: string; column: number; numerator: number; denominator: number }[] = [];
  const prototype = h.globals.ScoreCanvas.TestMeasure.prototype, original = prototype.addRhythmAtBegin;
  prototype.addRhythmAtBegin = function(rhythm) {
    if (this.parentSourceMeasure) recorded.push({ part: this.ParentStaff.ParentInstrument.IdString, column: this.parentSourceMeasure.measureListIndex, numerator: rhythm.Rhythm.Numerator, denominator: rhythm.Rhythm.Denominator });
    return original.call(this, rhythm);
  };
  h.beforeClose(() => { prototype.addRhythmAtBegin = original; });
  await h.canvas.update(importScoreDocument(xml), []);
  assert.ok(recorded.some(value => value.part === 'P1' && value.column === 0 && value.numerator === 4 && value.denominator === 4));
  assert.ok(recorded.some(value => value.part === 'P2' && value.column === 0 && value.numerator === 3 && value.denominator === 4));
  assert.ok(!recorded.some(value => value.part === 'P2' && value.column === 0 && value.numerator === 4));
});

test('a later part-local time signature is rendered only on its owning part', async t => {
  const h = harness(t), xml = readFileSync('tests/score/support/async-measures/async12.musicxml', 'utf8')
    .replace('<measure number="P2-2" non-controlling="yes">', '<measure number="P2-2" non-controlling="yes"><attributes><time><beats>6</beats><beat-type>8</beat-type></time></attributes>');
  const recorded: { part: string; column: number; numerator: number; denominator: number }[] = [];
  const prototype = h.globals.ScoreCanvas.TestMeasure.prototype, original = prototype.addRhythmAtBegin;
  prototype.addRhythmAtBegin = function(rhythm) {
    if (this.parentSourceMeasure) recorded.push({ part: this.ParentStaff.ParentInstrument.IdString, column: this.parentSourceMeasure.measureListIndex, numerator: rhythm.Rhythm.Numerator, denominator: rhythm.Rhythm.Denominator });
    return original.call(this, rhythm);
  };
  h.beforeClose(() => { prototype.addRhythmAtBegin = original; });
  await h.canvas.update(importScoreDocument(xml), []);
  assert.ok(recorded.some(value => value.part === 'P2' && value.column === 3 && value.numerator === 6 && value.denominator === 8));
  assert.ok(!recorded.some(value => value.part === 'P1' && value.column === 3));
});

test('a time change inside one original measure stays at its actual beat and owning part', async t => {
  const h = harness(t); let xml = readFileSync('tests/score/support/async-measures/async12.musicxml', 'utf8');
  xml = xml.replace('<note id="P2n1"><pitch><step>D</step><octave>4</octave></pitch><duration>3</duration><voice>1</voice><type>half</type><dot/></note>',
    '<note id="P2n1"><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>half</type></note><attributes><time><beats>6</beats><beat-type>8</beat-type></time></attributes><note id="extra"><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>');
  const recorded: { part: string; column: number; numerator: number; denominator: number }[] = [];
  const prototype = h.globals.ScoreCanvas.TestMeasure.prototype, original = prototype.addRhythmAtBegin;
  prototype.addRhythmAtBegin = function(rhythm) {
    if (this.parentSourceMeasure) recorded.push({ part: this.ParentStaff.ParentInstrument.IdString, column: this.parentSourceMeasure.measureListIndex, numerator: rhythm.Rhythm.Numerator, denominator: rhythm.Rhythm.Denominator });
    return original.call(this, rhythm);
  };
  h.beforeClose(() => { prototype.addRhythmAtBegin = original; });
  const doc = importScoreDocument(xml), engraving = prepareScoreEngraving(doc.xml); await h.canvas.update(doc, []);
  const column = engraving.intervals.findIndex(interval => interval.start.equals(5)); assert.ok(column >= 0);
  assert.ok(recorded.some(value => value.part === 'P2' && value.column === column && value.numerator === 6 && value.denominator === 8));
  assert.ok(!recorded.some(value => value.part === 'P1' && value.column === column));
  assert.equal(engraving.barlines.has(JSON.stringify(['P2', column - 1])), false);
});

test('distinct staff time signatures within a part are laid out from their own declarations', async t => {
  const h = harness(t); let xml = readFileSync('tests/score/support/async-measures/async12.musicxml', 'utf8');
  xml = xml.replace('<time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef>',
    '<time number="1"><beats>4</beats><beat-type>4</beat-type></time><time number="2"><beats>6</beats><beat-type>8</beat-type></time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef>');
  const recorded: { part: string; staff: number; column: number; numerator: number; denominator: number }[] = [];
  const prototype = h.globals.ScoreCanvas.TestMeasure.prototype, original = prototype.addRhythmAtBegin;
  prototype.addRhythmAtBegin = function(rhythm) {
    if (this.parentSourceMeasure) recorded.push({ part: this.ParentStaff.ParentInstrument.IdString, staff: this.ParentStaff.Id, column: this.parentSourceMeasure.measureListIndex, numerator: rhythm.Rhythm.Numerator, denominator: rhythm.Rhythm.Denominator });
    return original.call(this, rhythm);
  };
  h.beforeClose(() => { prototype.addRhythmAtBegin = original; });
  await h.canvas.update(importScoreDocument(xml), []);
  assert.ok(recorded.some(value => value.part === 'P1' && value.staff === 1 && value.column === 0 && value.numerator === 4 && value.denominator === 4));
  assert.ok(recorded.some(value => value.part === 'P1' && value.staff === 2 && value.column === 0 && value.numerator === 6 && value.denominator === 8));
  assert.ok(recorded.some(value => value.part === 'P2' && value.staff === 1 && value.column === 0 && value.numerator === 3 && value.denominator === 4));
});

test('separate part measure numbers participate in each staff skyline during OSMD layout', async t => {
  const h = harness(t), doc = importScoreDocument(readFileSync('tests/score/support/async-measures/async12.musicxml', 'utf8'));
  await h.canvas.update(doc, []);
  for (const width of [960, 360]) {
    if (width !== 960) { h.resize(width); h.flushFrames(); await h.canvas.update(doc, []); }
    const systems = h.globals.scoreEngines.at(-1)!.GraphicSheet.MusicPages.flatMap(page => page.MusicSystems);
    const numbers = systems.flatMap(system => system.MeasureNumberLabels.map(label => ({ system, label })));
    assert.equal(numbers.length, 7);
    for (const { system, label } of numbers) {
      const line = system.StaffLines.find(value => value.PositionAndShape === label.PositionAndShape.Parent); assert.ok(line);
      const x = label.PositionAndShape.RelativePosition.x, right = x - label.PositionAndShape.BorderLeft + label.PositionAndShape.BorderRight;
      const reserved = line.SkyBottomLineCalculator.getSkyLineMinInRange(x, right);
      assert.ok(reserved <= label.PositionAndShape.RelativePosition.y + label.PositionAndShape.BorderMarginTop);
    }
  }
});

test('a part without an authored opening time signature does not inherit another part’s printed meter', async t => {
  const h = harness(t), xml = readFileSync('tests/score/support/async-measures/async12.musicxml', 'utf8')
    .replace('<time><beats>3</beats><beat-type>4</beat-type></time>', '');
  const recorded: { part: string; column: number }[] = [], prototype = h.globals.ScoreCanvas.TestMeasure.prototype, original = prototype.addRhythmAtBegin;
  prototype.addRhythmAtBegin = function(rhythm) {
    if (this.parentSourceMeasure) recorded.push({ part: this.ParentStaff.ParentInstrument.IdString, column: this.parentSourceMeasure.measureListIndex });
    return original.call(this, rhythm);
  };
  h.beforeClose(() => { prototype.addRhythmAtBegin = original; });
  await h.canvas.update(importScoreDocument(xml), []);
  assert.ok(recorded.some(value => value.part === 'P1' && value.column === 0));
  assert.ok(!recorded.some(value => value.part === 'P2' && value.column === 0));
});

test('a mid-bar meter declaration behind a backup produces a visible OSMD time signature at its beat', async t => {
  const h = harness(t), doc = importScoreDocument(readFileSync('tests/score/support/async-measures/midbar-meter.musicxml', 'utf8'));
  await h.canvas.update(doc, []);
  const source = prepareScoreEngraving(doc.xml), column = source.intervals.findIndex(interval => interval.start.equals(2)); assert.ok(column > 0);
  const row = h.globals.scoreEngines[0]!.GraphicSheet.MeasureList[column]!, p1 = row.find(measure => measure.ParentStaff.ParentInstrument.IdString === 'P1')! as import('opensheetmusicdisplay').VexFlowMeasure;
  const signatures = p1.getVFStave().getModifiers().filter(value => value.getCategory().toLowerCase().includes('timesignature'));
  assert.equal(signatures.length, 1); assert.ok(p1.getSVGGElement()?.querySelector('.vf-timesignature'));
  const p2 = row.find(measure => measure.ParentStaff.ParentInstrument.IdString === 'P2')! as import('opensheetmusicdisplay').VexFlowMeasure;
  assert.equal(p2.getVFStave().getModifiers().filter(value => value.getCategory().toLowerCase().includes('timesignature')).length, 0);
  assert.equal(doc.xml, importScoreDocument(readFileSync('tests/score/support/async-measures/midbar-meter.musicxml', 'utf8')).xml);
});

test('grand-staff meter changes and their courtesy signs select the written staff without changing the part clock', async t => {
  const h = harness(t);
  Object.defineProperty(h.canvas.element.querySelector('.score-canvas')!, 'offsetWidth', { value: 960 });
  const opening = attributes.replace('<time>', '<time id="shared">')
    .replace('</time>', '</time><time id="lower" number="2"><beats>3</beats><beat-type>4</beat-type></time>');
  const bar = (n: number) => note('upper' + n, 'C', { duration: 16, type: 'whole' }) + '<backup><duration>16</duration></backup>'
    + note('bass' + n, 'D', { duration: 16, type: 'whole', voice: '2', staff: 2 });
  const doc = score(bar(1)
    + '</measure><measure number="2"><print new-system="yes"/><attributes><time id="change" number="2"><beats>6</beats><beat-type>8</beat-type></time></attributes>' + bar(2)
    + '</measure><measure number="3"><print new-page="yes"/><attributes><time id="reset"><beats>4</beats><beat-type>4</beat-type></time></attributes>' + bar(3), '', opening);
  await h.canvas.update(doc, [], { pageView: true });
  const engine = h.globals.scoreEngines.at(-1)!;
  assert.deepEqual(Array.from(engine.Sheet.SourceMeasures, m => m.ActiveTimeSignature.toString()), ['4/4', '4/4', '4/4']);
  assert.equal(engine.GraphicSheet.MusicPages.length, 2);
  const lines = engine.GraphicSheet.MusicPages.flatMap(page => page.MusicSystems.flatMap(system => system.StaffLines));
  const printed = Array.from(lines, line => Array.from(line.Measures, measure => {
    const signature = measure.getSVGGElement().querySelector('.vf-timesignature');
    if (!signature) return null;
    const prior = h.selections.length;
    signature.querySelector('path')!.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true }));
    assert.equal(h.selections.length, prior + 1);
    return h.selections.at(-1);
  }));
  const lowerChange = { declarationIds: ['change'] }, reset = { declarationIds: ['reset'] };
  assert.deepEqual(printed, [
    [{ declarationIds: ['shared'], staff: 1 }, null], [{ declarationIds: ['lower'] }, lowerChange],
    [null, { ...reset, staff: 1 }], [lowerChange, { ...reset, staff: 2 }],
    [{ ...reset, staff: 1 }], [{ ...reset, staff: 2 }],
  ]);
});

for (const boundary of ['new-system', 'new-page']) test(`a final barline before ${boundary} leaves the opening declarations on the next system`, async t => {
  const h = harness(t), library = h.globals.ScoreCanvas.TestLib;
  Object.defineProperty(h.canvas.element.querySelector('.score-canvas')!, 'offsetWidth', { value: 794 });
  const first = '<attributes><divisions>4</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>';
  const next = '<attributes><key id="new-key"><fifths>2</fifths></key><time id="new-meter"><beats>3</beats><beat-type>4</beat-type></time>'
    + '<clef id="new-clef"><sign>F</sign><line>4</line></clef></attributes>';
  const doc = score(note('before', 'C', { duration: 16, type: 'whole' }) + '<barline><bar-style>light-heavy</bar-style></barline>'
    + `</measure><measure number="1"><print ${boundary}="yes"/>` + next + note('after', 'C', { duration: 12, type: 'half', extra: '<dot/>' })
    + '</measure><measure number="2"><print new-system="yes"/>' + first + note('ordinary', 'C', { duration: 16, type: 'whole' }), '', first);
  await h.canvas.update(doc, [], { pageView: true });
  const sheet = h.globals.scoreEngines.at(-1)!.GraphicSheet;
  assert.deepEqual(Array.from(sheet.MusicPages, page => page.MusicSystems.length), boundary === 'new-page' ? [1, 2] : [3]);
  const lines = sheet.MusicPages.flatMap(page => page.MusicSystems.map(system => system.StaffLines[0]!));
  assert.deepEqual(Array.from(lines, line => line.Measures.some(measure => measure.IsExtraGraphicalMeasure)), [false, true, false]);
  const opening = lines[1]!.Measures[0]!;
  assert.equal(opening.InitiallyActiveClef.ClefType, library.ClefEnum.F);
  for (const id of ['new-clef', 'new-key', 'new-meter']) {
    const glyphs = h.canvas.declarationBindings().glyphs.filter(glyph => glyph.ids.includes(id));
    assert.equal(glyphs.length, 1, id);
    assert.ok(opening.getSVGGElement().contains(glyphs[0]!.element));
    glyphs[0]!.element.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true }));
    assert.deepEqual(h.selections.at(-1), { declarationIds: [id] });
  }
});

test('a written end clef and the next section clef keep their own shapes and selection targets on the same beat', async t => {
  const h = harness(t), lib = h.globals.ScoreCanvas.TestLib;
  Object.defineProperty(h.canvas.element.querySelector('.score-canvas')!, 'offsetWidth', { value: 794 });
  const doc = score(note('before', 'C', { duration: 16, type: 'whole' })
    + '<attributes><clef id="own"><sign>C</sign><line>3</line></clef></attributes><barline><bar-style>light-heavy</bar-style></barline>'
    + '</measure><measure number="1"><print new-system="yes"/><attributes><clef id="incoming"><sign>F</sign><line>4</line></clef></attributes>'
    + note('after', 'C', { duration: 16, type: 'whole' }), '',
    '<attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>');
  await h.canvas.update(doc, [], { pageView: true });
  const bars = h.globals.scoreEngines.at(-1)!.GraphicSheet.MeasureList;
  for (const [column, position, type, id] of [[0, lib.StavePositionEnum.END, 'alto', 'own'], [1, lib.StavePositionEnum.BEGIN, 'bass', 'incoming']] as const) {
    const bar = bars[column]![0] as VexFlowMeasure;
    const clef = bar.getVFStave().getModifiers(position, 'clefs')[0] as unknown as { type: string };
    assert.equal(clef.type, type);
    const glyph = h.canvas.declarationBindings().glyphs.find(glyph => glyph.ids.includes(id));
    assert.ok(glyph && bar.getSVGGElement().contains(glyph.element));
    glyph.element.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true }));
    assert.deepEqual(h.selections.at(-1), { declarationIds: [id] });
  }
});

for (const location of ['left', 'middle']) test(`a ${location} barline leaves a courtesy signature at the normal right boundary`, async t => {
  const h = harness(t);
  Object.defineProperty(h.canvas.element.querySelector('.score-canvas')!, 'offsetWidth', { value: 794 });
  const bar = `<barline location="${location}"><bar-style>light-heavy</bar-style></barline>`;
  const half = (id: string) => note(id, 'C', { duration: 8, type: 'half' });
  const doc = score((location === 'left' ? bar + half('first') : half('first') + bar) + half('last')
    + '</measure><measure number="2"><print new-system="yes"/><attributes><key id="key"><fifths>2</fifths></key></attributes>'
    + note('after', 'C', { duration: 16, type: 'whole' }), '',
    '<attributes><divisions>4</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time></attributes>');
  await h.canvas.update(doc, [], { pageView: true });
  const systems = h.globals.scoreEngines.at(-1)!.GraphicSheet.MusicPages[0]!.MusicSystems;
  const courtesy = systems[0]!.StaffLines[0]!.Measures.at(-1)!;
  assert.ok(courtesy.IsExtraGraphicalMeasure);
  const glyph = h.canvas.declarationBindings().glyphs.find(g => courtesy.getSVGGElement().contains(g.element));
  assert.deepEqual(Array.from(glyph!.ids), ['key']);
});

function meterNumerals(measure: VexFlowMeasure) {
  const signature = measure.getVFStave().getModifiers(undefined, 'timesignatures')[0] as import('vexflow').Flow.TimeSignature;
  const { topGlyphs, botGlyphs } = signature.getTimeSig().glyph as unknown as { topGlyphs: { code: string }[]; botGlyphs: { code: string }[] };
  return [topGlyphs, botGlyphs].map(digits => digits.map(glyph => glyph.code).join(''));
}

test('equal upper and lower fractions retain separate owners while the original playback meter stays hidden', async t => {
  const h = harness(t);
  const opening = attributes.replace('<time>', '<time id="shared">')
    .replace('</time>', '</time><time id="native" number="1"><beats>3</beats><beat-type>4</beat-type></time>');
  const editor = await createScoreEditor(score(note('a', 'C', { duration: 16, type: 'whole' }), '', opening));
  const { document } = await editor.apply([{ type: 'set-time-signature', scope: 'staff', staff: 1, partId: 'P1',
    measureIndex: 0, offset: '0', declarationId: 'native', groups: [{ beats: 4, beatType: 4 }] }], 0);
  await h.canvas.update(document, []);
  const engine = h.globals.scoreEngines.at(-1)!;
  assert.equal(engine.Sheet.SourceMeasures[0]!.ActiveTimeSignature.toString(), '3/4');
  for (const measure of engine.GraphicSheet.MeasureList[0]!) {
    assert.deepEqual(meterNumerals(measure as VexFlowMeasure), ['v4', 'v4']);
    measure.getSVGGElement().querySelector('.vf-timesignature path')!.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true }));
  }
  assert.deepEqual(h.selections, [{ declarationIds: ['native'] }, { declarationIds: ['shared'], staff: 2 }]);
});

test('a mid-bar staff meter and the next downbeat keep distinct printed fractions when the bar is split for layout', async t => {
  const h = harness(t);
  const doc = score(note('a', 'C', { duration: 16, type: 'whole' }) + '</measure><measure number="2">' + note('b', 'D', { duration: 16, type: 'whole' }));
  const editor = await createScoreEditor(doc);
  const meter = { type: 'set-time-signature', scope: 'staff', partId: 'P1' } as const;
  const { document } = await editor.apply([
    { ...meter, staff: 2, measureIndex: 0, offset: '2', groups: [{ beats: 5, beatType: 8 }] },
    { ...meter, staff: 1, measureIndex: 1, offset: '0', groups: [{ beats: 7, beatType: 8 }] },
  ], 0);
  await h.canvas.update(document, []);
  const engine = h.globals.scoreEngines.at(-1)!;
  const meters = inspectScoreDocument(document).declarations.filter(d => d.kind === 'time-signature');
  const printed = Array.from(engine.GraphicSheet.MeasureList, row => Array.from(row, measure => {
    const glyph = measure.getSVGGElement().querySelector('.vf-timesignature');
    if (!glyph) return null;
    const hit = h.canvas.declarationBindings().glyphs.find(value => value.element.contains(glyph));
    const owner = meters.find(value => value.id === hit?.ids[0])!;
    return [owner.staff, owner.measureIndex, owner.offset, ...meterNumerals(measure as VexFlowMeasure)];
  }));
  assert.deepEqual(printed, [
    [[null, 0, '0', 'v4', 'v4'], [null, 0, '0', 'v4', 'v4']],
    [null, [2, 0, '2', 'v5', 'v8']],
    [[1, 1, '0', 'v7', 'v8'], null],
  ]);
  assert.deepEqual(Array.from(engine.Sheet.SourceMeasures, m => m.ActiveTimeSignature.toString()), ['4/4', '4/4', '4/4']);
});

test('a staff meter on a grace-only measure selects its own declaration ahead of the next downbeat', async t => {
  const h = harness(t);
  const opening = attributes.replace(/<time>.*?<\/time>/, '<time><senza-misura/></time><time id="lower" number="2"><beats>3</beats><beat-type>4</beat-type></time>');
  const doc = score(note('g', 'D', { grace: true }) + '</measure><measure number="2"><attributes><time id="shared"><beats>4</beats><beat-type>4</beat-type></time></attributes>'
    + note('next', 'C', { duration: 16, type: 'whole' }), '', opening);
  await h.canvas.update(doc, []);
  const rows = h.globals.scoreEngines.at(-1)!.GraphicSheet.MeasureList;
  for (const row of rows) row[1]!.getSVGGElement().querySelector('.vf-timesignature path')!
    .dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true }));
  assert.deepEqual(h.selections, [{ declarationIds: ['lower'] }, { declarationIds: ['shared'], staff: 2 }]);
});

test('multiple missing zero columns retain the next part meter and every original grace owner', async t => {
  const h = harness(t), xml = `<score-partwise version="4.0"><part-list><score-part id="P"><part-name>P</part-name></score-part><score-part id="Q"><part-name>Q</part-name></score-part></part-list>
  <part id="P"><measure number="1"><attributes><divisions>1</divisions><time><senza-misura/></time><clef><sign>G</sign><line>2</line></clef></attributes><note id="g1"><grace/><pitch><step>D</step><octave>4</octave></pitch><voice>1</voice><type>eighth</type></note></measure><measure number="2" non-controlling="yes"><note id="g2"><grace/><pitch><step>E</step><octave>4</octave></pitch><voice>1</voice><type>eighth</type></note></measure><measure number="3" non-controlling="yes"><note id="p"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type></note></measure></part>
  <part id="Q"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes><note id="q"><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type></note></measure></part></score-partwise>`;
  const doc = importScoreDocument(xml), source = prepareScoreEngraving(doc.xml); await h.canvas.update(doc, []);
  for (const id of ['g1', 'g2', 'p', 'q']) assert.ok(h.head(id), id);
  assert.deepEqual(source.renderIndex.parts.find(part => part.id === 'Q')!.measures.map(measure => measure.duration), ['0', '0', '4']);
  assert.equal(source.timeSignatures.get(JSON.stringify(['Q', 1, 2]))?.numerator, 4);
  assert.equal(h.canvas.unresolvedNotes().length, 0);
});

test('unequal parts engrave their final source measures in either staff order', async t => {
  const h = harness(t);
  const longPart = '<part id="Voice"><measure number="1"><attributes><divisions>1</divisions><time><beats>3</beats><beat-type>4</beat-type></time></attributes><note><rest/><duration>3</duration></note></measure><measure number="2"><direction><direction-type><words>ritardando</words></direction-type></direction><note id="last"><pitch><step>G</step><octave>3</octave></pitch><duration>3</duration><type>half</type><dot/><lyric><text>return</text></lyric></note></measure></part>';
  const shortPart = '<part id="Keys"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note></measure></part>';
  for (const first of ['Keys', 'Voice']) {
    const order = first === 'Keys' ? ['Keys', 'Voice'] : ['Voice', 'Keys'];
    const xml = '<score-partwise><part-list>' + order.map(id => '<score-part id="' + id + '"><part-name>' + id + '</part-name></score-part>').join('') + '</part-list>' +
      order.map(id => id === 'Keys' ? shortPart : longPart).join('') + '</score-partwise>';
    const document = importScoreDocument(xml);
    await h.canvas.update(document, []);
    assert.ok(h.canvas.element.querySelector('[data-note-id="last"]'), first);
    assert.match(h.canvas.element.textContent!, /ritardando/);
    assert.match(h.canvas.element.textContent!, /return/);
    assert.deepEqual(inspectScoreDocument(document).parts.map(part => part.measures.length), first === 'Keys' ? [1, 2] : [2, 1]);
  }
});

test('the real tuplet engraving selects the group independently of its note heads', async t => {
  const h=harness(t);
  const editor=await createScoreEditor(createScoreDocument({title:'Rhythm',parts:[{id:'P',name:'Part',presetId: 'treble-staff'}],measures:1,meter:{beats:4,beatType:4}}));
  const position={partId:'P',measureIndex:0,offset:'0',voice:'1',staff:1}, unit={value:'eighth',dots:0} as const;
  const created=await editor.apply([{type:'create-tuplet',position,actual:3,normal:2,unit}],0);
  let next=created;
  for (const [i,step] of (['C','D','E'] as const).entries()) {
    next=await editor.apply([{type:'insert-event',position:next.cursor!,duration:unit,content:{kind:'chord',notes:[{kind:'pitched',pitch:{step,octave:4}}]}}],i+1);
  }
  const id=created.tupletSelection!;
  await h.canvas.update(editor.snapshot(),[],{tupletId:id});
  const bracket=h.canvas.element.querySelector<SVGElement>(`[data-tuplet-id="${id}"]`)!;
  assert.ok(bracket,'OSMD bracket is bound to its tuplet identity');
  bracket.querySelector('path,text,line')!.dispatchEvent(new h.dom.window.MouseEvent('click',{bubbles:true}));
  assert.deepEqual(h.selections.at(-1),{tupletId:id});
  assert.equal(bracket.getAttribute('aria-pressed'),'true');
  const first=inspectScoreDocument(editor.snapshot()).notes.find(note=>note.kind==='pitched')!;
  h.click(first.id);
  assert.deepEqual(h.selections.at(-1),{noteId:first.id,additive:false,range:false});
  assert.equal(h.head(first.id).getAttribute('aria-pressed'),'false');
});

function entryFixture(t: test.TestContext) {
  let active = true, available = true;
  const controls: import('../../../src/ui/client/score/workspace.js').ScoreEntryControls = { snap: '1', input: { kind: 'pitched', pitch: { step: 'C', octave: 4 } }, voiceAt: () => '1' };
  const hits: import('../../../src/ui/client/score/workspace.js').ScoreEntryTarget[] = [], clefs: {partId:string; staff:number}[] = [];
  let drags = 0;
  const h = harness(t, {
    entry: { active: () => active, current: () => available ? controls : undefined, commit(target) { hits.push(JSON.parse(JSON.stringify(target))); } },
    clef(target) { clefs.push({ ...target }); },
    transform: { begin() { drags++; return undefined; }, preview() { return undefined; }, commit() {}, cancel() {} },
  });
  Object.defineProperty(h.canvas.element.querySelector('.score-canvas'), 'offsetWidth', { get: () => h.canvas.element.clientWidth });
  const engine = () => h.globals.scoreEngines.at(-1)!;
  function connectCoordinates() {
    for (const svg of h.canvas.element.querySelectorAll('svg')) {
      Object.defineProperty(svg, 'getScreenCTM', { value: () => ({ inverse: () => ({}) }) });
      Object.defineProperty(svg, 'createSVGPoint', { value: () => ({ x: 0, y: 0, matrixTransform() { return { x: this.x, y: this.y }; } }) });
    }
  }
  const fire = (type: string, target: Element, x: number, y: number) => target.dispatchEvent(new h.dom.window.MouseEvent(type, { bubbles: true, clientX: x, clientY: y }));
  return { ...h, engine, controls, hits, clefs, drags: () => drags, fire, connectCoordinates,
    preview: () => h.canvas.element.querySelector('.score-entry-preview'),
    async update(doc: ScoreDocument) { await h.canvas.update(doc, []); connectCoordinates(); h.canvas.refreshEntry?.(); },
    setAvailable(value: boolean) { available = value; h.canvas.refreshEntry?.(); },
    setActive(value: boolean) { active = value; h.canvas.refreshEntry?.(); },
  };
}

test('a mid-measure ossia changes the paper pitch grid and preserves the original beat and note identity', async t => {
  const h = entryFixture(t);
  const editor = await createScoreEditor(score(note('a', 'E') + note('b', 'E') + note('c', 'E') + note('d', 'E')));
  const position = { partId: 'P1', staff: 1, measureIndex: 0, offset: '1' };
  const { document } = await editor.apply([
    { type: 'set-staff-role', position, role: 'ossia', size: 50 },
    { type: 'set-staff-role', position: { ...position, offset: '3' }, role: 'regular' },
  ], 0);
  await h.update(document);
  assert.equal(h.canvas.unresolvedNotes().length, 0);
  const columns = h.engine().GraphicSheet.MeasureList;
  assert.equal(columns.length, 3);
  for (const [id, offset, column, height] of [['a','0',0,40], ['b','1',1,20], ['c','2',1,20], ['d','3',2,40]] as const) {
    const measure = columns[column]![0]! as VexFlowMeasure;
    const head = h.head(id), note = h.notes().find(note => note.getSVGGElement()?.contains(head))!;
    const x = note.PositionAndShape.AbsolutePosition.x * 10;
    const y = measure.getVFStave().getYForLine(0) + height;
    h.fire('pointermove', head, x, y);
    assert.ok(h.preview()?.querySelector('ellipse'));
    h.fire('click', head, x, y);
    assert.deepEqual(h.hits.at(-1), { ...position, offset, kind: 'pitched', pitch: { step: 'E', octave: 4 } });
  }
  h.setActive(false);
  h.click('b');
  assert.deepEqual(h.selections, [{ noteId: 'b', additive: false, range: false }]);
});

test('percussion paper clicks commit the chosen drum at the clicked beat and resolve its entered head', async t => {
  const h = entryFixture(t);
  const doc = createScoreDocument({title:'Kit',parts:[{id:'D',presetId:'drum-kit'}],measures:1,meter:{beats:4,beatType:4}});
  const id = inspectScoreDocument(doc).parts[0]!.percussion!.find(item => item.key === 42)!.id;
  const input = {kind:'unpitched' as const,instrumentId:id,displayStep:'G' as const,displayOctave:5,notehead:'x' as const};
  const position = {partId:'D',staff:1,voice:'1',measureIndex:0,offset:'0'};
  h.controls.input = input; h.controls.cursor = position;
  await h.update(doc);
  const measure = h.engine().GraphicSheet.MeasureList[0]![0]! as import('opensheetmusicdisplay').VexFlowMeasure;
  const stave = measure.getVFStave();
  assert.equal(stave.getNumLines(),5);
  h.fire('click',measure.getSVGGElement(),stave.getNoteStartX()+1,stave.getYForLine(4));
  assert.deepEqual(h.hits,[{...input,partId:'D',staff:1,measureIndex:0,offset:'0'}]);
  const editor = await createScoreEditor(doc);
  const result = await editor.apply([{type:'insert-event',position,placement:'overwrite',duration:{value:'quarter',dots:0},content:{kind:'chord',notes:[input]}}],0);
  await h.update(result.document);
  h.setActive(false);
  h.click(result.selection![0]!);
  assert.deepEqual(h.selections.at(-1),{noteId:result.selection![0],additive:false,range:false});
});

test('pointer entry agrees with the drawn written pitch, blocks selection and drag, and clears during a stale render', async t => {
  const h = entryFixture(t);
  const doc = score(note('start', 'B') + note('second', 'B'),
    '', attributes.replace('</attributes>', '<key><fifths>2</fifths></key><transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes>'));
  h.controls.input = { kind: 'pitched', pitch: { step: 'C', octave: 4, alter: -1 } };
  await h.update(doc);
  const gn = h.notes().filter(note => !note.sourceNote.isRest())[1]!;
  const { x, y } = gn.PositionAndShape.AbsolutePosition;
  const head = h.head('second');
  h.fire('pointerdown', head, x * 10, y * 10);
  h.fire('pointermove', head, x * 10, y * 10);
  const ghost = h.preview()?.querySelector('ellipse');
  assert.ok(ghost);
  assert.ok(Math.abs(Number(ghost.getAttribute('cy')) - y * 10) < .01);
  assert.equal(h.hits.length, 0);
  h.fire('click', head, x * 10, y * 10);
  assert.deepEqual(h.hits, [{ partId: 'P1', staff: 1, measureIndex: 0, offset: '1', kind: 'pitched', pitch: { step: 'B', octave: 4, alter: -1 } }]);
  assert.equal(h.drags(), 0);
  assert.equal(h.selections.length, 0);
  h.fire('pointermove', head, x * 10, y * 10);
  assert.ok(h.preview());
  h.setAvailable(false);
  assert.equal(h.preview(), null);
  h.fire('click', head, x * 10, y * 10);
  assert.equal(h.hits.length, 1);
  h.setAvailable(true);
  assert.ok(h.preview());
  h.resize(700);
  assert.equal(h.preview(), null);
  h.fire('click', head, x * 10, y * 10);
  assert.equal(h.hits.length, 1);
  h.flushFrames();
  await h.update(doc);
  h.setActive(false);
  h.click('second');
  assert.deepEqual(h.selections, [{ noteId: 'second', additive: false, range: false }]);
});

async function interactiveWorkspace(t: test.TestContext, doc: ScoreDocument, gate?: Promise<void>) {
  const h = harness(t), editor = await createScoreEditor(doc);
  const calls: { edits: Parameters<typeof editor.apply>[0]; revision: number }[] = [];
  const snapshot = () => ({ document: editor.documentView(), canUndo: editor.canUndo, canRedo: editor.canRedo });
  const workspace = h.globals.ScoreCanvas.createScoreWorkspace({ initial: snapshot(), canvas(onSelect, options) {
    const canvas = h.globals.ScoreCanvas.createScoreCanvas(onSelect, options);
    Object.defineProperty(canvas.element, 'clientWidth', { value: 960 });
    Object.defineProperty(canvas.element.querySelector('.score-canvas'), 'offsetWidth', { value: 960 });
    return canvas;
  }, actions: {
    async sourceView(id, _revision, mode) { return {...snapshot(), document: editor.documentView(id, mode)}; },
    async edit(edits, revision, mode) {
      calls.push({ edits: JSON.parse(JSON.stringify(edits)), revision }); await gate;
      const edit = await editor.apply(JSON.parse(JSON.stringify(edits)), revision, mode ? {pitchView:mode} : {});
      return { ...snapshot(), edit };
    },
    async history(direction, revision) { await editor[direction](revision); return snapshot(); },
  } });
  h.dom.window.document.body.append(workspace.element);
  h.beforeClose(() => workspace.dispose()); await workspace.whenIdle();
  function connectCoordinates() { for (const svg of workspace.element.querySelectorAll('.score-canvas svg')) {
    Object.defineProperty(svg, 'getScreenCTM', { value: () => ({ inverse: () => ({}) }) });
    Object.defineProperty(svg, 'createSVGPoint', { value: () => ({ x: 0, y: 0, matrixTransform() { return { x: this.x, y: this.y }; } }) });
  }
  }
  connectCoordinates();
  const button = (selector: string) => workspace.element.querySelector<HTMLButtonElement>(selector)!;
  const clickHead = (id: string, x: number, y: number) => workspace.element.querySelector(`[data-note-id="${id}"]`)!.dispatchEvent(
    new h.dom.window.MouseEvent('click', { bubbles: true, clientX: x * 10, clientY: y * 10 }));
  return { ...h, editor, workspace, calls, button, clickHead, connectCoordinates };
}

test('unengraved note choices follow the same range as the selected note in written and concert views', async t => {
  const doc = importScoreDocument(rangeBoundaryScore().xml.replace('<note id="edge">','<note id="edge" print-object="no">'));
  const h = await interactiveWorkspace(t,doc), root = h.workspace.element;
  const list = root.querySelector<HTMLSelectElement>('[name=note-selection]')!;
  const option = () => list.querySelector<HTMLOptionElement>('option[value=edge]')!;
  const hint = root.querySelector<HTMLOutputElement>('.score-range-hint')!;
  const toggle = h.button('button[data-label="Show range warnings"]');
  const warning = 'Outside the set reference range';
  const setRange = async (range:typeof boundaryRange | null) => {
    await h.editor.apply([{type:'set-part-range',partId:'P',range}],h.editor.snapshot().revision);
    h.workspace.update({document:h.editor.documentView(),canUndo:h.editor.canUndo,canRedo:h.editor.canRedo});
    await h.workspace.whenIdle();
  };
  await setRange(boundaryRange);
  toggle.click(); await h.workspace.whenIdle();
  for (const mode of ['written','concert'] as const) {
    h.button('[data-pitch-view=' + mode + ']').click(); await h.workspace.whenIdle();
    assert.equal(root.querySelector('[data-note-id=edge]'),null);
    assert.equal(list.hidden,false); assert.ok(option().textContent?.includes(warning),mode);
    list.value = 'edge'; list.dispatchEvent(new h.dom.window.Event('change',{bubbles:true})); await h.workspace.whenIdle();
    assert.deepEqual([...h.workspace.selection()],['edge']); assert.equal(list.value,'edge');
    assert.equal(inspectScoreDocument(h.editor.documentView(undefined,mode)).notes.find(n=>n.id==='edge')?.rangeStatus,'outside-playable');
    assert.equal(hint.textContent,warning);
  }
  toggle.click(); await h.workspace.whenIdle();
  assert.equal(option().textContent?.includes(warning),false); assert.equal(hint.textContent,warning);
  toggle.click(); await h.workspace.whenIdle(); assert.ok(option().textContent?.includes(warning));
  await setRange(null);
  assert.equal(option().textContent?.includes(warning),false); assert.equal(hint.hidden,true); assert.equal(list.value,'edge');
  await setRange(boundaryRange);
  assert.ok(option().textContent?.includes(warning)); assert.equal(hint.textContent,warning); assert.equal(list.value,'edge');
});

test('palette note marks use the exact rendered chord head in either simultaneous voice', async t => {
  const h = await interactiveWorkspace(t, score(
    note('low', 'C') + note('high', 'G', { chord: true }) + '<backup><duration>4</duration></backup>' +
    note('other-low', 'D', { voice: '4' }) + note('other-high', 'A', { voice: '4', chord: true })));
  const click = (id: string, pitch: number) => {
    const { x, y } = h.notes().find(note => note.sourceNote.Pitch?.FundamentalNote === pitch)!.PositionAndShape.AbsolutePosition;
    h.clickHead(id, x, y);
  };
  click('low', 0);
  h.button('[data-icon-label=Sidebar]').click();
  h.button('[data-symbol-category=guitar]').click();
  for (const [id, pitch, voice] of [['high', 7, '1'], ['other-high', 9, '4']] as const) {
    h.button('[data-symbol-id=fingering]').click();
    click(id, pitch);
    assert.match(h.workspace.element.querySelector('.score-current-position')!.textContent!, new RegExp(`Voice ${voice}`));
    h.button('[data-score-action=apply-annotation]').click(); await h.workspace.whenIdle();
  }
  const marks = inspectScoreDocument(h.editor.snapshot()).annotations.filter(annotation => annotation.kind === 'note-mark');
  assert.deepEqual(marks.map(mark => mark.noteId).sort(), ['high', 'other-high']);
});

for (const insertMode of [false, true]) for (const chordInput of [false, true]) test(`real canvas ${insertMode ? 'inserts' : 'overwrites'} queued ${chordInput ? 'chord tones at one beat' : 'notes at different beats'}`, async t => {
  const held = Promise.withResolvers<void>();
  const doc = score('<note id="silence"><rest/><duration>4</duration><voice>1</voice><type>quarter</type><staff>1</staff></note>' + note('second', 'E') + note('third', 'G'));
  const h = await interactiveWorkspace(t, doc, held.promise);
  const [rest, second, third] = h.notes().map(note => note.PositionAndShape.AbsolutePosition);
  if (insertMode) h.button('button[data-label="Insert mode"]').click();
  h.button(chordInput ? '.score-input-tools [aria-label="Chord input"]' : '[data-label="Note input"]').click();
  h.clickHead('silence', rest!.x, second!.y);
  h.clickHead(chordInput ? 'silence' : 'second', chordInput ? rest!.x : second!.x, third!.y);
  assert.equal(h.calls.length, 1);
  held.resolve(); await h.workspace.whenIdle();
  assert.deepEqual(h.calls.map(call => [call.revision, call.edits[0]!.type]), [[0, 'insert-event'], [1, chordInput ? 'add-chord-note' : 'insert-event']]);
  const notes = inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched').map(note => [note.at, note.midiPitch]);
  if (insertMode) assert.deepEqual(notes, chordInput
    ? [['0', 64], ['0', 67], ['2', 64], ['3', 67]]
    : [['0', 64], ['1', 67], ['3', 64], ['4', 67]]);
  else assert.deepEqual(notes, chordInput
    ? [['0', 64], ['0', 67], ['1', 64], ['2', 67]]
    : [['0', 64], ['1', 67], ['2', 67]]);
});

test('a persistent input caret survives pointer leave and follows the canonical staff position', async t => {
  const h = entryFixture(t), doc = score(note('a') + note('b', 'D'));
  h.controls.cursor = { partId: 'P1', staff: 1, voice: '1', measureIndex: 0, offset: '0' };
  await h.update(doc); h.canvas.refreshEntry?.();
  let caret = h.canvas.element.querySelector<SVGElement>('.score-entry-cursor')!; assert.ok(caret);
  const startX = Number(caret.querySelector('line')!.getAttribute('x1'));
  h.canvas.element.dispatchEvent(new h.dom.window.Event('pointerleave'));
  assert.equal(h.canvas.element.querySelector('.score-entry-cursor'), caret);
  h.controls.cursor.offset = '1'; h.canvas.refreshEntry?.();
  caret = h.canvas.element.querySelector<SVGElement>('.score-entry-cursor')!;
  assert.ok(Number(caret.querySelector('line')!.getAttribute('x1')) > startX);
  h.setActive(false); assert.equal(h.canvas.element.querySelector('.score-entry-cursor'), null);
});

test('pointer pitch entry maps an active octave line and returns to the ordinary staff after its end', async t => {
  const h = entryFixture(t), editor = await createScoreEditor(score(note('shifted', 'C', { octave: 5 }) + note('second', 'D', { octave: 5 }) + note('plain', 'E')));
  const start = { partId: 'P1', measureIndex: 0, offset: '0', staff: 1, voice: '1' };
  await editor.apply([{ type: 'insert-annotation', annotation: { kind: 'octave-shift', start, end: { ...start, offset: '2' }, shift: 'down', size: 8, placement: 'above' } }], 0);
  await h.update(editor.snapshot());
  for (const id of ['shifted', 'plain']) {
    const binding = h.notes().find(note => note.sourceNote.Pitch?.FundamentalNote === (id === 'shifted' ? 0 : 4))!;
    const { x, y } = binding.PositionAndShape.AbsolutePosition;
    h.fire('click', h.head(id), x * 10, y * 10);
  }
  assert.deepEqual(h.hits.map(value => value.kind === 'pitched' ? value.pitch : undefined), [{ step: 'C', octave: 5 }, { step: 'E', octave: 4 }]);
});

test('five-line clefs retain their font glyph and accept the reference pitch at the engraved head', async t => {
  const h = entryFixture(t), outline = new Map<string, string>();
  for (const sign of ['G', 'F', 'C'] as const) for (let line = 1; line <= 5; line++) {
    const octave = sign === 'F' ? 3 : 4;
    const doc = score(note('reference', sign, { octave }), '',
      `<attributes><divisions>4</divisions><clef id="native-clef"><sign>${sign}</sign><line>${line}</line></clef></attributes>`);
    await h.update(doc);
    const measure = h.engine().GraphicSheet.MeasureList[0]![0]! as import('opensheetmusicdisplay').VexFlowMeasure;
    const head = h.notes().find(n => !n.sourceNote.isRest())!;
    const glyph = h.canvas.declarationBindings().glyphs.find(g => g.ids.includes('native-clef'))!;
    const path = glyphCommands(glyph.element.querySelector('path')!);
    if (outline.has(sign)) assert.equal(path, outline.get(sign), sign + line);
    else outline.set(sign, path);
    const y = measure.getVFStave().getYForLine(5 - line);
    assert.equal(head.vfnote[0].getYs()[head.vfnoteIndex], y, sign + line);
    h.fire('click', h.head('reference'), head.PositionAndShape.AbsolutePosition.x * 10, y);
    const target = h.hits.at(-1)!;
    assert.deepEqual(target.kind === 'pitched' && target.pitch, { step: sign, octave });
  }
  assert.equal(new Set(outline.values()).size, 3);
});

test('partial key cancellations keep the lines of the removed accidentals at the barline and inside a measure', async t => {
  const h = entryFixture(t);
  for (const [sign, line, fifths] of [['C', 1, 4], ['G', 3, 4], ['G', 4, -4], ['F', 2, 4], ['C', 5, -4]] as const) {
    const key = (n: number) => `<key><fifths>${n}</fifths></key>`;
    const attributes = `<attributes><divisions>4</divisions>${key(fifths)}<clef><sign>${sign}</sign><line>${line}</line></clef></attributes>`;
    const first = score(note('first'), '', attributes);
    const change = `<attributes>${key(fifths / 2)}</attributes>`;
    const second = `<measure number="2">${change}${note('second')}<attributes>${key(fifths)}</attributes>${note('third')}${change}${note('fourth')}</measure>`;
    await h.update(importScoreDocument(first.xml.replace('</part>', second + '</part>')));
    const measures = h.engine().GraphicSheet.MeasureList.map(row => row[0] as import('opensheetmusicdisplay').VexFlowMeasure);
    type Signature = { accList: { line: number; type: string }[] };
    const startKey = (measure: typeof measures[number]) => measure.getVFStave().getModifiers(undefined, 'keysignatures')[0] as unknown as Signature;
    const original = Array.from(startKey(measures[0]!).accList, accidental => accidental.line);
    const expected = [...original.slice(2).map(line => ({ type: 'n', line })), ...original.slice(0, 2).map(line => ({ type: fifths > 0 ? '#' : 'b', line }))];
    const inline = measures[1]!.staffEntries.flatMap(entry => (entry as import('opensheetmusicdisplay').VexFlowStaffEntry).vfKeys ?? []).at(-1)!;
    for (const signature of [startKey(measures[1]!), (inline as unknown as { keySignature: Signature }).keySignature]) {
      assert.deepEqual(Array.from(signature.accList, ({ type, line }) => ({ type, line })), expected);
    }
  }
});

// VexFlow scales and translates the same font outlines between score symbols.
const glyphCommands = (path: Element) => path.getAttribute('d')!.replace(/[^a-z]/gi, '');

test('octave clefs keep the engraved staff pitch and print the octave number on the selectable clef', async t => {
  const h = entryFixture(t);
  // The time signature supplies reference outlines from VexFlow's music font for 1, 5 and 8.
  for (const [sign, line, shift] of [['C', 3, -1], ['C', 4, 1], ['F', 4, 1], ['G', 2, -2], ['C', 3, 2]] as const) {
    const doc = score(note('middle-c'), '', `<attributes><divisions>4</divisions><time><beats>15</beats><beat-type>8</beat-type></time><clef><sign>${sign}</sign><line>${line}</line><clef-octave-change>${shift}</clef-octave-change></clef></attributes>`);
    await h.update(doc);
    const declarations = inspectScoreDocument(doc).declarations;
    const glyph = (kind: 'clef' | 'time-signature') => h.canvas.declarationBindings().glyphs.find(g =>
      g.ids.includes(declarations.find(d => d.kind === kind)!.id))!.element;
    const numerals = [...glyph('time-signature').querySelectorAll('path')].map(glyphCommands);
    const mark = [...glyph('clef').querySelectorAll('path')].slice(1);
    assert.deepEqual(mark.map(glyphCommands), Math.abs(shift) === 1 ? numerals.slice(2) : numerals.slice(0, 2));
    const head = h.notes().find(n => !n.sourceNote.isRest())!;
    const staveNote = head.vfnote[0] as import('vexflow').Flow.StaveNote;
    assert.equal(staveNote.getKeyProps()[head.vfnoteIndex]!.octave, 4 - shift);
    const { x, y } = head.PositionAndShape.AbsolutePosition;
    h.fire('click', h.head('middle-c'), x * 10, y * 10);
    const entered = h.hits.at(-1)!;
    assert.deepEqual(entered.kind === 'pitched' && entered.pitch, { step: 'C', octave: 4 });
    mark[0]!.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true }));
    assert.deepEqual(h.selections.at(-1), { declarationIds: [declarations.find(d => d.kind === 'clef')!.id] });
  }
});

test('the alternate meter glyph names both written fractions and selects the original declaration', async t => {
  const h = harness(t);
  const dual = '<time id="dual"><beats>2+3</beats><beat-type>8</beat-type><interchangeable><time-relation>equals</time-relation><beats>3+2</beats><beat-type>8</beat-type></interchangeable></time>';
  const doc = score(note('attack'), '', `<attributes><divisions>4</divisions>${dual}<clef><sign>G</sign><line>2</line></clef></attributes>`);
  await h.canvas.update(doc, []);
  const glyph = h.canvas.declarationBindings().glyphs.find(glyph => glyph.ids.includes('dual'))!.element;
  assert.ok(glyph.getAttribute('aria-label')?.includes('(2+3)/8 = (3+2)/8'));
  glyph.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true }));
  assert.deepEqual(h.selections.at(-1), { declarationIds: ['dual'] });
});

test('inline, courtesy and repeated octave clefs retain their printed number and declaration owner', async t => {
  const h = entryFixture(t);
  h.resize(250); h.flushFrames();
  const clef = (sign: string, line: number, shift: number) =>
    `<attributes><clef><sign>${sign}</sign><line>${line}</line><clef-octave-change>${shift}</clef-octave-change></clef></attributes>`;
  const first = score(note('start') + clef('C', 4, -1) + note('next', 'D'), '',
    '<attributes><divisions>4</divisions><clef><sign>G</sign><line>2</line><clef-octave-change>-1</clef-octave-change></clef></attributes>');
  const later = Array.from({ length: 8 }, (_, i) =>
    `<measure number="${i + 2}">${i === 0 ? clef('F', 4, 1) : ''}${note('n' + i)}</measure>`).join('');
  const doc = importScoreDocument(first.xml.replace('</part>', later + '</part>'));
  await h.update(doc);
  const clefs = inspectScoreDocument(doc).declarations.filter(d => d.kind === 'clef');
  const glyphs = (id: string) => h.canvas.declarationBindings().glyphs.filter(g => g.ids.includes(id));
  const nativeEight = glyphCommands(glyphs(clefs[0]!.id)[0]!.element.querySelectorAll('path')[1]!);
  const inline = glyphs(clefs[1]!.id);
  const bass = glyphs(clefs[2]!.id);
  assert.equal(inline.length, 1);
  assert.ok(bass.length > 1);
  for (const glyph of [...inline, ...bass]) {
    const number = glyph.element.querySelectorAll('path')[1]!;
    assert.equal(glyphCommands(number), nativeEight);
    number.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true }));
    assert.deepEqual(h.selections.at(-1), { declarationIds: Array.from(glyph.ids) });
  }
});

test('a repeated staff includes its effective changed clef, and initial clefs select their own authored declarations', async t => {
  const h = entryFixture(t);
  const initial = score(note('start', 'B'));
  const doc = importScoreDocument(initial.xml.replace('</part>', `<measure number="2"><print new-system="yes"/><attributes><clef number="1"><sign>C</sign><line>4</line></clef></attributes>${note('next', 'C')}</measure></part>`));
  await h.update(doc);
  const target = h.notes().find(note => note.sourceNote.SourceMeasure.measureListIndex === 1 && !note.sourceNote.isRest())!;
  const { x, y } = target.PositionAndShape.AbsolutePosition;
  h.fire('click', h.head('next'), x * 10, y * 10);
  assert.deepEqual(h.hits, [{ partId: 'P1', staff: 1, measureIndex: 1, offset: '0', kind: 'pitched', pitch: { step: 'C', octave: 4 } }]);
  const clefs = inspectScoreDocument(doc).declarations.filter(value => value.kind === 'clef' && value.measureIndex === 0);
  const upper = h.canvas.declarationBindings().glyphs.find(glyph => glyph.ids.includes(clefs.find(value => value.staff === 1)!.id))!.element;
  const lower = h.canvas.declarationBindings().glyphs.find(glyph => glyph.ids.includes(clefs.find(value => value.staff === 2)!.id))!.element;
  assert.ok(upper && lower);
  upper.querySelector('path')!.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true }));
  upper.focus();
  lower.focus();
  lower.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  assert.deepEqual(h.selections, [{ declarationIds: [clefs.find(value => value.staff === 1)!.id] }, { declarationIds: [clefs.find(value => value.staff === 2)!.id] }]);
  assert.deepEqual(h.clefs, []);
  assert.equal(h.hits.length, 1);
});

test('TAB entry uses the engraved string positions in a blank measure on the next system', async t => {
  const h = entryFixture(t);
  h.controls.input = { kind: 'tab', string: 1, fret: 7 };
  h.resize(200); h.flushFrames();
  await h.update(importScoreDocument(annotatedScore));
  const measure = h.engine().GraphicSheet.MeasureList[1]![0]! as import('opensheetmusicdisplay').VexFlowMeasure;
  const stave = measure.getVFStave(), group = measure.getSVGGElement();
  assert.equal(h.engine().GraphicSheet.MusicPages[0]!.MusicSystems.indexOf(measure.ParentMusicSystem), 1);
  const x = stave.getNoteStartX() + 1;
  const top = stave.getYForLine(0), bottom = stave.getYForLine(5), spacing = stave.getYForLine(1) - top;
  h.fire('pointermove', group, x, bottom);
  assert.equal(h.preview()?.textContent, '7');
  h.controls.input = { kind: 'tab', string: 1, fret: 11 };
  h.canvas.refreshEntry?.();
  assert.equal(h.preview()?.textContent, '11');
  h.fire('click', group, x, bottom);
  h.fire('click', group, x, top);
  assert.deepEqual(h.hits, [
    { partId: 'P1', staff: 1, measureIndex: 1, offset: '0', kind: 'tab', string: 6, fret: 11 },
    { partId: 'P1', staff: 1, measureIndex: 1, offset: '0', kind: 'tab', string: 1, fret: 11 },
  ]);
  h.fire('pointermove', group, x, bottom + spacing * .6);
  assert.equal(h.preview(), null);
  h.fire('click', group, x, top - spacing * .6);
  assert.equal(h.hits.length, 2);
  h.controls.input = { kind: 'tab', string: 1, fret: -1 };
  h.fire('pointermove', group, x, top);
  assert.equal(h.preview(), null);
  h.fire('click', group, x, top);
  assert.equal(h.hits.length, 2);
  h.controls.input = { kind: 'rest' };
  h.fire('pointermove', group, x, top);
  assert.ok(h.preview()?.querySelector('rect'));
  h.fire('click', group, x, top);
  assert.deepEqual(h.hits.at(-1), { partId: 'P1', staff: 1, measureIndex: 1, offset: '0', kind: 'rest' });
  assert.equal(h.canvas.element.querySelector('[data-clef-part-id]'), null);
});

test('a click on a sliced mixed-meter column returns the canonical measure and offset', async t => {
  const h = entryFixture(t);
  const doc = importScoreDocument(readFileSync('tests/score/support/async-measures/midbar-meter.musicxml', 'utf8'));
  await h.update(doc);
  const column = h.engine().GraphicSheet.MeasureList[1]!.find(m => m.ParentStaff.ParentInstrument.IdString === 'P1')! as import('opensheetmusicdisplay').VexFlowMeasure;
  const stave = column.getVFStave();
  h.fire('click', column.getSVGGElement(), stave.getNoteStartX() + .5, stave.getYForLine(4));
  assert.deepEqual(h.hits, [{ partId: 'P1', staff: 1, measureIndex: 0, offset: '2', kind: 'pitched', pitch: { step: 'E', octave: 4 } }]);
});

test('an engraved tuplet rest takes precedence over the straight note entry grid', async t => {
  const h = entryFixture(t);
  const doc = createScoreDocument({ title: 'Triplet', parts: [{ id: 'P1', name: 'Piano', presetId: 'treble-staff' }], measures: 1, meter: { beats: 4, beatType: 4 } });
  const partId = inspectScoreDocument(doc).parts[0]!.id;
  const editor = await createScoreEditor(doc);
  const change = await editor.apply([{ type: 'create-tuplet', position: { partId, staff: 1, voice: '1', measureIndex: 0, offset: '0' }, actual: 3, normal: 2, unit: { value: 'eighth', dots: 0 } }], 0);
  h.controls.snap = '1/2';
  await h.update(change.document);
  const measure = h.engine().GraphicSheet.MeasureList[0]![0]! as import('opensheetmusicdisplay').VexFlowMeasure;
  const slot = measure.staffEntries.find(entry => Math.abs(entry.relInMeasureTimestamp.RealValue - 1 / 12) < .00001)!;
  const x = slot.PositionAndShape.AbsolutePosition.x * 10, y = measure.getVFStave().getYForLine(4);
  h.fire('pointermove', measure.getSVGGElement(), x, y);
  assert.ok(h.preview()?.querySelector('ellipse'));
  h.fire('click', measure.getSVGGElement(), x, y);
  assert.deepEqual(h.hits, [{ partId, staff: 1, measureIndex: 0, offset: '1/3', kind: 'pitched', pitch: { step: 'E', octave: 4 } }]);
  h.controls.voiceAt = () => '2';
  h.fire('click', measure.getSVGGElement(), x, y);
  assert.notEqual(h.hits.at(-1)?.offset, '1/3');
});

test('entry resolves the clicked staff voice before snapping to its engraved tuplet', async t => {
  const h = entryFixture(t);
  const doc = createScoreDocument({ title: 'Piano triplet', parts: [{ id: 'P1', name: 'Piano', presetId: 'piano' }], measures: 1, meter: { beats: 4, beatType: 4 } });
  const editor = await createScoreEditor(doc);
  const change = await editor.apply([{ type: 'create-tuplet', position: { partId: 'P1', staff: 2, voice: '2', measureIndex: 0, offset: '0' }, actual: 3, normal: 2, unit: { value: 'eighth', dots: 0 } }], 0);
  h.controls.snap = '1/2';
  h.controls.voiceAt = position => String(position.staff);
  await h.update(change.document);
  const measure = h.engine().GraphicSheet.MeasureList[0]!.find(measure => measure.ParentStaff.Id === 2)! as import('opensheetmusicdisplay').VexFlowMeasure;
  const slot = measure.staffEntries.find(entry => Math.abs(entry.relInMeasureTimestamp.RealValue - 1 / 12) < .00001)!;
  h.fire('click', measure.getSVGGElement(), slot.PositionAndShape.AbsolutePosition.x * 10, measure.getVFStave().getYForLine(4));
  assert.deepEqual(h.hits, [{ partId: 'P1', staff: 2, measureIndex: 0, offset: '1/3', kind: 'pitched', pitch: { step: 'G', octave: 2 } }]);
});

test('a quarter-note entry targets an engraved syncopated onset in the chosen voice', async t => {
  const h = entryFixture(t);
  h.controls.voiceAt = () => 'lead';
  await h.update(score(note('pickup', 'B', { duration: 2, type: 'eighth', voice: 'lead' }) + note('syncopated', 'E', { voice: 'lead' })));
  const staffEntry = h.notes().filter(note => !note.sourceNote.isRest())[1]!;
  const { x, y } = staffEntry.PositionAndShape.AbsolutePosition;
  const head = h.head('syncopated');
  h.fire('pointermove', head, x * 10, y * 10);
  const ghost = h.preview()?.querySelector('ellipse');
  assert.ok(ghost);
  assert.ok(Math.abs(Number(ghost.getAttribute('cx')) - x * 10) < .01);
  h.fire('click', head, x * 10, y * 10);
  assert.deepEqual(h.hits, [{ partId: 'P1', staff: 1, measureIndex: 0, offset: '1/2', kind: 'pitched', pitch: { step: 'E', octave: 4 } }]);
});

test('the fourth string of a low TAB preset previews and commits its open and first frets at the same staff position',async t => {
  const h = entryFixture(t);
  const instrumentId = 'score-instrument_low-tab';
  const score = createScoreDocument({
    title:'Contrabass',measures:2,meter:{beats:4,beatType:4},parts:[{id:'P1',instrumentId,instrumentRevision:1}],
    definitions:new Map([[instrumentId,{revision:1,definition:{kind:'tab',name:'Four strings',
      tuning:[{step:'G',octave:2},{step:'D',octave:2},{step:'A',octave:1},{step:'C',alter:-1,octave:0}]}}]]),
  });
  await h.update(score);
  const measure = h.engine().GraphicSheet.MeasureList[1]![0]! as import('opensheetmusicdisplay').VexFlowMeasure;
  const stave = measure.getVFStave(), group = measure.getSVGGElement();
  assert.equal(stave.getNumLines(),4);
  const x = stave.getNoteStartX()+1, y = stave.getYForLine(3);
  for (const fret of [0,1]) {
    h.controls.input = {kind:'tab',string:1,fret};
    h.fire('pointermove',group,x,y);
    assert.equal(h.preview()?.textContent,String(fret));
    h.fire('click',group,x,y);
    assert.deepEqual(h.hits.at(-1),{partId:'P1',staff:1,measureIndex:1,offset:'0',kind:'tab',string:4,fret});
  }
});

test('an engraved TAB string accepts the same fifth fret from a fingering or written pitch', async t => {
  const h = entryFixture(t);
  h.resize(200); h.flushFrames();
  const xml = annotatedScore.replace('<tuning-step>B</tuning-step>', '<tuning-step>B</tuning-step><tuning-alter>0.1</tuning-alter>')
    .replace('</staff-details>', '<capo>1</capo></staff-details><transpose><diatonic>0</diatonic><chromatic>0.1</chromatic></transpose>');
  await h.update(importScoreDocument(xml));
  const measure = h.engine().GraphicSheet.MeasureList[1]![0]! as import('opensheetmusicdisplay').VexFlowMeasure;
  const stave = measure.getVFStave(), group = measure.getSVGGElement();
  const x = stave.getNoteStartX() + 1, y = stave.getYForLine(1);
  for (const input of [{kind:'tab',string:2,fret:5},{kind:'pitched',pitch:{step:'F',octave:4}}] as const) {
    h.controls.input = input;
    h.fire('pointermove', group, x, y);
    assert.equal(h.preview()?.textContent, '5');
    h.fire('click', group, x, y);
    assert.deepEqual(h.hits.at(-1), {partId:'P1',staff:1,measureIndex:1,offset:'0',...input,string:2});
  }
});

test('TAB pointer entry uses visible written pitch on the clicked string', async t => {
  const h = entryFixture(t);
  Object.assign(h.controls, { input: { kind: 'pitched', pitch: { step: 'C', octave: 4 } } });
  await h.update(importScoreDocument(annotatedScore));
  const measure = h.engine().GraphicSheet.MeasureList[1]![0]! as import('opensheetmusicdisplay').VexFlowMeasure;
  const stave = measure.getVFStave(), group = measure.getSVGGElement();
  const x = stave.getNoteStartX() + 1, y = stave.getYForLine(3);
  h.fire('pointermove', group, x, y);
  assert.equal(h.preview()?.textContent, '10');
  h.fire('click', group, x, y);
  assert.deepEqual(h.hits.at(-1), { partId: 'P1', staff: 1, measureIndex: 1, offset: '0', kind: 'pitched', pitch: { step: 'C', octave: 4 }, string: 4 });
});

test('later explicit clefs and their repeated glyphs do not edit the initial declaration', async t => {
  const h = entryFixture(t); h.resize(430); h.flushFrames();
  const first = score(note('first', 'B'));
  const later = Array.from({ length: 15 }, (_, i) => {
    const number = i + 2;
    const clef = number === 2 ? '<attributes><clef><sign>C</sign><line>4</line></clef></attributes>'
      : number === 4 ? '<attributes><clef><sign>G</sign><line>2</line></clef></attributes>' : '';
    return `<measure number="${number}"><print new-system="yes"/>${clef}${note('n'+number, 'B')}</measure>`;
  }).join('');
  const document = importScoreDocument(first.xml.replace('</part>', later + '</part>'));
  await h.update(document);
  const clefs = inspectScoreDocument(document).declarations.filter(value => value.kind === 'clef' && value.staff === 1);
  const firstClef = h.canvas.declarationBindings().glyphs.find(glyph => glyph.ids.includes(clefs[0]!.id))!.element;
  firstClef.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true }));
  assert.deepEqual(h.selections, [{ declarationIds: [clefs[0]!.id] }]);
  const laterMeasure = h.engine().GraphicSheet.MeasureList.flat().find(measure =>
    measure.ParentStaff.Id === 1 && measure.parentSourceMeasure.measureListIndex > 3
      && measure.getSVGGElement()?.querySelector('.vf-clef'))!;
  const repeated = laterMeasure.getSVGGElement().querySelector<SVGElement>('.vf-clef')!;
  assert.ok(repeated);
  repeated.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true }));
  assert.deepEqual(h.selections, [{ declarationIds: [clefs[0]!.id] }, { declarationIds: [clefs.at(-1)!.id] }]);
  assert.deepEqual(h.clefs, []);
});

test('nested bracket glyphs dispatch the selected canonical group independently',async t=>{
  const h=harness(t);
  const editor=await createScoreEditor(createScoreDocument({title:'Groups',parts:[{id:'P',name:'Part',presetId: 'treble-staff'}],measures:1,meter:{beats:4,beatType:4}}));
  const position={partId:'P',measureIndex:0,offset:'0',voice:'1',staff:1};
  const outer=(await editor.apply([{type:'create-tuplet',position,actual:5,normal:4,unit:{value:'eighth',dots:0}}],0)).tupletSelection!;
  const inner=(await editor.apply([{type:'create-tuplet',position,actual:3,normal:2,unit:{value:'16th',dots:0}}],1)).tupletSelection!;
  await h.canvas.update(editor.snapshot(),[],{});
  for(const id of [outer,inner]){
    const bracket=h.canvas.element.querySelector<SVGElement>(`[data-tuplet-id="${id}"]`);
    assert.ok(bracket, 'engraved bracket '+(id===inner?'inner':'outer'));
    bracket.dispatchEvent(new h.dom.window.MouseEvent('click',{bubbles:true}));
    assert.deepEqual(h.selections.at(-1),{tupletId:id});
  }
});

test('pointer fallback previews and commits the nested subdivision between engraved onsets',async t=>{
  const h=entryFixture(t),editor=await createScoreEditor(createScoreDocument({title:'Tuplet grid',parts:[{id:'P',name:'Part',presetId: 'treble-staff'}],measures:1,meter:{beats:4,beatType:4}}));
  const start={partId:'P',staff:1,voice:'1',measureIndex:0,offset:'0'},position={...start,offset:'2/5'};
  await editor.apply([{type:'create-tuplet',position:start,actual:5,normal:4,unit:{value:'eighth',dots:0}}],0);
  await editor.apply([{type:'create-tuplet',position,actual:3,normal:2,unit:{value:'16th',dots:0}}],1);
  await editor.apply([{type:'insert-event',position,duration:{value:'eighth',dots:0},content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'D',octave:4}}]}}],2);
  h.controls.snap='1/4';await h.update(editor.snapshot());
  const bar=h.engine().GraphicSheet.MeasureList[0]![0]! as import('opensheetmusicdisplay').VexFlowMeasure;
  const xAt=(beat:number)=>bar.staffEntries.find(e=>Math.abs(e.relInMeasureTimestamp.RealValue*4-beat)<1e-6)!.PositionAndShape.AbsolutePosition.x*10;
  const left=xAt(2/5),right=xAt(2/3),x=(left+right)/2,y=bar.getVFStave().getYForLine(4);
  assert.ok(right-left>15);
  h.fire('pointermove',bar.getSVGGElement(),x,y);
  const ghost=h.preview()?.querySelector('ellipse');assert.ok(ghost);
  assert.ok(Math.abs(Number(ghost.getAttribute('cx'))-x)<.1);
  h.fire('click',bar.getSVGGElement(),x,y);assert.equal(h.hits.at(-1)?.offset,'8/15');
});

function restingPart() {
  const meter=attributes.replace('<staves>2</staves>','').replace('<clef number="2"><sign>F</sign><line>4</line></clef>','');
  const bars=Array.from({length:4},(_,i)=>`<measure number="${11+i}">${i===0?meter.replace('</attributes>','<measure-style><multiple-rest>3</multiple-rest></measure-style></attributes>'):''}${i===3?note('next','D',{duration:16,type:'whole'}):`<note id="r${i}"><rest measure="yes"/><duration>16</duration><voice>1</voice></note>`}</measure>`).join('');
  return importScoreDocument('<score-partwise><part-list><score-part id="P1"><part-name>Flute</part-name></score-part></part-list><part id="P1">'+bars+'</part></score-partwise>');
}
test('OSMD folded rests have a named range, leave later heads editable, and unfold before pointer entry',async t=>{
  const h=entryFixture(t), doc=restingPart();
  await h.update(doc);
  assert.deepEqual(Array.from(h.canvas.unresolvedNotes(),n=>n.id),[]);
  assert.ok(h.head('next'));
  const target=()=>h.canvas.element.querySelector<SVGElement>('.vf-multirest[role="button"]')!;
  assert.match(target().getAttribute('aria-label')!,/11–13/);
  for (const activation of ['click','Enter',' ']) {
    const glyph=target();
    glyph.dispatchEvent(activation==='click'?new h.dom.window.MouseEvent('click',{bubbles:true}):new h.dom.window.KeyboardEvent('keydown',{key:activation,bubbles:true,cancelable:true}));
    await h.canvas.update(doc,[]);
    assert.equal(target(),null); assert.equal(h.hits.length,0);assert.ok(h.head('r1'));assert.ok(h.head('r2'));
    await h.canvas.setRestExpansion!(false);
  }
  const pos={partId:'P1',staff:1,voice:'1',measureIndex:2,offset:'0'};
  h.canvas.revealPosition?.(pos); await h.canvas.update(doc,[]); h.connectCoordinates();
  for (const measureIndex of [1,2]) {
    const bar=h.engine().GraphicSheet.MeasureList[measureIndex]![0]! as import('opensheetmusicdisplay').VexFlowMeasure;
    const stave=bar.getVFStave();
    h.fire('click',bar.getSVGGElement(),stave.getNoteStartX()+.1,stave.getYForLine(4));
    assert.deepEqual(h.hits.at(-1),{partId:'P1',staff:1,measureIndex,offset:'0',kind:'pitched',pitch:{step:'E',octave:4}});
  }
});
test('rest expansion from the Score menu and exact position fields edits the requested canonical bar',async t=>{
  const h=await interactiveWorkspace(t,restingPart()), root=h.workspace.element;
  const expand=h.button('[data-label="Expand multi-measure rests"]');
  assert.equal(expand.disabled,false); assert.equal(expand.getAttribute('aria-checked'),'false');
  expand.click(); await h.workspace.whenIdle();
  assert.equal(expand.getAttribute('aria-checked'),'true'); assert.ok(root.querySelector('[data-note-id="r1"]'));
  expand.click(); await h.workspace.whenIdle();
  assert.equal(expand.getAttribute('aria-checked'),'false'); assert.ok(root.querySelector('.vf-multirest'));
  root.querySelector('[data-note-id="next"]')!.dispatchEvent(new h.dom.window.MouseEvent('click',{bubbles:true}));
  await h.workspace.whenIdle();
  h.button('[data-label="Note input"]').click(); await h.workspace.whenIdle();
  const folded=root.querySelector<SVGElement>('[data-rest-range]')!;
  folded.dispatchEvent(new h.dom.window.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  await h.workspace.whenIdle();assert.equal(h.calls.length,0);assert.ok(root.querySelector('[data-note-id="r0"]'));
  expand.click(); await h.workspace.whenIdle();
  const measure=root.querySelector<HTMLInputElement>('[name=cursor-measure]')!;
  for (const target of [1,2]) {
    measure.value=String(target+1); measure.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
    await h.workspace.whenIdle();
    assert.ok(root.querySelector('[data-note-id="r'+target+'"]'));assert.equal(h.calls.length,target-1);
    const score=root.querySelector<HTMLElement>('.score-canvas-scroll')!;
    score.dispatchEvent(new h.dom.window.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
    await h.workspace.whenIdle();
    assert.ok(inspectScoreDocument(h.editor.snapshot()).notes.some(n=>n.kind==='pitched' && n.measureIndex===target && n.partId==='P1'));
  }
});

test('note find unfolds the actual OSMD rest and focuses the requested measure without an edit', async t => {
  const h = await interactiveWorkspace(t, restingPart()), root = h.workspace.element;
  const canvas = root.querySelector<HTMLElement>('.score-canvas-scroll')!;
  assert.ok(root.querySelector('.vf-multirest'));
  canvas.focus();
  canvas.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true }));
  const value = root.querySelector<HTMLSelectElement>('[name=score-find-value]')!;
  value.value = 'bar-rest'; value.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  h.button('[data-score-find-action=previous]').click();
  await h.workspace.whenIdle();
  assert.equal(root.querySelector('.vf-multirest'), null);
  const rest = root.querySelector('[data-note-id="r2"]');
  assert.ok(rest);
  assert.equal(h.dom.window.document.activeElement, rest);
  assert.equal(rest.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(Array.from(h.workspace.selection()), ['r2']);
  assert.deepEqual(h.calls, []);
  assert.equal(h.editor.snapshot().revision, 0);
});

test('ordinary and find selections survive consecutive arrow edits and history on the real canvas', async t => {
  const tied = (type: 'start' | 'stop') => `<tie type="${type}"/><notations><tied type="${type}"/></notations>`;
  const doc = score(note('head', 'C', { duration: 8, type: 'half', extra: tied('start') })
    + note('tail', 'C', { duration: 2, type: 'eighth', extra: tied('stop') })
    + note('other', 'A', { duration: 8, type: 'half' }) + note('outside', 'E', { duration: 2, type: 'eighth' }),
  '', attributes.replace('<beats>4</beats>', '<beats>5</beats>'));

  for (const origin of ['canvas', 'find']) {
    const h = await interactiveWorkspace(t, doc), root = h.workspace.element, window = h.dom.window;
    Object.defineProperty(window.document, 'hasFocus', { value: () => true });
    const head = (id: string) => root.querySelector<SVGElement>(`[data-note-id="${id}"]`)!;
    const key = (target: Element, key: string, args: KeyboardEventInit = {}) => target.dispatchEvent(
      new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...args }));
    if (origin === 'canvas') {
      head('head').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      head('other').dispatchEvent(new window.MouseEvent('click', { bubbles: true, ctrlKey: true }));
      head('head').focus();
    } else {
      const canvas = root.querySelector<HTMLElement>('.score-canvas-scroll')!;
      canvas.focus(); key(canvas, 'f', { ctrlKey: true });
      const value = root.querySelector<HTMLSelectElement>('[name=score-find-value]')!;
      value.value = 'half'; value.dispatchEvent(new window.Event('change', { bubbles: true }));
      h.button('[data-score-find-action=select]').click();
    }
    await h.workspace.whenIdle();
    function verify(semitones: number) {
      assert.deepEqual([...h.workspace.selection()], ['head', 'tail', 'other'], origin);
      assert.deepEqual(Array.from(root.querySelectorAll('[data-note-id][aria-pressed=true]'), node => node.getAttribute('data-note-id')), ['head', 'tail', 'other'], origin);
      assert.equal(window.document.activeElement, head('head'), origin);
      const pitches = inspectScoreDocument(h.editor.snapshot()).notes.map(note => note.midiPitch);
      assert.deepEqual(pitches, [60 + semitones, 60 + semitones, 69 + semitones, 64], origin);
    }
    verify(0);
    for (const semitones of [1, 2]) {
      key(window.document.activeElement!, 'ArrowUp'); await h.workspace.whenIdle();
      verify(semitones);
    }
    assert.deepEqual(h.calls.map(call => call.edits.map(edit => 'noteId' in edit ? edit.noteId : null)),
      [['head', 'other'], ['head', 'other']]);
    for (const [action, semitones] of [['Undo', 1], ['Undo', 0], ['Redo', 1], ['Redo', 2]] as const) {
      h.button(`[data-icon-label=${action}]`).click(); await h.workspace.whenIdle();
      verify(semitones);
    }
  }
});

test('localized cue names follow note-state edits on real SVG heads',async t=>{
  const h=harness(t),editor=await createScoreEditor(restingPart());
  Object.assign(h.dom.window,{LiveSmithI18n:{t:(label:string)=>label==='Cue note'?'提示音符':label}});
  await h.canvas.update(editor.snapshot(),[]);
  const ordinary=h.head('next').getAttribute('aria-label')!;
  const enabled=await editor.apply([{type:'set-cue',enabled:true,noteId:'next'}],0);
  await h.canvas.update(enabled.document,[]);
  assert.equal(h.head('next').getAttribute('aria-label'),ordinary+' · 提示音符');
  await editor.undo(1);await h.canvas.update(editor.snapshot(),[]);
  assert.equal(h.head('next').getAttribute('aria-label'),ordinary);
});

test('engraving empty and forward-only 3/4 measures keeps the OSMD clock, numbering and later note identity',async t=>{
  const h=harness(t), source=restingPart();
  const xml=source.xml.replace('<beats>4</beats>','<beats>3</beats>').replace(/<note id="r0"[\s\S]*?<\/note>/u,'')
    .replace(/<note id="r1"[\s\S]*?<\/note>/u,'<forward><duration>12</duration></forward>').replaceAll('<duration>16</duration>','<duration>12</duration>');
  const doc=importScoreDocument(xml);await h.canvas.update(doc,[]);
  assert.ok(h.canvas.element.querySelector('.vf-multirest'));assert.ok(h.head('next'));
  const measures=h.globals.scoreEngines.at(-1)!.Sheet.SourceMeasures;
  assert.deepEqual(Array.from(measures,m=>m.Duration.RealValue),[.75,.75,.75,.75]);
  assert.deepEqual(Array.from(measures,m=>m.MeasureNumber),[1,2,3,4]);
  assert.deepEqual(inspectScoreDocument(doc).notes.map(n=>n.id),['r2','next']);
  await h.canvas.setRestExpansion!(true);assert.ok(h.head('r2'));assert.ok(h.head('next'));
  assert.deepEqual(Array.from(h.canvas.element.querySelectorAll('[data-note-id]'),n=>n.getAttribute('data-note-id')),['r2','next']);
});

test('silent multi-voice movement retains OSMD duration and numbering folded and expanded',async t=>{
  const h=harness(t), movement='<forward><duration>12</duration></forward><backup><duration>12</duration></backup><forward><duration>12</duration></forward>';
  const doc=importScoreDocument(restingPart().xml.replace('<beats>4</beats>','<beats>3</beats>').replace(/<note id="r[01]"[\s\S]*?<\/note>/gu,movement).replaceAll('<duration>16</duration>','<duration>12</duration>'));
  await h.canvas.update(doc,[]);
  for (const expanded of [false,true]) {
    await h.canvas.setRestExpansion!(expanded);
    const measures=h.globals.scoreEngines.at(-1)!.Sheet.SourceMeasures;
    assert.deepEqual(Array.from(measures,m=>[m.MeasureNumber,m.Duration.RealValue]),[[1,.75],[2,.75],[3,.75],[4,.75]]);
    assert.equal(!!h.canvas.element.querySelector('.vf-multirest'),!expanded);
    assert.ok(h.head('next')); assert.deepEqual(Array.from(h.canvas.unresolvedNotes(),n=>n.id),[]);
  }
});

test('a direction-only first bar preserves printed words, OSMD timing, numbering and later note identity in both rest views',async t=>{
  const h=harness(t);
  const text='<direction><direction-type><words>Dolce</words></direction-type></direction>';
  const xml=restingPart().xml.replace('<beats>4</beats>','<beats>3</beats>').replace('<measure-style><multiple-rest>3</multiple-rest></measure-style>','')
    .replace(/<note id="r0"[\s\S]*?<\/note>/u,text).replaceAll('<duration>16</duration>','<duration>12</duration>')
    .replace('<measure number="12">','<measure number="12"><attributes><measure-style><multiple-rest>2</multiple-rest></measure-style></attributes>');
  const doc=importScoreDocument(xml); await h.canvas.update(doc,[]);
  for (const expanded of [false,true]) {
    await h.canvas.setRestExpansion!(expanded);
    const measures=h.globals.scoreEngines.at(-1)!.Sheet.SourceMeasures;
    assert.deepEqual(Array.from(measures,m=>[m.MeasureNumber,m.Duration.RealValue]),[[1,.75],[2,.75],[3,.75],[4,.75]]);
    assert.equal(!!h.canvas.element.querySelector('.vf-multirest'),!expanded);
    assert.ok(h.head('next')); assert.ok(h.canvas.element.querySelector('svg')!.textContent!.includes('Dolce'));
    const words=inspectScoreDocument({xml:prepareScoreEngraving(doc.xml,expanded).xml}).annotations.find(a=>a.kind==='words');
    assert.equal(words?.position.measureIndex,0);assert.equal(words?.position.offset,'0');
  }
});

test('expanding a focused rest follows its measure while respecting focus moved to another control',async t=>{
  const h=harness(t), window=h.dom.window, document=window.document;
  const xml=restingPart().xml.replace('<measure-style><multiple-rest>3</multiple-rest></measure-style>','')
    .replace('<measure number="12">','<measure number="12"><attributes><measure-style><multiple-rest>2</multiple-rest></measure-style></attributes>');
  const score=importScoreDocument(xml), outside=document.createElement('button');
  outside.textContent='Export';document.body.append(outside);
  Object.defineProperty(document,'hasFocus',{value:()=>true});
  await h.canvas.update(score,[]);
  for (const requestNote of [false,true]) for (const destination of ['outside','head','body','stay','render-detach']) {
    await h.canvas.setRestExpansion!(false);
    const range=h.canvas.element.querySelector<SVGElement>('[data-rest-range]')!;
    range.focus();assert.equal(document.activeElement,range);
    const gate=Promise.withResolvers<void>(),started=Promise.withResolvers<void>();
    h.globals.scoreLoadGate=gate.promise;h.globals.scoreLoadStarted=()=>started.resolve();
    if (requestNote) h.canvas.focusNote?.('r2');
    else range.dispatchEvent(new window.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
    await started.promise;
    if (destination==='outside') outside.focus();
    if (destination==='head') h.head('next').focus();
    if (destination==='body') { range.blur(); assert.equal(document.activeElement,document.body); }
    if (destination==='render-detach') h.globals.scoreRenderStarting=()=>range.dispatchEvent(new window.FocusEvent('focusout',{bubbles:true}));
    gate.resolve();await h.canvas.update(score,[]);
    delete h.globals.scoreRenderStarting;
    const expected=destination==='outside'?outside:destination==='body'?document.body:h.head(destination==='head'?'next':requestNote?'r2':'r1');
    assert.equal(range.isConnected,false);
    assert.equal(document.activeElement,expected, `focus destination ${destination}, programmatic request ${requestNote}`);
  }
});

test('a concert-pitch staff with an octave line draws, labels and accepts the same paper pitch', async t => {
  const attributes = '<attributes><divisions>4</divisions><key><fifths>2</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef><transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes>';
  const doc = score(note('first','C',{octave:5}) + note('second','D',{octave:5}) + note('outside','D'), '', attributes);
  const editor = await createScoreEditor(doc);
  const start = {partId:'P1', measureIndex:0, offset:'0', voice:'1', staff:1};
  await editor.apply([{type:'insert-annotation', annotation:{kind:'octave-shift', start, end:{...start,offset:'2'}, shift:'down', size:8, placement:'above'}}],0);
  const h = await interactiveWorkspace(t, editor.snapshot());
  const head = () => h.workspace.element.querySelector<SVGElement>('[data-note-id=first]')!;
  const point = () => h.notes().filter(n => n.sourceNote.Pitch)[0]!.PositionAndShape.AbsolutePosition;
  h.clickHead('first', point().x, point().y); await h.workspace.whenIdle();
  const writtenY = point().y; assert.match(head().getAttribute('aria-label')!, /C4/);
  h.button('[data-pitch-view=concert]').click(); await h.workspace.whenIdle(); h.connectCoordinates();
  assert.match(head().getAttribute('aria-label')!, /B♭3/);
  assert.equal(head().getAttribute('aria-pressed'), 'true'); assert.ok(point().y > writtenY);
  assert.equal(h.workspace.element.querySelector<HTMLInputElement>('[name=octave]')!.value, '3');
  const [first, second] = h.notes().filter(n => n.sourceNote.Pitch).map(n => n.PositionAndShape.AbsolutePosition);
  h.button('[data-label="Note input"]').click();
  const accidental = h.workspace.element.querySelector<HTMLSelectElement>('[name=accidental]')!;
  accidental.value = '0'; accidental.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
  h.clickHead('first', first!.x, second!.y); await h.workspace.whenIdle();
  const inserted = inspectScoreDocument(h.editor.snapshot()).notes.find(n => n.at === '0' && !n.grace)!;
  assert.deepEqual([inserted.pitch?.step, inserted.pitch?.octave, inserted.midiPitch], ['D',5,72]);
});


test('paper entry completes a blank source destination using the clicked string or staff pitch', async t => {
  const doc = createScoreDocument({title:'Duo', parts:[{id:'G',name:'Guitar',presetId: 'guitar-tab'},{id:'P',name:'Piano',presetId: 'treble-staff'}], measures:2, meter:{beats:4,beatType:4}});
  const editor = await createScoreEditor(doc), id = inspectScoreDocument(doc).notes.find(note => note.partId === 'G')!.id;
  await editor.apply([{type:'set-tab',noteId:id,string:2,fret:3}],0);
  for (const partId of ['G','P']) {
    const h = await interactiveWorkspace(t,editor.snapshot()), root=h.workspace.element;
    h.workspace.update({document:{...h.editor.documentView(),sourceFingerings:{[id]:{sourceId:'guitar',localNoteId:'held',measureIndex:0,staff:1}}},canUndo:false,canRedo:false});
    await h.workspace.whenIdle();
    const head = root.querySelector<SVGElement>('[data-note-id="'+id+'"]')!;
    head.focus(); head.dispatchEvent(new h.dom.window.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
    await h.workspace.whenIdle(); h.button('[data-label="Note input"]').click();
    const click = (part: string, line: number) => {
      const measure = h.globals.scoreEngines.at(-1)!.GraphicSheet.MeasureList[1]!.find(m => m?.ParentStaff.ParentInstrument.IdString === part)! as import('opensheetmusicdisplay').VexFlowMeasure;
      const stave = measure.getVFStave();
      measure.getSVGGElement().dispatchEvent(new h.dom.window.MouseEvent('click',{bubbles:true,clientX:stave.getNoteStartX()+1,clientY:stave.getYForLine(line)}));
    };
    click('G',0); await h.workspace.whenIdle(); assert.deepEqual(h.calls,[]);
    if (partId === 'G') {
      const fret = root.querySelector<HTMLInputElement>('[name=fret]')!;
      fret.value='0'; fret.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));
    }
    click(partId,partId==='G'?1:4); await h.workspace.whenIdle();
    const result = inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.partId===partId && note.measureIndex===1 && note.kind==='pitched')!;
    assert.equal(h.calls.length,1,partId);
    if (partId==='G') assert.deepEqual(result.tab,{string:2,fret:0});
    else assert.equal(result.midiPitch,64);
  }
});

test('standalone TAB stems follow their exact event selection and restore the original strokes', async t => {
  const attributes = '<attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>TAB</sign><line>5</line></clef><staff-details><staff-lines>6</staff-lines></staff-details></attributes>';
  const tab = (string: number, fret: number) => '<notations><technical><string>'+string+'</string><fret>'+fret+'</fret></technical></notations>';
  const doc = score(note('low','D',{extra:tab(2,3)}) + note('high','G',{chord:true,extra:tab(1,3)}) + note('next','E',{extra:tab(1,0)}),'',attributes);
  const h = harness(t); await h.canvas.update(doc,[]);
  const stem = (id: string) => h.head(id).closest('.vf-tabnote')!.querySelector<SVGElement>(':scope > .vf-stem')!;
  const first = stem('low'), other = stem('next');
  assert.equal(stem('high'),first); assert.notEqual(first,other);
  const original = [first,other].map(node => node.getAttribute('style'));
  await h.canvas.update(doc,['high']);
  assert.equal(first.style.stroke,'rgb(255, 159, 26)',first.outerHTML); assert.equal(other.getAttribute('style'),original[1]);
  await h.canvas.update(doc,['next']);
  assert.equal(first.getAttribute('style'),original[0]); assert.equal(other.style.stroke,'rgb(255, 159, 26)');
  await h.canvas.update(doc,[]); assert.deepEqual([first,other].map(node => node.getAttribute('style')),original);
});

test('marked note heads refresh source fingering titles and labels in place across metadata and locale changes', async t => {
  const tab = '<notehead parentheses="yes">normal</notehead><notations><technical><string>2</string><fret>3</fret></technical></notations>';
  const doc = score(note('fragment','D',{extra:tab}) + note('ordinary','D',{extra:tab}));
  const h = harness(t), page = h.dom.window.document;
  Object.assign(h.dom.window, {LiveSmithI18n:{t:(text:string, values:Record<string,string>={}) => Object.entries(values).reduce((s,[k,v]) => s.replaceAll('{'+k+'}',v),page.documentElement.lang==='zh-CN'?uiCatalogs['zh-CN'][text]??text:text)}});
  await h.canvas.update(doc,['fragment']);
  const head = h.head('fragment'), original = head.getAttribute('aria-label')!, renders = h.globals.scoreRenders;
  const authorTitle = page.createElementNS('http://www.w3.org/2000/svg','title'); authorTitle.textContent='Original'; head.append(authorTitle); head.focus();
  const marked = {...doc, sourceFingerings:{fragment:{sourceId:'guitar',localNoteId:'source-note',measureIndex:0,staff:1}}};
  await h.canvas.update(marked,['fragment']);
  assert.equal(head.getAttribute('aria-label'), original+' · Source fingering · string 2, fret 3');
  assert.deepEqual(Array.from(head.querySelectorAll('title'), n=>n.textContent),['Source fingering · string 2, fret 3','Original']);
  assert.doesNotMatch(h.head('ordinary').getAttribute('aria-label')!,/Source fingering/);
  page.documentElement.lang='zh-CN'; await h.canvas.update(marked,['fragment']);
  assert.match(head.getAttribute('aria-label')!,/来源指法 · 2 弦 3 品$/);
  assert.equal(head.querySelector('title')!.textContent,'来源指法 · 2 弦 3 品');
  await h.canvas.update(doc,['fragment']);
  assert.equal(head.querySelector('title'), authorTitle); assert.doesNotMatch(head.getAttribute('aria-label')!,/来源指法/);
  assert.equal(page.activeElement,head); assert.equal(h.head('fragment'),head); assert.equal(h.globals.scoreRenders,renders);
});

test('engraved note names track locale and music while the selected head stays accessible', async t => {
  const h = harness(t), doc = chord(), editor = await createScoreEditor(doc);
  const runtime = readFileSync('src/ui/client/i18n.script.html', 'utf8').replace('__UI_I18N__', serializeUiI18nData());
  h.dom.window.eval(runtime + '\nwindow.LiveSmithI18n.configure("en");');
  await h.canvas.update(editor.documentView(), ['upper']);
  assert.match(h.head('upper').getAttribute('aria-label')!, /Measure.*G4/);
  h.dom.window.eval('window.LiveSmithI18n.configure("zh-CN");'); await h.canvas.update(editor.documentView(), ['lower']);
  assert.match(h.head('upper').getAttribute('aria-label')!, /小节.*G4/);
  assert.equal(h.head('upper').getAttribute('aria-pressed'), 'false'); assert.equal(h.head('lower').getAttribute('aria-pressed'), 'true');
  await editor.apply([{type:'set-pitch',noteId:'upper',pitch:{step:'B',alter:-1,octave:4}}],0);
  await h.canvas.update(editor.documentView(),['upper']);
  assert.match(h.head('upper').getAttribute('aria-label')!, /小节.*B♭4/);
  assert.equal(h.head('upper').getAttribute('aria-pressed'),'true');
});

test('two separated eighths retain individual flags across reopen and auto-beam again on reset',async t=>{
  const eighth=(id:string)=>note(id,'D',{type:'eighth',duration:2});
  const editor=await createScoreEditor(score(eighth('a')+eighth('b')+eighth('c')+eighth('d')));
  const h=harness(t), owners=()=>Array.from(h.notes()).map(n=>(n.vfnote[0] as unknown as {beam?:{getNotes():unknown[]}}).beam?.getNotes().length ?? 0);
  await h.canvas.update(editor.documentView(),[]);
  assert.deepEqual(owners(),[2,2,2,2]);
  await editor.apply([{type:'set-beaming',noteIds:['a','b'],change:{kind:'split-primary',beforeNoteId:'b'}}],0);
  await h.canvas.update(importScoreDocument(editor.documentView().xml),[]);
  const flags=()=>Array.from(h.notes()).map(n=>!!n.getFlagSVG());
  assert.deepEqual(owners(),[0,0,2,2]); assert.deepEqual(flags(),[true,true,false,false]);
  h.resize(680); await h.canvas.update(editor.documentView(),[]);
  assert.deepEqual(owners(),[0,0,2,2]); assert.deepEqual(flags(),[true,true,false,false]);
  await editor.undo(1); await h.canvas.update(editor.documentView(),[]); assert.deepEqual(owners(),[2,2,2,2]);
  await editor.redo(2); await h.canvas.update(editor.documentView(),[]); assert.deepEqual(flags(),[true,true,false,false]);
  await editor.apply([{type:'set-beaming',noteIds:['a','b'],change:{kind:'auto'}}],3);
  await h.canvas.update(editor.documentView(),[]); assert.deepEqual(owners(),[2,2,2,2]);
});

test('written third-level breaks leave the sixteenth beam continuous and a secondary single draws its forward hook', async t=>{
  const primary=['begin','continue','continue','end'], tertiary=['begin','end','begin','end'];
  const source=score(primary.map((v,i)=>note('n'+i,'C',{duration:1,type:'32nd',extra:'<beam>'+v+'</beam><beam number="2">'+v+'</beam><beam number="3">'+tertiary[i]+'</beam>'})).join(''),'',attributes.replace('<divisions>4','<divisions>8'));
  const editor=await createScoreEditor(source), h=harness(t);
  await h.canvas.update(editor.documentView(),[]);
  const paths=()=>Array.from(h.notes(),n=>Array.from(n.getBeamSVGs(),e=>e.matches('path')?e:e.querySelector('path')!));
  assert.deepEqual(paths().map(a=>a.length),[3,0,1,0]);
  await editor.apply([{type:'set-beaming',noteIds:['n0','n1','n2','n3'],change:{kind:'split-secondary',beforeNoteId:'n1'}}],0);
  await h.canvas.update(editor.documentView(),[]);
  assert.deepEqual(paths().map(a=>a.length),[3,2,1,0]);
  for(const hook of paths()[0]!.slice(1)) {
    const points=hook.getAttribute('d')!.match(/-?[\d.]+/g)!.map(Number);
    assert.ok(points[4]!>points[0]!,'a forward partial beam extends to the right of its starting stem');
  }
});

test('loading explicit flags scopes the temporary auto-beam setting to the score and restores it after a rejected load',async t=>{
  const notes=note('a','C',{type:'eighth',duration:2})+note('b','D',{type:'eighth',duration:2});
  const editor=await createScoreEditor(score(notes));
  await editor.apply([{type:'set-beaming',noteIds:['a','b'],change:{kind:'split-primary',beforeNoteId:'b'}}],0);
  let reject!: (reason:Error)=>void;
  const gate=new Promise<void>((_,no)=>{reject=no;});
  const waiting=harness(t,{},gate), other=harness(t);
  const loading=waiting.canvas.update(editor.documentView(),[]);
  await waiting.started;
  await other.canvas.update(score(notes),[]);
  assert.equal(other.globals.scoreEngines[0]!.EngravingRules.AutoBeamNotes,true);
  assert.equal(waiting.globals.scoreEngines[0]!.EngravingRules.AutoBeamNotes,false);
  reject(new Error('Load interrupted')); await assert.rejects(loading,/Load interrupted/);
  assert.equal(waiting.globals.scoreEngines[0]!.EngravingRules.AutoBeamNotes,true);
});

test('tertiary breaks follow the XML beam carrier of a chord with a higher leading pitch through reflow',async t=>{
  const group=['begin','continue','continue','end'], split=['begin','end','begin','end'];
  const xml=score(group.map((v,i)=>note('g'+i,'G',{duration:1,type:'32nd',extra:'<beam number="01">'+v+'</beam><beam number="02">'+v+'</beam><beam number="3">'+split[i]+'</beam>'})+
    note('c'+i,'C',{duration:1,type:'32nd',chord:true})).join(''),'',attributes.replace('<divisions>4','<divisions>8'));
  const h=harness(t), owners=()=>Array.from(h.notes()).filter(n=>n.sourceNote.NoteBeam).map(n=>n.getBeamSVGs().length);
  await h.canvas.update(xml,[]); assert.deepEqual(owners(),[3,0,1,0]);
  h.resize(740); await h.canvas.update(xml,[]); assert.deepEqual(owners(),[3,0,1,0]);
});

test('a cue beam break leaves coincident regular beams in the same voice continuous',async t=>{
  const marks=['begin','continue','continue','end'];
  const phrase=(cue:boolean)=>marks.map((v,i)=>note((cue?'q':'n')+i,cue?'G':'C',{duration:1,type:'32nd',extra:'<beam>'+v+'</beam><beam number="2">'+v+'</beam><beam number="3">'+v+'</beam>'})
    .replace('<pitch>',cue?'<cue/><pitch>':'<pitch>')).join('');
  const source=score(phrase(false)+'<backup><duration>4</duration></backup>'+phrase(true),'',attributes.replace('<divisions>4','<divisions>8'));
  const owner=await createScoreEditor(source), h=harness(t);
  const lengths=(cue:boolean)=>Array.from(h.notes()).filter(n=>n.sourceNote.IsCueNote===cue).map(n=>n.getBeamSVGs().length);
  await h.canvas.update(owner.documentView(),[]); assert.deepEqual(lengths(false),[3,0,0,0]);
  await owner.apply([{type:'set-beaming',noteIds:['q0','q1','q2','q3'],change:{kind:'split-secondary',beforeNoteId:'q2'}}],0);
  await h.canvas.update(owner.documentView(),[]);
  assert.deepEqual(lengths(false),[3,0,0,0]); assert.deepEqual(lengths(true),[3,0,2,0]);
});

for (const kind of ['pitched','unpitched'] as const) test('coincident cue-sized and semantic cue '+kind+' notes keep separate selectable heads and beam intervals',async t=>{
  const edges=['begin','continue','continue','end'];
  const phrase=(cue:boolean)=>edges.map((v,i)=>note((cue?'q':'n')+i,'C',{duration:1,type:'32nd',extra:'<beam>'+v+'</beam><beam number="2">'+v+'</beam><beam number="3">'+v+'</beam>'})
    .replace('<pitch>',cue?'<cue/><pitch>':'<pitch>').replace('<type>',cue?'<type>':'<type size="cue">')).join('');
  const src=score(phrase(false)+'<backup><duration>4</duration></backup>'+phrase(true),'',attributes.replace('<divisions>4','<divisions>8'));
  const drum = '<score-instrument id="hat"><instrument-name>Hi-hat</instrument-name></score-instrument><midi-instrument id="hat"><midi-channel>10</midi-channel><midi-unpitched>43</midi-unpitched></midi-instrument>';
  const initial = kind === 'pitched' ? src : importScoreDocument(src.xml.replace('</score-part>',drum+'</score-part>')
    .replaceAll('<pitch><step>C</step><octave>4</octave></pitch>','<unpitched><display-step>C</display-step><display-octave>4</display-octave></unpitched>')
    .replaceAll('</duration><voice>','</duration><instrument id="hat"/><voice>'));
  const editor=await createScoreEditor(initial), h=harness(t);
  await editor.apply([{type:'set-beaming',noteIds:['n0','n1','n2','n3'],change:{kind:'split-secondary',beforeNoteId:'n2'}}],0);
  await h.canvas.update(editor.documentView(),[]);
  assert.ok(h.head('n2')); assert.ok(h.head('q2'));
  h.click('q2'); h.click('n2'); assert.deepEqual(h.selections.map(s=>'noteId' in s && s.noteId),['q2','n2']);
  const paths=(id:string)=>h.notes().find(n=>Array.from(n.getNoteheadSVGs()).some(el=>el===h.head(id) as unknown as HTMLElement))!.getBeamSVGs();
  assert.equal(paths('n2').length,2); assert.equal(paths('q2').length,0);
});

for (const [name, stemCount, beamCount] of [
  ['alternating', 4, 3], ['crossSameDir', 4, 3], ['cross32', 4, 4], ['crossHooks', 3, 3], ['chords', 4, 3],
  ['reversedPair', 2, 1], ['staffBlocks', 4, 3],
] as const) test('cross-staff stems, shared beams and selectable heads survive reflow: ' + name, async t => {
  const h = harness(t), source = importScoreDocument(beamFixture(name));
  const ids = inspectScoreDocument(source).notes.filter(n => n.kind === 'pitched').map(n => n.id);
  await h.canvas.update(source, []);
  const selected = 'rgb(255, 159, 26)';
  function painted(selector: string) {
    return Array.from(h.canvas.element.querySelectorAll<SVGElement>(selector)).filter(el => {
      const path = el.matches('path') ? el : el.querySelector<SVGElement>('path')!;
      return path.style.stroke === selected || path.style.fill === selected;
    });
  }
  const engine = h.globals.scoreEngines[0]!;
  let initial: number[][] | undefined;
  for (const zoom of [1, 1.35, 1]) {
    engine.Zoom = zoom;
    h.resize(zoom === 1 ? 960 : 800); h.flushFrames();
    await h.canvas.update(source, ids);
    const carriers = h.notes().filter(note => note.sourceNote.NoteBeam);
    const drawn = new Set(carriers.map(note => (note.vfnote[0] as typeof note.vfnote[0] & {beam: {getNotes(): unknown[]}}).beam));
    assert.equal(drawn.size, 1);
    const members = [...drawn][0]!.getNotes();
    const chronological = [...carriers].sort((a,b) => a.sourceNote.ParentVoiceEntry.Timestamp.RealValue - b.sourceNote.ParentVoiceEntry.Timestamp.RealValue);
    assert.equal(members.length, stemCount);
    assert.ok(members.every((n,i) => n === chronological[i]!.vfnote[0]));
    for (const n of carriers) {
      const direction = name === 'crossSameDir' || n.sourceNote.ParentStaff.Id === 1 ? -1 : 1;
      assert.equal(n.vfnote[0].getStemDirection(), direction);
    }
    const beams = assertBeamGeometry(h.canvas.element, stemCount, beamCount);
    if (zoom === 1 && initial) assert.deepEqual(beams, initial);
    initial ??= beams;
    if (name === 'crossHooks') {
      assert.ok(beams[1]![4]! > beams[1]![0]! && beams[2]![4]! < beams[2]![0]!);
    }
    if (name === 'cross32') {
      const widths = beams.map(p => Math.abs(p[4]! - p[0]!)).sort((a, b) => a - b);
      assert.ok(widths[1]! < widths[2]! / 2 && Math.abs(widths[2]! - widths[3]!) < 0.01);
    }
    assert.equal(painted('.vf-stem').length, stemCount);
    assert.equal(painted('.vf-beam').length, beamCount);
    for (const id of ids) h.click(id);
    assert.deepEqual(h.selections.splice(0).map(choice => 'noteId' in choice && choice.noteId), ids);
    await h.canvas.update(source, ['n0']);
    assert.equal(painted('.vf-beam').length, 0);
    const selectedHead = h.head('n0');
    const first = carriers.find(n => selectedHead.isSameNode(n.getNoteheadSVGs()[n.vfnoteIndex]!))!;
    assert.deepEqual(painted('.vf-stem'), [selectedHead.ownerSVGElement!.getElementById('vf-' + first.getSVGId() + '-stem')]);
    assert.deepEqual(painted('[data-note-id]'), [selectedHead]);
  }
});

test('interleaved measured cues and ordinary notes retain their native beam members, glyph sizes and own selection', async t => {
  const h = harness(t);
  for (const small of [false,true]) {
    const {editor} = await authorCrossStaffCues(small), score = editor.documentView();
    await h.canvas.update(score, []);
    const engine = h.globals.scoreEngines[0]!, initial = new Map<string, number[][]>();
    for (const zoom of [1,1.35,1]) {
      engine.Zoom = zoom;
      h.resize(zoom === 1 ? 960 : 800); h.flushFrames(); await h.canvas.update(score, []);
      const notes = h.notes();
      const graphical = (id: string) => notes.find(n => h.head(id).isSameNode(n.getNoteheadSVGs()[n.vfnoteIndex]!))!;
      const grace = graphical('g');
      assert.ok(grace.sourceNote.IsGraceNote);
      assert.equal(grace.sourceNote.NoteBeam, undefined);
      for (const prefix of ['n','q']) {
        const ids = [prefix+'0',prefix+'1'], group = ids.map(graphical);
        for (const n of group) {
          const vf = n.vfnote[0] as typeof n.vfnote[0] & {beam:{getNotes():unknown[]}};
          assert.equal(vf.getCategory(), prefix === 'q' || small ? 'gracenotes' : 'stavenotes');
          assert.ok(!n.sourceNote.IsGraceNote);
          assert.deepEqual(Array.from(n.sourceNote.NoteBeam.Notes), group.map(g => g.sourceNote));
          assert.deepEqual(Array.from(vf.beam.getNotes()), group.map(g => g.vfnote[0]));
          assert.ok(!n.getFlagSVG());
        }
        await h.canvas.update(score, ids);
        const selected = h.dom.window.document.createElementNS('http://www.w3.org/2000/svg','g');
        for (const glyph of h.canvas.element.querySelectorAll<SVGElement>('.vf-stem,.vf-beam')) {
          const path = glyph.matches('path') ? glyph : glyph.querySelector<SVGElement>('path')!;
          if ([path.style.stroke,path.style.fill].includes('rgb(255, 159, 26)')) selected.append(glyph.cloneNode(true));
        }
        const geometry = assertBeamGeometry(selected,2,1);
        if (zoom === 1) {
          if (initial.has(prefix)) assert.deepEqual(geometry, initial.get(prefix));
          else initial.set(prefix,geometry);
        }
        await h.canvas.update(score, [ids[0]!]);
        const beams = h.canvas.element.querySelectorAll<SVGElement>('.vf-beam path,path.vf-beam');
        assert.ok([...beams].every(b => b.style.fill !== 'rgb(255, 159, 26)'));
      }
    }
  }
});

test('a pasted cue moved across staves keeps its selectable heads and shared beam through history', async t => {
  const h = harness(t);
  const phrase = score(note('high', 'C', { octave: 5, duration: 2, type: 'eighth' }) +
    note('low', 'G', { octave: 3, duration: 2, type: 'eighth' }));
  const grand = createScoreDocument({ title: 'Reduction', parts: [{ id: 'P', name: 'Keys', presetId: 'piano' }], measures: 1, meter: { beats: 1, beatType: 4 } });
  const editor = await createScoreEditor(grand);
  const target = { partId: 'P', measureIndex: 0, offset: '0', staff: 1, voice: '2' };
  const paste = await editor.pasteClipboard(prepareScoreClipboard(phrase, ['high', 'low'], 'high').text, target, undefined, 0, {}, {});
  const cues = inspectScoreDocument(paste.document).notes.filter(n => n.kind === 'pitched' && n.cue);
  const ids = cues.map(n => n.id);
  assert.equal(ids.length, 2);
  const low = cues[1]!;
  const lane = { partId: low.partId, voice: low.voice, staff: low.staff };
  const moved = await editor.apply([{ type: 'transform-events', mode: 'move', noteIds: [low.id], anchorNoteId: low.id,
    target: { partId: low.partId, measureIndex: low.measureIndex, offset: low.at }, lanes: [{ from: lane, to: { ...lane, staff: 2 } }] }], 1);
  const beamed = await editor.apply([{ type: 'set-beaming', noteIds: ids, change: { kind: 'group' } }], 2);
  await h.canvas.update(beamed.document, ids);
  for (const id of ids) h.click(id);
  assert.deepEqual(h.selections.map(choice => 'noteId' in choice && choice.noteId), ids);
  const heads = ids.map(id => h.notes().find(n => h.head(id).isSameNode(n.getNoteheadSVGs()[n.vfnoteIndex]!))!);
  assert.deepEqual(heads.map(n => n.sourceNote.ParentStaff.Id), [1, 2]);
  for (const n of heads) {
    assert.ok(!n.sourceNote.IsGraceNote);
    assert.equal(n.vfnote[0].getCategory(), 'gracenotes');
    assert.deepEqual(Array.from(n.sourceNote.NoteBeam.Notes), heads.map(member => member.sourceNote));
  }
  const selectedBeam = () => [...h.canvas.element.querySelectorAll<SVGElement>('path.vf-beam,.vf-beam path')]
    .filter(path => path.style.fill === 'rgb(255, 159, 26)');
  assert.equal(selectedBeam().length, 1);
  await h.canvas.update(beamed.document, [low.id]);
  assert.equal(selectedBeam().length, 0);
  assert.equal((await editor.undo(3)).xml, moved.document.xml);
  await h.canvas.update(editor.documentView(), ids);
  assert.equal(selectedBeam().length, 0);
  await h.canvas.update(await editor.redo(4), ids);
  assert.equal(selectedBeam().length, 1);
});

test('independently engraved words select their native leaves at the same beat, including identical labels', async t=>{
  const h=harness(t);
  for (const lower of ['SiblingWord','NorthWord']) {
    const xml=score('<direction placement="above"><direction-type><words id="north">NorthWord</words></direction-type></direction>'+
      '<direction placement="below"><direction-type><words id="south">'+lower+'</words></direction-type><sound tempo="84"/></direction>'+note('n','C'));
    await h.canvas.update(xml,[]);
    const glyphs=h.canvas.annotationBindings().glyphs.filter(g=>g.element.textContent==='NorthWord'||g.element.textContent===lower);
    assert.deepEqual(Array.from(glyphs,g=>Array.from(g.ids)).sort(),[['north'],['south']]);
    if (lower!=='NorthWord') for (const glyph of glyphs) {
      glyph.element.dispatchEvent(new h.dom.window.MouseEvent('click',{bubbles:true}));
      assert.deepEqual(Array.from((h.selections.at(-1)! as {annotationIds:string[]}).annotationIds),[glyph.element.textContent==='NorthWord'?'north':'south']);
    }
  }
});

test('native tempo categories, word languages, formatted runs and ink agree with an untagged score across interleaved loads',async t=>{
  const h=harness(t), api=h.globals.ScoreCanvas;
  const peer=api.createScoreCanvas(()=>{}), plain=api.createScoreCanvas();
  for(const canvas of [peer,plain]) {
    h.dom.window.document.body.append(canvas.element);h.beforeClose(()=>canvas.dispose());
    Object.defineProperty(canvas.element,'clientWidth',{value:960});
  }
  const fixture=(id:string,mixed=true)=>score(
    '<direction placement="above"><direction-type><words id="'+id+'-first" xml:lang="zh-Hant" font-style="italic" color="#aa4433" enclosure="rectangle">'+
    (mixed?'<![CDATA[轻]]>':'轻')+'</words><symbol>metNoteQuarterUp</symbol><words id="'+id+'-space">'+(mixed?'<![CDATA[ ]]>':' ')+
    '</words><words id="'+id+'-next" xml:lang="ja" font-weight="bold">'+(mixed?'ゆ<!--layout--><?style keep?><![CDATA[く]]>':'ゆく')+'</words></direction-type></direction>'+
    note('n1','C')+'<direction placement="above"><direction-type><words id="'+id+'-tempo" xml:lang="it">'+
    (mixed?'<![CDATA[Allegro]]>':'Allegro')+'</words></direction-type><sound tempo="93"/></direction>'+note('n2','D')+
    '<direction placement="below"><direction-type><words id="'+id+'-tempo2" xml:lang="x-lsword-0">'+
    (mixed?'And<!--tempo--><?layout keep?>ante':'Andante')+'</words></direction-type></direction>'+note('n3','E')+
    '<direction placement="above"><direction-type><words id="'+id+'-nav">'+
    (mixed?'D.<?layout keep?><![CDATA[C.]]>':'D.C.')+'</words></direction-type><sound dacapo="yes"/></direction>'+note('n4','F'));
  function model(engine:OpenSheetMusicDisplay) {
    return Array.from(engine.Sheet.SourceMeasures,m=>({
      words:m.StaffLinkedExpressions.flatMap(groups=>groups.flatMap(group=>group.EntriesList.map(entry=>[entry.label,entry.expression.language,entry.expression.Placement]))),
      tempos:m.TempoExpressions.flatMap(group=>group.EntriesList.map(entry=>[entry.label,entry.Expression.language,entry.Expression.Placement,group.PlaybackTempoInBpm])),
    }));
  }
  const ink=(root:HTMLElement)=>Array.from(root.querySelectorAll('svg text, svg path, svg rect, svg line, svg polygon, svg ellipse'),node=>[node.localName,node.textContent,
    ...['lang','xml:lang','font-size','font-family','font-style','font-weight','fill','d','x','y','width','height','x1','y1','x2','y2','transform'].map(key=>node.getAttribute(key))]);
  await plain.update(fixture('plain',false),[]);
  const reference=model(h.globals.scoreEngines[0]!);
  assert.ok(reference[0]!.words.some(([label,lang])=>label==='轻♩ ゆく' && lang==='zh-Hant'));
  assert.ok(reference[0]!.tempos.some(([label,lang,,tempo])=>label==='Allegro' && lang==='it' && tempo===93));
  assert.ok(reference[0]!.tempos.some(([label,lang])=>label==='Andante' && lang==='x-lsword-0'));
  const gated=Promise.withResolvers<void>(),entered=Promise.withResolvers<void>();let loads=0;
  h.globals.scoreLoadGate=gated.promise;h.globals.scoreLoadStarted=()=>{if(++loads===2)entered.resolve();};
  const mixed=fixture('one'), nav=inspectScoreDocument(mixed).annotations.find(mark=>mark.id==='one-nav');
  assert.ok(nav?.kind==='navigation');assert.equal(nav.symbol,'dc');assert.equal(nav.target,'yes');
  const simultaneous=Promise.all([h.canvas.update(mixed,[]),peer.update(fixture('two'),[])]);
  await entered.promise;gated.resolve();await simultaneous;
  for(const [i,canvas] of [h.canvas,peer].entries()){
    assert.deepEqual(model(h.globals.scoreEngines[i+1]!),reference);
    assert.deepEqual(ink(canvas.element),ink(plain.element));
    const id=i?'two':'one';
    const glyphs=canvas.annotationBindings().glyphs;
    for(const [label, ids] of [['轻♩ ゆく',[id+'-first',id+'-next']],['Allegro',[id+'-tempo']],['Andante',[id+'-tempo2']]] as const) {
      const glyph=glyphs.find(item=>item.element.textContent===label);
      assert.ok(glyph,label); assert.deepEqual(Array.from(glyph.ids),ids);
    }
    assert.ok(glyphs.every(glyph=>!glyph.ids.includes(id+'-nav')));
  }
  await h.canvas.update(fixture('reloaded'),[]);
  assert.ok(h.canvas.annotationBindings().glyphs.every(g=>g.ids.every(id=>id.startsWith('reloaded-'))));
  assert.ok(peer.annotationBindings().glyphs.every(g=>g.ids.every(id=>id.startsWith('two-'))));
  assert.deepEqual(ink(h.canvas.element),ink(plain.element));
});

test('clicking grouped words selects the leaves that OSMD read while undrawn native text stays selectable',async t=>{
  const h=harness(t);
  for(const [input,merged] of [
    ['ImportedSolo',true],
    ['<![CDATA[Imported]]><![CDATA[Solo]]>',true],
    ['Imported<!--annotation-->Solo',true],
    ['Imported<?layout keep?>Solo',true],
    ['Imported<ext:mark xmlns:ext="urn:editor">VendorOnly</ext:mark>Solo',false],
  ] as const){
    const doc=score('<direction><direction-type><words id="first" xml:lang="it" font-style="italic">'+input+
      '</words><words id="sibling" xml:lang="de" font-weight="bold">SiblingWord</words></direction-type><sound tempo="84"/></direction>'+note('n','C'));
    await h.canvas.update(doc,[],{pageView:true});
    const native=inspectScoreDocument(doc).annotations.find(mark=>mark.id==='first')!;
    assert.ok(native.kind==='words');assert.equal(native.text,'ImportedSolo');
    const binding=h.canvas.annotationBindings();
    const glyph=binding.glyphs.find(item=>item.element.textContent===(merged?'ImportedSoloSiblingWord':'SiblingWord'));
    assert.ok(glyph,input);
    glyph.element.dispatchEvent(new h.dom.window.MouseEvent('click',{bubbles:true}));
    const selected=h.selections.at(-1)!;assert.ok('annotationIds' in selected);
    assert.deepEqual(Array.from(selected.annotationIds),merged?['first','sibling']:['sibling']);
    assert.equal(binding.unrendered.includes('first'),!merged);
  }
});

test('hiding the first word retains its language and leaves each repeated occurrence independently selectable', async t => {
  const h = harness(t);
  const meters = attributes.replace('<staves>', '<time number="2"><beats>8</beats><beat-type>8</beat-type>' +
    '<interchangeable><beats>4</beats><beat-type>4</beat-type></interchangeable></time><staves>');
  const source = score(note('lead', 'A', {staff:2}) + '<direction><direction-type><words id="first" xml:lang="fr"><![CDATA[Bright]]><!--first--></words>'+
    '<words id="second" xml:lang="de">S<?layout keep?>ky</words></direction-type><staff>2</staff></direction>'+
    note('n','C',{staff:2,duration:8,type:'half'}) + note('tail','D',{staff:2}), '', meters);
  source.xml = source.xml.replace('<measure number="1">', '<measure number="A-07">');
  const project = projectFromLeaf(source), first = project.occurrences[0]!;
  const editor = await createScoreOwnerEditor(project);
  await editor.apply([{ type:'place-occurrence',sourceId:first.sourceId,laneId:first.id,at:'8' }],0);
  const layout = { id:'desk',name:'Desk' }, ref = { sourceId:first.sourceId,annotationId:'first' };
  await editor.apply([{type:'set-layout',layout:{...layout,hiddenWords:[ref]}}],1);
  const view = editor.documentView(undefined,undefined,layout.id), recovery = view.layoutWords!.hidden[0]!;
  assert.equal(formatUiMessage(recovery.positionLabel!), 'Measure A-07 · Beat 3 (1/8)');
  assert.deepEqual(recovery.ref,ref); assert.equal(recovery.text,'Bright'); assert.equal(recovery.displayIds.length,2);
  await h.canvas.update(view,[],{pageView:true});
  const glyphs = h.canvas.annotationBindings().glyphs.filter(glyph => glyph.element.textContent==='Sky');
  assert.equal(glyphs.length,2);
  const selectedIds = new Set<string>();
  for (const glyph of glyphs) {
    glyph.element.dispatchEvent(new h.dom.window.MouseEvent('click',{bubbles:true}));
    const selected = h.selections.at(-1)!; assert.ok('annotationIds' in selected);
    assert.equal(selected.annotationIds.length,1);
    const [id] = selected.annotationIds;
    assert.deepEqual(view.layoutWords!.visible![id!],{...ref,annotationId:'second'});
    selectedIds.add(id!);
  }
  assert.equal(selectedIds.size,2);
  const engine = h.globals.scoreEngines.at(-1)!;
  const languages = Array.from(engine.Sheet.SourceMeasures).flatMap(measure =>
    Array.from(measure.StaffLinkedExpressions).flatMap(groups => Array.from(groups).flatMap(group =>
      Array.from(group.EntriesList).filter(entry => entry.label==='Sky').map(entry => entry.expression.language))));
  assert.deepEqual(languages,['fr','fr']);
  await editor.apply([{type:'set-layout',layout}],2);
  const restored = editor.documentView(undefined,undefined,layout.id);
  await h.canvas.update(restored,[],{pageView:true});
  const runs = Array.from(h.canvas.annotationBindings().glyphs)
    .filter(glyph => glyph.element.textContent==='BrightSky').map(glyph => Array.from(glyph.ids));
  assert.equal(runs.length,2);
  assert.deepEqual(new Set(runs.map(([id])=>id)),new Set(recovery.displayIds));
  assert.deepEqual(new Set(runs.map(([,id])=>id)),selectedIds);
  assert.ok(runs.every(ids=>ids.length===2));
  assert.equal(editor.documentView(first.sourceId).xml,source.xml);
});


for (const offset of ['3/2','1/3']) for (const kind of ['rest','sustain'] as const) for (const staff of [1,2]) test(`mid-bar clefs inside a ${kind} on staff ${staff} at ${offset} retain their exact authored identity in real OSMD`,async t=>{
  const h=harness(t);
  const event=(id:string,lane:number)=>kind==='rest' ? `<note id="${id}"><rest measure="yes"/><duration>16</duration><voice>${lane}</voice><staff>${lane}</staff></note>`
    : note(id,'C',{staff:lane,voice:String(lane),duration:16,type:'whole',octave:lane===1?4:3});
  const initial=score(event('upper',1)+'<backup><duration>16</duration></backup>'+event('lower',2));
  const editor=await createScoreEditor(initial);
  const result=await editor.apply([{type:'set-clef',partId:'P1',staff,measureIndex:0,offset,clef:staff===1?'C5':'G3',octaveChange:staff===1?-2:2}],0);
  const source=result.document, unchanged=source.xml, id=result.declarationSelection!;
  await h.canvas.update(source,[],{declarationId:id});
  const drawn=h.canvas.declarationBindings().glyphs.find(g=>g.ids.includes(id));
  assert.ok(drawn,'The printed interior clef owns its original declaration');
  drawn.element.querySelector('path')!.dispatchEvent(new h.dom.window.MouseEvent('click',{bubbles:true}));
  assert.deepEqual(h.selections.at(-1),{declarationIds:[id]});
  assert.equal(h.canvas.unresolvedNotes().length,0);
  const prepared=prepareScoreEngraving(source.xml);
  const anchor=h.notes().find(head=>!head.sourceNote.isVisible())!, tickable=anchor.vfnote![0];
  let tickOffset=new Fraction(0);
  const tickables=tickable.getVoice().getTickables();
  for(const preceding of tickables.slice(0,tickables.indexOf(tickable))) if(!preceding.shouldIgnoreTicks()) {
    const ticks=preceding.getTicks();tickOffset=tickOffset.add(new Fraction(ticks.numerator,ticks.denominator));
  }
  assert.equal(tickOffset.toFraction(),new Fraction(offset).mul(4096).toFraction(),'The native formatter advances the hidden voice to the authored beat');
  const visible=h.notes().filter(head=>head.sourceNote.isVisible());
  assert.deepEqual(Array.from(visible,head=>[head.sourceNote.Length.RealValue*4,head.vfnote?.[0]?.getDuration(),modifiers(head).filter(modifier=>modifier.getCategory()==='dots').length]),[[4,'w',0],[4,'w',0]]);
  if (kind==='rest') for(const head of visible) assert.equal(head.vfnote![0].isCenterAligned(),head.sourceNote.ParentStaff.Id!==staff,'A mid-bar clef leaves room beside the complete measure rest');
  assert.deepEqual(prepared.renderIndex.notes,prepared.index.notes);
  assert.deepEqual(prepared.intervals.map(i=>[i.start.toFraction(),i.end.toFraction()]),[['0','4']]);
  h.click('lower');assert.deepEqual(h.selections.at(-1),{noteId:'lower',additive:false,range:false});
  assert.deepEqual(inspectScoreDocument(source).notes,inspectScoreDocument(initial).notes);
  assert.equal(source.xml,unchanged);
  const {exportScoreMidi}=await import('../../../src/score/midi-export.js');
  assert.deepEqual(await exportScoreMidi(source),await exportScoreMidi(initial));
  assert.deepEqual(await exportScoreMidi({...source,xml:prepared.xml}),await exportScoreMidi(initial));
});


test('interior clef glyphs in repeated crops route the selected occurrence back to the exact native declaration',async t=>{
  const initial=score(note('upper','C',{duration:16,type:'whole'})+'<backup><duration>16</duration></backup>'+note('lower','C',{duration:16,type:'whole',staff:2,voice:'2',octave:3}));
  const leaf=await createScoreEditor(initial);
  const inserted=await leaf.apply([{type:'set-clef',partId:'P1',staff:2,measureIndex:0,offset:'3/2',clef:'G3',octaveChange:2}],0);
  const id=inserted.declarationSelection!,project=projectFromLeaf(inserted.document);
  project.occurrences[0]!.sourceStart='1';project.occurrences[0]!.sourceEnd='3';project.occurrences.push({...project.occurrences[0]!,id:'again',at:'4'});
  const editor=await createScoreOwnerEditor(project), view=editor.documentView(), declarations=inspectScoreDocument(view).declarations.filter(d=>d.kind==='clef' && d.value?.clef==='G3');
  assert.equal(declarations.length,2);
  const h=harness(t);await h.canvas.update(view,[]);
  for(const declaration of declarations){
    const glyph=h.canvas.declarationBindings().glyphs.find(g=>g.ids.includes(declaration.id));assert.ok(glyph);
    glyph.element.querySelector('path')!.dispatchEvent(new h.dom.window.MouseEvent('click',{bubbles:true}));assert.deepEqual(h.selections.at(-1),{declarationIds:[declaration.id]});
  }
  const chosen=declarations[1]!;assert.ok(view.pitchView);
  await editor.apply([{type:'set-clef',partId:chosen.partId,measureIndex:chosen.measureIndex,offset:chosen.offset,staff:2,declarationId:chosen.id,clef:'F2',octaveChange:-2}],editor.snapshot().revision,{pitchView:view.pitchView});
  const source=editor.leaf(project.sources[0]!.id), native=inspectScoreDocument(source).declarations.find(d=>d.id===id)!;
  assert.deepEqual([native.measureIndex,native.offset,native.staff,native.value],[0,'3/2',2,{clef:'F2',octaveChange:-2}]);
  const {exportScoreMidi}=await import('../../../src/score/midi-export.js');assert.deepEqual(await exportScoreMidi(editor.snapshot()),await exportScoreMidi(project));
});


test('multiple clef spacing anchors keep tuplet voices, visible notes and timed playback intact',async t=>{
  const h=harness(t);
  const ratio='<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>';
  const document=score(note('tuplet-held','C',{duration:4,type:'half',extra:ratio+'<notations><tuplet type="start" number="1" bracket="yes"><tuplet-actual><tuplet-number>3</tuplet-number><tuplet-type>quarter</tuplet-type></tuplet-actual><tuplet-normal><tuplet-number>2</tuplet-number><tuplet-type>quarter</tuplet-type></tuplet-normal></tuplet></notations>'})+
    note('tuplet-end','D',{duration:2,extra:ratio+'<notations><tuplet type="stop" number="1"/></notations>'})+
    '<note id="silence"><rest/><duration>6</duration><voice>1</voice><type>half</type><staff>1</staff></note><backup><duration>12</duration></backup>'+note('lower-held','C',{duration:12,type:'whole',staff:2,voice:'2',octave:3}),'',
    attributes.replace('<divisions>4</divisions>','<divisions>3</divisions>')+'<direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>90</per-minute></metronome></direction-type><offset>5</offset><voice>1</voice><sound tempo="90"/></direction>');
  const appearance=()=>Array.from(h.notes().filter(n=>n.sourceNote.isVisible()),n=>[n.sourceNote.Length.RealValue,n.sourceNote.TypeLength.RealValue,n.vfnote?.[0]?.getDuration(),modifiers(n).filter(m=>m.getCategory()==='dots').length]);
  await h.canvas.update(document,[]);const original=appearance();
  const editor=await createScoreEditor(document), ids:string[]=[];
  for(const [staff,offset,clef]of [[1,'1/3','G3'],[1,'2/3','F2'],[2,'5/3','C5']]as const){
    const result=await editor.apply([{type:'set-clef',partId:'P1',staff,measureIndex:0,offset,clef,octaveChange:-2}],editor.snapshot().revision);ids.push(result.declarationSelection!);
  }
  const current=editor.snapshot(), prepared=prepareScoreEngraving(current.xml);await h.canvas.update(current,[]);
  assert.deepEqual(appearance(),original);
  for(const id of ids){const glyph=h.canvas.declarationBindings().glyphs.find(g=>g.ids.includes(id));assert.ok(glyph,id);glyph.element.dispatchEvent(new h.dom.window.MouseEvent('click',{bubbles:true}));assert.deepEqual(h.selections.at(-1),{declarationIds:[id]});}
  assert.deepEqual(prepared.renderIndex.notes,prepared.index.notes);assert.equal(h.canvas.unresolvedNotes().length,0);
  const {exportScoreMidi}=await import('../../../src/score/midi-export.js');
  assert.deepEqual(await exportScoreMidi(current),await exportScoreMidi(document));
  assert.deepEqual(await exportScoreMidi({...current,xml:prepared.xml}),await exportScoreMidi(document));
});


for(const graceKind of ['pitched','rest']) test(`a ${graceKind} grace-only onset retains the authored clef in an exact formatter context`,async t=>{
  const ornament=`<note id="ornament"><grace make-time="1"/>${graceKind==='pitched'?'<pitch><step>D</step><octave>4</octave></pitch>':'<rest/>'}<voice>2</voice><type>eighth</type><staff>1</staff></note>`;
  const h=harness(t),document=score(note('held','C',{duration:16,type:'whole'})+
    '<backup><duration>16</duration></backup><forward><duration>6</duration></forward>'+ornament+
    '<forward><duration>2</duration></forward>'+note('following','E',{voice:'2',duration:8,type:'half'}),'',
    '<attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>');
  const editor=await createScoreEditor(document),result=await editor.apply([{type:'set-clef',partId:'P1',staff:1,measureIndex:0,offset:'3/2',clef:'F2'}],0);
  await h.canvas.update(result.document,[]);
  const glyph=h.canvas.declarationBindings().glyphs.find(g=>g.ids.includes(result.declarationSelection!));
  assert.ok(glyph,'The clef remains at its authored beat beside a grace-only onset');
  glyph.element.dispatchEvent(new h.dom.window.MouseEvent('click',{bubbles:true}));assert.deepEqual(h.selections.at(-1),{declarationIds:[result.declarationSelection!]});
  const prepared=prepareScoreEngraving(result.document.xml);
  assert.deepEqual(prepared.renderIndex.notes,prepared.index.notes);
  const {exportScoreMidi}=await import('../../../src/score/midi-export.js');assert.deepEqual(await exportScoreMidi({...result.document,xml:prepared.xml}),await exportScoreMidi(document));
});


test('a grace-only entry before a cursor rewind preserves the exact clef position',async t=>{
  const h=harness(t),document=score('<forward><duration>6</duration></forward><note id="ornament" print-object="no"><grace make-time="1"/><pitch><step>D</step><octave>4</octave></pitch><voice>1</voice><type>eighth</type><staff>1</staff></note><backup><duration>6</duration></backup>'+note('held','C',{duration:16,type:'whole'}),'',
    '<attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>');
  const editor=await createScoreEditor(document),result=await editor.apply([{type:'set-clef',partId:'P1',staff:1,measureIndex:0,offset:'3/2',clef:'F2'}],0);
  await h.canvas.update(result.document,[]);
  const glyph=h.canvas.declarationBindings().glyphs.find(g=>g.ids.includes(result.declarationSelection!));assert.ok(glyph,'A rewound grace entry supplies no measured clef anchor');
  glyph.element.dispatchEvent(new h.dom.window.MouseEvent('click',{bubbles:true}));assert.deepEqual(h.selections.at(-1),{declarationIds:[result.declarationSelection!]});
  const prepared=prepareScoreEngraving(result.document.xml);assert.deepEqual(prepared.renderIndex.notes,prepared.index.notes);
  const {exportScoreMidi}=await import('../../../src/score/midi-export.js');assert.deepEqual(await exportScoreMidi({...result.document,xml:prepared.xml}),await exportScoreMidi(document));
});

for (const measured of [false, true]) for (const staff of [1, 2]) test(`hidden clefs preserve context without a glyph or click target on staff ${staff}${measured ? ' at an existing onset' : ' inside a complete rest'}`, async t => {
  const h = harness(t), lane = String(staff), octave = staff === 1 ? 4 : 3;
  const change = `<attributes><clef id="visibility" number="${staff}"><sign>C</sign><line>5</line></clef></attributes>`;
  const rest = `<note id="rest"><rest measure="yes"/><duration>16</duration><voice>${lane}</voice><staff>${staff}</staff></note>`;
  const content = measured ? note('before','D',{voice:lane,staff,octave}) + change + note('after','E',{voice:lane,staff,octave,duration:12,type:'half',extra:'<dot/>'})
    : '<forward><duration>4</duration></forward>' + change + '<backup><duration>4</duration></backup>' + rest;
  const visible = score(content);
  visible.xml = visible.xml.replace('</measure></part>', `</measure><measure number="2">${note('next','C',{voice:lane,staff,octave,duration:16,type:'whole'})}</measure></part>`);
  const hidden = { ...visible, xml: visible.xml.replace('id="visibility"', 'id="visibility" print-object="no"') };
  const nextLine = () => {
    const head = h.notes().find(head => head.sourceNote.SourceMeasure.measureListIndex === 1 && head.sourceNote.ParentStaff.Id === staff)!;
    return (head.vfnote![0] as typeof head.vfnote[0] & { getKeyProps(): { line: number }[] }).getKeyProps()[head.vfnote![1]]!.line;
  };
  await h.canvas.update(visible, []);
  const glyph = h.canvas.declarationBindings().glyphs.find(glyph => glyph.ids.includes('visibility')); assert.ok(glyph);
  glyph.element.dispatchEvent(new h.dom.window.MouseEvent('click',{bubbles:true}));
  assert.deepEqual(h.selections.at(-1), {declarationIds:['visibility']});
  const visibleLine = nextLine();
  await h.canvas.update(hidden, []);
  assert.equal(nextLine(), visibleLine, 'The hidden clef still controls subsequent note placement');
  assert.equal(h.canvas.declarationBindings().glyphs.some(glyph => glyph.ids.includes('visibility')), false);
  const engine = h.globals.scoreEngines.at(-1)!;
  assert.equal(engine.GraphicSheet.MeasureList[0]![staff-1]!.staffEntries.some(entry => !!(entry as import('opensheetmusicdisplay').VexFlowStaffEntry).vfClefBefore), false, 'The hidden instruction produces no native clef drawable');
  if (!measured) {
    const restHead = h.notes().find(head => head.sourceNote.SourceMeasure.measureListIndex === 0 && head.sourceNote.ParentStaff.Id === staff && head.sourceNote.isVisible())!;
    assert.equal(restHead.vfnote![0].isCenterAligned(), true);
  }
  h.click(measured ? 'after' : 'rest'); assert.deepEqual(h.selections.at(-1), {noteId:measured ? 'after' : 'rest', additive:false, range:false});
  assert.equal(h.canvas.unresolvedNotes().length,0);
  const {exportScoreMidi}=await import('../../../src/score/midi-export.js');
  assert.deepEqual(await exportScoreMidi({...hidden,xml:prepareScoreEngraving(hidden.xml).xml}), await exportScoreMidi(visible));
});

for (const hidden of [[true,false], [false,true], [true,true], [false,false]] as const) test(`aligned end-clef placeholders preserve spacing and only printed declarations own targets (${hidden.join(',')})`, async t => {
  const h = harness(t), lib = h.globals.ScoreCanvas.TestLib;
  const bar = (suffix: string) => note('upper'+suffix,'C',{duration:16,type:'whole'}) + '<backup><duration>16</duration></backup>' + note('lower'+suffix,'C',{duration:16,type:'whole',staff:2,voice:'2',octave:3});
  const clefs = `<attributes><clef id="upper-change" number="1"${hidden[0]?' print-object="no"':''}><sign>F</sign><line>2</line></clef><clef id="lower-change" number="2"${hidden[1]?' print-object="no"':''}><sign>C</sign><line>3</line></clef></attributes>`;
  const document = score(bar('first')+'</measure><measure number="2">'+clefs+bar('next'));
  await h.canvas.update(document, []);
  const engine = h.globals.scoreEngines.at(-1)!;
  for (const [staff, id] of ['upper-change','lower-change'].entries()) {
    const glyph = h.canvas.declarationBindings().glyphs.find(glyph => glyph.ids.includes(id));
    assert.equal(!!glyph, !hidden[staff], 'Only printed clefs own a declaration target');
    if (glyph) { glyph.element.dispatchEvent(new h.dom.window.MouseEvent('click',{bubbles:true})); assert.deepEqual(h.selections.at(-1),{declarationIds:[id]}); }
    const end = (engine.GraphicSheet.MeasureList[0]![staff]! as import('opensheetmusicdisplay').VexFlowMeasure).getVFStave().getModifiers(lib.StavePositionEnum.END, 'clefs');
    assert.equal(end.length, hidden.every(Boolean) ? 0 : 1, 'Native alignment modifiers remain on both staves');
    if (end.length) assert.ok(end[0]!.getWidth() > 0);
  }
  const lines = () => Array.from(h.notes().filter(head => head.sourceNote.SourceMeasure.measureListIndex === 1), head => [head.sourceNote.ParentStaff.Id, (head.vfnote![0] as typeof head.vfnote[0] & {getKeyProps():{line:number}[]}).getKeyProps()[head.vfnote![1]]!.line]);
  const following = lines();
  await h.canvas.update({...document,xml:document.xml.replaceAll(' print-object="no"','')}, []);
  assert.deepEqual(lines(), following, 'Visibility leaves subsequent pitch geometry unchanged');
  assert.equal(h.canvas.unresolvedNotes().length,0);
});

test('closing passage notation during an OSMD load leaves the roll selection and focused control intact', async t=>{
  const gate=Promise.withResolvers<void>(),h=harness(t,{},gate.promise);
  const capture=captureScorePassage(chord(),['lower','middle'],'lower'),xml=capture.notation()!;
  const preview=h.globals.ScoreCanvas.createPassagePreview({id:'passage',async read(_signal,mode){
    return mode==='notation' ? {view:mode,xml} : {...scorePassagePreview(capture.text),notationAvailable:true};
  }});
  h.beforeClose(()=>preview.dispose());h.dom.window.document.body.append(preview.element);preview.element.open=true;
  const select=()=>preview.element.querySelector<HTMLSelectElement>('[name="passage-preview-mode"]');
  for(let i=0;i<50&&!select();i++) await new Promise(r=>setTimeout(r,10));
  const mode=select()!;mode.value='notation';mode.dispatchEvent(new h.dom.window.Event('change'));await h.started;
  mode.value='piano-roll'; mode.dispatchEvent(new h.dom.window.Event('change'));mode.focus();
  gate.resolve();await new Promise(r=>setTimeout(r,15));
  assert.equal(h.globals.scoreRenders,0);assert.equal(h.dom.window.document.activeElement,mode);
  assert.equal(preview.element.querySelector('.score-canvas-scroll'),null);
  mode.value='notation';mode.dispatchEvent(new h.dom.window.Event('change'));
  for(let i=0;i<100&&!preview.element.querySelector('.score-canvas svg');i++)await new Promise(r=>setTimeout(r,10));
  const heads=preview.element.querySelectorAll('[data-note-id]');
  assert.equal(heads.length,2);assert.equal(preview.element.querySelector('[data-note-id][role="button"]'),null);
  assert.deepEqual(h.selections,[]);
});

test('a saved passage draws its rehearsal, tempo, words, dynamic and full hairpin in the read-only engraver', async t => {
  const h = harness(t);
  const mark = (body: string, beat: number) =>
    `<direction><direction-type>${body}</direction-type><offset sound="yes">${4 * beat}</offset><staff>1</staff></direction>`;
  const source = score(mark('<rehearsal enclosure="circle">C3</rehearsal>', 0) +
    mark('<metronome><beat-unit>quarter</beat-unit><per-minute>118</per-minute></metronome>', 3) +
    mark('<dynamics><mf/></dynamics>', 1) + mark('<words>legato</words>', 2) +
    mark('<wedge type="crescendo" number="2"/>', 2) + mark('<wedge type="stop" number="2"/>', 3) +
    ['a', 'b', 'c', 'd'].map(id => note(id)).join(''));
  const xml = captureScorePassage(source, ['a', 'b', 'c', 'd'], 'c').notation()!;
  const canvas = h.globals.ScoreCanvas.createScoreCanvas(undefined, { preserveGaps: true });
  h.dom.window.document.body.append(canvas.element);
  h.beforeClose(() => canvas.dispose());
  await canvas.update({ xml, revision: 0 }, []);
  const svg = canvas.element.querySelector('svg')!;
  const labels = Array.from(svg.querySelectorAll('text'), el => el.textContent?.trim());
  assert.deepEqual(labels.sort(), ['= 118', 'C3', 'legato', 'mf']);
  const engine = h.globals.scoreEngines.at(-1)!;
  assert.equal(engine.Sheet.SourceMeasures[0]!.TempoExpressions[0]!.Timestamp.RealValue, 3 / 4);
  const groups = engine.Sheet.SourceMeasures[0]!.StaffLinkedExpressions[0]!;
  assert.equal(groups.find(g => g.InstantaneousDynamic)?.AbsoluteTimestamp.RealValue, 1 / 4);
  const marks = engine.GraphicSheet.MusicPages[0]!.MusicSystems[0]!.StaffLines[0]!.AbstractExpressions;
  const { GraphicalContinuousDynamicExpression } = h.globals.ScoreCanvas.TestLib;
  const wedge = marks.find(m => m instanceof GraphicalContinuousDynamicExpression);
  assert.ok(wedge && wedge.Lines.length === 2 && wedge.Lines.every(line => svg.contains(line.SVGElement)));
  const { StartMultiExpression: start, EndMultiExpression: end } = wedge.ContinuousDynamic;
  assert.deepEqual([start.AbsoluteTimestamp.RealValue, end.AbsoluteTimestamp.RealValue + end.EndOffsetFraction.RealValue], [2 / 4, 3 / 4]);
});

test('passage flags and hidden heads retain the native engraving through the shared disclosure',async t=>{
  const h=harness(t), marks='<?live-smith-beaming flag?><?private-test route?>';
  const doc=score(['a','b','c','d'].map((id,i)=>note(id,'C',{type:'eighth',duration:2,hidden:i===1,extra:marks})).join(''));
  const saved=captureScorePassage(doc,['a','b','c','d'],'a'),xml=saved.notation()!,numeric=scorePassagePreview(saved.text);
  assert.equal(numeric.events.length,4);
  const display=parseMusicXml(xml,true);
  const instructions=Array.from(display.getElementsByTagName('note')).flatMap(n=>Array.from(n.childNodes).filter(c=>c.nodeType===7).map(c=>[c.nodeName,c.nodeValue]));
  assert.deepEqual(instructions,Array.from({length:4},()=>['live-smith-beaming','flag']));
  const preview=h.globals.ScoreCanvas.createPassagePreview({id:'flags',async read(_s,mode){return mode==='notation'?{view:mode,xml}:{...numeric,notationAvailable:true};}});
  h.beforeClose(()=>preview.dispose()); h.dom.window.document.body.append(preview.element);preview.element.open=true;
  const select=()=>preview.element.querySelector<HTMLSelectElement>('[name="passage-preview-mode"]');
  for(let i=0;i<50&&!select();i++)await new Promise(r=>setTimeout(r,10));
  select()!.value='notation';select()!.dispatchEvent(new h.dom.window.Event('change'));
  for(let i=0;i<100&&!preview.element.querySelector('svg');i++)await new Promise(r=>setTimeout(r,10));
  const svg=preview.element.querySelector('.score-canvas svg');assert.ok(svg);
  assert.equal(svg.querySelectorAll('.vf-beam').length,0);
  assert.deepEqual(Array.from(h.notes(),n=>n.sourceNote.isVisible()),[true,false,true,true]);
  assert.equal(h.notes().filter(n=>n.sourceNote.isVisible()&&n.getFlagSVG()).length,3);
  assert.equal(preview.element.querySelector('.score-passage-content button'),null);
});

test('discrete implicit eighths retain time gaps without visible or accessible rest glyphs',async t=>{
  const h=harness(t,{preserveGaps:true}),doc=score(['a','b','c','d'].map(id=>note(id,'C',{duration:2,type:'eighth'})).join(''));
  const saved=captureScorePassage(doc,['a','d'],'a'),xml=saved.notation()!;
  assert.equal(parseMusicXml(xml,true).getElementsByTagName('rest').length,0);
  await h.canvas.update({xml,revision:0},[]);
  assert.equal(h.canvas.element.querySelectorAll('.vf-beam').length,0);
  assert.equal(h.notes().filter(n=>n.sourceNote.isVisible()&&n.getFlagSVG()).length,2);
  const spacers=h.notes().filter(n=>n.sourceNote.isRest());assert.equal(spacers.length,1);
  assert.equal(spacers[0]!.sourceNote.PrintObject,false);
  const group=spacers[0]!.getSVGGElement();assert.equal(group.getAttribute('aria-hidden'),'true');assert.equal(group.getAttribute('visibility'),'hidden');
  assert.equal(h.canvas.element.querySelectorAll('[data-note-id]').length,2);
});

test('a continuous voice keeps its own engraving when its events change staff',async t=>{
  const h=harness(t),steps=['C','D','E','F'];
  const eighth=(step:string,i:number,staff:number,extra='')=>note('n'+i,step,{staff,duration:2,type:'eighth',extra});
  const regular=steps.map((s,i)=>eighth(s,i,i%2+1));
  const realRest='<note id="n1"><rest/><duration>2</duration><voice>1</voice><type>eighth</type><staff>2</staff></note>';
  const examples=[regular.join(''),[regular[0],realRest,regular[2],regular[3]].join(''),
    regular.map((n,i)=>i===1?n.replace('<note ','<note print-object="no" '):n).join(''),
    steps.map((s,i)=>eighth(s,i,i%2+1,'<beam>'+['begin','continue','continue','end'][i]+'</beam>')).join('')];
  const draw=async(xml:string,gaps:boolean)=>{
    const canvas=h.globals.ScoreCanvas.createScoreCanvas(undefined,{preserveGaps:gaps});
    h.dom.window.document.body.append(canvas.element);Object.defineProperty(canvas.element,'clientWidth',{value:960});
    try{await canvas.update({xml,revision:0},[]);const svg=canvas.element.querySelector('svg')!;
      return [svg.querySelectorAll('.vf-beam').length,svg.querySelectorAll('.vf-flag').length,svg.querySelectorAll('[data-note-id]').length];
    }finally{canvas.dispose();}
  };
  for(const [i,body] of examples.entries()){
    const source=score(body),saved=captureScorePassage(source,['n0','n1','n2','n3'],'n0'),sealed=saved.notation()!;
    const original=await draw(source.xml,false),ordinary=await draw(sealed,false);
    assert.deepEqual(ordinary,original); if(i===0) assert.deepEqual(ordinary,[1,2,4]);
    assert.deepEqual(await draw(sealed,true),ordinary);
    const prepared=prepareScoreEngraving(sealed,false,true);
    assert.equal(parseMusicXml(prepared.xml,true).getElementsByTagName('rest').length,parseMusicXml(sealed,true).getElementsByTagName('rest').length);
    assert.equal(scorePassagePreview(saved.text).events.length,4);
  }
});
