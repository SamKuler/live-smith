import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { TextEncoder } from 'node:util';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { createScoreEditor } from '../../../src/score/editor.js';
import { routedClipPitchedScore, routedPitchedMidi, routedPitchedXml } from '../../score/support/pitched-instrument-input.js';
import { exportScoreMidi } from '../../../src/score/midi-export.js';
import { parseMidiPerformance, performanceNotes } from '../../../src/score/midi-performance.js';
import type { ScoreDocument } from '../../../src/score/types.js';
import { scoreWorkspaceState, type ScoreWorkspaceState } from '../../../src/score/workspace-state.js';
import { annotatedScore } from '../../score/support/musicxml.js';
import type { createScoreWorkspace } from '../../../src/ui/client/score/workspace.js';
import { workspaceWire } from './support/workspace-wire.js';

const bundle = (await build({ entryPoints: ['src/ui/client/score/workspace.ts'], bundle: true, platform: 'browser', format: 'iife', globalName: 'ScoreWorkspace', write: false })).outputFiles[0]!.text;
const one = importScoreDocument('<score-partwise><part-list><score-part id="S"><part-name>Source</part-name></score-part></part-list><part id="S"><measure><attributes><divisions>1</divisions></attributes><note id="a"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice></note></measure></part></score-partwise>');
const two = importScoreDocument('<score-partwise><part-list><score-part id="S1"><part-name>One</part-name></score-part><score-part id="S2"><part-name>Two</part-name></score-part></part-list><part id="S1"><measure><attributes><divisions>1</divisions></attributes><note id="a"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice></note></measure></part><part id="S2"><measure><attributes><divisions>1</divisions></attributes><note id="b"><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice></note></measure></part></score-partwise>');
const phrase = importScoreDocument(`<score-partwise><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>${[['first', 'A'], ['second', 'D'], ['third', 'E']].map(([id, pitch]) => `<note id="${id}"><pitch><step>${pitch}</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>`).join('')}</measure></part></score-partwise>`);
async function until(condition: () => boolean) { for (let i = 0; i < 100; i++) { if (condition()) return; await new Promise(resolve => setTimeout(resolve, 5)); } assert.fail('Condition was not reached'); }
async function harness(t: test.TestContext, multi = false, annotated = false, destination?: ScoreDocument, trustedMenu = false, sourceDocument = one) {
  const dom = new JSDOM('<!doctype html><body><input id="outside"></body>', { runScripts: 'outside-only' });
  const win = dom.window; let documentFocused = true; Object.defineProperty(win, 'TextEncoder', { value: TextEncoder }); Object.defineProperty(win.document, 'hasFocus', { value: () => documentFocused });
  Object.defineProperty(win, 'LiveSmithI18n', { value: { t: (text: string) => text } });
  const add = win.EventTarget.prototype.addEventListener;
  win.EventTarget.prototype.addEventListener = function (type, listener, options) {
    if (type !== 'keydown' && !(trustedMenu && type === 'click') || typeof listener !== 'function') return add.call(this, type, listener, options);
    const wrapped: EventListener = event => listener.call(this, new Proxy(event, { get(target, key) { if (key === 'isTrusted') return true; const value = Reflect.get(target, key, target); return typeof value === 'function' ? value.bind(target) : value; } }));
    return add.call(this, type, wrapped, options);
  };
  win.eval(bundle + '\nglobalThis.createWorkspace = ScoreWorkspace.createScoreWorkspace;');
  const create = workspaceWire(win, (win as unknown as { createWorkspace: typeof createScoreWorkspace }).createWorkspace);
  const document = destination ?? (annotated ? importScoreDocument(annotatedScore) : createScoreDocument({ title: 'Destination', parts: [{ id: 'P1', name: 'Piano', presetId: 'treble-staff' }], measures: 1, meter: { beats: 4, beatType: 4 } }));
  const editor = await createScoreEditor(document), source = await createScoreEditor(multi ? two : sourceDocument);
  let text = source.prepareClipboard(multi ? ['a', 'b'] : ['a'], multi ? 'b' : 'a', 0).text;
  const snapshot = (): ScoreWorkspaceState => scoreWorkspaceState(editor);
  let painted: Pick<ScoreDocument, 'xml'> | undefined;
  let gate: Promise<void> | undefined, renderStarted: (() => void) | undefined, readGate: Promise<void> | undefined, inspectGate: Promise<void> | undefined, writeGate: Promise<void> | undefined, pasteCalls = 0, inspections = 0, cutCalls = 0;
  const view = create({ initial: snapshot(), actions: {
    async sourceView(id, _revision, mode, layoutId) { return scoreWorkspaceState(editor, id, mode, layoutId); },
    async edit(edits, revision) { const result = await editor.apply(edits, revision); return { ...snapshot(), ...(result.selection !== undefined ? { edit: { selection: result.selection, ...(result.cursor ? { cursor: result.cursor } : {}) } } : {}) }; },
    async history(direction, revision) { await editor[direction](revision); return snapshot(); },
    clipboard: {
      async write({ noteIds, anchorNoteId, revision }) { await writeGate; text = editor.prepareClipboard(noteIds, anchorNoteId, revision).text; },
      async cut({ noteIds, anchorNoteId, revision, insertion }) { cutCalls++; const result = await editor.cutClipboard(noteIds, anchorNoteId, revision, {}, insertion); return { ...snapshot(), edit: result }; },
      async read() { await readGate; return text; },
      async inspect(value, target, revision, lanes, scope) { inspections++; await inspectGate; return editor.inspectClipboard(value, target, lanes, revision, scope?.layoutId ? {layoutId:scope.layoutId} : {}, scope?.cue); },
      async paste(value, target, revision, lanes, scope) { pasteCalls++; const result = await editor.pasteClipboard(value, target, lanes, revision, scope?.layoutId ? {layoutId:scope.layoutId} : {}, scope?.cue); return { ...snapshot(), edit: { selection: result.selection, ...(result.cursor ? { cursor: result.cursor } : {}) } }; },
    },
  }, canvas(select) {
    const element = win.document.createElement('div'); element.tabIndex = 0;
    return { element, async update(next, selected) {
      if (next.revision && gate) { renderStarted?.(); await gate; }
      painted = next;
      const hadFocus = element.contains(win.document.activeElement);
      element.replaceChildren(...inspectScoreDocument(next).notes.map(note => { const node = win.document.createElement('button'); node.dataset.noteId = note.id; node.textContent = note.id; node.setAttribute('aria-pressed', String(selected.includes(note.id))); node.addEventListener('click', event => select({ noteId: note.id, additive: event.ctrlKey || event.metaKey, range: false })); return node; }));
      if (hadFocus && win.document.hasFocus() && (win.document.activeElement === win.document.body || element.contains(win.document.activeElement))) element.querySelector('button')?.focus({ preventScroll: true });
    }, unresolvedNotes() { return []; }, focusNote(id) { const target = [...element.querySelectorAll<HTMLButtonElement>('button')].find(node => node.dataset.noteId === id); (target ?? element).focus({ preventScroll: true }); }, dispose() { element.remove(); } };
  } });
  win.document.body.append(view.element); t.after(() => { view.dispose(); win.close(); });
  async function selectNote(id?: string, additive = false) {
    await view.whenIdle(); const selector = id ? `[data-note-id="${id}"]` : '[data-note-id]';
    const note = view.element.querySelector<HTMLButtonElement>(selector)!; note.focus();
    note.dispatchEvent(new win.MouseEvent('click', { bubbles: true, metaKey: additive }));
    await view.whenIdle(); view.element.querySelector<HTMLButtonElement>(selector)!.focus();
  }
  function press(key: string, metaKey = false) {
    win.document.activeElement!.dispatchEvent(new win.KeyboardEvent('keydown', { key, metaKey, bubbles: true, cancelable: true }));
  }
  async function keyboardClipboard(key: 'c' | 'x' | 'v', id?: string, additive = false) {
    await selectNote(id, additive); press(key, true);
  }
  return { win, view, editor, snapshot, selectNote, press, painted: () => painted, outside: win.document.getElementById('outside') as HTMLInputElement,
    start: (id?: string) => keyboardClipboard('v', id),
    leaveWindow() { documentFocused = false; win.dispatchEvent(new win.Event('blur')); }, pasteCalls: () => pasteCalls, inspections: () => inspections, cutCalls: () => cutCalls,
    holdWrite() { const wait = Promise.withResolvers<void>(); writeGate = wait.promise; return wait; },
    startCut: (id?: string) => keyboardClipboard('x', id),
    startCopy: (id?: string, additive = false) => keyboardClipboard('c', id, additive),
    holdRead() { const wait = Promise.withResolvers<void>(); readGate = wait.promise; return wait; },
    holdInspect() { const wait = Promise.withResolvers<void>(); inspectGate = wait.promise; return wait; },
    holdRender() { const wait = Promise.withResolvers<void>(), started = Promise.withResolvers<void>(); gate = wait.promise; renderStarted = started.resolve; return { wait, started }; },
  };
}

