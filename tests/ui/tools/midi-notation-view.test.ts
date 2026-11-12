import assert from 'node:assert/strict';
import test from 'node:test';
import * as esbuild from 'esbuild';
import { resolve } from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';
import { uiCatalogs } from '../../../src/ui/i18n/messages.js';
import type { OpenSheetMusicDisplay, VexFlowGraphicalNote } from 'opensheetmusicdisplay';
import type { createMidiNotation } from '../../../src/ui/client/midi-notation-view.js';
import { installNotationDom } from './support/notation-dom.js';
import type { MidiPianoRollData } from '../../../src/ui/client/midi-piano-roll.js';

const bundle = (await esbuild.build({ entryPoints: ['src/ui/client/midi-notation-view.ts'], bundle: true,
  platform: 'browser', format: 'iife', globalName: 'StaffViews', write: false,
  plugins: [{ name: 'controlled-real-notation-load', setup(build) {
    build.onResolve({ filter: /^opensheetmusicdisplay$/ }, () => ({ path: 'notation-engine', namespace: 'controlled-notation' }));
    build.onLoad({ filter: /.*/, namespace: 'controlled-notation' }, () => ({ contents: `
      import { OpenSheetMusicDisplay as Engine } from ${JSON.stringify(resolve('node_modules/opensheetmusicdisplay/build/opensheetmusicdisplay.min.js'))};
      export * from ${JSON.stringify(resolve('node_modules/opensheetmusicdisplay/build/opensheetmusicdisplay.min.js'))};
      export class OpenSheetMusicDisplay extends Engine {
        constructor(...args) { super(...args); globalThis.notationEngines.push(this); }
        async load(...args) { globalThis.notationLoadStarted?.(); await globalThis.notationLoadGate; return super.load(...args); }
      }
    `, loader: 'js', resolveDir: resolve('.') }));
  } }],
})).outputFiles[0]!.text;
function harness(t: test.TestContext, options: { loadReady?: Promise<void> } = {}) {
  const errors: Error[] = [];
  const console = new VirtualConsole(); console.on('jsdomError', error => errors.push(error));
  const dom = new JSDOM('<!doctype html><html lang="en"><body></body></html>', { runScripts: 'outside-only', virtualConsole: console });
  installNotationDom(dom.window);
  const engines: OpenSheetMusicDisplay[] = [];
  Object.defineProperty(dom.window, 'notationEngines', { value: engines });
  let markLoadStarted!: () => void, loads = 0;
  const firstLoad = new Promise<void>(resolve => { markLoadStarted = resolve; });
  Object.defineProperty(dom.window, 'notationLoadStarted', { value: () => { loads += 1; markLoadStarted(); } });
  Object.defineProperty(dom.window, 'notationLoadGate', { value: options.loadReady, writable: true });
  Object.defineProperty(dom.window, 'LiveSmithI18n', { value: {
    t: (text: string, values?: Record<string, string>) => Object.entries(values ?? {}).reduce((result, [key, value]) =>
      result.replaceAll(`{${key}}`, value), dom.window.document.documentElement.lang === 'zh-CN' ? uiCatalogs['zh-CN'][text] ?? text : text),
  } });
  dom.window.eval(`${bundle}\nglobalThis.StaffViews = StaffViews;`);
  const factory = (dom.window as unknown as { StaffViews: { createMidiNotation: typeof createMidiNotation } }).StaffViews;
  let serial = 0;
  const views: ReturnType<typeof createMidiNotation>[] = [];
  const mount = (data: MidiPianoRollData, mode: 'staff' | 'guitar-tab' = 'staff') => {
    const view = factory.createMidiNotation({ id: `staff-${++serial}`, view: mode, label: () => dom.window.document.documentElement.lang === 'zh-CN' ? '乐句' : 'Phrase' });
    views.push(view); dom.window.document.body.append(view.element); view.update(data); return view;
  };
  t.after(() => { for (const view of views) view.dispose(); dom.window.close(); assert.deepEqual(errors, []); });
  async function rendered(view: ReturnType<typeof createMidiNotation>, previous?: Element | null) {
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline) {
      const status = view.element.querySelector<HTMLElement>('[role=status]')!;
      if (!status.hidden) throw new Error(status.textContent ?? 'Score rendering failed');
      const svg = view.element.querySelector('svg');
      if (svg && svg !== previous && view.element.getAttribute('aria-busy') === 'false') return svg;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.fail('The staff SVG did not render');
  }
  const changeGrid = (view: ReturnType<typeof createMidiNotation>, value: string) => {
    const select = view.element.querySelector<HTMLSelectElement>('select')!;
    select.value = value; select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  };
  const notes = () => engines.at(-1)!.GraphicSheet.MeasureList.flatMap(staves => staves.flatMap(stave =>
    stave?.staffEntries.flatMap(entry => entry.graphicalVoiceEntries.flatMap(voice => voice.notes as VexFlowGraphicalNote[])) ?? []));
  async function idle(view: ReturnType<typeof createMidiNotation>) {
    const deadline = Date.now() + 2500;
    while (view.element.getAttribute('aria-busy') === 'true' && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(view.element.getAttribute('aria-busy'), 'false');
  }
  async function waitForLoads(count: number) {
    const deadline = Date.now() + 2500;
    while (loads < count && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(loads, count);
  }
  const pauseLoads = (ready: Promise<void>) => { (dom.window as unknown as { notationLoadGate: Promise<void> }).notationLoadGate = ready; };
  return { dom, mount, rendered, changeGrid, firstLoad, notes, idle, waitForLoads, pauseLoads };
}
function renderedNotes(root: Element) {
  return [...root.querySelectorAll<SVGGElement>('[data-score-pitches]')].filter(note => note.dataset.scorePitches !== '');
}
function pitches(root: Element) {
  return [...new Set(renderedNotes(root).flatMap(note => note.dataset.scorePitches!.split(',').map(Number)))].sort((a, b) => a - b);
}

const paged: MidiPianoRollData = { durationBeats: 128, notes: [
  { pitch: 60, startTime: 32, duration: 1 }, { pitch: 64, startTime: 64, duration: 1 }, { pitch: 67, startTime: 96, duration: 1 },
] };

test('staff previous, next and focus controls navigate real rendered note pages', async t => {
  const h = harness(t); const view = h.mount(paged);
  let svg = await h.rendered(view);
  const [previous, next, focus] = view.element.querySelectorAll<HTMLButtonElement>('button');
  assert.deepEqual(pitches(svg), [60]);
  next!.click(); svg = await h.rendered(view, svg); assert.deepEqual(pitches(svg), [64]);
  previous!.click(); svg = await h.rendered(view, svg); assert.deepEqual(pitches(svg), [60]);
  previous!.click(); svg = await h.rendered(view, svg); assert.deepEqual(pitches(svg), []); assert.equal(previous!.disabled, true);
  focus!.click(); svg = await h.rendered(view, svg); assert.deepEqual(pitches(svg), [60]);
  next!.click(); svg = await h.rendered(view, svg); next!.click(); svg = await h.rendered(view, svg);
  assert.deepEqual(pitches(svg), [67]); assert.equal(next!.disabled, true);
});

test('staff resolution changes the display projection while exact original timing and pitches survive', async t => {
  const h = harness(t);
  const data: MidiPianoRollData = { durationBeats: 4, notes: [{ pitch: 61, startTime: .13, duration: .18, velocity: 91 }] };
  Object.freeze(data.notes[0]); Object.freeze(data.notes); Object.freeze(data);
  const original = JSON.stringify(data);
  const view = h.mount(data); let svg = await h.rendered(view);
  renderedNotes(svg)[0]!.focus();
  h.changeGrid(view, '1/16'); svg = await h.rendered(view, svg);
  const coarseBeat = Number(renderedNotes(svg)[0]!.dataset.scoreBeat);
  assert.equal(coarseBeat, .25); assert.equal(h.dom.window.document.activeElement, renderedNotes(svg)[0]);
  assert.match(renderedNotes(svg)[0]!.getAttribute('aria-label')!, /C♯3 \(61\).*1\.13.*0\.18/);
  h.changeGrid(view, '1/32'); svg = await h.rendered(view, svg);
  assert.equal(Number(renderedNotes(svg)[0]!.dataset.scoreBeat), .125);
  assert.equal(h.dom.window.document.activeElement, renderedNotes(svg)[0]);
  assert.deepEqual(pitches(svg), [61]);
  assert.equal(JSON.stringify(data), original);
});

test('staff refresh localizes live controls, range and original-note accessibility in both languages', async t => {
  const h = harness(t); const data = { durationBeats: 4, notes: [{ pitch: 60, startTime: 0, duration: 1 }] };
  const view = h.mount(data); let svg = await h.rendered(view);
  const [previous, next, focus] = view.element.querySelectorAll<HTMLButtonElement>('button');
  const grid = view.element.querySelector('select')!;
  assert.equal(previous!.textContent, 'Previous page'); assert.equal(next!.textContent, 'Next page'); assert.equal(focus!.textContent, 'Focus notes');
  assert.equal(grid.getAttribute('aria-label'), 'Score resolution'); assert.equal(svg.getAttribute('aria-label'), 'Phrase');
  h.dom.window.document.documentElement.lang = 'zh-CN'; view.update(data, false); svg = await h.rendered(view);
  assert.equal(previous!.textContent, '上一页'); assert.equal(next!.textContent, '下一页'); assert.equal(focus!.textContent, '定位音符');
  assert.equal(grid.getAttribute('aria-label'), '谱面精度'); assert.equal(svg.getAttribute('aria-label'), '乐句');
  assert.match(view.element.querySelector('output')!.textContent!, /第 1–1 小节/);
  assert.match(renderedNotes(svg)[0]!.getAttribute('aria-label')!, /音高 C3 \(60\)/);
  h.dom.window.document.documentElement.lang = 'en'; view.update(data, false); svg = await h.rendered(view);
  assert.equal(grid.getAttribute('aria-label'), 'Score resolution');
  assert.match(renderedNotes(svg)[0]!.getAttribute('aria-label')!, /Pitch C3 \(60\)/);
});

test('staff renders bass, treble and combined source pitches without losing original-note metadata', async t => {
  const h = harness(t);
  const view = h.mount({ durationBeats: 4, notes: [{ pitch: 40, startTime: 0, duration: 1 }] });
  let svg = await h.rendered(view); assert.deepEqual(pitches(svg), [40]);
  assert.match(renderedNotes(svg)[0]!.querySelector('title')!.textContent!, /E1 \(40\)/);
  view.update({ durationBeats: 4, notes: [{ pitch: 88, startTime: 0, duration: 1 }] });
  svg = await h.rendered(view, svg); assert.deepEqual(pitches(svg), [88]);
  view.update({ durationBeats: 4, notes: [{ pitch: 40, startTime: 0, duration: 1 }, { pitch: 88, startTime: 0, duration: 1 }] });
  svg = await h.rendered(view, svg); assert.deepEqual(pitches(svg), [40, 88]);
  assert.ok(renderedNotes(svg).every(note => note.getAttribute('role') === 'img' && note.tabIndex === 0 && note.querySelector('title')));
});

test('staff updates preserve the page unless reset is requested and pending updates render only the latest input', async t => {
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  const h = harness(t, { loadReady: ready }); const view = h.mount(paged);
  await h.firstLoad;
  const replacement = { durationBeats: 128, notes: [{ pitch: 72, startTime: 84, duration: 1 }] };
  view.update(replacement, true); release();
  let svg = await h.rendered(view); assert.deepEqual(pitches(svg), [72]);
  const range = view.element.querySelector('output')!.textContent;
  view.update(paged, false); svg = await h.rendered(view, svg); assert.deepEqual(pitches(svg), [64]);
  assert.equal(view.element.querySelector('output')!.textContent, range);
  view.update(paged, true); svg = await h.rendered(view, svg); assert.deepEqual(pitches(svg), [60]);
});

test('disposing during the first asynchronous engraving load prevents late SVG and future updates', async t => {
  let release!: () => void;
  const h = harness(t, { loadReady: new Promise<void>(resolve => { release = resolve; }) });
  assert.equal(typeof h.dom.window.FontFace, 'undefined');
  const data = { durationBeats: 4, notes: [{ pitch: 60, startTime: 0, duration: 1 }] };
  const disposed = h.mount(data); await h.firstLoad;
  assert.equal(disposed.element.querySelector('svg'), null); disposed.dispose();
  const active = h.mount(data); release(); await h.rendered(active);
  assert.equal(disposed.element.querySelector('svg'), null);
  disposed.update(data, true); assert.equal(disposed.element.querySelector('svg'), null);
});

test('staff width changes coalesce into one animation frame and dispose cancels pending resize drawing', async t => {
  const h = harness(t);
  let resize!: () => void, observed: Element | undefined, disconnects = 0, serial = 0;
  const frames = new Map<number, FrameRequestCallback>(); const cancelled: number[] = [];
  Object.defineProperty(h.dom.window, 'ResizeObserver', { value: class {
    constructor(callback: () => void) { resize = callback; }
    observe(element: Element) { observed = element; }
    disconnect() { disconnects += 1; }
  } });
  h.dom.window.requestAnimationFrame = callback => { const id = ++serial; frames.set(id, callback); return id; };
  h.dom.window.cancelAnimationFrame = id => { cancelled.push(id); frames.delete(id); };
  const view = h.mount({ durationBeats: 12, notes: [{ pitch: 60, startTime: 0, duration: 1 }, { pitch: 64, startTime: 4, duration: 1 }] });
  let svg = await h.rendered(view); assert.deepEqual(pitches(svg), [60, 64]);
  const scroll = view.element.querySelector<HTMLElement>('.staff-scroll')!; assert.equal(observed, scroll);
  let width = 280; Object.defineProperty(scroll, 'clientWidth', { get: () => width });
  resize(); assert.equal(frames.size, 1); assert.equal(view.element.querySelector('svg'), svg);
  width = 560; resize(); width = 280; resize(); assert.equal(frames.size, 1);
  const [frameId, callback] = frames.entries().next().value!; frames.delete(frameId); callback(0);
  svg = await h.rendered(view, svg); assert.deepEqual(pitches(svg), [60, 64]);
  resize(); assert.equal(frames.size, 0); assert.equal(view.element.querySelector('svg'), svg);
  width = 560; resize(); assert.equal(frames.size, 1);
  const [pendingId, pendingCallback] = frames.entries().next().value!;
  view.dispose(); assert.equal(disconnects, 1); assert.deepEqual(cancelled, [pendingId]); assert.equal(frames.size, 0);
  pendingCallback(0); assert.equal(view.element.querySelector('svg'), null);
});

test('real MusicXML engraving retains independent same-staff sustained and moving note sources', async t => {
  const h = harness(t);
  const data = { durationBeats: 4, notes: [
    { pitch: 60, startTime: 0, duration: 2 },
    { pitch: 67, startTime: .25, duration: .5 },
    { pitch: 69, startTime: 1, duration: .5 },
  ] };
  const original = JSON.stringify(data);
  const view = h.mount(data); const svg = await h.rendered(view);
  assert.deepEqual(pitches(svg), [60, 67, 69]);
  const held = renderedNotes(svg).filter(note => note.dataset.scorePitches === '60');
  const melody = renderedNotes(svg).find(note => note.dataset.scorePitches === '67');
  assert.ok(held.length > 0);
  assert.ok(held.every(note => note.getAttribute('aria-label')!.includes('length 2')));
  assert.equal(melody?.dataset.scoreBeat, '0.25');
  assert.match(melody!.getAttribute('aria-label')!, /G3 \(67\).*beat 1\.25.*length 0\.5/);
  assert.equal(JSON.stringify(data), original);
});

function pointer(h: ReturnType<typeof harness>, target: Element, type: 'pointerover' | 'pointerout', relatedTarget: EventTarget | null = null) {
  target.dispatchEvent(new h.dom.window.MouseEvent(type, { bubbles: true, relatedTarget }));
}
function fill(part: Element) { return (part.querySelector('path') ?? part).getAttribute('fill'); }

test('pointer and keyboard highlight real noteheads, external stems and shared beams without clearing each other', async t => {
  const h = harness(t);
  const view = h.mount({ durationBeats: 4, notes: [0, .5, 1, 1.5].map((startTime, index) => ({ pitch: 60 + index * 2, startTime, duration: .5 })) });
  await h.rendered(view);
  const [first, second] = h.notes().filter(note => note.getStemSVG());
  const stem = first!.getStemSVG(), secondStem = second!.getStemSVG(), beam = first!.getBeamSVGs()[0]!;
  const normal = stem.getAttribute('stroke'), normalBeam = fill(beam);
  const accent = '#ff9f1a';
  assert.equal(first!.getSVGGElement().contains(stem), false);
  pointer(h, first!.getNoteheadSVGs()[0]!, 'pointerover');
  assert.equal(stem.getAttribute('stroke'), accent); assert.equal(fill(beam), accent);
  second!.getSVGGElement().focus();
  pointer(h, first!.getNoteheadSVGs()[0]!, 'pointerout');
  assert.equal(stem.getAttribute('stroke'), normal); assert.equal(secondStem.getAttribute('stroke'), accent); assert.equal(fill(beam), accent);
  second!.getSVGGElement().blur(); assert.equal(fill(beam), normalBeam);
  pointer(h, secondStem, 'pointerover');
  assert.equal(secondStem.getAttribute('stroke'), accent); assert.equal(fill(second!.getNoteheadSVGs()[0]!), accent); assert.equal(fill(beam), accent);
  pointer(h, secondStem, 'pointerout');
  assert.equal(secondStem.getAttribute('stroke'), normal); assert.equal(fill(beam), normalBeam);
});

test('chord and tied source segments retain one highlight while either focus or pointer still selects them', async t => {
  const h = harness(t);
  const view = h.mount({ durationBeats: 8, notes: [{ pitch: 60, startTime: 0, duration: 6 }, { pitch: 64, startTime: 0, duration: 6 }] });
  await h.rendered(view);
  const chain = h.notes().filter(note => note.getSVGGElement().dataset.scorePitches === '60,64');
  const segments = [...new Set(chain.map(note => note.getSVGGElement()))]; assert.equal(segments.length, 2);
  const stems = [...new Set(chain.map(note => note.getStemSVG()).filter(Boolean))];
  const ties = [...new Set(chain.flatMap(note => note.getTieSVGs()))]; assert.ok(ties.length > 0);
  const normal = stems[0]!.getAttribute('stroke'), normalTie = fill(ties[0]!);
  segments[0]!.focus(); pointer(h, segments[1]!, 'pointerover'); pointer(h, segments[1]!, 'pointerout');
  assert.ok(stems.every(stem => stem.getAttribute('stroke') === '#ff9f1a'));
  assert.ok(ties.every(tie => fill(tie) === '#ff9f1a'));
  segments[0]!.blur();
  assert.ok(stems.every(stem => stem.getAttribute('stroke') === normal)); assert.ok(ties.every(tie => fill(tie) === normalTie));
});

test('busy state disables stale page controls and clears after render errors and recovery', async t => {
  let release!: () => void;
  const h = harness(t, { loadReady: new Promise<void>(resolve => { release = resolve; }) });
  const view = h.mount(paged); const [previous, next] = view.element.querySelectorAll<HTMLButtonElement>('button');
  await h.firstLoad; assert.equal(view.element.getAttribute('aria-busy'), 'true'); assert.equal(previous!.disabled, true); assert.equal(next!.disabled, true);
  release(); let svg = await h.rendered(view); assert.equal(next!.disabled, false);
  next!.click(); next!.click(); assert.equal(view.element.getAttribute('aria-busy'), 'true'); assert.equal(next!.disabled, true);
  svg = await h.rendered(view, svg); assert.deepEqual(pitches(svg), [64]);
  view.update({ durationBeats: 8, notes: [0, .25, .5, .75, 1].map((startTime, index) => ({ pitch: 60 + index, startTime, duration: 4 })) });
  await h.idle(view); assert.equal(view.element.querySelector<HTMLElement>('[role=status]')!.hidden, false);
  assert.equal(previous!.disabled, true); assert.equal(next!.disabled, true);
  view.update(paged, true); await h.rendered(view); assert.equal(view.element.querySelector<HTMLElement>('[role=status]')!.hidden, true);
});

test('equivalent source updates and locale refresh keep the SVG, keyboard focus and scroll position', async t => {
  const h = harness(t); const data = { durationBeats: 4, notes: [{ pitch: 60, startTime: 0, duration: 1 }] };
  const view = h.mount(data); const svg = await h.rendered(view); const note = renderedNotes(svg)[0]!;
  note.focus(); const scroll = view.element.querySelector<HTMLElement>('.staff-scroll')!; scroll.scrollTop = 75; scroll.scrollLeft = 9;
  view.update({ ...data, notes: data.notes.map(note => ({ ...note })) }); await h.idle(view);
  assert.equal(view.element.querySelector('svg'), svg); assert.equal(h.dom.window.document.activeElement, note);
  h.dom.window.document.documentElement.lang = 'zh-CN'; view.update(data); await h.idle(view);
  assert.equal(view.element.querySelector('svg'), svg); assert.equal(h.dom.window.document.activeElement, note);
  assert.match(note.getAttribute('aria-label')!, /音高 C3/); assert.equal(scroll.scrollTop, 75); assert.equal(scroll.scrollLeft, 9);
});

test('necessary reengraving restores the semantic keyboard focus without changing internal scroll', async t => {
  const h = harness(t); const data = { durationBeats: 4, notes: [{ pitch: 60, startTime: 0, duration: 1 }] };
  const view = h.mount(data); const svg = await h.rendered(view), note = renderedNotes(svg)[0]!;
  note.focus(); const key = note.getAttribute('data-score-key');
  const scroll = view.element.querySelector<HTMLElement>('.staff-scroll')!; scroll.scrollTop = 75; scroll.scrollLeft = 9;
  view.element.style.setProperty('--color-text', '#eeeeee'); view.update(data);
  const replacement = await h.rendered(view, svg); const focused = h.dom.window.document.activeElement;
  assert.equal(focused, renderedNotes(replacement)[0]); assert.notEqual(focused, note);
  assert.equal(focused!.getAttribute('data-score-key'), key); assert.equal(scroll.scrollTop, 75); assert.equal(scroll.scrollLeft, 9);
  (focused as unknown as SVGElement).blur();
  assert.equal(h.notes().find(note => note.getStemSVG())!.getStemSVG().getAttribute('stroke'), '#eeeeee');
});

test('returning to the displayed input while a different score loads restores its real interaction bindings', async t => {
  const h = harness(t); const original = { durationBeats: 4, notes: [{ pitch: 60, startTime: 0, duration: 1 }] };
  const view = h.mount(original); const svg = await h.rendered(view);
  let release!: () => void; h.pauseLoads(new Promise<void>(resolve => { release = resolve; }));
  view.update({ durationBeats: 4, notes: [{ pitch: 72, startTime: 0, duration: 1 }] }); await h.waitForLoads(2);
  view.update(original); release();
  const restored = await h.rendered(view, svg); assert.deepEqual(pitches(restored), [60]);
  const note = h.notes().find(note => note.getStemSVG())!;
  pointer(h, note.getStemSVG(), 'pointerover'); assert.equal(note.getStemSVG().getAttribute('stroke'), '#ff9f1a');
});

test('highlight colors a real accidental, flag and ledger line and restores theme ink on exit', async t => {
  const h = harness(t); const view = h.mount({ durationBeats: 4, notes: [{ pitch: 61, startTime: 0, duration: .5 }] });
  await h.rendered(view); const note = h.notes().find(note => note.getStemSVG())!;
  const flag = note.getFlagSVG(), modifiers = note.getModifierSVGs(), ledgers = note.getLedgerLineSVGs();
  assert.ok(flag); assert.ok(modifiers.length); assert.ok(ledgers.length);
  pointer(h, flag, 'pointerover');
  assert.equal(fill(flag), '#ff9f1a'); assert.ok(modifiers.every(part => fill(part) === '#ff9f1a'));
  assert.ok(ledgers.every(part => part.getAttribute('stroke') === '#ff9f1a'));
  pointer(h, flag, 'pointerout');
  assert.equal(fill(flag), '#f2f2f2'); assert.ok(modifiers.every(part => fill(part) === '#f2f2f2'));
  assert.ok(ledgers.every(part => part.getAttribute('stroke') === '#f2f2f2'));
});

test('source replacement moves keyboard focus to the nearest real note and an empty score keeps focus in its viewport', async t => {
  const h = harness(t); const view = h.mount({ durationBeats: 4, notes: [{ pitch: 60, startTime: 0, duration: 1 }] });
  let svg = await h.rendered(view); renderedNotes(svg)[0]!.focus();
  const scroll = view.element.querySelector<HTMLElement>('.staff-scroll')!; scroll.scrollTop = 75;
  view.update({ durationBeats: 4, notes: [{ pitch: 72, startTime: 1, duration: 1 }, { pitch: 74, startTime: 3, duration: 1 }] }, true);
  svg = await h.rendered(view, svg);
  assert.equal(h.dom.window.document.activeElement?.getAttribute('data-score-pitches'), '72');
  assert.equal(scroll.scrollTop, 0);
  view.update({ durationBeats: 4, notes: [] }); await h.rendered(view, svg);
  assert.equal(h.dom.window.document.activeElement, scroll);
});

test('fragment edges use real library partial ties and highlight the full sustained source without accumulating arcs', async t => {
  const h = harness(t); const data = { durationBeats: 40, notes: [{ pitch: 60, startTime: 0, duration: 40 }, { pitch: 64, startTime: 0, duration: 40 }, { pitch: 67, startTime: 1, duration: 39 }] };
  const view = h.mount(data); let svg = await h.rendered(view);
  const firstPage = h.notes().filter(note => note.getSVGGElement().dataset.scorePitches === '60,64');
  const lastGroup = firstPage.at(-1)!.getSVGGElement();
  const outgoing = [...new Set(firstPage.filter(note => note.getSVGGElement() === lastGroup).flatMap(note => note.getTieSVGs()))];
  assert.ok(outgoing.length > 0);
  type DrawnTie = { isPartial(): boolean; first_note?: unknown; last_note?: unknown; first_indices: number[]; last_indices: number[] };
  const tiesFor = (notes: VexFlowGraphicalNote[]) => [...new Set(notes.flatMap(note =>
    (note.parentVoiceEntry.parentStaffEntry.parentMeasure as unknown as { vfTies: DrawnTie[] }).vfTies))];
  const outgoingPartials = tiesFor(firstPage).filter(tie => tie.isPartial() && tie.first_note === firstPage.at(-1)!.vfnote[0] && !tie.last_note);
  assert.deepEqual(outgoingPartials.flatMap(tie => Array.from(tie.first_indices)).sort(), [0, 1]);
  const firstArcCount = svg.querySelectorAll('.vf-stavetie').length;
  view.update(data); await h.idle(view); assert.equal(view.element.querySelector('svg'), svg); assert.equal(svg.querySelectorAll('.vf-stavetie').length, firstArcCount);
  view.element.querySelectorAll<HTMLButtonElement>('button')[1]!.click(); svg = await h.rendered(view, svg);
  const secondPage = h.notes().filter(note => note.getSVGGElement().dataset.scorePitches === '60,64');
  const firstGroup = secondPage[0]!.getSVGGElement();
  const incoming = [...new Set(secondPage.filter(note => note.getSVGGElement() === firstGroup).flatMap(note => note.getTieSVGs()))];
  assert.ok(incoming.length >= 2, 'incoming and interior outgoing ties remain discoverable on the first visible chord');
  const partials = tiesFor(secondPage).filter(tie => tie.isPartial() && tie.last_note === secondPage[0]!.vfnote[0] && !tie.first_note);
  assert.deepEqual(partials.flatMap(tie => Array.from(tie.last_indices)).sort(), [0, 1]);
  const otherVoice = h.notes().filter(note => note.getSVGGElement().dataset.scorePitches === '67');
  assert.ok(otherVoice.length);
  const otherTies = [...new Set(otherVoice.flatMap(note => note.getTieSVGs()))];
  assert.ok(tiesFor(otherVoice).some(tie => tie.isPartial() && tie.last_note === otherVoice[0]!.vfnote[0]));
  firstGroup.focus(); assert.ok(incoming.every(tie => fill(tie) === '#ff9f1a'));
  assert.ok(otherTies.every(tie => fill(tie) === '#f2f2f2'));
  firstGroup.blur(); assert.ok(incoming.every(tie => fill(tie) === '#f2f2f2'));
  const count = svg.querySelectorAll('.vf-stavetie').length;
  view.element.style.setProperty('--color-text', '#eeeeee'); view.update(data); svg = await h.rendered(view, svg);
  assert.equal(svg.querySelectorAll('.vf-stavetie').length, count);
});


test('OSMD TAB renders real rhythm and retains six-string chords with a held bass', async t => {
  const h = harness(t);
  const view = h.mount({durationBeats: 8, notes: [
    {pitch: 40, startTime: 0, duration: 4},
    {pitch: 50, startTime: 0, duration: 3},
    {pitch: 55, startTime: 0, duration: 2},
    {pitch: 59, startTime: 0, duration: 1.5},
    {pitch: 64, startTime: 0, duration: 1},
    {pitch: 69, startTime: 0, duration: .5},
    {pitch: 69, startTime: .5, duration: .5},
  ]}, 'guitar-tab');
  const svg = await h.rendered(view);
  assert.deepEqual(pitches(svg), [40,50,55,59,64,69]);
  assert.ok(svg.querySelector('.vf-tabnote .vf-stem'));
  assert.equal(view.grid, 'auto');
  const target = renderedNotes(svg)[0]!;
  target.focus();
  assert.equal(h.dom.window.document.activeElement, target);
  assert.ok(target.getAttribute('aria-label')?.includes('Pitch'));
  assert.ok([...target.querySelectorAll('path, text')].every(shape => shape.getAttribute('fill') === '#ff9f1a' || shape.getAttribute('stroke') === '#ff9f1a'));
  target.blur();
  assert.ok([...target.querySelectorAll('path, text')].every(shape => shape.getAttribute('fill') === '#f2f2f2' || shape.getAttribute('stroke') === '#f2f2f2'));
});

test('TAB fragment ties and chord highlight survive page navigation', async t => {
  const h = harness(t);
  const view = h.mount({ durationBeats: 48, notes: [
    { pitch: 40, startTime: 0, duration: 40 },
    { pitch: 64, startTime: 0, duration: 40 },
  ] }, 'guitar-tab');
  let svg = await h.rendered(view);
  assert.ok(svg.querySelector('.vf-stavetie'));
  view.element.querySelectorAll<HTMLButtonElement>('button')[1]!.click();
  svg = await h.rendered(view, svg);
  assert.deepEqual(pitches(svg), [40,64]);
  const target = renderedNotes(svg)[0]!;
  target.focus();
  const ties = h.notes().filter(note => note.vfnote).flatMap(note => note.getTieSVGs());
  assert.ok(ties.length > 0);
  assert.ok(ties.some(tie => tie.querySelector('path')?.getAttribute('fill') === '#ff9f1a'));
  target.blur();
  assert.ok(ties.every(tie => tie.querySelector('path')?.getAttribute('fill') === '#f2f2f2'));
});

test('TAB engraves five independently sustained low strings with physical pitch and fret preserved', async t => {
  const h = harness(t);
  const data = { durationBeats:4, notes:[40,45,50,55,59].map((pitch,index)=>({pitch,startTime:0,duration:4-index*.5})) };
  const view = h.mount(data,'guitar-tab');
  const svg = await h.rendered(view);
  assert.deepEqual(pitches(svg),[40,45,50,55,59]);
  const notes = h.notes().filter(note=>note.sourceNote.Pitch);
  for (const source of data.notes) {
    const projected = notes.filter(note=>note.sourceNote.Pitch!.getHalfTone()+12===source.pitch);
    assert.ok(projected.length>0);
    assert.equal(projected.reduce((sum,note)=>sum+note.sourceNote.Length.RealValue*4,0),source.duration);
  }
  assert.ok([...svg.querySelectorAll('.vf-tabnote text')].every(text=>text.textContent==='0'));
});

test('TAB reports a projected same-string collision and clears the previous SVG', async t => {
  const h = harness(t);
  const view = h.mount({durationBeats:1,notes:[{pitch:64,startTime:0,duration:1}]},'guitar-tab');
  await h.rendered(view);
  await view.update({durationBeats:1,notes:[{pitch:64,startTime:0,duration:.01},{pitch:65,startTime:.02,duration:.01}]});
  assert.equal(view.element.querySelector('svg'),null);
  const status = view.element.querySelector<HTMLElement>('[role=status]')!;
  assert.equal(status.hidden,false);
  assert.equal(status.textContent,'Notation timing places overlapping notes on the same guitar string. Choose a finer score resolution or Staff notation.');
  assert.equal(view.element.getAttribute('aria-busy'),'false');
});