test('an unnamed cue and multi-instrument destination use one editable source label and an existing destination instrument', async t => {
  const source = importScoreDocument(one.xml.replace('<part-name>Source</part-name>','<part-name> </part-name>'));
  const dest = importScoreDocument(phrase.xml.replace('</part-name>','</part-name>' +
    '<score-instrument id="piano"><instrument-name>Piano</instrument-name></score-instrument>' +
    '<score-instrument id="celesta"><instrument-name>Celesta</instrument-name></score-instrument>'));
  const h = await harness(t,false,false,dest,true,source);
  await h.selectNote('second');
  const menu = h.view.element.querySelector<HTMLButtonElement>('button[data-label="Paste as cue"]')!;
  const trigger = menu.closest('.score-export')!.querySelector<HTMLButtonElement>('[aria-haspopup=menu]')!;
  trigger.focus(); h.press('ArrowDown'); menu.focus(); menu.click();
  const label = () => h.view.element.querySelector<HTMLInputElement>('[name=cue-label]');
  await until(()=>!!label());
  label()!.value = 'Flûte & hautbois';
  const form = label()!.closest('.score-transform-properties')!;
  const choose = form.querySelector<HTMLSelectElement>('[name=lane-instrument]')!;
  choose.value = 'celesta'; choose.dispatchEvent(new h.win.Event('change',{bubbles:true}));
  const submit = form.querySelector<HTMLButtonElement>('button[data-label="Paste as cue"]')!;
  submit.focus(); submit.click();
  await until(()=>h.snapshot().document.revision===1);
  const current = inspectScoreDocument(h.snapshot().document);
  assert.ok(current.notes.some(n=>n.cue && n.midiPitch===60));
  assert.ok(current.annotations.some(a=>a.kind==='words' && a.text==='Flûte & hautbois'));
  const xml = new h.win.DOMParser().parseFromString(h.snapshot().document.xml,'application/xml');
  const id = current.notes.find(n=>n.cue && n.midiPitch===60)!.id;
  assert.equal(xml.getElementById(id)?.querySelector('instrument')?.getAttribute('id'),'celesta');
});

test('the cue menu overlays the selected voice with Insert mode active and respects an intervening focus change', async t => {
  const h = await harness(t, false, false, phrase, true);
  await h.view.whenIdle(); h.view.element.querySelector<HTMLButtonElement>('button[data-label="Insert mode"]')!.click();
  await h.selectNote('second');
  const gate = h.holdInspect();
  const cue = h.view.element.querySelector<HTMLButtonElement>('button[data-label="Paste as cue"]')!;
  const trigger = cue.closest('.score-export')!.querySelector<HTMLButtonElement>('[aria-haspopup=menu]')!;
  trigger.focus(); h.press('ArrowDown'); cue.focus(); cue.click();
  await until(()=>h.inspections()===1);
  h.outside.focus(); gate.resolve(); await h.view.whenIdle();
  const notes = inspectScoreDocument(h.snapshot().document).notes;
  assert.deepEqual(notes.filter(n=>!n.cue).map(n=>[n.id,n.at]),[['first','0'],['second','1'],['third','2']]);
  assert.ok(notes.some(n=>n.cue && n.midiPitch===60 && n.at==='1' && n.voice!=='1'));
  assert.equal(h.win.document.activeElement,h.outside);
  await h.selectNote('second');
  const stale = h.holdInspect();
  trigger.focus(); h.press('ArrowDown'); cue.focus(); cue.click();
  await until(()=>h.inspections()===2); h.view.setReadOnly(true); stale.resolve(); await h.view.whenIdle();
  assert.equal(h.pasteCalls(),1);
});

test('Insert paste opens one interval at the selected caret and Undo restores the whole phrase', async t => {
  const h = await harness(t, false, false, phrase); await h.view.whenIdle();
  h.view.element.querySelector<HTMLButtonElement>('button[data-label="Insert mode"]')!.click();
  await h.start('second'); await h.view.whenIdle();
  assert.equal(h.inspections(), 1); assert.equal(h.pasteCalls(), 1); assert.equal(h.snapshot().document.revision, 1);
  const pitched = inspectScoreDocument(h.snapshot().document).notes.filter(note => note.kind === 'pitched');
  assert.deepEqual(pitched.map(note => [note.pitch?.step, note.at]), [['A', '0'], ['C', '1'], ['D', '2'], ['E', '3']]);
  assert.deepEqual([...h.view.selection()], [pitched[1]!.id]);
  h.view.element.querySelector<HTMLButtonElement>('[data-icon-label=Undo]')!.click(); await h.view.whenIdle();
  assert.equal(h.snapshot().document.xml, phrase.xml); assert.deepEqual([...h.view.selection()], ['second']);
});

test('Insert cut closes time after the clipboard write and creates one undoable revision', async t => {
  const h = await harness(t, false, false, phrase); await h.view.whenIdle();
  h.view.element.querySelector<HTMLButtonElement>('button[data-label="Insert mode"]')!.click();
  const held = h.holdWrite(); await h.startCut('first'); assert.equal(h.cutCalls(), 0); assert.equal(h.snapshot().document.revision, 0);
  held.resolve(); await h.view.whenIdle(); assert.equal(h.cutCalls(), 1); assert.equal(h.snapshot().document.revision, 1);
  assert.deepEqual(inspectScoreDocument(h.snapshot().document).notes.filter(note => note.kind === 'pitched').map(note => [note.id, note.at]), [['second', '0'], ['third', '1']]);
  h.view.element.querySelector<HTMLButtonElement>('[data-icon-label=Undo]')!.click(); await h.view.whenIdle();
  assert.equal(h.snapshot().document.xml, phrase.xml); assert.deepEqual([...h.view.selection()], ['first']);
});

test('direct paste focuses its rendered anchor and Undo restores the original selection', async t => {
  const h = await harness(t), original = inspectScoreDocument(h.snapshot().document).notes[0]!.id; await h.start(); await until(() => h.snapshot().document.revision === 1); await h.view.whenIdle();
  await until(() => h.win.document.activeElement?.getAttribute('data-note-id') === h.view.selection()[0]);
  const focused = h.win.document.activeElement!; assert.equal(focused.getAttribute('aria-pressed'), 'true');
  h.view.element.querySelector<HTMLButtonElement>('[data-icon-label="Undo"]')!.click(); await h.view.whenIdle();
  assert.equal(h.snapshot().document.revision, 2); assert.deepEqual([...h.view.selection()], [original]);
});

test('cancel draft retires mapped paste and pending clipboard read or inspection', async t => {
  const mapped = await harness(t, true); await mapped.start(); await until(() => mapped.view.element.querySelectorAll('[data-lane]').length === 2);
  mapped.view.cancelDraft(); assert.equal(mapped.view.element.querySelector('.score-transform-properties'), null);
  const submitting = await harness(t, true); await submitting.start(); await until(() => submitting.view.element.querySelectorAll('[data-lane]').length === 2);
  const form = submitting.view.element.querySelector<HTMLElement>('.score-transform-properties')!;
  const row = [...form.querySelectorAll<HTMLElement>('[data-lane]')].find(value => !value.querySelector<HTMLSelectElement>('[name="lane-part"]')!.disabled)!;
  row.querySelector<HTMLSelectElement>('[name="lane-part"]')!.value = 'P1'; row.querySelector<HTMLInputElement>('[name="lane-voice"]')!.value = '2'; row.querySelector<HTMLInputElement>('[name="lane-staff"]')!.value = '1';
  const inspect = submitting.holdInspect(); [...form.querySelectorAll<HTMLButtonElement>('button')].find(node => node.dataset.label === 'Apply')!.click();
  await until(() => submitting.inspections() === 2); submitting.view.cancelDraft(); inspect.resolve();
  await new Promise(resolve => setTimeout(resolve, 0)); assert.equal(submitting.pasteCalls(), 0); assert.equal(submitting.view.element.querySelector('.score-transform-properties'), null);
  for (const stage of ['read', 'inspect'] as const) {
    const h = await harness(t), gate = stage === 'read' ? h.holdRead() : h.holdInspect(); await h.start();
    if (stage === 'inspect') await until(() => h.inspections() === 1);
    h.view.cancelDraft(); gate.resolve(); await h.view.whenIdle();
    assert.equal(h.pasteCalls(), 0); assert.equal(h.snapshot().document.revision, 0);
  }
});

test('cancel after write resolves but before its continuation prevents cut', async t => {
  const h = await harness(t), write = h.holdWrite(); await h.startCut();
  write.resolve(); h.view.cancelDraft(); await h.view.whenIdle();
  assert.equal(h.cutCalls(), 0); assert.equal(h.snapshot().document.revision, 0);
});

test('paste does not reclaim focus moved to a text field during rendering', async t => {
  const h = await harness(t), gate = h.holdRender(); await h.start(); await gate.started.promise;
  h.outside.focus(); gate.wait.resolve(); await h.view.whenIdle(); await until(() => h.snapshot().document.revision === 1);
  assert.equal(h.win.document.activeElement, h.outside);
});

for (const insertion of [false, true]) test(`mapped ${insertion ? 'Insert paste shifts the destination and' : 'paste'} focuses its anchor after applying`, async t => {
  const h = await harness(t, true, false, insertion ? phrase : undefined); await h.view.whenIdle();
  if (insertion) h.view.element.querySelector<HTMLButtonElement>('button[data-label="Insert mode"]')!.click();
  await h.start(insertion ? 'second' : undefined); await until(() => h.view.element.querySelectorAll('[data-lane]').length === 2);
  const form = h.view.element.querySelector<HTMLElement>('.score-transform-properties')!;
  const rows = [...form.querySelectorAll<HTMLElement>('[data-lane]')]; const other = rows.find(row => !(row.querySelector<HTMLSelectElement>('[name="lane-part"]')!.disabled))!;
  const part = other.querySelector<HTMLSelectElement>('[name="lane-part"]')!, voice = other.querySelector<HTMLInputElement>('[name="lane-voice"]')!, staff = other.querySelector<HTMLInputElement>('[name="lane-staff"]')!;
  part.value = 'P1'; voice.value = '2'; staff.value = '1';
  const apply = [...form.querySelectorAll<HTMLButtonElement>('button')].find(node => node.dataset.label === 'Apply')!; apply.focus(); apply.click();
  await until(() => h.snapshot().document.revision === 1); await h.view.whenIdle(); await until(() => h.win.document.activeElement?.getAttribute('data-note-id') === h.view.selection()[0]);
  const notes = inspectScoreDocument(h.snapshot().document).notes;
  const selected = notes.find(note => note.id === h.view.selection()[0])!; assert.equal(selected.midiPitch, 67);
  if (insertion) assert.equal(notes.find(note => note.id === 'second')?.at, '2');
});


test('paste leaves focus in another iframe or window during rendering', async t => {
  for (const destination of ['iframe', 'window'] as const) {
    const h = await harness(t), gate = h.holdRender(); await h.start(); await gate.started.promise;
    let frame: HTMLIFrameElement | undefined;
    if (destination === 'iframe') { frame = h.win.document.createElement('iframe'); h.win.document.body.append(frame); frame.focus(); }
    else h.leaveWindow();
    gate.wait.resolve(); await h.view.whenIdle(); await until(() => h.snapshot().document.revision === 1);
    if (frame) assert.equal(h.win.document.activeElement, frame); else assert.equal(h.win.document.activeElement, h.win.document.body);
  }
});


test('mapped paste yields to annotation picker and editor, then add-part replaces the editor', async t => {
  const h = await harness(t, true, true); await h.start(); await until(() => h.view.element.querySelectorAll('[data-lane]').length === 2);
  h.view.element.querySelector<HTMLButtonElement>('[data-label="Select annotation…"]')!.click();
  assert.equal(h.view.element.querySelector('[data-lane]'), null);
  const picker = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-selection]')!; assert.ok(picker.options.length > 1); picker.value = picker.options[1]!.value; picker.dispatchEvent(new h.win.Event('change', { bubbles: true }));
  assert.equal(h.view.element.querySelector('[data-lane]'), null); assert.ok(h.view.element.querySelector('[data-score-action=cancel-annotation]'));
  h.view.element.querySelector<HTMLButtonElement>('[data-label="Add part…"]')!.click(); assert.ok(h.view.element.querySelector('[name=add-part-name]')); assert.equal(h.view.element.querySelector('[data-score-action=cancel-annotation]'), null); assert.equal(h.pasteCalls(), 0);
});

test('changing pitch view retires a clipboard read before it can inspect or paste', async t => {
  const h = await harness(t, false, false, phrase);
  const gate = h.holdRead(); await h.start('second');
  const concert = h.view.element.querySelector<HTMLButtonElement>('[data-pitch-view=concert]')!;
  assert.equal(concert.disabled, false); concert.click();
  gate.resolve(); await h.view.whenIdle();
  assert.equal(h.view.pitchView, 'concert'); assert.equal(h.inspections(), 0);
  assert.equal(h.pasteCalls(), 0); assert.equal(h.editor.snapshot().revision, 0);
});

test('copy in concert pitch then paste in a differently transposing written staff preserves sound', async t => {
  const document = importScoreDocument(two.xml
    .replace('<step>C</step>', '<step>D</step>')
    .replace('</attributes><note id="a"', '<transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes><note id="a"')
    .replace('</attributes><note id="b"', '<transpose><diatonic>-4</diatonic><chromatic>-7</chromatic></transpose></attributes><note id="b"'));
  const h = await harness(t, false, false, document);
  const mode = (name: string) => h.view.element.querySelector<HTMLButtonElement>(`[data-pitch-view="${name}"]`)!.click();
  await h.view.whenIdle(); mode('concert'); await h.view.whenIdle();
  await h.startCopy('a'); await h.view.whenIdle();
  mode('written'); await h.view.whenIdle();
  await h.start('b'); await h.view.whenIdle();
  const horn = inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.partId === 'S2' && note.pitch)!;
  assert.equal(h.pasteCalls(), 1); assert.deepEqual([horn.pitch?.step, horn.pitch?.octave, horn.midiPitch], ['G', 4, 60]);
  assert.ok(h.view.selection().includes(horn.id));
});


test('retiring a system clipboard read releases its canvas and busy ownership before it replies', async t => {
  const score = importScoreDocument(phrase.xml.replace('</attributes>', '<transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes>'));
  const h = await harness(t, false, false, score);
  const gate = h.holdRead(); await h.start('second');
  h.view.element.querySelector<HTMLButtonElement>('[data-pitch-view=concert]')!.click();
  await until(() => h.view.pitchView === 'concert');
  assert.equal(h.view.element.getAttribute('aria-busy'), 'false');
  await h.view.whenIdle();
  const note = inspectScoreDocument(h.painted()!).notes.find(item => item.id === 'second')!;
  assert.equal(note.pitch?.step, 'C');
  // A late read can finish while a different real operation owns the workspace.
  const write = h.holdWrite(); await h.startCut('second'); gate.resolve();
  await new Promise(resolve => setTimeout(resolve,0));
  assert.equal(h.view.element.getAttribute('aria-busy'), 'true');
  write.resolve(); await h.view.whenIdle();
  assert.equal(h.pasteCalls(),0); assert.equal(h.cutCalls(),1);
});

const sustainDestination = importScoreDocument(`<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
      <note id="source-first"><pitch><step>A</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>
      <note id="source-gap"><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>
      <note id="source-last"><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>
      <note id="target-head"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><tie type="start"/><voice>1</voice><type>quarter</type><notations><tied type="start"/></notations></note>
    </measure>
    <measure number="2">
      <note id="target-tail"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><tie type="stop"/><voice>1</voice><type>whole</type><notations><tied type="stop"/></notations></note>
    </measure>
    <measure number="3">
      <note id="later"><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>
    </measure>
  </part>
</score-partwise>`);

for (const insertion of [false, true]) test(insertion
  ? 'I enables sparse insert paste and clears the gap across a sustain'
  : 'default sparse paste overwrites two occupied intervals and keeps the gap', async t => {
  const h = await harness(t, false, false, sustainDestination);
  const before = h.editor.snapshot();
  await h.selectNote('source-last');
  await h.startCopy('source-first', true);
  await h.view.whenIdle();
  assert.deepEqual(new Set(h.view.selection()), new Set(['source-first', 'source-last']));
  await h.selectNote('target-tail');
  if (insertion) h.press('i');
  await h.start('target-tail');
  await h.view.whenIdle();

  const after = h.editor.snapshot();
  const alert = h.view.element.querySelector('[role="alert"]:not([hidden])');
  assert.equal(after.revision, before.revision + 1, alert?.textContent ?? undefined);
  const notes = inspectScoreDocument(after).notes.filter(note => note.kind === 'pitched');
  const performance = parseMidiPerformance(await exportScoreMidi(after));
  const ppq = performance.ticksPerQuarterNote;
  const sounds = performanceNotes(performance).map(note => [note.startTick / ppq, note.endTick / ppq, note.pitch]);
  assert.deepEqual(sounds, [
    [0, 1, 69], [1, 2, 62], [2, 3, 64], [3, 4, 60], [4, 5, 69],
    ...(insertion ? [] : [[5, 6, 60]]),
    [6, 7, 64],
    ...(insertion ? [[7, 11, 60], [11, 12, 67]] : [[7, 8, 60], [8, 9, 67]]),
  ]);
  const anchor = notes.find(note => note.at === '4')!;
  const other = notes.find(note => note.at === '6')!;
  assert.deepEqual(new Set(h.view.selection()), new Set([anchor.id, other.id]));
  await until(() => h.win.document.activeElement?.getAttribute('data-note-id') === anchor.id);
  const fieldValue = (name: string) => h.view.element.querySelector<HTMLInputElement>(`[name="${name}"]`)!.value;
  assert.deepEqual([fieldValue('cursor-measure'), fieldValue('cursor-beat')], ['2', '1']);

  h.press('z', true);
  await h.view.whenIdle();
  assert.deepEqual(h.editor.snapshot(), { ...before, revision: before.revision + 2 });
  assert.equal(h.editor.canUndo, false);
  assert.deepEqual(new Set(h.view.selection()), new Set(['target-head', 'target-tail']));
});

test('mapped paste clears both directions of an existing bar and append collision', async t => {
  const destination = importScoreDocument(two.xml.replace('</measure></part>', '</measure><measure number="11"><note id="later"><rest/><duration>1</duration><voice>1</voice></note></measure></part>'));
  const h = await harness(t, true, false, destination); await h.start('later');
  await until(() => !!h.view.element.querySelector('[name=paste-part]'));
  const part = h.view.element.querySelector<HTMLSelectElement>('[name=paste-part]')!, measure = h.view.element.querySelector<HTMLSelectElement>('[name=paste-measure]')!;
  function set(field: HTMLSelectElement, value: string) {
    field.value = value;
    for (const event of ['input', 'change']) field.dispatchEvent(new h.win.Event(event, { bubbles: true }));
  }
  const submit = h.view.element.querySelector<HTMLButtonElement>('.score-transform-properties [data-label=Apply]')!;
  const before = h.inspections();
  assert.equal(measure.value, '2'); set(part, 'S2'); assert.equal(measure.value, '');
  submit.click(); await h.view.whenIdle(); assert.equal(h.inspections(), before);
  set(measure, '2'); set(part, 'S1'); assert.equal(measure.value, '');
  submit.click(); await h.view.whenIdle(); assert.equal(h.pasteCalls(), 0); assert.equal(h.editor.snapshot().revision, 0);
});

test('a named layout commits manual lane mappings through the compacted staff', async t => {
  const destination = importScoreDocument(phrase.xml.replace('</time>', '</time><staves>2</staves>')
    .replaceAll('</note>', '<staff>2</staff></note>'));
  destination.layouts = [{ id: 'desk', name: 'Desk', partSelections: [{ partId: 'P1', staves: [{ staff: 2 }] }] }];
  const h = await harness(t, true, false, destination);
  await h.view.whenIdle();
  h.view.element.querySelector<HTMLButtonElement>('[data-layout-id=desk]')!.click();
  await h.view.whenIdle();
  await h.start('second');
  await until(() => h.view.element.querySelectorAll('[data-lane]').length === 2);
  const form = h.view.element.querySelector<HTMLElement>('.score-transform-properties')!;
  const lane = [...form.querySelectorAll<HTMLElement>('[data-lane]')].find(row => !row.querySelector<HTMLSelectElement>('[name=lane-part]')!.disabled)!;
  lane.querySelector<HTMLSelectElement>('[name=lane-part]')!.value = 'P1';
  lane.querySelector<HTMLInputElement>('[name=lane-voice]')!.value = '2';
  lane.querySelector<HTMLInputElement>('[name=lane-staff]')!.value = '1';
  form.querySelector<HTMLButtonElement>('button[data-label=Apply]')!.click();
  await until(() => h.snapshot().document.revision === 1);
  await h.view.whenIdle();
  assert.equal(h.inspections(), 2);
  assert.equal(h.pasteCalls(), 1);
  assert.equal(form.isConnected, false);
  assert.deepEqual(inspectScoreDocument(h.snapshot().document).notes.filter(note => note.kind === 'pitched' && note.at === '1')
    .map(note => [note.voice, note.staff, note.pitch?.step]).sort(), [['1', 2, 'G'], ['2', 2, 'C']]);
});

test('copy and paste through the shared score workspace resolve the receiving Clip instrument', async t => {
  const initial = await routedClipPitchedScore(), authored = await createScoreEditor(initial);
  const partId = inspectScoreDocument(initial).parts[0]!.id;
  const entered = await authored.apply([{type:'insert-event',position:{partId,staff:1,voice:'2',measureIndex:0,offset:'1'},
    duration:{value:'quarter',dots:0},content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'D',octave:4},instrumentId:'Fl'}]}}],0);
  const gap = inspectScoreDocument(entered.document).notes.find(note=>note.kind==='rest' && note.voice==='2' && note.at==='2')!;
  const h = await harness(t,false,false,entered.document);
  await h.startCopy(entered.selection[0]!);
  await h.view.whenIdle();
  await h.start(gap.id);
  await h.view.whenIdle();
  assert.equal(h.pasteCalls(),1);
  const performed = await routedPitchedMidi(h.editor.snapshot());
  assert.deepEqual(performed.notes,[[0,0,60],[1,1,62],[2,2,62]]);
  assert.deepEqual(h.editor.snapshot().groups,initial.groups);
  h.view.element.querySelector<HTMLButtonElement>('[data-icon-label=Undo]')!.click();
  await h.view.whenIdle();
  assert.deepEqual(await routedPitchedMidi(h.editor.snapshot()),await routedPitchedMidi(entered.document));
});

test('pasting an unassigned pitch into a multi-instrument part distinguishes same-name destinations by ID', async t => {
  const mixed = routedPitchedXml.replace('<midi-instrument id="Cl">',
    '<score-instrument id="Kick"><instrument-name>Kick</instrument-name></score-instrument>' +
    '<midi-instrument id="Kick"><midi-channel>10</midi-channel><midi-unpitched>37</midi-unpitched></midi-instrument>' +
    '<midi-instrument id="Cl">');
  const h = await harness(t, false, false, importScoreDocument(mixed));
  await h.start('lower-gap');
  await until(() => !!h.view.element.querySelector('[name=lane-instrument]'));
  const instrument = h.view.element.querySelector<HTMLSelectElement>('[name=lane-instrument]')!;
  assert.deepEqual([...instrument.options].slice(1).map(item => item.text), ['Woodwind (Cl)', 'Woodwind (Fl)']);
  instrument.value = 'Fl';
  instrument.dispatchEvent(new h.win.Event('change', {bubbles:true}));
  h.view.element.querySelector<HTMLButtonElement>('.score-transform-properties [data-label=Apply]')!.click();
  await until(() => h.editor.snapshot().revision === 1);
  await h.view.whenIdle();
  const current = h.editor.snapshot();
  const pasted = inspectScoreDocument(current).notes.find(note => note.staff === 2 && note.kind === 'pitched')!;
  assert.deepEqual([pasted.instrumentId,pasted.midiPitch], ['Fl',60]);
  assert.ok((await routedPitchedMidi(current)).notes.some(([at,channel,pitch]) => at === 0 && channel === 1 && pitch === 60));
});
