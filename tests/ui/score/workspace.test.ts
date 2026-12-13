import { DEFAULT_SCORE_PAGE } from '../../../src/score/layouts.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createScoreDocument, importScoreDocument, inspectScoreDocument, scoreDocumentView } from '../../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../../src/score/editor.js';
import { appendScoreSource, projectFromLeaf } from '../../../src/score/project.js';
import { indexMusicXml, indexScoreView } from '../../../src/score/index.js';
import { measureDeclarations } from '../../../src/score/measure-declarations.js';
import { child, childElements, parseMusicXml } from '../../../src/score/xml.js';
import type { ScoreEdit } from '../../../src/score/types.js';
import { scoreWorkspaceState } from '../../../src/score/workspace-state.js';
import { annotatedScore } from '../../score/support/musicxml.js';

import { scoreWorkspaceHarness as harness } from './support/workspace.js';

test('score workspace converts a selected rest, adds a chord and undoes the same edit', async t => {
  const h = await harness(t, createScoreDocument({ title: 'New score', parts: [{ id: 'P1', name: 'Piano', presetId: 'treble-staff' }], measures: 1, meter: { beats: 4, beatType: 4 } }));
  await h.view.whenIdle();
  const id = inspectScoreDocument(h.editor.snapshot()).notes[0]!.id; await h.clickNote(id);
  const form = h.view.element.querySelector('form')!;
  form.dispatchEvent(new h.dom.window.Event('submit', { bubbles: true, cancelable: true })); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes[0]!.midiPitch, 60);
  h.view.element.querySelector<HTMLSelectElement>('select[name=pitch]')!.value = 'E';
  h.control('Add chord tone').click(); await h.key('Enter'); h.control('Note input').click(); await h.view.whenIdle();
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.map(note => note.midiPitch), [60, 64]);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.map(note => note.midiPitch), [60]);
  h.control('Redo').click(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.length, 2);
});

function blankScore(clef: 'treble' | 'tab' = 'treble', beats = 4, beatType = 4) {
  return createScoreDocument({ title: 'Input', parts: [{ id: 'P1', name: 'Part', presetId: clef === 'tab' ? 'guitar-tab' : 'treble-staff' }], measures: 1, meter: { beats, beatType } });
}
function change(h: Awaited<ReturnType<typeof harness>>, name: string, value: string) {
  const control = h.view.element.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)!;
  control.value = value; control.dispatchEvent(new h.dom.window.Event('input', { bubbles: true })); return control;
}
function sendKey(h: Awaited<ReturnType<typeof harness>>, key: string, flags: { ctrlKey?: boolean; altKey?: boolean } = {}) {
  h.view.element.querySelector<HTMLElement>('[data-canvas]')!.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key, ...flags, bubbles: true, cancelable: true }));
}
async function enter(h: Awaited<ReturnType<typeof harness>>) {
  await h.view.whenIdle(); await h.clickNote(inspectScoreDocument(h.editor.snapshot()).notes[0]!.id);
  h.control('Note input').click(); change(h, 'note-value', 'quarter'); change(h, 'dots', '0');
}

function insertionScore(extra = '') {
  const quarter = (id: string, step: string, chord = false) => `<note id="${id}">${chord ? '<chord/>' : ''}<pitch><step>${step}</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>quarter</type></note>`;
  const meter = '<attributes><divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>';
  return importScoreDocument(`<score-partwise><part-list><score-part id="P1"><part-name>First</part-name></score-part><score-part id="P2"><part-name>Second</part-name></score-part></part-list><part id="P1"><measure number="1">${meter}${quarter('first', 'C')}${quarter('tone', 'E', true)}<note id="gap"><rest/>${extra}<duration>2</duration><voice>1</voice><type>quarter</type></note>${quarter('next', 'D')}${quarter('last', 'F')}</measure></part><part id="P2"><measure number="1">${meter}${quarter('parallel-first', 'A')}${quarter('parallel-next', 'B')}<forward><duration>2</duration></forward>${quarter('parallel-last', 'G')}</measure></part></score-partwise>`);
}

test('selected chord heads can share, clear or cancel an absolute attack without an extra revision', async t => {
  const h=await harness(t,insertionScore());await h.view.whenIdle();
  const open=()=>{h.control('Velocity…').click();return h.view.element.querySelector<HTMLInputElement>('[name="note-velocity"]')!;};
  const send=async(value:string)=>{const field=change(h,'note-velocity',value);field.closest('form')!.requestSubmit();await h.view.whenIdle();};
  await h.clickNote('first');
  assert.equal(open().placeholder,'Inherited');
  await send('128');assert.equal(h.editor.snapshot().revision,0);
  await send('93');assert.equal(h.editor.documentView().noteVelocities?.first,93);
  await h.clickNote('tone',{ctrlKey:true});assert.equal(open().placeholder,'Mixed velocities');
  change(h,'note-velocity','72');h.view.element.querySelector<HTMLInputElement>('[name="note-velocity"]')!.form!.querySelector<HTMLButtonElement>('[data-label=Cancel]')!.click();
  assert.equal(h.editor.snapshot().revision,1);
  open();await send('72');assert.deepEqual(h.editor.documentView().noteVelocities,{first:72,tone:72});
  const uniform=open();assert.equal(uniform.value,'72');await send('72');assert.equal(h.editor.snapshot().revision,2);
  h.control('Inherit attack velocity').click();uniform.form!.requestSubmit();await h.view.whenIdle();
  assert.equal(h.editor.documentView().noteVelocities,undefined);
  h.control('Undo').click();await h.view.whenIdle();assert.deepEqual(h.editor.documentView().noteVelocities,{first:72,tone:72});
  h.control('Redo').click();await h.view.whenIdle();assert.equal(h.editor.documentView().noteVelocities,undefined);
  await h.clickNote('gap',{ctrlKey:true});assert.equal(h.control('Velocity…').disabled,true);
});

test('a release-only edit preserves mixed attacks and retiring the selection discards unsent values',async t=>{
  const h=await harness(t,insertionScore());await h.view.whenIdle();await h.clickNote('first');
  const open=()=>h.control('Velocity…').click();
  open();change(h,'note-velocity','93').form!.requestSubmit();await h.view.whenIdle();
  await h.clickNote('tone',{ctrlKey:true});open();
  const input=change(h,'note-release-velocity','0');
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name="note-velocity"]')!.placeholder,'Mixed velocities');
  input.form!.requestSubmit();await h.view.whenIdle();
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls.at(-1)!.edits)),['first','tone'].map(noteId=>({type:'set-note-release-velocity',noteId,releaseVelocity:0})));
  assert.deepEqual(h.editor.documentView().noteVelocities,{first:93});
  open();const stale=change(h,'note-release-velocity','127').form!;
  await h.clickNote('next');stale.requestSubmit();await h.view.whenIdle();
  assert.equal(h.editor.snapshot().revision,2);
  assert.deepEqual(h.editor.documentView().noteReleaseVelocities,{first:0,tone:0});
});

test('keyboard entry captures Insert mode for queued gestures and restores the advanced caret on redo', async t => {
  const h = await harness(t, insertionScore()); await h.view.whenIdle(); await h.clickNote('gap');
  h.control('Note input').click(); change(h, 'note-value', 'quarter');
  const toggle = h.control('Insert mode'); assert.equal(toggle.getAttribute('aria-pressed'), 'false');
  await h.key('i'); assert.equal(toggle.getAttribute('aria-pressed'), 'true');
  const held = Promise.withResolvers<void>(); h.setGate(held.promise);
  sendKey(h, 'g'); sendKey(h, 'a');
  sendKey(h, 'i'); assert.equal(toggle.getAttribute('aria-pressed'), 'false');
  change(h, 'pitch', 'B'); sendKey(h, 'Enter');
  assert.equal(h.calls.length, 1);
  held.resolve(); await h.view.whenIdle();
  const pitched = () => inspectScoreDocument(h.editor.snapshot()).notes.filter(n => n.partId === 'P1' && n.kind === 'pitched').map(n => [n.pitch?.step, n.at]);
  assert.deepEqual(pitched(), [['C', '0'], ['E', '0'], ['G', '1'], ['A', '2'], ['B', '3'], ['D', '4'], ['F', '5']]);
  assert.deepEqual(h.calls.map(call => [call.revision, 'insertion' in call.edits[0]! ? call.edits[0].insertion?.scope : undefined]), [[0, 'voice'], [1, 'voice'], [2, undefined]]);
  const caret = () => h.interactions().entry?.current()?.cursor;
  const after = caret(); assert.equal(after?.measureIndex, 1); assert.equal(after?.offset, '0');
  h.control('Undo').click(); await h.view.whenIdle(); assert.ok(!pitched().some(([pitch, at]) => pitch === 'B' && at === '3'));
  assert.equal(caret()?.measureIndex, 0); assert.equal(caret()?.offset, '3');
  h.control('Redo').click(); await h.view.whenIdle(); assert.deepEqual(caret(), after);
  assert.ok(pitched().some(([pitch, at]) => pitch === 'B' && at === '3'));
});

test('Insert scope and dotted toolbar or property edits resize the selected event in one revision', async t => {
  const h = await harness(t, insertionScore()); await h.view.whenIdle(); await h.clickNote('next');
  const inputMenu = h.view.element.querySelector<HTMLElement>('[role=menu][aria-label=Input]')!;
  const open = () => (inputMenu.previousElementSibling as HTMLButtonElement).click();
  const menuToggle = inputMenu.querySelector<HTMLButtonElement>('[data-score-command=insertMode]')!;
  const whole = h.control('Entire source score'), scope = h.control('Current part'), toolbarToggle = h.control('Insert mode');
  open(); assert.equal(h.control('Current voice').getAttribute('aria-checked'), 'true'); whole.click();
  open(); menuToggle.click(); assert.equal(toolbarToggle.getAttribute('aria-pressed'), 'true');
  assert.equal(menuToggle.getAttribute('aria-checked'), 'true'); assert.equal(menuToggle.getAttribute('aria-keyshortcuts'), 'I');
  assert.match(toolbarToggle.dataset.tooltip!, /Entire source score/);
  const at = (id: string) => inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.id === id);
  h.view.element.querySelector<HTMLButtonElement>('.score-input-tools [aria-label=Dotted]')!.click(); await h.view.whenIdle();
  assert.equal(at('next')?.duration, '3/2'); assert.equal(at('last')?.at, '7/2'); assert.equal(at('parallel-last')?.at, '7/2');
  assert.equal(h.editor.snapshot().revision, 1);
  open(); scope.click(); assert.equal(scope.getAttribute('aria-checked'), 'true'); assert.equal(whole.getAttribute('aria-checked'), 'false');
  const dots = change(h, 'dots', '0'); dots.dispatchEvent(new h.dom.window.Event('change', { bubbles: true })); await h.view.whenIdle();
  assert.equal(at('next')?.duration, '1'); assert.equal(at('last')?.at, '3'); assert.equal(at('parallel-last')?.at, '7/2');
  assert.deepEqual(h.calls.map(call => [call.revision, call.edits[0]?.type, 'insertion' in call.edits[0]! ? call.edits[0].insertion?.scope : undefined]), [[0, 'set-duration', 'score'], [1, 'set-duration', 'part']]);
  h.control('Undo').click(); await h.view.whenIdle(); assert.equal(at('last')?.at, '7/2');
});

test('Insert mode closes complete chord and rest intervals while partial chords keep their time', async t => {
  const h = await harness(t, insertionScore()); await h.view.whenIdle(); await h.clickNote('gap');
  const at = (id: string) => inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.id === id)?.at;
  assert.equal(h.control('Delete note').disabled, true); await h.key('Delete'); assert.equal(h.editor.snapshot().revision, 0);
  h.control('Insert mode').click(); assert.equal(h.control('Delete note').disabled, false);
  await h.key('Delete'); assert.equal(at('gap'), undefined); assert.equal(at('next'), '1');
  h.control('Undo').click(); await h.view.whenIdle();
  await h.clickNote('tone'); await h.key('Backspace');
  assert.equal(at('tone'), undefined); assert.equal(at('first'), '0'); assert.equal(at('next'), '2');
  h.control('Undo').click(); await h.view.whenIdle();
  await h.clickNote('first'); await h.clickNote('next', { shiftKey: true });
  h.control('Delete note').click(); await h.view.whenIdle();
  assert.equal(at('first'), undefined); assert.equal(at('tone'), undefined); assert.equal(at('gap'), undefined); assert.equal(at('next'), undefined);
  assert.equal(at('last'), '0'); assert.equal(at('parallel-next'), '1');
  assert.deepEqual(h.calls.map(call => [call.revision, call.edits.length, call.edits[0]!.type]), [[0, 1, 'delete-events'], [2, 1, 'delete-events'], [4, 1, 'delete-events']]);
  h.control('Undo').click(); await h.view.whenIdle(); assert.equal(at('last'), '3');
});

test('Insert shortcut respects score focus, menu, editing controls, IME, modifiers and read-only state', async t => {
  const h = await harness(t, insertionScore()); await h.view.whenIdle(); await h.clickNote('first');
  const toggle = h.control('Insert mode'), canvas = h.view.element.querySelector<HTMLElement>('[data-canvas]')!;
  const key = (target: HTMLElement, options: KeyboardEventInit = {}) => {
    const event = new h.dom.window.KeyboardEvent('keydown', { key: 'i', bubbles: true, cancelable: true, ...options });
    target.dispatchEvent(event); return event.defaultPrevented;
  };
  const input = h.view.element.querySelector<HTMLInputElement>('input[name=octave]')!;
  input.focus(); assert.equal(key(input), false); assert.equal(key(canvas), false);
  const editable = h.dom.window.document.createElement('div'); editable.setAttribute('contenteditable', 'true'); editable.tabIndex = 0;
  const text = h.dom.window.document.createElement('span'); editable.append(text); canvas.append(editable);
  editable.focus(); assert.equal(key(text), false);
  const menu = h.view.element.querySelector<HTMLElement>('[role=menu][aria-label=Input]')!;
  (menu.previousElementSibling as HTMLButtonElement).click();
  assert.equal(key(h.dom.window.document.activeElement as HTMLElement), false); assert.equal(menu.hidden, false);
  canvas.focus();
  canvas.dispatchEvent(new h.dom.window.CompositionEvent('compositionstart', { bubbles: true }));
  assert.equal(key(canvas), false);
  canvas.dispatchEvent(new h.dom.window.CompositionEvent('compositionend', { bubbles: true }));
  for (const options of [{ repeat: true }, { shiftKey: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }, { isComposing: true }]) assert.equal(key(canvas, options), false);
  h.view.setReadOnly(true); assert.equal(toggle.disabled, true); assert.equal(key(canvas), false); assert.equal(toggle.getAttribute('aria-pressed'), 'false');
  h.view.setReadOnly(false); assert.equal(key(canvas), true); assert.equal(toggle.getAttribute('aria-pressed'), 'true');
});

test('changing from a source to the full score clears Insert mode and retires entry for that source', async t => {
  const leaf = insertionScore(), project = appendScoreSource(leaf, blankScore());
  const editor = await createScoreOwnerEditor(project);
  const [first, second] = project.sources;
  const heldView = Promise.withResolvers<void>(), heldEdit = Promise.withResolvers<void>(), committed = Promise.withResolvers<void>();
  const edits: (string | undefined)[] = [];
  let sourceId: () => string | undefined;
  const h = await harness(t, leaf, undefined, { workspace: scoreWorkspaceState(editor), actions: {
    async sourceView(id) { if (id === first!.id) await heldView.promise; return scoreWorkspaceState(editor, id); },
    async edit(commands, revision) {
      const id = sourceId(); edits.push(id);
      const result = await editor.apply(JSON.parse(JSON.stringify(commands)), revision, id ? { sourceId: id } : {}).catch(reason => { committed.reject(reason); throw reason; });
      committed.resolve();
      await heldEdit.promise;
      return { ...scoreWorkspaceState(editor, id), edit: { selection: result.selection ?? [], ...(result.cursor ? { cursor: result.cursor } : {}) } };
    },
    async history(direction, revision) { await editor[direction](revision); return scoreWorkspaceState(editor); },
  } });
  sourceId = () => h.view.sourceId;
  const picker = h.view.element.querySelector<HTMLSelectElement>('[name=score-source]')!, toggle = h.control('Insert mode');
  const choose = (id: string) => { picker.value = id; picker.dispatchEvent(new h.dom.window.Event('change', { bubbles: true })); };
  await h.view.whenIdle(); assert.equal(toggle.disabled, true);
  choose(first!.id); assert.equal(toggle.disabled, true);
  choose(''); heldView.resolve(); await h.view.whenIdle();
  assert.equal(h.view.sourceId, undefined); assert.equal(toggle.disabled, true);
  choose(first!.id); await h.view.whenIdle(); assert.equal(toggle.disabled, false);
  await h.clickNote('gap'); toggle.click(); h.control('Note input').click(); change(h, 'note-value', 'quarter');
  sendKey(h, 'g'); sendKey(h, 'a');
  assert.equal(picker.disabled, true); assert.deepEqual(edits, [first!.id]);
  await committed.promise;
  // A host snapshot can retire a view while a previously submitted edit is still replying.
  const current = scoreWorkspaceState(editor);
  h.view.update({ ...current, sources: current.sources!.filter(source => source.id !== first!.id) });
  assert.equal(toggle.disabled, true); assert.equal(toggle.getAttribute('aria-pressed'), 'false');
  heldEdit.resolve(); await h.view.whenIdle();
  assert.deepEqual(edits, [first!.id]); assert.equal(h.view.sourceId, undefined);
  choose(second!.id); await h.view.whenIdle();
  assert.equal(toggle.disabled, false); assert.equal(toggle.getAttribute('aria-pressed'), 'false');
  assert.equal(h.control('Note input').getAttribute('aria-pressed'), 'false');
  assert.equal(editor.leaf(second!.id).xml, project.sources[1]!.document.xml);
});

test('appending a source retires the leaf editing view before its queued entry can continue', async t => {
  const leaf = insertionScore(), editor = await createScoreOwnerEditor(leaf);
  const committed = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
  const revisions: number[] = [];
  const snapshot = () => scoreWorkspaceState(editor);
  const h = await harness(t, leaf, undefined, { workspace: snapshot(), actions: {
    async edit(edits, revision) {
      revisions.push(revision);
      const edit = await editor.apply(JSON.parse(JSON.stringify(edits)), revision).catch(reason => { committed.reject(reason); throw reason; });
      const receipt = { ...snapshot(), ...(edit.selection ? { edit: { selection: edit.selection, ...(edit.cursor ? { cursor: edit.cursor } : {}) } } : {}) };
      committed.resolve(); await held.promise; return receipt;
    },
    async history(direction, revision) { await editor[direction](revision); return snapshot(); },
  } });
  await h.view.whenIdle(); await h.clickNote('gap');
  const mode = h.control('Insert mode'), entry = h.control('Note input');
  mode.click(); entry.click(); change(h, 'note-value', 'quarter');
  sendKey(h, 'g'); sendKey(h, 'a'); assert.deepEqual(revisions, [0]); await committed.promise;
  await editor.append(blankScore(), 1, async () => {});
  h.view.update(snapshot()); held.resolve(); await h.view.whenIdle();
  const alert = h.view.element.querySelector<HTMLElement>('[role=alert]')!;
  assert.equal(alert.hidden, true, alert.textContent ?? '');
  assert.deepEqual(revisions, [0]); assert.equal(snapshot().document.revision, 2);
  assert.equal(mode.disabled, true); assert.equal(mode.getAttribute('aria-pressed'), 'false');
  assert.equal(entry.getAttribute('aria-pressed'), 'false'); assert.deepEqual([...h.view.selection()], []);
  assert.equal(h.view.element.querySelector<HTMLElement>('.score-position')!.hidden, true);
  const projectedNote = inspectScoreDocument(snapshot().document).notes.find(note => note.kind === 'pitched')!;
  await h.clickNote(projectedNote.id); entry.click(); assert.equal(entry.getAttribute('aria-pressed'), 'true');
  await editor.undo(2); h.view.update(snapshot()); await h.view.whenIdle();
  assert.equal(mode.disabled, false); assert.equal(mode.getAttribute('aria-pressed'), 'false');
  assert.equal(entry.getAttribute('aria-pressed'), 'false'); assert.deepEqual([...h.view.selection()], []);
  assert.equal(h.view.element.querySelector<HTMLElement>('.score-position')!.hidden, true);
  assert.ok(inspectScoreDocument(snapshot().document).notes.some(note => note.pitch?.step === 'G' && note.at === '1'));
});

for (const locale of ['en', 'zh-CN'] as const) test(`Insert labels and positioned time-map errors render in ${locale}`, async t => {
  const before = insertionScore('<v:extension xmlns:v="urn:vendor"/>');
  const h = await harness(t, before, undefined, { locale }); await h.view.whenIdle(); await h.clickNote('gap');
  const toggle = h.control('Insert mode'); toggle.click();
  assert.equal(toggle.textContent, locale === 'en' ? 'Insert mode' : '插入模式');
  assert.equal(h.control('Current part').textContent, locale === 'en' ? 'Current part' : '当前分部');
  assert.equal(toggle.dataset.tooltip, locale === 'en' ? 'Insert mode · I · Current voice' : '插入模式 · I · 当前声部');
  await h.key('Delete');
  const alert = h.view.element.querySelector<HTMLElement>('[role=alert]')!;
  assert.equal(alert.hidden, false);
  assert.equal(alert.textContent, locale === 'en' ? 'Part P1, measure 1: Imported note data would be removed.' : '分部 P1 第 1 小节：此次编辑会移除导入音符的附加数据。');
  assert.deepEqual(h.editor.snapshot(), before); assert.equal(h.editor.canUndo, false);
});

test('starting note input from its toolbar button transfers keyboard entry to the score', async t => {
  const h = await harness(t, blankScore()); await h.view.whenIdle();
  h.control('Note input').focus(); h.control('Note input').click();
  assert.equal(h.dom.window.document.activeElement, h.view.element.querySelector('[data-canvas]'));
  h.dom.window.document.activeElement!.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'c', bubbles: true, cancelable: true }));
  await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched').length, 1);
});

test('input navigation moves the pending caret and pitch without editing the previous note', async t => {
  const h = await harness(t, blankScore()); await enter(h);
  await h.key('c'); const revision = h.editor.snapshot().revision;
  await h.key('ArrowUp'); assert.equal(h.editor.snapshot().revision, revision);
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.kind === 'pitched')!.midiPitch, 60);
  await h.key('ArrowRight'); assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-beat]')!.value, '3');
  await h.key('Enter');
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched').map(note => [note.at, note.midiPitch]), [['0', 60], ['2', 61]]);
  await h.key('Home'); assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-beat]')!.value, '1');
});

test('displayed pitch fields and queued entry use the octave line at each committed position', async t => {
  const document = blankScore(), editor = await createScoreEditor(document);
  const start = { partId: 'P1', measureIndex: 0, offset: '0', staff: 1, voice: '1' };
  await editor.apply([{ type: 'insert-annotation', annotation: { kind: 'octave-shift', start, end: { ...start, offset: '2' }, shift: 'down', size: 8, placement: 'above' } }], 0);
  const h = await harness(t, editor.snapshot(), editor); await enter(h);
  sendKey(h, 'c'); sendKey(h, 'd'); sendKey(h, 'e'); await h.view.whenIdle();
  const notes = inspectScoreDocument(editor.snapshot()).notes.filter(note => note.kind === 'pitched');
  assert.deepEqual(notes.map(note => [note.at, note.midiPitch]), [['0', 72], ['1', 74], ['2', 64]]);
  h.control('Note input').click(); await h.clickNote(notes[0]!.id);
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=octave]')!.value, '4');
  const pitch = change(h, 'pitch', 'G'); pitch.dispatchEvent(new h.dom.window.Event('change', { bubbles: true })); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(editor.snapshot()).notes.find(note => note.id === notes[0]!.id)!.midiPitch, 79);
});

test('queued input recovers at an unsupported octave line and keeps the accepted edit and undo', async t => {
  const editor = await createScoreEditor(blankScore());
  const position = { partId: 'P1', measureIndex: 0, offset: '1', staff: 1, voice: '1' };
  await editor.apply([{ type: 'insert-annotation', annotation: { kind: 'octave-shift', start: position, end: { ...position, offset: '3' }, shift: 'down', size: 22, placement: 'above' } }], 0);
  const h = await harness(t, editor.snapshot(), editor); await enter(h);
  const held = Promise.withResolvers<void>(); h.setGate(held.promise);
  for (const key of ['c', 'd', 'e']) sendKey(h, key);
  held.resolve(); await h.view.whenIdle();
  const notes = () => inspectScoreDocument(editor.snapshot()).notes.filter(note => note.kind === 'pitched').map(note => [note.at, note.midiPitch]);
  assert.deepEqual(notes(), [['0', 60]]);
  assert.deepEqual(h.calls.map(call => call.revision), [1]);
  const error = h.view.element.querySelector<HTMLElement>('[role=alert]')!;
  assert.equal(error.hidden, false);
  assert.match(error.textContent!, /octave line/);
  await h.key('End'); await h.key('f');
  assert.deepEqual(notes(), [['0', 60], ['4', 65]]);
  assert.equal(error.hidden, true);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.deepEqual(notes(), [['0', 60]]);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.deepEqual(notes(), []);
});

test('Input menu shares chord mode and staff voice with the toolbar and persistent position', async t => {
  const h = await harness(t, blankScore()); await enter(h);
  const menu = h.view.element.querySelector<HTMLElement>('[role=menu][aria-label=Input]')!;
  const trigger = menu.previousElementSibling as HTMLButtonElement;
  const toolbarVoice = h.view.element.querySelector<HTMLSelectElement>('[name=input-voice]')!;
  const toolbarChord = h.view.element.querySelector<HTMLButtonElement>('.score-input-tools [aria-label="Chord input"]')!;
  const footer = h.view.element.querySelector<HTMLOutputElement>('.score-current-position')!;
  assert.equal(h.view.element.querySelector<HTMLDetailsElement>('.score-position')!.open, false);
  trigger.click();
  const menuChord = h.control('Chord input');
  assert.equal(menuChord.disabled, false); menuChord.click();
  assert.equal(toolbarChord.getAttribute('aria-pressed'), 'true');
  assert.equal(menuChord.getAttribute('aria-checked'), 'true');
  trigger.click(); menu.querySelector<HTMLButtonElement>('[data-voice="2"]')!.click();
  assert.equal(toolbarVoice.value, '2');
  assert.equal(h.dom.window.document.activeElement, h.view.element.querySelector('[data-canvas]'));
  assert.match(footer.value, /Staff 1 · Voice 2.*Beat 1 \(1\/4\)/);
  toolbarVoice.value = '3'; toolbarVoice.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  trigger.click();
  assert.equal(menu.querySelector('[data-voice][aria-checked=true]')?.textContent, 'Voice 3');
  menuChord.click(); assert.equal(toolbarChord.getAttribute('aria-pressed'), 'false');
  await h.key('c');
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.kind === 'pitched')?.voice, '3');
  assert.match(footer.value, /Staff 1 · Voice 3.*Beat 2 \(1\/4\)/);
});

test('graphical duration and accidental controls edit the selected event directly with undo', async t => {
  const h = await harness(t, blankScore()); await h.view.whenIdle(); await h.clickNote(inspectScoreDocument(h.editor.snapshot()).notes[0]!.id);
  h.control('Apply').click(); await h.view.whenIdle();
  h.view.element.querySelector<HTMLButtonElement>('.score-input-tools [aria-label="Eighth"]')!.click(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.kind === 'pitched')!.duration, '1/2');
  h.view.element.querySelector<HTMLButtonElement>('.score-input-tools [aria-label="Sharp"]')!.click(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.kind === 'pitched')!.midiPitch, 61);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.kind === 'pitched')!.midiPitch, 60);
});

test('the symbols sidebar places a staff clef and retains its selection through editing and undo', async t => {
  const score = createScoreDocument({ title: 'Piano', parts: [{ id: 'P1', name: 'Piano', presetId: 'piano' }], measures: 2, meter: { beats: 4, beatType: 4 } });
  const h = await harness(t, score); await h.view.whenIdle();
  h.control('Sidebar').click(); h.view.element.querySelector<HTMLButtonElement>('[data-symbol-id="clef-alto"]')!.click();
  assert.equal(h.interactions().entry!.active(), true);
  h.interactions().entry!.commit({ partId: 'P1', measureIndex: 1, offset: '0', staff: 2, kind: 'rest' }); await h.view.whenIdle();
  assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=declaration-clef]')!.value, 'alto');
  h.control('Apply annotation').click(); await h.view.whenIdle();
  const declaration = inspectScoreDocument(h.editor.snapshot()).declarations.find(value => value.kind === 'clef' && value.measureIndex === 1)!;
  assert.equal(declaration.staff, 2); assert.equal(h.decoration().declarationId, declaration.id);
  change(h, 'declaration-clef', 'tenor'); h.control('Apply annotation').click(); await h.view.whenIdle();
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).declarations.find(value => value.id === declaration.id)!.value, { clef: 'tenor', octaveChange: 0 });
  h.control('Undo').click(); await h.view.whenIdle();
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).declarations.find(value => value.id === declaration.id)!.value, { clef: 'alto', octaveChange: 0 });
});

test('placing a note mark through the palette supports editing, deletion and undo in one property workflow', async t => {
  const h = await harness(t, blankScore()); await h.view.whenIdle();
  h.control('Sidebar').click(); h.view.element.querySelector<HTMLButtonElement>('[data-symbol-category="articulation"]')!.click();
  h.view.element.querySelector<HTMLButtonElement>('[data-symbol-id="fermata-normal"]')!.click();
  h.interactions().entry!.commit({ partId: 'P1', measureIndex: 0, offset: '0', staff: 1, kind: 'rest' }); await h.view.whenIdle();
  h.control('Apply annotation').click(); await h.view.whenIdle();
  const mark = inspectScoreDocument(h.editor.snapshot()).annotations.find(value => value.kind === 'note-mark')!;
  assert.equal(h.decoration().annotationId, mark.id);
  change(h, 'symbol-shape', 'square'); h.control('Apply annotation').click(); await h.view.whenIdle();
  const changed = inspectScoreDocument(h.editor.snapshot()).annotations.find(value => value.id === mark.id)!;
  assert.ok(changed.kind === 'note-mark'); assert.deepEqual(changed.mark, { type: 'fermata', shape: 'square' });
  h.control('Delete annotation').click(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).annotations.some(value => value.id === mark.id), false);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).annotations.some(value => value.id === mark.id), true);
});

test('rhythm input inserts inside silence and duration editing leaves following notes at their original onset', async t => {
  const h = await harness(t, blankScore()); await enter(h);
  change(h, 'cursor-beat', '2'); change(h, 'pitch', 'E'); h.control('Insert note').click(); await h.view.whenIdle();
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.map(note => [note.at, note.duration, note.kind]), [['0', '1', 'rest'], ['1', '1', 'pitched'], ['2', '2', 'rest']]);
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-beat]')!.value, '3');
  const inserted = inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.kind === 'pitched')!;
  assert.deepEqual([...h.view.selection()], [inserted.id]);
  h.control('Note input').click(); change(h, 'note-value', 'eighth'); h.control('Apply').click(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.id === inserted.id)!.duration, '1/2');
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.at === '2')!.duration, '2');
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.id === inserted.id)!.duration, '1');
});

test('continuous canvas entry retains every captured pitch and uses returned cursor and latest revision through the document end', async t => {
  const h = await harness(t, blankScore()); await enter(h);
  let release!: () => void; h.setGate(new Promise<void>(resolve => { release = resolve; }));
  for (const key of ['c', 'd', 'e', 'f', 'g', 'a']) sendKey(h, key);
  assert.equal(h.calls.length, 1);
  let idle = false; const waiting = h.view.whenIdle().then(() => { idle = true; }); await Promise.resolve(); assert.equal(idle, false);
  release(); await waiting;
  assert.deepEqual(h.calls.map(call => call.revision), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched').map(note => [note.at, note.midiPitch]), [['0', 60], ['1', 62], ['2', 64], ['3', 65], ['4', 67], ['5', 69]]);
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-measure]')!.value, '2');
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-beat]')!.value, '3');
});

test('a rejected continuous input clears pending keys and preserves drafts for retry', async t => {
  const h = await harness(t, blankScore()); await enter(h);
  let release!: () => void; h.setGate(new Promise<void>(resolve => { release = resolve; })); h.reject();
  sendKey(h, 'c'); sendKey(h, 'd'); sendKey(h, 'e'); release(); await h.view.whenIdle();
  assert.equal(h.calls.length, 1); assert.equal(h.editor.snapshot().revision, 0);
  assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=pitch]')!.value, 'E');
  assert.equal(h.view.element.querySelector<HTMLElement>('[role=alert]')!.hidden, false);
});

test('Escape cancels unstarted entry and its pending result cannot restore the old input cursor', async t => {
  const h = await harness(t, blankScore()); await enter(h);
  let release!: () => void; h.setGate(new Promise<void>(resolve => { release = resolve; }));
  const original = [...h.view.selection()]; sendKey(h, 'c'); sendKey(h, 'd'); sendKey(h, 'Escape');
  assert.equal(h.control('Note input').getAttribute('aria-pressed'), 'false');
  release(); await h.view.whenIdle(); assert.equal(h.calls.length, 1);
  assert.equal(h.control('Note input').getAttribute('aria-pressed'), 'false');
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-beat]')!.value, '1');
  assert.deepEqual([...h.view.selection()], original.filter(id => inspectScoreDocument(h.editor.snapshot()).notes.some(note => note.id === id)));
});

test('disposing cancels unstarted entry while whenIdle drains the admitted edit', async t => {
  const h = await harness(t, blankScore()); await enter(h);
  let release!: () => void; h.setGate(new Promise<void>(resolve => { release = resolve; }));
  sendKey(h, 'c'); sendKey(h, 'd'); h.view.dispose(); release(); await h.view.whenIdle();
  assert.equal(h.calls.length, 1); assert.equal(h.editor.snapshot().revision, 1);
});

test('TAB Enter accepts open strings, inactive pitch validation is excluded, and rest insertion ignores pitch drafts', async t => {
  const h = await harness(t, blankScore('tab')); await enter(h);
  change(h, 'octave', '-2'); change(h, 'fret', '0');
  h.view.element.querySelector<HTMLInputElement>('[name=fret]')!.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); await h.view.whenIdle();
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.kind === 'pitched')!.tab, { string: 1, fret: 0 });
  change(h, 'fret', '-1'); h.control('Insert note').click(); await h.view.whenIdle(); assert.equal(h.calls.length, 1);
  h.control('Insert rest').click(); await h.view.whenIdle(); assert.equal(h.calls.length, 2);
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-beat]')!.value, '3');
});

test('compound-meter beat positions use exact eighth units and fractional cursor positions remain editable', async t => {
  const h = await harness(t, blankScore('treble', 6, 8)); await enter(h);
  change(h, 'cursor-beat', '7/3'); change(h, 'note-value', 'eighth');
  // A triplet onset requires an actual imported tuplet group; the cursor itself stays exact.
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-beat]')!.value, '7/3');
  change(h, 'cursor-beat', '4'); h.control('Insert note').click(); await h.view.whenIdle();
  const command = h.calls[0]!.edits[0]!; assert.equal(command.type, 'insert-event');
  if (command.type === 'insert-event') assert.equal(command.position.offset, '3/2');
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.kind === 'pitched')!.at, '3/2');
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-beat]')!.value, '5');
});

test('notation split uses an explicit internal beat and the duration control keeps the whole tied sustain', async t => {
  const h = await harness(t, blankScore()); await h.view.whenIdle(); await h.clickNote(inspectScoreDocument(h.editor.snapshot()).notes[0]!.id);
  h.control('Apply').click(); await h.view.whenIdle();
  change(h, 'cursor-beat', '2'); h.control('Split notation').click(); await h.view.whenIdle();
  assert.equal(h.calls.at(-1)!.edits[0]!.type, 'split-event');
  const notes = inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched'); assert.ok(notes.length > 1);
  await h.clickNote(notes.at(-1)!.id);
  assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=note-value]')!.value, 'whole');
  change(h, 'note-value', 'half'); h.control('Apply').click(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched').reduce((sum, note) => sum + Number(note.duration), 0), 2);
});

test('entry keyboard handling is limited to the canvas and takes Enter before canvas selection handlers', async t => {
  const h = await harness(t, blankScore()); await enter(h);
  h.control('Note input').dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'c', bubbles: true, cancelable: true }));
  const pitchSelect = h.view.element.querySelector<HTMLSelectElement>('[name=pitch]')!;
  const fieldEnter = new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }); pitchSelect.dispatchEvent(fieldEnter); assert.equal(fieldEnter.defaultPrevented, false);
  sendKey(h, 'a', { ctrlKey: true }); sendKey(h, 'g', { altKey: true }); await h.view.whenIdle(); assert.equal(h.calls.length, 0);
  assert.equal(h.control('Note input').getAttribute('aria-pressed'), 'false'); h.control('Note input').click();
  let canvasEnter = 0; h.view.element.querySelector('[data-canvas]')!.addEventListener('keydown', () => { canvasEnter++; });
  sendKey(h, 'Enter'); await h.view.whenIdle(); assert.equal(h.calls.length, 1); assert.equal(canvasEnter, 0);
});

test('triplet entry consumes exact fractional positions and retains written duration inside the group', async t => {
  const tm = '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes><normal-type>quarter</normal-type></time-modification>';
  const initial = importScoreDocument(`<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>3</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note id="a"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>eighth</type>${tm}<notations><tuplet type="start" number="1"/></notations></note><note id="r"><rest/><duration>5</duration><voice>1</voice>${tm}<notations><tuplet type="stop" number="1"/></notations></note><note id="outside"><rest/><duration>6</duration><voice>1</voice></note></measure></part></score-partwise>`);
  const h = await harness(t, initial); await h.view.whenIdle(); await h.clickNote('a');
  assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=note-value]')!.value, 'eighth');
  h.control('Note input').click(); change(h, 'note-value', 'eighth'); change(h, 'dots', '0'); change(h, 'cursor-beat', '4/3');
  sendKey(h, 'd'); sendKey(h, 'e'); await h.view.whenIdle();
  assert.deepEqual(h.calls.map(call => { const edit = call.edits[0]!; return edit.type === 'insert-event' ? edit.position.offset : ''; }), ['1/3', '2/3']);
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched').map(note => [note.at, note.duration, note.midiPitch]), [['0', '1/3', 60], ['1/3', '1/3', 62], ['2/3', '1/3', 64]]);
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-beat]')!.value, '2');
});

test('mixed selections require an explicit duration and invalid position drafts survive locale and state pushes', async t => {
  const h = await harness(t); await h.view.whenIdle(); await h.clickNote('melody'); await h.clickNote('bass', { ctrlKey: true });
  assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=note-value]')!.value, '');
  assert.equal(h.control('Apply').disabled, true);
  change(h, 'note-value', 'eighth'); assert.equal(h.control('Apply').disabled, false);
  h.control('Note input').click(); change(h, 'cursor-beat', '1/0'); change(h, 'fret', '7');
  h.dom.window.document.documentElement.lang = 'zh-CN'; h.view.translate(); h.view.update(h.snapshot()); await h.view.whenIdle();
  assert.equal(h.control('Insert note').textContent, '输入音符');
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-beat]')!.value, '1/0');
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=fret]')!.value, '7');
  h.control('Insert note').click(); await h.view.whenIdle(); assert.equal(h.calls.length, 0);
});

test('disconnect cancels pending keys and blocks further rhythm input', async t => {
  const h = await harness(t, blankScore()); await enter(h);
  let release!: () => void; h.setGate(new Promise<void>(resolve => { release = resolve; }));
  sendKey(h, 'c'); sendKey(h, 'd'); h.view.setReadOnly(true); sendKey(h, 'e'); release(); await h.view.whenIdle();
  assert.equal(h.calls.length, 1); assert.equal(h.control('Insert rest').disabled, true);
  h.view.setReadOnly(false); h.control('Insert rest').click(); await h.view.whenIdle(); assert.equal(h.calls.length, 2);
});

test('unmetered cursor positions use explicit quarter units without a false meter', async t => {
  const initial = blankScore(); initial.xml = initial.xml.replace('<beats>4</beats><beat-type>4</beat-type>', '<senza-misura/>');
  const h = await harness(t, initial); await enter(h); change(h, 'cursor-beat', '2'); h.control('Insert note').click(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.kind === 'pitched')!.at, '1');
  const beat = h.view.element.querySelector<HTMLInputElement>('[name=cursor-beat]')!;
  assert.equal(beat.labels![0]!.querySelector('span')!.textContent, 'Quarter beat');
});

test('native pitch submission validates its active fields while an unfinished rhythm position remains a draft', async t => {
  const h = await harness(t, blankScore()); await h.view.whenIdle(); await h.clickNote(inspectScoreDocument(h.editor.snapshot()).notes[0]!.id);
  change(h, 'cursor-measure', ''); change(h, 'pitch', 'G'); h.control('Apply').click(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes[0]!.midiPitch, 67);
  change(h, 'octave', '-2'); h.control('Apply').click(); await h.view.whenIdle(); assert.equal(h.calls.length, 1);
});

test('ordinary note input replaces its occupied voice and restores the prior note with one undo', async t => {
  const h = await harness(t, blankScore()); await enter(h); sendKey(h, 'c'); await h.view.whenIdle();
  const before = h.editor.snapshot(); change(h, 'cursor-beat', '1');
  h.dom.window.document.documentElement.lang = 'zh-CN'; h.view.translate(); sendKey(h, 'd'); await h.view.whenIdle();
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched').map(note => [note.at, note.midiPitch]), [['0', 62]]);
  assert.equal(h.view.element.querySelector<HTMLElement>('[role=alert]')!.hidden, true);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(h.editor.snapshot().xml, before.xml);
});

test('queued TAB input captures each string, fret and written duration before later field changes', async t => {
  const h = await harness(t, blankScore('tab')); await enter(h);
  let release!: () => void; h.setGate(new Promise<void>(resolve => { release = resolve; }));
  change(h, 'string', '1'); change(h, 'fret', '0'); h.control('Insert note').click();
  change(h, 'string', '2'); change(h, 'fret', '3'); change(h, 'note-value', 'eighth'); h.control('Insert note').click();
  change(h, 'string', '3'); change(h, 'fret', '2'); change(h, 'dots', '1'); h.control('Insert note').click();
  change(h, 'fret', '9'); release(); await h.view.whenIdle();
  assert.equal(h.calls.length, 3);
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched').map(note => [note.at, note.duration, note.midiPitch, note.tab]), [
    ['0', '1', 64, { string: 1, fret: 0 }], ['1', '1/2', 62, { string: 2, fret: 3 }], ['3/2', '3/4', 57, { string: 3, fret: 2 }],
  ]);
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-beat]')!.value, '13/4');
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=fret]')!.value, '9');
});

test('Undo keeps note input active and the replacement key starts at the undone input position', async t => {
  const h = await harness(t, blankScore()); await enter(h); h.pushBeforeReply();
  sendKey(h, 'c'); sendKey(h, 'd'); await h.view.whenIdle();
  h.dom.window.document.documentElement.lang = 'zh-CN'; h.view.translate(); h.view.update(h.snapshot());
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(h.control('Note input').getAttribute('aria-pressed'), 'true');
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-beat]')!.value, '2');
  sendKey(h, 'e'); await h.view.whenIdle();
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched').map(note => [note.at, note.midiPitch]), [['0', 60], ['1', 64]]);
  assert.equal(h.control('Redo').disabled, true);
});

test('Undo and Redo restore the exact tail cursor across appended measures without entering a closed input mode', async t => {
  const h = await harness(t, blankScore()); await enter(h); change(h, 'note-value', 'whole');
  sendKey(h, 'c'); sendKey(h, 'd'); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).parts[0]!.measures.length, 2);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).parts[0]!.measures.length, 1);
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-measure]')!.value, '2');
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-beat]')!.value, '1');
  h.control('Redo').click(); await h.view.whenIdle();
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-measure]')!.value, '3');
  h.control('Note input').click(); h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(h.control('Note input').getAttribute('aria-pressed'), 'false');
});

test('pitch and chord edits occupy cursor history while no-change edits leave the matching entry intact', async t => {
  const h = await harness(t, blankScore()); await enter(h); sendKey(h, 'c'); sendKey(h, 'd'); await h.view.whenIdle();
  h.control('Note input').click();
  sendKey(h, 'ArrowUp'); await h.view.whenIdle();
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-beat]')!.value, '3');
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.at === '1' && note.kind === 'pitched')!.midiPitch, 62);
  change(h, 'pitch', 'F'); h.control('Add chord tone').click(); await h.key('Enter'); h.control('Note input').click(); await h.view.whenIdle();
  h.control('Note input').click(); h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-beat]')!.value, '2');
  h.control('Note input').click(); change(h, 'pitch', 'D'); h.control('Apply').click(); await h.view.whenIdle();
  const revision = h.editor.snapshot().revision; h.control('Apply').click(); await h.view.whenIdle(); assert.equal(h.editor.snapshot().revision, revision);
  h.control('Note input').click(); h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-beat]')!.value, '2');
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched').length, 1);
});

test('Undo cancels keys not yet admitted and waits for the active input before traversing history', async t => {
  const h = await harness(t, blankScore()); await enter(h);
  let release!: () => void; h.setGate(new Promise<void>(resolve => { release = resolve; }));
  sendKey(h, 'c'); sendKey(h, 'd'); sendKey(h, 'e'); sendKey(h, 'z', { ctrlKey: true });
  release(); await h.view.whenIdle();
  assert.equal(h.calls.length, 1); assert.equal(h.editor.snapshot().revision, 2);
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched').length, 0);
  assert.equal(h.control('Note input').getAttribute('aria-pressed'), 'true');
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-beat]')!.value, '1');
});

test('external changes and reopened history fall back without guessing an input cursor', async t => {
  const h = await harness(t, blankScore()); await enter(h); sendKey(h, 'c'); await h.view.whenIdle();
  const note = inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.kind === 'pitched')!;
  await h.editor.apply([{ type: 'set-pitch', noteId: note.id, pitch: { step: 'F', octave: 4 } }], h.editor.snapshot().revision); h.view.update(h.snapshot());
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(h.control('Note input').getAttribute('aria-pressed'), 'false');
  const reopened = await harness(t, h.editor.snapshot(), h.editor); await enter(reopened);
  reopened.control('Undo').click(); await reopened.view.whenIdle();
  assert.equal(reopened.control('Note input').getAttribute('aria-pressed'), 'false');
});

test('a failed reply after the document advanced invalidates local cursor history', async t => {
  const h = await harness(t, blankScore()); await enter(h); sendKey(h, 'c'); await h.view.whenIdle();
  h.failAfterCommit(); sendKey(h, 'd'); await h.view.whenIdle();
  assert.equal(h.editor.snapshot().revision, 2);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(h.control('Note input').getAttribute('aria-pressed'), 'false');
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched').length, 1);
});

test('selected TAB position survives entering input and successive cursor option refreshes', async t => {
  const initial = blankScore('tab'), editor = await createScoreEditor(initial), id = inspectScoreDocument(initial).notes[0]!.id;
  await editor.apply([{ type: 'set-tab', noteId: id, string: 4, fret: 2 }, { type: 'set-duration', noteIds: [id], duration: { value: 'quarter', dots: 0 } }], 0);
  const h = await harness(t, editor.snapshot()); await h.view.whenIdle(); await h.clickNote(id);
  assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=string]')!.value, '4');
  h.control('Note input').click(); change(h, 'cursor-beat', '2');
  assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=string]')!.value, '4');
  h.control('Insert note').click(); await h.view.whenIdle(); h.control('Insert note').click(); await h.view.whenIdle();
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched').map(note => [note.at, note.midiPitch, note.tab]), [
    ['0', 52, { string: 4, fret: 2 }], ['1', 52, { string: 4, fret: 2 }], ['2', 52, { string: 4, fret: 2 }],
  ]);
});

test('committed duration drafts refresh from the restored selection after Undo and Redo', async t => {
  const h = await harness(t, blankScore()); await h.view.whenIdle(); await h.clickNote(inspectScoreDocument(h.editor.snapshot()).notes[0]!.id);
  change(h, 'note-value', 'half'); h.control('Apply').click(); await h.view.whenIdle();
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes[0]!.duration, '4');
  assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=note-value]')!.value, 'whole');
  h.control('Redo').click(); await h.view.whenIdle();
  assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=note-value]')!.value, 'half');
});

test('successful pitch and duration submissions preserve newer unsubmitted field drafts', async t => {
  const h = await harness(t, blankScore()); await h.view.whenIdle(); await h.clickNote(inspectScoreDocument(h.editor.snapshot()).notes[0]!.id);
  let release!: () => void; h.setGate(new Promise<void>(resolve => { release = resolve; }));
  change(h, 'note-value', 'half'); h.control('Apply').click(); change(h, 'note-value', 'eighth'); release(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes[0]!.duration, '2');
  assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=note-value]')!.value, 'eighth');
  h.control('Apply').click(); await h.view.whenIdle();
  h.setGate(new Promise<void>(resolve => { release = resolve; }));
  change(h, 'pitch', 'D'); h.control('Apply').click(); change(h, 'pitch', 'G'); release(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes[0]!.midiPitch, 62);
  assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=pitch]')!.value, 'G');
});

test('failed duration submission preserves its draft until a later explicit change', async t => {
  const h = await harness(t, blankScore()); await h.view.whenIdle(); await h.clickNote(inspectScoreDocument(h.editor.snapshot()).notes[0]!.id);
  h.reject(); change(h, 'note-value', 'half'); h.control('Apply').click(); await h.view.whenIdle();
  h.view.update(h.snapshot()); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes[0]!.duration, '4');
  assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=note-value]')!.value, 'half');
});

test('a rejected pitch edit remains editable until the user commits a correction', async t => {
  const h = await harness(t, insertionScore()); await h.view.whenIdle(); await h.clickNote('next');
  const waiting = Promise.withResolvers<void>();
  h.setGate(waiting.promise);
  const step = change(h, 'pitch', 'G');
  step.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  waiting.reject(new Error('Rejected')); await h.view.whenIdle();
  const pitch = () => inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.id === 'next')?.pitch;
  assert.deepEqual(pitch(), { step: 'D', octave: 4 });
  assert.equal(step.value, 'G');

  h.setGate(undefined);
  const octave = change(h, 'octave', '5');
  octave.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  await h.view.whenIdle();
  assert.deepEqual(pitch(), { step: 'G', octave: 5 });
  assert.equal(h.calls.length, 2);
});

test('clean selection changes initialize TAB fields and an unavailable string is resolved in the new input context', async t => {
  const initial = createScoreDocument({ title: 'Tuning contexts', parts: [{ id: 'P1', name: 'Full tuning', presetId: 'guitar-tab' }, { id: 'P2', name: 'Partial tuning', presetId: 'guitar-tab' }], measures: 1, meter: { beats: 4, beatType: 4 } });
  initial.xml = initial.xml.replace(/(<part id="P2">)([\s\S]*?)(<\/part>)/u, (_all, open: string, body: string, close: string) => open + body.replace(/<staff-tuning line="3">.*?<\/staff-tuning>/u, '') + close);
  const ids = inspectScoreDocument(initial).notes.map(note => note.id), editor = await createScoreEditor(initial);
  await editor.apply([{ type: 'set-tab', noteId: ids[0]!, string: 4, fret: 2 }, { type: 'set-tab', noteId: ids[1]!, string: 2, fret: 3 }, { type: 'set-duration', noteIds: ids, duration: { value: 'quarter', dots: 0 } }], 0);
  const h = await harness(t, editor.snapshot()); await h.view.whenIdle(); await h.clickNote(ids[1]!);
  assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=string]')!.value, '2');
  await h.clickNote(ids[0]!); assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=string]')!.value, '4');
  h.control('Note input').click(); change(h, 'cursor-part', 'P2'); change(h, 'cursor-beat', '2');
  assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=string]')!.value, '1');
  h.control('Insert note').click(); await h.view.whenIdle();
  const inserted = inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.partId === 'P2' && note.at === '1' && note.kind === 'pitched')!;
  assert.deepEqual(inserted.tab, { string: 1, fret: 2 }); assert.equal(inserted.midiPitch, 66);
});

const emptyMeasure = (attributes = '<time><beats>4</beats><beat-type>4</beat-type></time>', body = '') => importScoreDocument(`<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>4</divisions>${attributes}<clef><sign>G</sign><line>2</line></clef></attributes>${body}</measure></part></score-partwise>`);

test('an imported empty metered measure accepts its first note and first rest from the existing context', async t => {
  for (const rest of [false, true]) {
    const h = await harness(t, emptyMeasure()); await h.view.whenIdle(); assert.equal(h.control('Note input').disabled, false);
    h.control('Note input').click(); h.control(rest ? 'Insert rest' : 'Insert note').click(); await h.view.whenIdle();
    assert.equal(h.calls.length, 1);
    const first = inspectScoreDocument(h.editor.snapshot()).notes[0]!;
    assert.equal(first.at, '0'); assert.equal(first.staff, 1); assert.equal(first.voice, '1');
    assert.equal(first.kind, rest ? 'rest' : 'pitched');
    assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-beat]')!.value, '2');
  }
});

test('zero-staff and zero-span empty contexts expose no note-input target', async t => {
  for (const initial of [emptyMeasure('<time><beats>4</beats><beat-type>4</beat-type></time><staves>0</staves>'), emptyMeasure('<time><senza-misura/></time>')]) {
    const h = await harness(t, initial); await h.view.whenIdle();
    assert.equal(h.control('Note input').disabled, true); sendKey(h, 'n'); sendKey(h, 'c'); await h.view.whenIdle();
    assert.equal(h.control('Note input').getAttribute('aria-pressed'), 'false'); assert.equal(h.calls.length, 0);
  }
});

test('empty input begins at the first existing writable context after an invisible span', async t => {
  const h = await harness(t, emptyMeasure('<time><beats>4</beats><beat-type>4</beat-type></time><staves>0</staves>', '<forward><duration>4</duration></forward><attributes><staves>1</staves></attributes><forward><duration>12</duration></forward>'));
  await h.view.whenIdle(); h.control('Note input').click();
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-beat]')!.value, '2');
  sendKey(h, 'e'); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.kind === 'pitched')!.at, '1');
});

test('staff validation prevents requests outside canonical staffCount and keeps the invalid field draft', async t => {
  const h = await harness(t, blankScore()); await enter(h);
  const field = change(h, 'cursor-staff', '99') as HTMLInputElement;
  assert.equal(field.max, '1'); h.control('Insert note').click(); await h.view.whenIdle();
  assert.equal(h.calls.length, 0); assert.equal(field.value, '99'); assert.equal(h.control('Note input').getAttribute('aria-pressed'), 'true');
  change(h, 'cursor-staff', '1'); h.control('Insert note').click(); await h.view.whenIdle(); assert.equal(h.calls.length, 1);
});

test('grand-staff input accepts staff two from the declared context', async t => {
  const initial = createScoreDocument({ title: 'Grand staff', parts: [{ id: 'P1', name: 'Piano', presetId: 'piano' }], measures: 1, meter: { beats: 4, beatType: 4 } });
  const h = await harness(t, initial); await enter(h);
  const field = change(h, 'cursor-staff', '2') as HTMLInputElement; assert.equal(field.max, '2');
  h.control('Insert note').click(); await h.view.whenIdle();
  assert.equal(h.calls.length, 1); assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.kind === 'pitched')!.staff, 2);
});

test('pointer entry keeps both grand-staff voices independent in either entry order', async t => {
  for (const order of [[1, 2], [2, 1]]) await t.test(`staff ${order[0]} first`, async t => {
    const initial = createScoreDocument({ title: 'Grand staff', parts: [{ id: 'P1', name: 'Piano', presetId: 'piano' }], measures: 1, meter: { beats: 4, beatType: 4 } });
    const h = await harness(t, initial); await enter(h);
    for (const staff of order) {
      h.interactions().entry!.commit({ partId: 'P1', staff, measureIndex: 0, offset: '0', kind: 'pitched', pitch: { step: 'C', octave: staff === 1 ? 5 : 3 } });
      await h.view.whenIdle();
    }
    const notes = inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched');
    assert.deepEqual(notes.map(note => [note.staff, note.voice, note.at, note.midiPitch]).sort(), [[1, '1', '0', 72], [2, '2', '0', 48]]);
    const beforeUndo = h.editor.documentView().xml;
    h.control('Undo').click(); await h.view.whenIdle();
    assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched').map(note => note.staff), [order[0]]);
    h.control('Redo').click(); await h.view.whenIdle();
    assert.equal(h.editor.documentView().xml, beforeUndo);
  });
});

test('changing the input staff selects its voice for keyboard and form entry', async t => {
  const initial = createScoreDocument({ title: 'Grand staff', parts: [{ id: 'P1', name: 'Piano', presetId: 'piano' }], measures: 1, meter: { beats: 4, beatType: 4 } });
  const h = await harness(t, initial); await enter(h);
  sendKey(h, 'c'); await h.view.whenIdle();
  change(h, 'cursor-staff', '2'); change(h, 'cursor-beat', '1');
  h.control('Insert note').click(); await h.view.whenIdle();
  change(h, 'cursor-staff', '1');
  sendKey(h, 'e'); await h.view.whenIdle();
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched').map(note => [note.staff, note.voice, note.at]).sort(), [[1, '1', '0'], [1, '1', '1'], [2, '2', '0']]);
});

test('staff switching uses imported voice identities and retains explicit choices within a staff', async t => {
  const base = createScoreDocument({ title: 'Voices', parts: [{ id: 'P1', name: 'Piano', presetId: 'piano' }], measures: 1, meter: { beats: 4, beatType: 4 } });
  const initial = importScoreDocument(base.xml.replaceAll('<voice>1</voice>', '<voice>melody</voice>').replaceAll('<voice>2</voice>', '<voice>bass</voice>'));
  const h = await harness(t, initial); await enter(h);
  const commit = async (staff: number, offset: string) => {
    h.interactions().entry!.commit({ partId: 'P1', staff, measureIndex: 0, offset, kind: 'pitched', pitch: { step: 'C', octave: 4 } });
    await h.view.whenIdle();
  };
  await commit(1, '0'); await commit(2, '0');
  change(h, 'cursor-voice', 'countermelody'); await commit(2, '0'); await commit(2, '1');
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched').map(note => [note.staff, note.voice, note.at]).sort(), [
    [1, 'melody', '0'], [2, 'bass', '0'], [2, 'countermelody', '0'], [2, 'countermelody', '1'],
  ]);
  const before = inspectScoreDocument(h.editor.snapshot()).notes;
  change(h, 'cursor-voice', 'melody'); change(h, 'note-value', 'eighth'); await commit(2, '1/2');
  const after = inspectScoreDocument(h.editor.snapshot()).notes;
  assert.deepEqual(after.filter(note => note.staff !== 2 || note.voice !== 'melody'), before.filter(note => note.staff !== 2 || note.voice !== 'melody'));
  assert.deepEqual(after.filter(note => note.voice === 'melody' && note.kind === 'pitched').map(note => [note.staff, note.at, note.duration]), [[1, '0', '1'], [2, '1/2', '1/2']]);
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-voice]')!.value, 'melody');
});

test('entry allocates an independent voice for an imported empty staff', async t => {
  const initial = createScoreDocument({ title: 'Empty lower staff', parts: [{ id: 'P1', name: 'Piano', presetId: 'piano' }], measures: 1, meter: { beats: 4, beatType: 4 } });
  const xml = parseMusicXml(initial.xml);
  const lower = Array.from(xml.getElementsByTagName('note')).find(note => note.getElementsByTagName('staff')[0]?.textContent === '2')!;
  lower.parentNode!.removeChild(lower);
  const h = await harness(t, importScoreDocument(xml.toString())); await enter(h);
  for (const staff of [1, 2]) {
    h.interactions().entry!.commit({ partId: 'P1', staff, measureIndex: 0, offset: '0', kind: 'pitched', pitch: { step: 'C', octave: staff === 1 ? 5 : 3 } });
    await h.view.whenIdle();
  }
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched').map(note => [note.staff, note.voice]).sort(), [[1, '1'], [2, '2']]);
});

test('a measure-end cursor uses the next measure staff context admitted by the core', async t => {
  const initial = emptyMeasure(); initial.xml = initial.xml.replace('</part></score-partwise>', '<measure number="2"><attributes><staves>2</staves></attributes></measure></part></score-partwise>');
  const h = await harness(t, initial); await h.view.whenIdle(); h.control('Note input').click();
  change(h, 'cursor-beat', '5'); const field = change(h, 'cursor-staff', '2') as HTMLInputElement;
  assert.equal(field.max, '2'); h.control('Insert note').click(); await h.view.whenIdle();
  const note = inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.kind === 'pitched')!;
  assert.equal(note.measureIndex, 1); assert.equal(note.staff, 2); assert.equal(note.at, '4');
});

test('moving into a zero-staff span disables insertion and moving back restores the valid field range', async t => {
  const h = await harness(t, emptyMeasure('<time><beats>4</beats><beat-type>4</beat-type></time>', '<forward><duration>4</duration></forward><attributes><staves>0</staves></attributes><forward><duration>12</duration></forward>'));
  await h.view.whenIdle(); h.control('Note input').click(); change(h, 'cursor-beat', '2');
  const field = h.view.element.querySelector<HTMLInputElement>('[name=cursor-staff]')!;
  assert.equal(field.max, '0'); assert.equal(field.disabled, true); assert.equal(h.control('Insert note').disabled, true); assert.equal(h.control('Insert rest').disabled, true);
  sendKey(h, 'c'); await h.view.whenIdle(); assert.equal(h.calls.length, 0);
  change(h, 'cursor-beat', '1'); assert.equal(field.max, '1'); assert.equal(field.disabled, false);
  h.control('Insert note').click(); await h.view.whenIdle(); assert.equal(h.calls.length, 1);
});

test('TAB rest selection accepts string and fret, adds a second string and preserves invalid drafts', async t => {
  const h = await harness(t, createScoreDocument({ title: 'TAB', parts: [{ id: 'P1', name: 'Guitar', presetId: 'guitar-tab' }], measures: 1, meter: { beats: 4, beatType: 4 } }));
  const id = inspectScoreDocument(h.editor.snapshot()).notes[0]!.id; h.setUnresolved([id]); await h.view.whenIdle();
  const list = h.view.element.querySelector<HTMLSelectElement>('[name=note-selection]')!;
  list.value = id; list.dispatchEvent(new h.dom.window.Event('change')); await h.view.whenIdle();
  const mode = h.view.element.querySelector<HTMLSelectElement>('[name=note-input-mode]')!;
  const string = h.view.element.querySelector<HTMLSelectElement>('[name=string]')!;
  const fret = h.view.element.querySelector<HTMLInputElement>('[name=fret]')!;
  assert.equal(mode.value, 'tab'); assert.equal(string.options.length, 6);
  const octave = h.view.element.querySelector<HTMLInputElement>('[name=octave]')!;
  octave.value = '-10'; assert.equal(octave.disabled, true);
  fret.value = '3'; fret.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  h.view.element.querySelector('form')!.dispatchEvent(new h.dom.window.Event('submit', { bubbles: true, cancelable: true })); await h.view.whenIdle();
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes[0]!.tab, { string: 1, fret: 3 });
  h.control('Add chord tone').click();
  string.value = '2'; string.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  await h.key('Enter'); h.control('Note input').click(); await h.view.whenIdle();
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.map(note => [note.midiPitch, note.tab]), [[67, { string: 1, fret: 3 }], [62, { string: 2, fret: 3 }]]);
  const before = h.editor.snapshot();
  string.value = '1'; fret.value = '5'; fret.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  h.control('Add chord tone').click(); await h.key('Enter'); h.control('Note input').click(); await h.view.whenIdle();
  assert.deepEqual(h.editor.snapshot(), before); assert.equal(fret.value, '5');
  assert.equal(h.view.element.querySelector<HTMLElement>('[role=alert]')!.hidden, false);
});

test('TAB drafts survive selection, locale and saved-state updates and submit multiselection atomically', async t => {
  const h = await harness(t, createScoreDocument({ title: 'TAB', parts: [{ id: 'P1', name: 'Guitar', presetId: 'guitar-tab' }], measures: 2, meter: { beats: 4, beatType: 4 } }));
  await h.view.whenIdle(); const ids = inspectScoreDocument(h.editor.snapshot()).notes.map(note => note.id); await h.clickNote(ids[0]!);
  const string = h.view.element.querySelector<HTMLSelectElement>('[name=string]')!, fret = h.view.element.querySelector<HTMLInputElement>('[name=fret]')!;
  string.value = '2'; fret.value = '8'; fret.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  await h.clickNote(ids[1]!, { ctrlKey: true });
  h.dom.window.document.documentElement.lang = 'zh-CN'; h.view.translate(); h.view.update(h.snapshot()); await h.view.whenIdle();
  assert.equal(string.value, '2'); assert.equal(fret.value, '8');
  h.view.setReadOnly(true); assert.equal(fret.disabled, true); h.view.setReadOnly(false); assert.equal(fret.disabled, false);
  h.view.element.querySelector('form')!.dispatchEvent(new h.dom.window.Event('submit', { bubbles: true, cancelable: true })); await h.view.whenIdle();
  assert.equal(h.calls.length, 1); assert.deepEqual(Array.from(h.calls[0]!.edits, edit => ({ ...edit })), ids.map(noteId => ({ type: 'set-tab', noteId, string: 2, fret: 8 })));
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.map(note => note.midiPitch), [67, 67]);
});

test('TAB mode lists only known strings and pitch mode retains its native validation and input path', async t => {
  const initial = createScoreDocument({ title: 'Partial', parts: [{ id: 'P1', name: 'Guitar', presetId: 'guitar-tab' }], measures: 1, meter: { beats: 4, beatType: 4 } });
  initial.xml = initial.xml.replace(/<staff-tuning line="[1-5]">.*?<\/staff-tuning>/gu, '');
  const h = await harness(t, initial); await h.view.whenIdle(); await h.clickNote(inspectScoreDocument(initial).notes[0]!.id);
  assert.deepEqual(Array.from(h.view.element.querySelector<HTMLSelectElement>('[name=string]')!.options, option => option.value), ['1']);
  const mode = h.view.element.querySelector<HTMLSelectElement>('[name=note-input-mode]')!;
  const fret = h.view.element.querySelector<HTMLInputElement>('[name=fret]')!;
  fret.value = '-1'; mode.value = 'pitched'; mode.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  assert.equal(fret.disabled, true);
  h.view.element.querySelector<HTMLSelectElement>('[name=pitch]')!.value = 'G';
  h.view.element.querySelector('form')!.dispatchEvent(new h.dom.window.Event('submit', { bubbles: true, cancelable: true })); await h.view.whenIdle();
  const note = inspectScoreDocument(h.editor.snapshot()).notes[0]!;
  assert.equal(note.midiPitch, 67); assert.deepEqual(note.tab, { string: 1, fret: 3 });
});

test('shift range and additive selection issue one atomic batch and preserve unrelated notes', async t => {
  const h = await harness(t); await h.view.whenIdle();
  await h.clickNote('melody'); await h.clickNote('next', { shiftKey: true });
  assert.deepEqual([...h.view.selection()].sort(), ['bass', 'chord', 'melody', 'next'].sort());
  await h.clickNote('bass', { ctrlKey: true });
  assert.deepEqual([...h.view.selection()].sort(), ['chord', 'melody', 'next'].sort());
  await h.key('ArrowUp');
  assert.equal(h.calls.length, 1); assert.equal(h.calls[0]!.edits.length, 3); assert.equal(h.calls[0]!.revision, 0);
  const notes = inspectScoreDocument(h.editor.snapshot()).notes;
  assert.deepEqual(notes.filter(note => note.kind === 'pitched').map(note => note.midiPitch), [65, 68, 67, 40]);
  await h.key('z', { ctrlKey: true });
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched').map(note => note.midiPitch), [64, 67, 66, 40]);
});

test('pending mutations block duplicate submissions and rejected edits retain the current score', async t => {
  const h = await harness(t); await h.view.whenIdle(); await h.clickNote('melody');
  let release!: () => void; h.setGate(new Promise<void>(resolve => { release = resolve; })); h.reject();
  const before = h.editor.snapshot(); h.control('Delete note').click(); h.control('Delete note').click();
  assert.equal(h.calls.length, 1); assert.equal(h.control('Delete note').disabled, true);
  release(); await h.view.whenIdle();
  assert.deepEqual(h.editor.snapshot(), before); assert.deepEqual([...h.view.selection()], ['melody']);
  assert.equal(h.view.element.querySelector<HTMLElement>('[role=alert]')!.hidden, false);
  assert.equal(h.control('Delete note').disabled, false);
});

test('score shortcuts belong to the canvas and respect a child that already handled the event', async t => {
  const h = await harness(t); await h.view.whenIdle(); await h.clickNote('melody');
  const toolbarControl = h.control('Apply');
  for (const [key, ctrlKey] of [['a', true], ['Escape', false], ['Delete', false], ['Backspace', false], ['ArrowDown', false]] as const) {
    toolbarControl.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key, ctrlKey, bubbles: true, cancelable: true }));
    await h.view.whenIdle();
    assert.deepEqual([...h.view.selection()], ['melody']); assert.equal(h.calls.length, 0);
  }
  const canvas = h.view.element.querySelector<HTMLElement>('[data-canvas]')!;
  canvas.addEventListener('keydown', event => event.preventDefault(), { once: true });
  canvas.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
  await h.view.whenIdle(); assert.equal(h.calls.length, 0);
  await h.key('ArrowUp'); assert.equal(h.calls.length, 1);
  toolbarControl.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
  await h.view.whenIdle(); assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.id === 'melody')!.midiPitch, 64);
});

test('text-field keys keep native editing and newer host snapshots invalidate deleted selections', async t => {
  const h = await harness(t); await h.view.whenIdle(); await h.clickNote('chord');
  const octave = h.view.element.querySelector<HTMLInputElement>('input[name=octave]')!;
  octave.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
  assert.equal(h.calls.length, 0);
  await h.editor.apply([{ type: 'delete-note', noteId: 'chord' }], 0); h.view.update(h.snapshot()); await h.view.whenIdle();
  assert.deepEqual([...h.view.selection()], []); assert.equal(h.control('Apply').disabled, true);
  h.view.update({ document: scoreDocumentView(importScoreDocument(annotatedScore)), canUndo: false, canRedo: false }); await h.view.whenIdle();
  assert.equal(h.view.element.querySelector('[data-note-id=chord]'), null);
});

test('microtonal input keeps the existing alteration and labels follow language changes', async t => {
  const source = annotatedScore.replace('<pitch><step>F</step><alter>1</alter><octave>4</octave></pitch>', '<pitch><step>F</step><alter>0.5</alter><octave>4</octave></pitch>');
  const h = await harness(t, importScoreDocument(source)); await h.view.whenIdle(); await h.clickNote('next');
  const mode = h.view.element.querySelector<HTMLSelectElement>('[name=note-input-mode]')!;
  mode.value = 'pitched'; mode.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  const form = h.view.element.querySelector('form')!;
  change(h, 'octave', '5');
  form.dispatchEvent(new h.dom.window.Event('submit', { bubbles: true, cancelable: true })); await h.view.whenIdle();
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.id === 'next')!.pitch, { step: 'F', alter: 0.5, octave: 5 });
  h.dom.window.document.documentElement.lang = 'zh-CN'; h.view.translate(); await h.view.whenIdle();
  assert.equal(h.control('Apply').textContent, '应用');
  assert.equal(h.view.element.querySelector('output')!.textContent, '已选 1 项');
  h.dom.window.document.documentElement.lang = 'en'; h.view.translate(); await h.view.whenIdle();
  assert.equal(h.control('Apply').textContent, 'Apply');
});

test('notes without an unambiguous engraved hit target remain selectable for editing', async t => {
  const h = await harness(t); h.setUnresolved(['chord']); await h.view.whenIdle();
  const list = h.view.element.querySelector<HTMLSelectElement>('select[name=note-selection]')!;
  assert.equal(list.hidden, false); list.value = 'chord'; list.dispatchEvent(new h.dom.window.Event('change')); await h.view.whenIdle();
  assert.deepEqual([...h.view.selection()], ['chord']);
  await h.key('ArrowUp');
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.id === 'chord')!.midiPitch, 68);
  h.setUnresolved([]); h.view.update(h.snapshot()); await h.view.whenIdle(); assert.equal(list.hidden, true);
});

function tiedScore() {
  return importScoreDocument(`<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes><note id="start"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type><tie type="start"/></note><note id="end"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type><tie type="stop"/></note><note id="next"><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>half</type></note></measure></part></score-partwise>`);
}

test('tie selection counts sustained notes, toggles complete chains and keeps the clicked segment cursor', async t => {
  const h = await harness(t, tiedScore()); await h.view.whenIdle(); await h.clickNote('end');
  assert.deepEqual([...h.view.selection()].sort(), ['end', 'start']);
  assert.equal(h.view.element.querySelector('output')!.textContent, '1 selected');
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-beat]')!.value, '2');
  assert.equal(h.control('Add chord tone').disabled, false); assert.equal(h.control('Split notation').disabled, false);
  await h.clickNote('start', { ctrlKey: true }); assert.deepEqual([...h.view.selection()], []);
  await h.clickNote('end'); await h.clickNote('next', { shiftKey: true });
  assert.deepEqual([...h.view.selection()].sort(), ['end', 'next', 'start']);
  assert.equal(h.view.element.querySelector('output')!.textContent, '2 selected');
  await h.key('Escape'); assert.equal(h.view.selection().length, 0);
  await h.key('a', { ctrlKey: true }); assert.equal(h.view.element.querySelector('output')!.textContent, '2 selected');
  await h.key('ArrowUp'); assert.equal(h.calls.at(-1)!.edits.length, 2);
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.map(note => note.midiPitch), [61, 61, 63]);
  await h.key('z', { ctrlKey: true }); assert.equal(h.view.element.querySelector('output')!.textContent, '2 selected');
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-beat]')!.value, '3');
});

test('a tied sustain supports chord creation, notation splitting, deletion and restored selection', async t => {
  const h = await harness(t, tiedScore()); await h.view.whenIdle(); await h.clickNote('end');
  change(h, 'pitch', 'E'); h.control('Add chord tone').click(); await h.key('Enter'); h.control('Note input').click(); await h.view.whenIdle();
  assert.equal(h.calls.at(-1)!.edits.length, 1);
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.midiPitch === 64).length, 2);
  assert.equal(h.view.element.querySelector('output')!.textContent, '1 selected');
  await h.key('z', { ctrlKey: true });
  assert.deepEqual([...h.view.selection()].sort(), ['end', 'start']);
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-beat]')!.value, '2');
  change(h, 'cursor-beat', '5/2'); h.control('Split notation').click(); await h.view.whenIdle();
  assert.equal(h.calls.at(-1)!.edits[0]!.type, 'split-event');
  assert.equal(h.view.element.querySelector('output')!.textContent, '1 selected');
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.midiPitch === 60).length, 3);
  await h.key('Delete'); assert.equal(h.calls.at(-1)!.edits.length, 1);
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.some(note => note.midiPitch === 60), false);
});

test('external revisions rebuild tie membership and preserve the selected written notes', async t => {
  const original = tiedScore(), separate = { ...original, xml: original.xml.replaceAll(/<tie[^>]*\/>/gu, '') };
  const h = await harness(t, separate); await h.view.whenIdle(); await h.clickNote('end');
  assert.deepEqual([...h.view.selection()], ['end']);
  h.view.update({ document: scoreDocumentView({ ...original, revision: 1 }), canUndo: false, canRedo: false }); await h.view.whenIdle();
  assert.deepEqual([...h.view.selection()].sort(), ['end', 'start']);
  assert.equal(h.view.element.querySelector('output')!.textContent, '1 selected');
  h.view.update({ document: scoreDocumentView({ ...separate, revision: 2 }), canUndo: false, canRedo: false }); await h.view.whenIdle();
  assert.equal(h.view.element.querySelector('output')!.textContent, '2 selected');
});

test('ambiguous unison ties keep independent selection and domain rejection leaves the score usable', async t => {
  const initial = tiedScore();
  initial.xml = initial.xml.replace('<note id="end">', '<note id="duplicate"><chord/><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type><tie type="start"/></note><note id="end">');
  const h = await harness(t, initial); await h.view.whenIdle(); await h.clickNote('end');
  assert.deepEqual([...h.view.selection()], ['end']);
  assert.equal(h.view.element.querySelector('output')!.textContent, '1 selected');
  await h.key('ArrowUp'); assert.equal(h.editor.snapshot().revision, 0);
  assert.match(h.view.element.querySelector('[role=alert]')!.textContent!, /ambiguous/);
  await h.clickNote('next'); await h.key('ArrowUp'); assert.equal(h.editor.snapshot().revision, 1);
});

test('a pitch receipt keeps the clicked cross-staff segment as the notation split anchor', async t => {
  const initial = tiedScore();
  const xml = parseMusicXml(initial.xml), attributes = xml.getElementsByTagName('attributes')[0]!;
  const staves = xml.createElement('staves'); staves.textContent = '2'; attributes.insertBefore(staves, attributes.getElementsByTagName('clef')[0]!);
  const staff = xml.createElement('staff'); staff.textContent = '2'; xml.getElementById('end')!.appendChild(staff);
  initial.xml = xml.toString();
  const h = await harness(t, initial); await h.view.whenIdle(); await h.clickNote('end'); await h.key('ArrowUp');
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-staff]')!.value, '2');
  change(h, 'cursor-beat', '5/2'); h.control('Split notation').click(); await h.view.whenIdle();
  assert.equal(h.calls.at(-1)!.edits[0]!.type, 'split-event');
  assert.equal((h.calls.at(-1)!.edits[0] as { noteId: string }).noteId, 'end');
});

test('keyboard transposition edits two neighboring tied chord tones in one batch through temporary unison', async t => {
  const initial = tiedScore();
  initial.xml = initial.xml.replace(/<note id="(start|end)">([\s\S]*?<\/note>)/gu, (_, id: string, body: string) =>
    `<note id="${id}">${body}<note id="${id}-sharp"><chord/>${body.replace('<step>C</step>', '<step>C</step><alter>1</alter>')}`);
  const h = await harness(t, initial); await h.view.whenIdle(); await h.clickNote('end'); await h.clickNote('end-sharp', { ctrlKey: true });
  assert.equal(h.view.element.querySelector('output')!.textContent, '2 selected');
  await h.key('ArrowUp'); assert.equal(h.calls.length, 1); assert.equal(h.calls[0]!.edits.length, 2);
  const changed = inspectScoreDocument(h.editor.snapshot()).notes;
  assert.deepEqual(changed.map(note => note.midiPitch), [61, 62, 61, 62, 62]);
  await h.key('z', { ctrlKey: true }); assert.equal(h.editor.snapshot().xml, initial.xml);
  assert.equal(h.view.element.querySelector('output')!.textContent, '2 selected');
});

test('property button and Enter submit edits directly while IME Enter preserves the current draft', async t => {
  const h = await harness(t, blankScore()); await h.view.whenIdle();
  await h.clickNote(inspectScoreDocument(h.editor.snapshot()).notes[0]!.id);
  const form = h.view.element.querySelector('form')!;
  let submissions = 0; form.addEventListener('submit', () => { submissions++; });
  change(h, 'pitch', 'D'); h.control('Apply').click(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes[0]!.midiPitch, 62);
  assert.equal(submissions, 0);
  const octave = change(h, 'octave', '5');
  octave.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
  await h.view.whenIdle(); assert.equal(h.editor.documentView().revision, 1);
  octave.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes[0]!.midiPitch, 74);
  assert.deepEqual(h.calls.map(call => call.revision), [0, 1]); assert.equal(submissions, 0);
});

test('context properties submit only changed groups and combine pitch with duration in one revision', async t => {
  const h = await harness(t, blankScore()); await h.view.whenIdle();
  const properties = h.view.element.querySelector<HTMLFormElement>('.score-note-properties')!;
  assert.equal(properties.hidden, true);
  await h.clickNote(inspectScoreDocument(h.editor.snapshot()).notes[0]!.id);
  assert.equal(properties.hidden, false); assert.equal(h.control('Apply').disabled, false);
  change(h, 'pitch', 'D'); h.control('Apply').click(); await h.view.whenIdle();
  assert.deepEqual([...h.calls[0]!.edits].map(edit => edit.type), ['set-pitch']);
  assert.equal(h.control('Apply').disabled, true);
  change(h, 'note-value', 'half'); h.control('Apply').click(); await h.view.whenIdle();
  assert.deepEqual([...h.calls[1]!.edits].map(edit => edit.type), ['set-duration']);
  change(h, 'pitch', 'E'); change(h, 'note-value', 'quarter'); h.control('Apply').click(); await h.view.whenIdle();
  assert.deepEqual([...h.calls[2]!.edits].map(edit => edit.type), ['set-pitch', 'set-duration']);
  assert.equal(h.editor.documentView().revision, 3);
  const note = inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.kind === 'pitched')!;
  assert.equal(note.midiPitch, 64); assert.equal(note.duration, '1');
  change(h, 'pitch', 'G'); change(h, 'pitch', 'E'); assert.equal(h.control('Apply').disabled, true);
});

test('edit menu keeps chord drafts independent, position controls accessible, and localized history actions functional', async t => {
  const h = await harness(t, blankScore()); await h.view.whenIdle();
  const noteId = inspectScoreDocument(h.editor.snapshot()).notes[0]!.id;
  await h.clickNote(noteId); h.control('Apply').click(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes[0]!.midiPitch, 60);
  change(h, 'pitch', 'E');
  const editButton = [...h.view.element.querySelectorAll<HTMLButtonElement>('button[aria-haspopup=menu]')].find(button => button.textContent?.startsWith('Edit'))!;
  editButton.click(); assert.equal(editButton.getAttribute('aria-expanded'), 'true');
  h.control('Add chord tone').click(); await h.key('Enter'); h.control('Note input').click(); await h.view.whenIdle();
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.map(note => note.midiPitch), [60, 64]);
  assert.equal(editButton.getAttribute('aria-expanded'), 'false');
  h.dom.window.document.documentElement.lang = 'zh-CN'; h.view.translate();
  h.view.element.querySelector<HTMLButtonElement>('button[aria-label="撤销"]')!.click(); await h.view.whenIdle();
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.map(note => note.midiPitch), [60]);
  h.view.element.querySelector<HTMLButtonElement>('button[aria-label="重做"]')!.click(); await h.view.whenIdle();
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.map(note => note.midiPitch), [60, 64]);
  h.dom.window.document.documentElement.lang = 'en'; h.view.translate(); await h.clickNote(noteId);
  const position = h.view.element.querySelector<HTMLDetailsElement>('.score-position')!;
  position.querySelector('summary')!.click(); assert.equal(position.open, true);
  change(h, 'cursor-beat', '2'); editButton.click(); h.control('Split notation').click(); await h.view.whenIdle();
  assert.equal(h.calls.at(-1)!.edits[0]!.type, 'split-event');
  editButton.click(); h.control('Delete note').click(); await h.view.whenIdle();
  assert.equal(h.calls.at(-1)!.edits[0]!.type, 'delete-note');
});

test('atomic properties preserve newer pitch and duration drafts while their prior batch saves', async t => {
  const h = await harness(t, blankScore()); await h.view.whenIdle(); await h.clickNote(inspectScoreDocument(h.editor.snapshot()).notes[0]!.id);
  h.control('Apply').click(); await h.view.whenIdle();
  const gate = Promise.withResolvers<void>(); h.setGate(gate.promise);
  change(h, 'pitch', 'D'); change(h, 'note-value', 'half'); h.control('Apply').click();
  change(h, 'pitch', 'G'); change(h, 'note-value', 'quarter'); gate.resolve(); await h.view.whenIdle();
  assert.deepEqual([...h.calls[1]!.edits].map(edit => edit.type), ['set-pitch', 'set-duration']);
  assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=pitch]')!.value, 'G');
  assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=note-value]')!.value, 'quarter');
  assert.equal(h.control('Apply').disabled, false);
  h.control('Apply').click(); await h.view.whenIdle();
  assert.deepEqual([...h.calls[2]!.edits].map(edit => edit.type), ['set-pitch', 'set-duration']);
  const note = inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.kind === 'pitched')!;
  assert.equal(note.midiPitch, 67); assert.equal(note.duration, '1');
});

for (const mixed of [false, true]) test(`duration-only edits preserve rests in a ${mixed ? 'mixed selection' : 'single rest'}`, async t => {
  const h = await harness(t, blankScore()); await h.view.whenIdle();
  await h.clickNote(inspectScoreDocument(h.editor.snapshot()).notes[0]!.id);
  if (mixed) {
    h.control('Apply').click(); await h.view.whenIdle();
    change(h, 'note-value', 'half'); h.control('Apply').click(); await h.view.whenIdle();
    const notes = inspectScoreDocument(h.editor.snapshot()).notes;
    await h.clickNote(notes.find(note => note.kind === 'pitched')!.id);
    await h.clickNote(notes.find(note => note.kind === 'rest')!.id, { ctrlKey: true });
  }
  const beforeKinds = inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched').length;
  change(h, 'note-value', mixed ? 'quarter' : 'half'); h.control('Apply').click(); await h.view.whenIdle();
  assert.deepEqual([...h.calls.at(-1)!.edits].map(edit => edit.type), ['set-duration']);
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched').length, beforeKinds);
});

test('Edit retains visible focus and blocks reentry while its command is busy', async t => {
  const h = await harness(t, blankScore()); await h.view.whenIdle(); await h.clickNote(inspectScoreDocument(h.editor.snapshot()).notes[0]!.id);
  h.control('Apply').click(); await h.view.whenIdle(); change(h, 'pitch', 'E');
  const gate = Promise.withResolvers<void>(); h.setGate(gate.promise);
  const trigger = [...h.view.element.querySelectorAll<HTMLButtonElement>('button[aria-haspopup=menu]')].find(button => button.textContent?.startsWith('Edit'))!;
  trigger.click(); h.control('Add chord tone').click(); sendKey(h, 'Enter');
  const elsewhere = h.dom.window.document.createElement('button'); h.dom.window.document.body.append(elsewhere);
  try {
    assert.equal(trigger.disabled, false); assert.equal(trigger.getAttribute('aria-disabled'), 'true');
    trigger.click(); assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(h.dom.window.document.activeElement, h.view.element.querySelector('[data-canvas]'));
    assert.equal(h.dom.window.document.activeElement!.closest('[hidden]'), null);
    elsewhere.focus();
  } finally { gate.resolve(); await h.view.whenIdle(); }
  assert.equal(trigger.disabled, false); assert.equal(trigger.getAttribute('aria-disabled'), 'false');
  assert.equal(h.dom.window.document.activeElement, elsewhere);
});

test('annotation context creates words through canonical feedback and restores note selection with Undo', async t => {
  const h = await harness(t); await h.view.whenIdle(); const note = inspectScoreDocument(h.editor.snapshot()).notes[0]!;
  await h.clickNote(note.id); h.control('Add annotation…').click();
  change(h, 'annotation-text', '柔和地'); h.control('Apply annotation').click(); await h.view.whenIdle();
  const words = inspectScoreDocument(h.editor.snapshot()).annotations.find(value => value.kind === 'words' && value.text === '柔和地')!;
  assert.ok(words); assert.equal(h.view.selection().length, 0);
  change(h, 'annotation-text', 'cantabile'); h.control('Apply annotation').click(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).annotations.find(value => value.id === words.id)?.kind, 'words');
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=annotation-text]')!.value, '柔和地');
  h.control('Undo').click(); await h.view.whenIdle(); assert.ok(h.view.selection().includes(note.id));
  h.control('Redo').click(); await h.view.whenIdle(); assert.equal(h.view.selection().length, 0);
});

test('annotation drafts survive locale pushes and IME while external revisions require fresh fields', async t => {
  const h = await harness(t); await h.view.whenIdle(); h.control('Add annotation…').click();
  const input = change(h, 'annotation-text', '未完成');
  input.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }));
  h.view.update(h.snapshot()); h.view.translate(); assert.equal(input.value, '未完成'); assert.equal(h.calls.length, 0);
  const note = inspectScoreDocument(h.editor.snapshot()).notes[0]!;
  await h.editor.apply([{ type: 'set-pitch', noteId: note.id, pitch: { step: 'D', octave: 4 } }], 0); h.view.update(h.snapshot());
  h.control('Apply annotation').click(); await h.view.whenIdle(); assert.equal(h.calls.length, 0);
  h.control('Reload annotation fields').click(); change(h, 'annotation-text', '新字段'); h.control('Apply annotation').click(); await h.view.whenIdle();
  assert.equal(h.calls[0]!.revision, 1);
});

async function chooseAnnotation(h: Awaited<ReturnType<typeof harness>>, id: string) {
  h.control('Select annotation…').click();
  await h.view.whenIdle();
  const index = inspectScoreDocument(h.editor.snapshot());
  const picker = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-selection]')!;
  picker.value = String([...index.declarations, ...index.annotations, ...index.directions].findIndex(value => value.id === id));
  picker.dispatchEvent(new h.dom.window.Event('change', { bubbles: true })); await h.view.whenIdle();
}

function twoStaffMeterScore(staffSpecific: boolean) {
  return importScoreDocument(`<score-partwise version="4.0">
    <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
    <part id="P1">
      <measure number="1">
        <attributes><divisions>1</divisions><time id="initial-meter"><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>
        <note id="upper"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><staff>1</staff></note>
      </measure>
      <measure number="2">
        <attributes><time id="target-meter"${staffSpecific ? ' number="2"' : ''}><beats>3</beats><beat-type>4</beat-type></time></attributes>
        <note id="lower"><pitch><step>D</step><octave>4</octave></pitch><duration>3</duration><voice>1</voice><staff>2</staff></note>
      </measure>
    </part>
  </score-partwise>`);
}

function chooseStaffMeter(h: Awaited<ReturnType<typeof harness>>) {
  const scope = change(h, 'declaration-apply-scope', 'staff');
  scope.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  assert.equal(scope.value, 'staff');
  return h.view.element.querySelector<HTMLInputElement>('[name=declaration-staff]')!;
}

test('a shared piano meter can be overridden on the clicked lower staff and restored through history', async t => {
  const h = await harness(t, twoStaffMeterScore(false));
  await h.view.whenIdle();
  const before = h.editor.snapshot(), original = inspectScoreDocument(before);
  h.view.element.querySelector<HTMLButtonElement>('[data-declaration-id=initial-meter][data-declaration-staff="2"]')!.click();
  const pickup = change(h, 'declaration-pickup', '1');
  const staff = chooseStaffMeter(h);
  assert.equal(staff.value, '2');
  assert.equal(staff.closest('[hidden]'), null);
  assert.ok(pickup.closest('[hidden]'));
  await h.key('Delete');
  assert.equal(h.calls.length, 0);
  change(h, 'declaration-beats', '5');
  change(h, 'declaration-beat-type', '8');
  h.control('Apply annotation').click(); await h.view.whenIdle();
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls)), [{ revision: 0, edits: [{
    type: 'set-time-signature', scope: 'staff', staff: 2, partId: 'P1', measureIndex: 0, offset: '0',
    groups: [{ beats: 5, beatType: 8 }], symbol: 'normal',
  }] }]);
  const after = h.editor.snapshot(), current = inspectScoreDocument(after);
  const added = current.declarations.find(value => value.id === h.decoration().declarationId)!;
  assert.equal(added.staff, 2);
  assert.deepEqual(added.value, { groups: [{ beats: 5, beatType: 8 }], symbol: 'normal' });
  assert.deepEqual(current.declarations.filter(value => value.id !== added.id), original.declarations);
  assert.deepEqual(current.notes, original.notes);
  assert.deepEqual(current.parts[0]!.measures, original.parts[0]!.measures);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(h.editor.snapshot().xml, before.xml);
  assert.equal(chooseStaffMeter(h).value, '2');
  h.control('Redo').click(); await h.view.whenIdle();
  assert.equal(h.editor.snapshot().xml, after.xml);
  assert.equal(h.decoration().declarationId, added.id);
});

test('independent barlines follow a staff meter through edits, clearing and undo', async t => {
  const h = await harness(t, twoStaffMeterScore(false));
  await h.view.whenIdle();
  const toggle = () => h.view.element.querySelector<HTMLInputElement>('[name=declaration-independent-barlines]')!;
  const apply = async () => { h.control('Apply annotation').click(); await h.view.whenIdle(); };
  h.view.element.querySelector<HTMLButtonElement>('[data-declaration-id=initial-meter][data-declaration-staff="2"]')!.click();
  assert.ok(toggle().closest('[hidden]'));
  chooseStaffMeter(h);
  assert.equal(toggle().closest('[hidden]'), null);
  assert.equal(toggle().checked, false);
  toggle().click();
  change(h, 'declaration-beats', '3');
  await apply();
  const id = h.decoration().declarationId;
  const value = () => inspectScoreDocument(h.editor.snapshot()).declarations.find(d => d.id === id)?.value;
  assert.deepEqual(value(), { groups: [{ beats: 3, beatType: 4 }], symbol: 'normal', independentBarlines: true });
  assert.equal(toggle().checked, true);
  await apply();
  assert.equal(h.calls.length, 1);
  change(h, 'declaration-beats', '2');
  await apply();
  assert.deepEqual(value(), { groups: [{ beats: 2, beatType: 4 }], symbol: 'normal', independentBarlines: true });
  toggle().click();
  await apply();
  assert.deepEqual(value(), { groups: [{ beats: 2, beatType: 4 }], symbol: 'normal' });
  assert.equal(toggle().checked, false);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(toggle().checked, true);
});

test('a meter preset reads the destination staff barlines even at the previous bar end', async t => {
  const score = twoStaffMeterScore(true), editor = await createScoreEditor(score);
  await editor.apply([{ type: 'set-time-signature', declarationId: 'target-meter', scope: 'staff', staff: 2,
    partId: 'P1', measureIndex: 1, offset: '0', groups: [{ beats: 3, beatType: 4 }], independentBarlines: true }], 0);
  const h = await harness(t, score, editor);
  await placeMeterPreset(h, '7-8', '[data-note-id=upper]');
  chooseStaffMeter(h);
  const toggle = h.view.element.querySelector<HTMLInputElement>('[name=declaration-independent-barlines]')!;
  change(h, 'declaration-beat', '5');
  assert.equal(toggle.checked, false);
  change(h, 'declaration-staff', '2');
  assert.equal(toggle.checked, true);
  toggle.click();
  change(h, 'declaration-apply-scope', 'part').dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  chooseStaffMeter(h);
  assert.equal(toggle.checked, false);
  h.control('Apply annotation').click(); await h.view.whenIdle();
  assert.deepEqual(inspectScoreDocument(editor.snapshot()).declarations.find(d => d.id === 'target-meter')?.value,
    { groups: [{ beats: 7, beatType: 8 }], symbol: 'normal' });
});

test('the clicked meter staff and voice guide the status bar and subsequent note entry', async t => {
  const piano = createScoreDocument({ title: 'Piano', parts: [{ id: 'P1', name: 'Piano', presetId: 'piano' }], measures: 2, meter: { beats: 4, beatType: 4 } });
  const h = await harness(t, piano);
  await h.view.whenIdle();
  h.view.element.querySelector<HTMLButtonElement>('[data-declaration-staff="2"]')!.click();
  const status = h.view.element.querySelector<HTMLOutputElement>('.score-current-position')!;
  assert.match(status.value, /Staff 2 · Voice 2/);
  chooseStaffMeter(h);
  change(h, 'declaration-staff', '1');
  assert.match(status.value, /Staff 1 · Voice 1/);
  change(h, 'declaration-staff', '2');
  assert.match(status.value, /Staff 2 · Voice 2/);
  h.control('Note input').click(); await h.view.whenIdle();
  assert.deepEqual(h.reveals.at(-1), { partId: 'P1', measureIndex: 0, offset: '0', staff: 2, voice: '2' });
});

test('an imported staff meter can be found, edited, moved to another staff and deleted by identity', async t => {
  const h = await harness(t, twoStaffMeterScore(true));
  const current = () => inspectScoreDocument(h.editor.snapshot());
  const target = () => current().declarations.find(value => value.id === 'target-meter');
  const original = current();
  await chooseAnnotation(h, 'target-meter');
  assert.equal(h.decoration().revealAnnotation, 'target-meter');
  const beats = change(h, 'declaration-beats', '5');
  change(h, 'declaration-beat-type', '8');
  beats.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await h.view.whenIdle();
  assert.deepEqual(target()?.value, { groups: [{ beats: 5, beatType: 8 }], symbol: 'normal' });
  assert.equal(target()?.staff, 2);
  assert.equal(h.decoration().declarationId, 'target-meter');

  h.view.element.querySelector<HTMLButtonElement>('.score-annotation-properties button[data-label="Move…"]')!.click();
  change(h, 'declaration-beat', '2');
  change(h, 'declaration-staff', '3');
  h.control('Apply annotation').click(); await h.view.whenIdle();
  assert.equal(h.calls.length, 1);
  change(h, 'declaration-staff', '1');
  h.control('Apply annotation').click(); await h.view.whenIdle();
  assert.equal(target()?.staff, 1);
  assert.equal(target()?.offset, '1');
  assert.equal(target()?.measureIndex, 1);
  assert.deepEqual(current().notes, original.notes);
  assert.deepEqual(current().parts[0]!.measures.map(m => [m.at, m.duration]), original.parts[0]!.measures.map(m => [m.at, m.duration]));

  await h.key('Delete');
  assert.equal(target(), undefined);
  assert.deepEqual(current().declarations, original.declarations.filter(value => value.id !== 'target-meter'));
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls)), [
    { revision: 0, edits: [{ type: 'set-time-signature', declarationId: 'target-meter', partId: 'P1',
      measureIndex: 1, offset: '0', groups: [{ beats: 5, beatType: 8 }], scope: 'staff', staff: 2, symbol: 'normal' }] },
    { revision: 1, edits: [{ type: 'move-declaration', declarationId: 'target-meter',
      position: { partId: 'P1', measureIndex: 1, offset: '1', staff: 1 } }] },
    { revision: 2, edits: [{ type: 'delete-declaration', declarationId: 'target-meter' }] },
  ]);
});

test('a staff-specific free meter keeps its native notation when selected from the picker or palette', async t => {
  const score = importScoreDocument(twoStaffMeterScore(true).xml.replace('<beats>3</beats><beat-type>4</beat-type>', '<senza-misura/>'));
  const h = await harness(t, score);
  await chooseAnnotation(h, 'target-meter');
  await h.key('Delete');
  await placeMeterPreset(h);
  assert.equal(h.decoration().declarationId, 'target-meter');
  assert.equal(h.view.element.querySelector('[data-score-action=apply-annotation]'), null);
  await h.key('Backspace');
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.editor.snapshot(), score);
});

test('a staff meter inherited at a project crop remains selectable and read-only', async t => {
  const score = twoStaffMeterScore(true);
  const owner = await createScoreOwnerEditor(projectFromLeaf(score, {
    playback: { current: { sourceStart: '5', sourceEnd: '7' } },
  }));
  const state = scoreWorkspaceState(owner);
  const declarations = indexScoreView(state.document, true).view.declarations;
  const target = declarations.find(value => value.kind === 'time-signature' && value.staff === 2)!;
  assert.ok(target.generated && target.value);
  let writes = 0;
  const h = await harness(t, score, undefined, { workspace: state, actions: {
    async edit() { writes++; return state; }, async history() { return state; },
  } });
  await h.view.whenIdle();
  h.control('Select annotation…').click();
  const picker = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-selection]')!;
  picker.value = String(declarations.indexOf(target));
  picker.dispatchEvent(new h.dom.window.Event('change', { bubbles: true })); await h.view.whenIdle();
  assert.equal(h.decoration().declarationId, target.id);
  const beats = change(h, 'declaration-beats', '7');
  assert.equal(beats.disabled, true);
  beats.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  h.control('Apply annotation').click(); await h.key('Delete');
  assert.equal(writes, 0);
});

test('part-wide time signatures can be edited, moved and deleted from a two-staff score', async t => {
  const h = await harness(t, twoStaffMeterScore(false));
  const current = () => inspectScoreDocument(h.editor.snapshot());
  const target = () => current().declarations.find(value => value.id === 'target-meter');
  await chooseAnnotation(h, 'target-meter');
  change(h, 'declaration-beats', '2');
  h.control('Apply annotation').click();
  await h.view.whenIdle();
  assert.deepEqual(target()?.value, { groups: [{ beats: 2, beatType: 4 }], symbol: 'normal' });

  await chooseAnnotation(h, 'target-meter');
  h.view.element.querySelector<HTMLButtonElement>('.score-annotation-properties button[data-label="Move…"]')!.click();
  change(h, 'declaration-beat', '2');
  h.control('Apply annotation').click();
  await h.view.whenIdle();
  assert.equal(target()?.staff, null);
  assert.equal(target()?.offset, '0');
  assert.equal(current().parts[0]!.measures[target()!.measureIndex]?.at, '5');

  await chooseAnnotation(h, 'target-meter');
  await h.key('Delete');
  assert.equal(target(), undefined);
  assert.deepEqual(current().declarations.map(value => value.id), ['initial-meter']);
  assert.equal(h.editor.snapshot().revision, 3);
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls)), [
    { revision: 0, edits: [{ type: 'set-time-signature', declarationId: 'target-meter', partId: 'P1',
      measureIndex: 1, offset: '0', groups: [{ beats: 2, beatType: 4 }], scope: 'part', symbol: 'normal' }] },
    { revision: 1, edits: [{ type: 'move-declaration', declarationId: 'target-meter',
      position: { partId: 'P1', measureIndex: 1, offset: '1', staff: null } }] },
    { revision: 2, edits: [{ type: 'delete-declaration', declarationId: 'target-meter' }] },
  ]);
});

async function placeMeterPreset(h: Awaited<ReturnType<typeof harness>>, preset = 'cut', target = '[data-declaration-id=target-meter]') {
  await h.view.whenIdle();
  h.control('Sidebar').click();
  h.view.element.querySelector<HTMLButtonElement>('[data-symbol-category=meters]')!.click();
  h.view.element.querySelector<HTMLButtonElement>(`[data-symbol-id=meter-${preset}]`)!.click();
  h.view.element.querySelector<HTMLButtonElement>(`[data-canvas] ${target}`)!.click();
  await h.view.whenIdle();
}

test('a palette preset changes an existing staff meter without replacing the shared meter', async t => {
  const h = await harness(t, twoStaffMeterScore(true));
  const before = inspectScoreDocument(h.editor.snapshot());
  await placeMeterPreset(h);
  assert.equal(h.decoration().declarationId, 'target-meter');
  assert.deepEqual(h.calls, []);
  h.control('Apply annotation').click();
  await h.view.whenIdle();
  const current = inspectScoreDocument(h.editor.snapshot());
  assert.deepEqual(current.declarations.find(value => value.id === 'target-meter'), {
    ...before.declarations.find(value => value.id === 'target-meter'),
    value: { groups: [{ beats: 2, beatType: 2 }], symbol: 'cut' },
  });
  assert.deepEqual(current.declarations.find(value => value.id === 'initial-meter'), before.declarations.find(value => value.id === 'initial-meter'));
});

test('a staff meter checks the beat count and symbol before sending grouped notation', async t => {
  const h = await harness(t, twoStaffMeterScore(true));
  await placeMeterPreset(h);
  h.control('Add group').click();
  h.control('Apply annotation').click(); await h.view.whenIdle();
  assert.equal(h.calls.length, 0);
  change(h, 'declaration-symbol', 'normal');
  change(h, 'declaration-beats', '256');
  h.control('Apply annotation').click(); await h.view.whenIdle();
  assert.equal(h.calls.length, 0);
  change(h, 'declaration-beats', '2');
  h.control('Apply annotation').click(); await h.view.whenIdle();
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).declarations.find(d => d.id === 'target-meter')?.value,
    { groups: [{ beats: 2, beatType: 2 }, { beats: 3, beatType: 8 }], symbol: 'normal' });
});

test('placing a palette meter on a lower staff note starts a new staff declaration at that position', async t => {
  const h = await harness(t, twoStaffMeterScore(false));
  await placeMeterPreset(h, '7-8', '[data-note-id=lower]');
  assert.equal(chooseStaffMeter(h).value, '2');
  change(h, 'declaration-beat', '3/2');
  h.control('Apply annotation').click();
  await h.view.whenIdle();
  const current = inspectScoreDocument(h.editor.snapshot());
  const added = current.declarations.find(value => value.id === h.decoration().declarationId)!;
  assert.equal(added.staff, 2);
  assert.equal(added.measureIndex, 1);
  assert.equal(added.offset, '1/2');
  assert.deepEqual(added.value, { groups: [{ beats: 7, beatType: 8 }], symbol: 'normal' });
});

test('a meter at a bar boundary can use a staff introduced on the following downbeat', async t => {
  const score = importScoreDocument(twoStaffMeterScore(false).xml
    .replace('<staves>2</staves>', '')
    .replace('<time id="target-meter">', '<staves>2</staves><time id="target-meter">'));
  const h = await harness(t, score);
  await placeMeterPreset(h, '6-8', '[data-note-id=upper]');
  chooseStaffMeter(h);
  change(h, 'declaration-staff', '2');
  h.control('Apply annotation').click(); await h.view.whenIdle();
  assert.equal(h.calls.length, 0);
  change(h, 'declaration-beat', '5');
  h.control('Apply annotation').click(); await h.view.whenIdle();
  const added = inspectScoreDocument(h.editor.snapshot()).declarations.find(value => value.staff === 2)!;
  assert.equal(added.measureIndex, 1);
  assert.equal(added.offset, '0');
  assert.deepEqual(added.value, { groups: [{ beats: 6, beatType: 8 }], symbol: 'normal' });
});

test('a meter preset edits the project event in the full score and uses the staff scope in its source', async t => {
  const piano = createScoreDocument({ title: 'Piano', parts: [{ id: 'P1', name: 'Piano', presetId: 'piano' }], measures: 2, meter: { beats: 4, beatType: 4 } });
  const owner = await createScoreOwnerEditor(piano);
  await owner.apply([{ type: 'set-project-meter', at: '0', groups: [{ beats: 3, beatType: 4 }] }], 0);
  const meterId = owner.timing!.meter![0]!.id, sourceId = owner.projectSources![0]!.id;
  const h = await harness(t, piano, undefined, { workspace: scoreWorkspaceState(owner), actions: {
    async sourceView(id, _revision, pitchView, layoutId) { return scoreWorkspaceState(owner, id, pitchView, layoutId); },
    async edit(edits, revision) {
      const sourceId = h.view.sourceId;
      await owner.apply(JSON.parse(JSON.stringify(edits)), revision, sourceId ? { sourceId } : {});
      return scoreWorkspaceState(owner, sourceId);
    },
    async history(direction, revision) { await owner[direction](revision); return scoreWorkspaceState(owner, h.view.sourceId); },
  } });
  await placeMeterPreset(h, 'cut', '[data-declaration-staff="2"]');
  assert.equal(h.view.element.querySelector('[name=declaration-apply-scope]'), null);
  h.control('Apply annotation').click(); await h.view.whenIdle();
  const project = owner.timing!.meter!;
  assert.equal(project[0]!.id, meterId);
  assert.deepEqual(project[0]!.groups, [{ beats: 2, beatType: 2 }]);
  assert.equal(project[0]!.symbol, 'cut');
  await h.view.editSourceMeter(sourceId);
  chooseStaffMeter(h);
  change(h, 'declaration-staff', '2'); change(h, 'declaration-beats', '3');
  h.control('Apply annotation').click(); await h.view.whenIdle();
  const meters = inspectScoreDocument(owner.documentView(sourceId)).declarations.filter(value => value.kind === 'time-signature');
  assert.deepEqual(meters.map(value => [value.staff, value.value?.groups]), [[null, [{ beats: 4, beatType: 4 }]], [2, [{ beats: 3, beatType: 4 }]]]);
  assert.deepEqual(owner.timing!.meter, project);
});

test('a palette preset on an editable part-wide meter updates the selected declaration on Apply', async t => {
  const h = await harness(t, twoStaffMeterScore(false));
  await placeMeterPreset(h);
  const field = (name: string) => h.view.element.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="declaration-${name}"]`)!;
  assert.deepEqual([field('beats').value, field('beat-type').value, field('symbol').value], ['2', '2', 'cut']);
  chooseStaffMeter(h);
  field('independent-barlines').click();
  change(h, 'declaration-apply-scope', 'part').dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  assert.ok(field('independent-barlines').closest('[hidden]'));
  assert.deepEqual(h.calls, []);
  h.control('Apply annotation').click();
  await h.view.whenIdle();
  const changed = inspectScoreDocument(h.editor.snapshot()).declarations.find(value => value.id === 'target-meter');
  assert.deepEqual(changed?.value, { groups: [{ beats: 2, beatType: 2 }], symbol: 'cut' });
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls)), [{ revision: 0, edits: [{
    type: 'set-time-signature', declarationId: 'target-meter', partId: 'P1', measureIndex: 1, offset: '0',
    groups: [{ beats: 2, beatType: 2 }], symbol: 'cut', scope: 'part',
  }] }]);
});

function annotationCategory(h: Awaited<ReturnType<typeof harness>>, category: string) {
  const select = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-type]')!;
  select.value = category; select.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
}

test('annotation types create dynamics tempo harmony lyric and articulations through one context form', async t => {
  const h = await harness(t); await h.view.whenIdle(); const note = inspectScoreDocument(h.editor.snapshot()).notes[0]!;
  for (const kind of ['dynamics', 'tempo', 'harmony', 'rehearsal', 'lyric', 'articulation']) {
    await h.clickNote(note.id); h.control('Add annotation…').click(); annotationCategory(h, kind);
    if (kind === 'rehearsal') change(h, 'annotation-text', '副歌');
    if (kind === 'lyric') { change(h, 'annotation-verse', '2'); change(h, 'annotation-text', '花'); }
    if (kind === 'articulation') h.view.element.querySelector<HTMLInputElement>('[name=annotation-accent]')!.click();
    h.control('Apply annotation').click(); await h.view.whenIdle();
    assert.equal(h.view.element.querySelector('.score-error')!.textContent, '', kind);
  }
  const index = inspectScoreDocument(h.editor.snapshot());
  assert.ok(index.annotations.some(value => value.kind === 'rehearsal' && value.text === '副歌'));
  assert.ok(index.annotations.some(value => value.kind === 'tempo' && value.value?.perMinute === '120'));
  assert.ok(index.annotations.some(value => value.kind === 'harmony' && value.chords[0]?.root?.step === 'C'));
  assert.ok(index.annotations.some(value => value.kind === 'lyric' && value.verse === '2' && value.runs[0]?.text === '花'));
  assert.ok(index.notes.find(value => value.id === note.id)?.articulations.includes('accent'));
  assert.ok(h.view.selection().includes(note.id));
});

test('slur endpoint picking uses clicked tie segments and commits once, then deletes and undoes the complete span', async t => {
  const h = await harness(t); await h.view.whenIdle(); const originalIds = new Set(inspectScoreDocument(h.editor.snapshot()).annotations.map(value => value.id)); const notes = inspectScoreDocument(h.editor.snapshot()).notes.filter(value => value.kind === 'pitched');
  await h.clickNote(notes[0]!.id); h.control('Add annotation…').click(); annotationCategory(h, 'slur');
  h.control('Pick end').click(); await h.clickNote(notes.at(-1)!.id); assert.equal(h.calls.length, 0);
  h.control('Apply annotation').click(); await h.view.whenIdle(); assert.equal(h.calls.length, 1);
  const span = inspectScoreDocument(h.editor.snapshot()).annotations.find(value => value.kind === 'slur' && !originalIds.has(value.id))!;
  assert.ok(span); assert.equal(h.view.selection().length, 0);
  h.control('Delete annotation').click(); await h.view.whenIdle(); assert.ok(!inspectScoreDocument(h.editor.snapshot()).annotations.some(value => value.id === span.id));
  h.control('Undo').click(); await h.view.whenIdle(); assert.ok(inspectScoreDocument(h.editor.snapshot()).annotations.some(value => value.id === span.id));
  assert.equal(h.view.selection().length, 0);
});

test('precise wedge positions commit through the domain and type switch or Escape cancels pending endpoints', async t => {
  const h = await harness(t); await h.view.whenIdle(); const note = inspectScoreDocument(h.editor.snapshot()).notes[0]!;
  await h.clickNote(note.id); h.control('Add annotation…').click(); annotationCategory(h, 'wedge');
  change(h, 'annotation-end-beat', '3'); h.control('Apply annotation').click(); await h.view.whenIdle();
  const wedge = inspectScoreDocument(h.editor.snapshot()).annotations.find(value => value.kind === 'wedge'); assert.ok(wedge);
  await h.clickNote(note.id); h.control('Add annotation…').click(); annotationCategory(h, 'slur'); h.control('Pick end').click();
  annotationCategory(h, 'words'); await h.clickNote(note.id); assert.equal(h.view.element.querySelector('[name=annotation-type]'), null);
  assert.equal(h.calls.length, 1);
  h.control('Add annotation…').click(); annotationCategory(h, 'slur'); h.control('Pick end').click(); await h.key('Escape');
  assert.equal(h.view.element.querySelector('[name=annotation-type]'), null); assert.equal(h.calls.length, 1);
});

test('canonical marking groups move and delete all owned leaves while a leaf deletion preserves siblings', async t => {
  const h = await harness(t); await h.view.whenIdle(); h.control('Add annotation…').click(); change(h, 'annotation-text', 'dolce'); h.control('Apply annotation').click(); await h.view.whenIdle();
  const words = inspectScoreDocument(h.editor.snapshot()).annotations.find(value => value.kind === 'words' && value.text === 'dolce')!;
  assert.ok('directionId' in words); const directionId = words.directionId;
  await chooseAnnotation(h, directionId); change(h, 'annotation-position-beat', '2'); h.control('Apply annotation').click(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).directions.find(value => value.id === directionId)!.position.offset, '1');
  h.control('Delete marking group').click(); await h.view.whenIdle(); assert.ok(!inspectScoreDocument(h.editor.snapshot()).annotations.some(value => value.id === words.id));
  h.control('Undo').click(); await h.view.whenIdle(); assert.ok(inspectScoreDocument(h.editor.snapshot()).directions.some(value => value.id === directionId));
});

test('annotation cancellation restores selection, failures preserve fields, and read-only cancels an unfinished span', async t => {
  const h = await harness(t); await h.view.whenIdle(); const note = inspectScoreDocument(h.editor.snapshot()).notes[0]!; await h.clickNote(note.id);
  h.control('Add annotation…').click(); change(h, 'annotation-text', 'draft'); h.control('Cancel annotation').click(); await h.view.whenIdle(); assert.ok(h.view.selection().includes(note.id));
  h.control('Add annotation…').click(); change(h, 'annotation-text', 'retry'); h.reject(); h.control('Apply annotation').click(); await h.view.whenIdle();
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=annotation-text]')!.value, 'retry'); assert.equal(h.editor.snapshot().revision, 0);
  annotationCategory(h, 'slur'); h.control('Pick end').click(); h.view.setReadOnly(true); await h.view.whenIdle(); assert.equal(h.view.element.querySelector('[name=annotation-type]'), null);
});

test('editing one lyric field preserves imported runs and unchanged Apply emits no command', async t => {
  const original = annotatedScore.replace('<lyric number="1"><syllabic>single</syllabic><text>été</text></lyric>', '<lyric id="complex-lyric" number="1"><syllabic>single</syllabic><text font-style="italic">青</text><elision> </elision><syllabic>single</syllabic><text font-weight="bold">山</text><extend type="start"/></lyric>');
  const h = await harness(t, importScoreDocument(original)); await h.view.whenIdle(); await chooseAnnotation(h, 'complex-lyric');
  h.control('Apply annotation').click(); await h.view.whenIdle(); assert.equal(h.calls.length, 0);
  change(h, 'annotation-verse', '2'); h.control('Apply annotation').click(); await h.view.whenIdle();
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls[0]!.edits)), [{ type: 'update-annotation', annotationId: 'complex-lyric', change: { kind: 'lyric', verse: '2' } }]);
  const lyric = inspectScoreDocument(h.editor.snapshot()).annotations.find(value => value.id === 'complex-lyric'); assert.ok(lyric?.kind === 'lyric'); assert.deepEqual(lyric.runs.map(value => value.text), ['青', '山']);
  const xml = new h.dom.window.DOMParser().parseFromString(h.editor.snapshot().xml, 'application/xml');
  assert.equal(xml.querySelector('lyric text')!.getAttribute('font-style'), 'italic'); assert.equal(xml.querySelectorAll('lyric text')[1]!.getAttribute('font-weight'), 'bold');
  change(h, 'annotation-run-1', '水'); h.control('Apply annotation').click(); await h.view.whenIdle();
  assert.equal((inspectScoreDocument(h.editor.snapshot()).annotations.find(value => value.id === 'complex-lyric') as { runs: { text: string }[] }).runs[1]!.text, '水');
});

test('newer annotation fields survive an admitted edit and require reloading against the new revision', async t => {
  const h = await harness(t); await h.view.whenIdle(); h.control('Add annotation…').click(); change(h, 'annotation-text', 'first');
  const gate = Promise.withResolvers<void>(); h.setGate(gate.promise); h.control('Apply annotation').click();
  change(h, 'annotation-text', 'second'); gate.resolve(); await h.view.whenIdle();
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=annotation-text]')!.value, 'second');
  assert.equal(h.control('Apply annotation').disabled, true); assert.equal(h.control('Reload annotation fields').hidden, false);
});

test('unpaired endpoints resolve by explicit endpoint IDs and remain independently deletable', async t => {
  const original = annotatedScore.replace('<slur type="start" number="1"/>', '<slur id="unpaired-start" type="start" number="1"/>').replace('<slur type="stop" number="1"/>', '<slur id="unpaired-stop" type="stop" number="2"/>');
  const h = await harness(t, importScoreDocument(original)); await h.view.whenIdle(); await chooseAnnotation(h, 'unpaired-start');
  change(h, 'annotation-end-endpoint', 'unpaired-stop'); h.control('Apply annotation').click(); await h.view.whenIdle();
  assert.ok(inspectScoreDocument(h.editor.snapshot()).annotations.some(value => value.kind === 'slur' && value.id === 'unpaired-start'));
  h.control('Undo').click(); await h.view.whenIdle(); await chooseAnnotation(h, 'unpaired-stop'); h.control('Delete endpoint').click(); await h.view.whenIdle();
  assert.ok(inspectScoreDocument(h.editor.snapshot()).annotations.some(value => value.kind === 'endpoint' && value.id === 'unpaired-start'));
  assert.ok(!inspectScoreDocument(h.editor.snapshot()).annotations.some(value => value.id === 'unpaired-stop'));
});

test('lyric articulation and slur creation use the actual clicked segment of a tied sustain', async t => {
  const h = await harness(t, tiedScore()); await h.view.whenIdle();
  for (const kind of ['lyric', 'articulation', 'slur']) {
    await h.clickNote('end'); h.control('Add annotation…').click(); annotationCategory(h, kind);
    if (kind === 'lyric') change(h, 'annotation-text', '延');
    if (kind === 'articulation') h.view.element.querySelector<HTMLInputElement>('[name=annotation-accent]')!.click();
    if (kind === 'slur') { h.control('Pick end').click(); await h.clickNote('next'); }
    h.control('Apply annotation').click(); await h.view.whenIdle();
  }
  assert.equal((h.calls[0]!.edits[0] as { noteId: string }).noteId, 'end');
  assert.equal((h.calls[1]!.edits[0] as { noteId: string }).noteId, 'end');
  assert.equal((h.calls[2]!.edits[0] as { annotation: { startNoteId: string } }).annotation.startNoteId, 'end');
  const index = inspectScoreDocument(h.editor.snapshot()); assert.ok(!index.notes.find(value => value.id === 'start')!.articulations.includes('accent'));
});

test('adding a lyric chooses a free verse and imported note dynamics and harmony groups stay independently editable', async t => {
  const original = annotatedScore.replace('<articulations>', '<dynamics id="note-dynamic"><p/><other-dynamics font-style="italic">subito</other-dynamics></dynamics><articulations>')
    .replace('<direction placement="above">', '<harmony id="stacked-harmony"><root><root-step>C</root-step></root><kind>major</kind><root><root-step>G</root-step></root><kind text="custom">dominant</kind><degree><degree-value>9</degree-value><degree-alter>1</degree-alter><degree-type>add</degree-type></degree></harmony><direction placement="above">');
  const h = await harness(t, importScoreDocument(original)); await h.view.whenIdle(); await h.clickNote('melody'); h.control('Add annotation…').click(); annotationCategory(h, 'lyric');
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=annotation-verse]')!.value, '2'); change(h, 'annotation-text', '山'); h.control('Apply annotation').click(); await h.view.whenIdle();
  assert.ok(inspectScoreDocument(h.editor.snapshot()).annotations.some(value => value.kind === 'lyric' && value.verse === '1' && value.runs[0]?.text === 'été'));
  await chooseAnnotation(h, 'note-dynamic'); change(h, 'annotation-dynamic-0', 'f'); h.control('Apply annotation').click(); await h.view.whenIdle();
  const dynamic = inspectScoreDocument(h.editor.snapshot()).annotations.find(value => value.id === 'note-dynamic'); assert.ok(dynamic?.kind === 'dynamics' && dynamic.owner.kind === 'note'); assert.deepEqual(dynamic.marks, [{ symbol: 'f' }, { text: 'subito' }]);
  await chooseAnnotation(h, 'stacked-harmony'); const chord = change(h, 'annotation-chord', '1'); chord.dispatchEvent(new h.dom.window.Event('change', { bubbles: true })); change(h, 'annotation-root', 'A'); h.control('Apply annotation').click(); await h.view.whenIdle();
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls.at(-1)!.edits)), [{ type: 'update-annotation', annotationId: 'stacked-harmony', change: { kind: 'harmony', chordIndex: 1, root: { step: 'A', alter: 0 } } }]);
  const harmony = inspectScoreDocument(h.editor.snapshot()).annotations.find(value => value.id === 'stacked-harmony'); assert.ok(harmony?.kind === 'harmony'); assert.equal(harmony.chords[0]!.root!.step, 'C'); assert.equal(harmony.chords[1]!.text, 'custom'); assert.equal(harmony.chords[1]!.degrees[0]!.alter, 1);
});

test('annotation labels translate without resetting fields and an external body update retires a candidate list', async t => {
  const h = await harness(t); await h.view.whenIdle(); const lyric = inspectScoreDocument(h.editor.snapshot()).annotations.find(value => value.kind === 'lyric')!;
  await chooseAnnotation(h, lyric.id); const text = change(h, 'annotation-run-0', '保留'); text.focus(); h.dom.window.document.documentElement.lang = 'zh-CN'; h.view.translate();
  assert.equal(text.value, '保留'); assert.equal(h.dom.window.document.activeElement, text); assert.match(h.view.element.querySelector('.score-annotation-properties output[aria-label]')!.textContent!, /歌词/);
  h.control('Select annotation…').click(); assert.ok(h.view.element.querySelector('[name=annotation-selection]'));
  await h.editor.apply([{ type: 'set-pitch', noteId: 'next', pitch: { step: 'G', octave: 4 } }], 0); h.view.update(h.snapshot()); await h.view.whenIdle();
  assert.equal(h.view.element.querySelector('[name=annotation-selection]'), null);
});

test('lyric Apply and continue skips tied continuation, edits the existing verse and preserves ordinary Tab and Undo', async t => {
  const document = tiedScore(); const editor = await createScoreEditor(document);
  await editor.apply([{ type: 'set-lyric', noteId: 'next', verse: '1', text: '旧词' }], 0);
  const h = await harness(t, editor.snapshot()); await h.view.whenIdle(); await h.clickNote('start'); h.control('Add annotation…').click(); annotationCategory(h, 'lyric');
  const text = change(h, 'annotation-text', '青'); const tab = new h.dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }); text.dispatchEvent(tab);
  assert.equal(tab.defaultPrevented, false); assert.equal(h.calls.length, 0);
  h.control('Apply and continue').click(); await h.view.whenIdle(); assert.equal(h.calls.length, 1);
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=annotation-verse]')!.value, '1');
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=annotation-run-0]')!.value, '旧词');
  assert.equal(h.control('Apply and continue').disabled, true);
  change(h, 'annotation-run-0', '山'); h.control('Apply annotation').click(); await h.view.whenIdle();
  const lyrics = inspectScoreDocument(h.editor.snapshot()).annotations.filter(value => value.kind === 'lyric');
  assert.deepEqual(lyrics.map(value => [value.noteId, value.verse, value.runs[0]?.text]), [['start', '1', '青'], ['next', '1', '山']]);
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=annotation-run-0]')!.value, '山');
  h.control('Undo').click(); await h.view.whenIdle(); assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=annotation-run-0]')!.value, '旧词');
  h.control('Undo').click(); await h.view.whenIdle(); assert.equal(inspectScoreDocument(h.editor.snapshot()).annotations.filter(value => value.kind === 'lyric').length, 1);
});

for (const formal of ['notes', 'annotation'] as const) test(`read-only cancels endpoint decorations and preserves formal ${formal} selection`, async t => {
  const h = await harness(t); await h.view.whenIdle(); await h.clickNote('melody');
  const span = inspectScoreDocument(h.editor.snapshot()).annotations.find(value => value.kind === 'slur')!;
  if (formal === 'notes') { h.control('Add annotation…').click(); annotationCategory(h, 'slur'); }
  else await chooseAnnotation(h, span.id);
  h.control('Pick end').click(); await h.clickNote('next'); assert.ok(h.decoration().endpointNoteIds!.includes('next'));
  const selection = [...h.view.selection()]; h.view.setReadOnly(true); await h.view.whenIdle();
  assert.equal(h.view.element.querySelector('.score-annotation-properties'), null);
  assert.deepEqual(h.decoration().endpointNoteIds ?? [], []);
  assert.deepEqual([...h.view.selection()], selection);
  assert.equal(h.decoration().annotationId, formal === 'annotation' ? span.id : undefined);
});

test('tempo and harmony labels follow locale while canonical values and imported names stay unchanged', async t => {
  const h = await harness(t); await h.view.whenIdle(); h.dom.window.document.documentElement.lang = 'zh-CN'; h.view.translate();
  h.control('Add annotation…').click(); annotationCategory(h, 'tempo');
  assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=annotation-position-part]')!.selectedOptions[0]!.textContent, 'Guitar');
  const beat = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-beat-unit]')!;
  assert.equal(beat.selectedOptions[0]!.textContent, '四分音符'); change(h, 'annotation-beat-unit', 'half');
  h.control('Apply annotation').click(); await h.view.whenIdle();
  const tempo = inspectScoreDocument(h.editor.snapshot()).annotations.find(value => value.kind === 'tempo')!; assert.ok(tempo.kind === 'tempo'); assert.equal(tempo.value!.beat.value, 'half');
  const heading = h.view.element.querySelector<HTMLOutputElement>('.score-annotation-properties output[aria-label]')!;
  assert.equal(heading.textContent, '速度'); assert.match(heading.getAttribute('aria-label')!, /二分音符 = 120.*Guitar/);
  assert.equal(h.control('Apply annotation').textContent, '应用'); assert.equal(h.control('Cancel annotation').textContent, '取消');
  assert.equal(h.control('Apply annotation').disabled, true); change(h, 'annotation-per-minute', '104'); assert.equal(h.control('Apply annotation').disabled, false);
  change(h, 'annotation-per-minute', '120'); assert.equal(h.control('Apply annotation').disabled, true);
  h.dom.window.document.documentElement.lang = 'en'; h.view.translate(); assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=annotation-beat-unit]')!.selectedOptions[0]!.textContent, 'Half'); assert.match(heading.getAttribute('aria-label')!, /Half = 120.*Guitar/);
  h.control('Add annotation…').click(); annotationCategory(h, 'harmony'); h.dom.window.document.documentElement.lang = 'zh-CN'; h.view.translate();
  change(h, 'annotation-kind', 'minor'); assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=annotation-kind]')!.selectedOptions[0]!.textContent, '小三和弦');
  h.control('Apply annotation').click(); await h.view.whenIdle();
  const harmony = inspectScoreDocument(h.editor.snapshot()).annotations.find(value => value.kind === 'harmony')!; assert.ok(harmony.kind === 'harmony'); assert.equal(harmony.chords[0]!.kind, 'minor');
  assert.match(h.view.element.querySelector('.score-annotation-properties output[aria-label]')!.getAttribute('aria-label')!, /小三和弦.*Guitar/);
  h.control('Select annotation…').click(); const picker = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-selection]')!;
  assert.ok([...picker.options].some(option => /小三和弦.*Guitar/.test(option.textContent!)));
});

test('slur endpoint summaries show the indexed instrument and complete written pitch as the picked note changes', async t => {
  const h = await harness(t); await h.view.whenIdle(); await h.clickNote('melody'); h.control('Add annotation…').click(); annotationCategory(h, 'slur');
  const outputs = () => [...h.view.element.querySelectorAll<HTMLOutputElement>('.score-position-fields output')].map(value => value.textContent!);
  assert.ok(outputs().some(value => /Guitar.*E4/.test(value))); h.control('Pick end').click(); await h.clickNote('next');
  assert.ok(outputs().some(value => /Guitar.*F♯4/.test(value)));
  assert.equal(h.calls.length, 0); h.control('Apply annotation').click(); await h.view.whenIdle(); assert.equal(h.calls.length, 1);
  assert.equal(h.control('Apply annotation').disabled, true);
});

test('an untouched marking group keeps automatic placement and enables Apply only for its changed position', async t => {
  const h = await harness(t, importScoreDocument(annotatedScore.replace('<direction placement="above">', '<direction>'))); await h.view.whenIdle();
  const group = inspectScoreDocument(h.editor.snapshot()).directions[0]!; await chooseAnnotation(h, group.id);
  assert.equal(h.control('Apply annotation').disabled, true); change(h, 'annotation-position-beat', '2'); assert.equal(h.control('Apply annotation').disabled, false);
  h.control('Apply annotation').click(); await h.view.whenIdle();
  const edit = h.calls[0]!.edits[0]!; assert.equal(edit.type, 'update-direction'); assert.equal(Object.hasOwn(edit, 'placement'), false);
  assert.equal(inspectScoreDocument(h.editor.snapshot()).directions.find(value => value.id === group.id)!.placement, null);
});

test('lyric extension and syllabic choices retain their musical meanings and canonical values across locale changes', async t => {
  const h = await harness(t); await h.view.whenIdle();
  const lyric = inspectScoreDocument(h.editor.snapshot()).annotations.find(value => value.kind === 'lyric')!;
  await chooseAnnotation(h, lyric.id); h.dom.window.document.documentElement.lang = 'zh-CN'; h.view.translate();
  for (const [value, label] of [['start', '起始'], ['continue', '延续'], ['stop', '终止']] as const) {
    const control = change(h, 'annotation-extend', value) as HTMLSelectElement;
    assert.equal(control.selectedOptions[0]!.textContent, label); h.control('Apply annotation').click(); await h.view.whenIdle();
    const current = inspectScoreDocument(h.editor.snapshot()).annotations.find(value => value.id === lyric.id)!;
    assert.ok(current.kind === 'lyric'); assert.equal(current.extend, value); assert.equal(current.runs[0]!.text, 'été');
  }
  const syllable = change(h, 'annotation-syllable-0', 'end') as HTMLSelectElement; assert.equal(syllable.selectedOptions[0]!.textContent, '末音节');
  h.control('Apply annotation').click(); await h.view.whenIdle();
  const current = inspectScoreDocument(h.editor.snapshot()).annotations.find(value => value.id === lyric.id)!; assert.ok(current.kind === 'lyric'); assert.equal(current.syllabics[0]!.value, 'end');
  h.dom.window.document.documentElement.lang = 'en'; h.view.translate();
  assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=annotation-extend]')!.selectedOptions[0]!.textContent, 'End extension');
  assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=annotation-syllable-0]')!.selectedOptions[0]!.textContent, 'Final syllable');
});

function transformScore() {
  return importScoreDocument('<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes><note id="melody"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note><note id="answer"><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note><note><rest/><duration>2</duration><voice>1</voice><type>half</type></note></measure><measure number="2"><note><rest measure="yes"/><duration>4</duration><voice>1</voice></note></measure></part></score-partwise>');
}

test('transform properties move a multi-selection once, retain the clicked anchor and restore view history', async t => {
  const h = await harness(t, transformScore()); await h.view.whenIdle(); await h.clickNote('melody'); await h.clickNote('answer', { ctrlKey: true });
  const before = h.view.selection();
  h.control('Move…').click();
  const form = h.view.element.querySelector<HTMLElement>('.score-transform-properties')!;
  assert.ok(form); change(h, 'transform-measure', '2'); change(h, 'transform-beat', '3');
  form.querySelector<HTMLButtonElement>('[data-label=Apply]')!.click(); await h.view.whenIdle();
  assert.equal(h.calls.length, 1); assert.equal(h.calls[0]!.edits.length, 1); assert.equal(h.calls[0]!.edits[0]!.type, 'transform-events');
  const command = h.calls[0]!.edits[0] as Extract<ScoreEdit, { type: 'transform-events' }>;
  assert.equal(command.anchorNoteId, 'answer'); assert.deepEqual(JSON.parse(JSON.stringify(command.target)), { partId: 'P1', measureIndex: 1, offset: '2' });
  assert.equal(h.editor.snapshot().revision, 1);
  assert.equal(h.view.element.querySelector('.score-transform-properties'), null);
  const after = h.view.selection(); h.control('Undo').click(); await h.view.whenIdle(); assert.deepEqual(h.view.selection(), before);
  h.control('Redo').click(); await h.view.whenIdle(); assert.deepEqual(h.view.selection(), after);
});

test('copy properties preserve the source and select the new occurrence; an unchanged move writes nothing', async t => {
  const h = await harness(t, transformScore()); await h.view.whenIdle(); await h.clickNote('melody');
  h.control('Move…').click(); h.view.element.querySelector<HTMLButtonElement>('.score-transform-properties [data-label=Apply]')!.click(); await h.view.whenIdle(); assert.equal(h.calls.length, 0);
  h.control('Copy to…').click(); change(h, 'transform-measure', '2'); change(h, 'transform-beat', '3');
  h.view.element.querySelector<HTMLButtonElement>('.score-transform-properties [data-label=Apply]')!.click(); await h.view.whenIdle();
  assert.equal(h.calls.length, 1); assert.equal(h.editor.snapshot().revision, 1);
  assert.ok(inspectScoreDocument(h.editor.snapshot()).notes.some(note => note.id === 'melody'));
  assert.ok(h.view.selection().length); assert.ok(h.view.selection().every(id => id !== 'melody'));
});

test('transform fields survive locale and save broadcasts, fail with a correctable draft and expire on XML replacement', async t => {
  const h = await harness(t, transformScore()); await h.view.whenIdle(); await h.clickNote('melody'); h.control('Copy to…').click();
  change(h, 'transform-beat', '2/3'); h.view.update(h.snapshot()); h.dom.window.document.documentElement.lang = 'zh-CN'; h.view.translate(); await h.view.whenIdle();
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=transform-beat]')!.value, '2/3');
  change(h, 'transform-beat', '1'); h.view.element.querySelector<HTMLButtonElement>('.score-transform-properties [data-label=Apply]')!.click(); await h.view.whenIdle();
  assert.equal(h.editor.snapshot().revision, 0); assert.ok(h.view.element.querySelector('.score-transform-properties'));
  assert.equal(h.view.element.querySelector<HTMLElement>('.score-error')!.hidden, false);
  h.view.update({ ...h.snapshot(), document: { ...h.editor.documentView(), xml: h.editor.snapshot().xml.replace('<step>C</step>', '<step>D</step>') } }); await h.view.whenIdle();
  assert.equal(h.view.element.querySelector('.score-transform-properties'), null);
});

test('exact transform pitch fields consume a sounding interval and preserve the draft while its RPC is pending', async t => {
  const h = await harness(t, transformScore()); await h.view.whenIdle(); await h.clickNote('melody'); h.control('Move…').click();
  const basis = change(h, 'transform-pitch-basis', 'sounding'); basis.dispatchEvent(new h.dom.window.Event('change'));
  change(h, 'transform-chromatic', '2'); change(h, 'transform-diatonic', '1');
  let release!: () => void; h.setGate(new Promise<void>(resolve => { release = resolve; }));
  h.view.element.querySelector<HTMLButtonElement>('.score-transform-properties [data-label=Apply]')!.click();
  assert.equal(h.calls.length, 1); assert.ok(h.view.element.querySelector<HTMLInputElement>('[name=transform-chromatic]')!.disabled);
  release(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.id === 'melody')!.midiPitch, 62);
});

test('multi-lane properties submit exact voice mappings, preserve fractional targets and restore selection on cancel', async t => {
  const initial = importScoreDocument(transformScore().xml.replace('</measure><measure number="2">', '<backup><duration>4</duration></backup><note id="lower"><pitch><step>E</step><octave>3</octave></pitch><duration>1</duration><voice>lower</voice><type>quarter</type></note></measure><measure number="2">'));
  const h = await harness(t, initial); await h.view.whenIdle(); await h.clickNote('melody'); await h.clickNote('lower', { ctrlKey: true });
  const selected = h.view.selection(); h.control('Move…').click(); change(h, 'transform-measure', '2'); change(h, 'transform-beat', '3/2');
  change(h, 'transform-voice-0', 'upper'); change(h, 'transform-voice-1', 'bottom');
  h.view.element.querySelector<HTMLButtonElement>('.score-transform-properties [data-label=Apply]')!.click(); await h.view.whenIdle();
  assert.equal(h.editor.snapshot().revision, 1, h.view.element.querySelector('.score-error')!.textContent!);
  const command = JSON.parse(JSON.stringify(h.calls[0]!.edits[0])) as Extract<ScoreEdit, { type: 'transform-events' }>;
  assert.ok('offset' in command.target); assert.equal(command.target.offset, '1/2'); assert.deepEqual(command.lanes!.map(value => [value.from.voice, value.to.voice]), [['1', 'upper'], ['lower', 'bottom']]);
  h.control('Undo').click(); await h.view.whenIdle(); assert.deepEqual(h.view.selection(), selected);
  h.control('Copy to…').click(); change(h, 'transform-beat', '7/5'); h.view.element.querySelector<HTMLButtonElement>('.score-transform-properties [data-label=Cancel]')!.click(); await h.view.whenIdle();
  assert.deepEqual(h.view.selection(), selected); assert.equal(h.calls.length, 1);
});

test('a destination instrument is chosen by its real ID and duplicate part names remain distinguishable', async t => {
  const xml = transformScore().xml.replace('</part-list>', '<score-part id="P2"><part-name>Piano</part-name><score-instrument id="target-keys"><instrument-name>Keys</instrument-name></score-instrument><score-instrument id="target-winds"><instrument-name>Winds</instrument-name></score-instrument></score-part></part-list>').replace('</score-partwise>', '<part id="P2"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes><note><rest measure="yes"/><duration>4</duration><voice>1</voice></note></measure><measure number="2"><note><rest measure="yes"/><duration>4</duration><voice>1</voice></note></measure></part></score-partwise>');
  const h = await harness(t, importScoreDocument(xml)); await h.view.whenIdle(); await h.clickNote('melody'); h.control('Move…').click();
  const part = change(h, 'transform-part-0', 'P2') as HTMLSelectElement; part.dispatchEvent(new h.dom.window.Event('change'));
  assert.notEqual(part.options[0]!.textContent, part.options[1]!.textContent);
  const instrument = h.view.element.querySelector<HTMLSelectElement>('[name=transform-instrument-0]')!; assert.equal(instrument.closest<HTMLLabelElement>('label')!.hidden, false);
  h.view.element.querySelector<HTMLButtonElement>('.score-transform-properties [data-label=Apply]')!.click(); await h.view.whenIdle(); assert.equal(h.editor.snapshot().revision, 0);
  assert.ok(h.view.element.querySelector('.score-transform-properties')); assert.equal(h.view.element.querySelector<HTMLElement>('.score-error')!.hidden, false);
  instrument.value = 'target-winds'; h.view.element.querySelector<HTMLButtonElement>('.score-transform-properties [data-label=Apply]')!.click(); await h.view.whenIdle();
  assert.equal(h.editor.snapshot().revision, 1); assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.id === 'melody')!.partId, 'P2');
  const doc = new h.dom.window.DOMParser().parseFromString(h.editor.snapshot().xml, 'application/xml');
  assert.equal(doc.querySelector('[id=melody] > instrument')!.getAttribute('id'), 'target-winds');
});

test('transform fields preserve native editing and IME, enter submits once and read-only retires the target', async t => {
  const h = await harness(t, transformScore()); await h.view.whenIdle(); await h.clickNote('melody'); h.control('Move…').click();
  const measure = change(h, 'transform-measure', '2');
  for (const flags of [{ key: 'Enter', isComposing: true }, { key: 'z', ctrlKey: true }, { key: 'a', ctrlKey: true }]) measure.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...flags }));
  assert.equal(h.calls.length, 0);
  measure.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); await h.view.whenIdle(); assert.equal(h.calls.length, 0);
  const beat = h.view.element.querySelector<HTMLInputElement>('[name=transform-beat]')!;
  beat.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); await h.view.whenIdle(); assert.equal(h.calls.length, 1);
  h.control('Copy to…').click(); h.view.setReadOnly(true); await h.view.whenIdle();
  assert.equal(h.view.element.querySelector('.score-transform-properties'), null); assert.equal(h.control('Copy to…').disabled, true); assert.equal(h.calls.length, 1);
});

test('choosing a transform exits note input, and choosing annotation properties retires the transform draft', async t => {
  const h = await harness(t, transformScore()); await h.view.whenIdle(); await h.clickNote('melody'); h.control('Note input').click(); await h.view.whenIdle();
  assert.equal(h.control('Move…').disabled, false); h.control('Move…').click(); assert.equal(h.control('Note input').getAttribute('aria-pressed'), 'false');
  assert.ok(h.view.element.querySelector('.score-transform-properties'));
  h.control('Add annotation…').click(); await h.view.whenIdle(); assert.equal(h.view.element.querySelector('.score-transform-properties'), null); assert.ok(h.view.element.querySelector('.score-annotation-properties'));
  assert.equal(h.calls.length, 0);
});

test('unnamed transform destinations use localized ordinal labels while part and instrument values keep their identities', async t => {
  const xml = transformScore().xml.replace('<part-name>Piano</part-name>', '<part-name/>').replace('</part-list>', '<score-part id="internal-part-two"><part-name/><score-instrument id="internal-keys"><instrument-name/></score-instrument><score-instrument id="internal-winds"><instrument-name/></score-instrument></score-part></part-list>').replace('</measure><measure number="2">', '<backup><duration>4</duration></backup><note id="lower"><pitch><step>E</step><octave>3</octave></pitch><duration>1</duration><voice>lower</voice><type>quarter</type></note></measure><measure number="2">').replace('</score-partwise>', '<part id="internal-part-two"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note><rest measure="yes"/><duration>4</duration></note></measure><measure number="2"><note><rest measure="yes"/><duration>4</duration></note></measure></part></score-partwise>');
  const h = await harness(t, importScoreDocument(xml)); await h.view.whenIdle(); await h.clickNote('melody'); await h.clickNote('lower', { ctrlKey: true }); h.control('Copy to…').click();
  const part = h.view.element.querySelector<HTMLSelectElement>('[name=transform-part-0]')!;
  assert.deepEqual([...part.options].map(option => option.textContent), ['Part 1', 'Part 2']);
  assert.match(h.view.element.querySelector('.score-transform-properties .score-position-fields output')!.textContent!, /^Part 1 · Voice 1/);
  part.value = 'internal-part-two'; part.dispatchEvent(new h.dom.window.Event('change'));
  const instrument = h.view.element.querySelector<HTMLSelectElement>('[name=transform-instrument-0]')!;
  assert.deepEqual([...instrument.options].slice(1).map(option => option.textContent), ['Instrument 1', 'Instrument 2']);
  instrument.value = 'internal-winds'; change(h, 'transform-measure', '2'); change(h, 'transform-voice-0', 'upper');
  h.dom.window.document.documentElement.lang = 'zh-CN'; h.view.translate(); await h.view.whenIdle();
  assert.deepEqual([...part.options].map(option => option.textContent), ['分部 1', '分部 2']); assert.equal(part.value, 'internal-part-two');
  assert.deepEqual([...instrument.options].slice(1).map(option => option.textContent), ['乐器 1', '乐器 2']); assert.equal(instrument.value, 'internal-winds');
  assert.match(h.view.element.querySelector('.score-transform-properties .score-position-fields output')!.textContent!, /^分部 1 · 声部 1/);
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=transform-voice-0]')!.value, 'upper');
  h.view.element.querySelector<HTMLButtonElement>('.score-transform-properties [data-label=Apply]')!.click(); await h.view.whenIdle();
  assert.equal(h.editor.snapshot().revision, 1);
  const edit = h.calls[0]!.edits[0] as Extract<ScoreEdit, { type: 'transform-events' }>;
  assert.equal(edit.lanes![0]!.to.partId, 'internal-part-two'); assert.equal(edit.lanes![0]!.to.instrumentId, 'internal-winds');
});

test('transform properties count logical sustained notes across measure boundaries and retain that count across locale changes', async t => {
  const xml = '<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note><rest/><duration>3</duration></note><note id="start"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><tie type="start"/></note></measure><measure number="2"><note id="end"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><tie type="stop"/></note><note id="next"><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration></note><note><rest/><duration>2</duration></note></measure></part></score-partwise>';
  const h = await harness(t, importScoreDocument(xml)); await h.view.whenIdle(); await h.clickNote('end'); h.control('Move…').click();
  const counter = () => h.view.element.querySelector('.score-transform-properties .score-selection-count')!;
  assert.equal(counter().textContent, '1 selected'); assert.equal(h.view.selection().length, 2);
  h.view.element.querySelector<HTMLButtonElement>('.score-transform-properties [data-label=Cancel]')!.click(); await h.clickNote('next', { ctrlKey: true }); h.control('Copy to…').click();
  assert.equal(counter().textContent, '2 selected'); assert.equal(h.view.selection().length, 3);
  h.dom.window.document.documentElement.lang = 'zh-CN'; h.view.translate(); assert.equal(counter().textContent, '已选 2 项');
  assert.equal(h.calls.length, 0);
});

test('final destination labels disambiguate authored names and localized fallbacks as a complete set', async t => {
  const instruments = ['Instrument 2', '', '乐器 2', '1 · Instrument 2'];
  const targets = ['internal-part-two', 'internal-part-three', 'internal-part-four'];
  const names = ['', '分部 2', '1 · Part 2'];
  const declarations = targets.map((id, i) => `<score-part id="${id}"><part-name>${names[i]}</part-name>${i === 0 ? instruments.map((name, n) => `<score-instrument id="internal-instrument-${n + 1}"><instrument-name>${name}</instrument-name></score-instrument>`).join('') : ''}</score-part>`).join('');
  const parts = targets.map(id => `<part id="${id}"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note><rest measure="yes"/><duration>4</duration></note></measure><measure number="2"><note><rest measure="yes"/><duration>4</duration></note></measure></part>`).join('');
  const xml = transformScore().xml.replace('<part-name>Piano</part-name>', '<part-name>Part 2</part-name>').replace('</part-list>', declarations + '</part-list>').replace('</score-partwise>', parts + '</score-partwise>');
  const h = await harness(t, importScoreDocument(xml)); await h.view.whenIdle(); await h.clickNote('melody'); h.control('Copy to…').click();
  const part = h.view.element.querySelector<HTMLSelectElement>('[name=transform-part-0]')!;
  const labels = (select: HTMLSelectElement) => [...select.options].map(option => option.textContent);
  assert.deepEqual(labels(part), ['1 · Part 2', '2 · Part 2', '3 · 分部 2', '4 · 1 · Part 2']);
  part.value = [...part.options].find(option => option.textContent === '2 · Part 2')!.value; part.dispatchEvent(new h.dom.window.Event('change'));
  const instrument = h.view.element.querySelector<HTMLSelectElement>('[name=transform-instrument-0]')!;
  assert.deepEqual(labels(instrument).slice(1), ['2 · Instrument 2', '3 · Instrument 2', '4 · 乐器 2', '5 · 1 · Instrument 2']);
  instrument.value = [...instrument.options].find(option => option.textContent === '3 · Instrument 2')!.value;
  change(h, 'transform-measure', '2'); change(h, 'transform-voice-0', 'upper');
  h.dom.window.document.documentElement.lang = 'zh-CN'; h.view.translate(); await h.view.whenIdle();
  assert.deepEqual(labels(part), ['1 · Part 2', '2 · 分部 2', '3 · 分部 2', '4 · 1 · Part 2']);
  assert.deepEqual(labels(instrument).slice(1), ['2 · Instrument 2', '3 · 乐器 2', '4 · 乐器 2', '5 · 1 · Instrument 2']);
  assert.equal(part.selectedOptions[0]!.textContent, '2 · 分部 2'); assert.equal(part.value, 'internal-part-two');
  assert.equal(instrument.selectedOptions[0]!.textContent, '3 · 乐器 2'); assert.equal(instrument.value, 'internal-instrument-2');
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=transform-measure]')!.value, '2'); assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=transform-voice-0]')!.value, 'upper');
  h.view.element.querySelector<HTMLButtonElement>('.score-transform-properties [data-label=Apply]')!.click(); await h.view.whenIdle();
  assert.equal(h.editor.snapshot().revision, 1);
  const command = h.calls[0]!.edits[0] as Extract<ScoreEdit, { type: 'transform-events' }>;
  assert.equal(command.target.partId, 'internal-part-two'); assert.equal(command.lanes![0]!.to.instrumentId, 'internal-instrument-2');
  const result = inspectScoreDocument(h.editor.snapshot()); assert.deepEqual(result.parts.map(value => value.name), ['Part 2', ...names]);
  assert.equal(result.notes.find(note => note.id === h.view.selection()[0])!.partId, 'internal-part-two');
});

for (const locale of ['en', 'zh-CN'] as const) test(`the complete Instrument choices distinguish retained references from identically named instruments in ${locale}`, async t => {
  const declared = '<score-instrument id="original-instrument"><instrument-name>Original</instrument-name></score-instrument><score-instrument id="english-instrument"><instrument-name>Keep instrument references</instrument-name></score-instrument><score-instrument id="chinese-instrument"><instrument-name>保留乐器归属</instrument-name></score-instrument>';
  const initial = importScoreDocument(transformScore().xml.replace('<part-name>Piano</part-name>', '<part-name>Piano</part-name>' + declared).replace('</note>', '<instrument id="original-instrument"/></note>'));
  for (const choice of ['retain', 'declared'] as const) {
    const h = await harness(t, initial); await h.view.whenIdle(); h.dom.window.document.documentElement.lang = locale; h.view.translate(); await h.clickNote('melody'); h.control('Copy to…').click();
    const instrument = h.view.element.querySelector<HTMLSelectElement>('[name=transform-instrument-0]')!;
    const expected = locale === 'en' ? ['1 · Keep instrument references', '2 · Original', '3 · Keep instrument references', '4 · 保留乐器归属'] : ['1 · 保留乐器归属', '2 · Original', '3 · Keep instrument references', '4 · 保留乐器归属'];
    assert.deepEqual([...instrument.options].map(option => option.textContent), expected);
    const selectedLabel = expected[choice === 'retain' ? 0 : locale === 'en' ? 2 : 3]!;
    instrument.value = [...instrument.options].find(option => option.textContent === selectedLabel)!.value;
    const selectedValue = choice === 'retain' ? '' : locale === 'en' ? 'english-instrument' : 'chinese-instrument'; assert.equal(instrument.value, selectedValue);
    change(h, 'transform-measure', '2');
    h.dom.window.document.documentElement.lang = locale === 'en' ? 'zh-CN' : 'en'; h.view.translate(); assert.equal(instrument.value, selectedValue);
    h.dom.window.document.documentElement.lang = locale; h.view.translate(); assert.equal(instrument.selectedOptions[0]!.textContent, selectedLabel);
    h.view.element.querySelector<HTMLButtonElement>('.score-transform-properties [data-label=Apply]')!.click(); await h.view.whenIdle(); assert.equal(h.editor.snapshot().revision, 1);
    const command = h.calls[0]!.edits[0] as Extract<ScoreEdit, { type: 'transform-events' }>;
    assert.equal(command.lanes?.[0]?.to.instrumentId, choice === 'retain' ? undefined : selectedValue);
    const document = new h.dom.window.DOMParser().parseFromString(h.editor.snapshot().xml, 'application/xml'), copied = h.view.selection()[0]!;
    assert.equal(document.getElementById(copied)!.querySelector('instrument')!.getAttribute('id'), choice === 'retain' ? 'original-instrument' : selectedValue);
    assert.equal(document.getElementById('melody')!.querySelector('instrument')!.getAttribute('id'), 'original-instrument');
    assert.deepEqual([...document.querySelectorAll('score-instrument > instrument-name')].map(node => node.textContent), ['Original', 'Keep instrument references', '保留乐器归属']);
  }
});

test('part properties retain a multi-part draft and apply it as one undoable batch', async t => {
  const document = createScoreDocument({ title: 'Parts', parts: [{ id: 'P1', name: 'Same', presetId: 'treble-staff' }, { id: 'P2', name: 'Same', presetId: 'treble-staff' }, { id: 'P3', name: '', presetId: 'treble-staff' }], measures: 1, meter: { beats: 4, beatType: 4 } });
  document.xml = document.xml.replace('<score-part id="P1">', '<part-group type="start" number="1"/><score-part id="P1">').replace('<score-part id="P2">', '<part-group type="start" number="2"/><score-part id="P2">').replace('<score-part id="P3">', '<part-group type="stop" number="1"/><score-part id="P3">').replace('</part-list>', '<part-group type="stop" number="2"/></part-list>');
  const h = await harness(t, document); await h.view.whenIdle(); h.control('Parts…').click();
  const part = h.view.element.querySelector<HTMLSelectElement>('[name=part-properties-part]')!;
  assert.equal(part.value, ''); assert.equal(new Set([...part.options].map(option => option.textContent)).size, 4);
  const choose = (id: string) => { part.value = id; part.dispatchEvent(new h.dom.window.Event('change', { bubbles: true })); };
  const move = (value: string) => { const position = h.view.element.querySelector<HTMLSelectElement>('[name=part-properties-position]')!; position.value = value; position.dispatchEvent(new h.dom.window.Event('change', { bubbles: true })); };
  choose('P3'); change(h, 'part-properties-name', 'Third'); move('0'); choose('P2'); change(h, 'part-properties-abbreviation', 'Two'); move('1');
  choose('P3'); assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=part-properties-name]')!.value, 'Third');
  h.view.element.querySelector<HTMLButtonElement>('[data-score-action=apply-parts]')!.click(); await h.view.whenIdle();
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls[0]!.edits)), [{ type: 'set-part-abbreviation', partId: 'P2', abbreviation: 'Two' }, { type: 'set-part-name', partId: 'P3', name: 'Third' }, { type: 'reorder-parts', partIds: ['P3', 'P2', 'P1'] }]);
  assert.equal(h.view.element.querySelector('[name=part-properties-part]'), null);
  h.control('Undo').click(); await h.view.whenIdle(); assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).parts.map(part => part.id), ['P1', 'P2', 'P3']);
});

test('part properties preserve drafts across translation, invalidate on external revisions, and cancel with Escape', async t => {
  const h = await harness(t, blankScore()); await h.view.whenIdle(); h.control('Parts…').click();
  change(h, 'part-properties-name', 'Draft'); h.dom.window.document.documentElement.lang = 'zh-CN'; h.view.translate();
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=part-properties-name]')!.value, 'Draft');
  await h.editor.apply([{ type: 'set-part-name', partId: 'P1', name: 'External' }], 0); h.view.update(h.snapshot());
  assert.equal(h.view.element.querySelector<HTMLButtonElement>('[data-score-action=apply-parts]')!.disabled, true);
  h.view.element.querySelector<HTMLButtonElement>('[data-label="Reload part fields"]')!.click();
  const input = h.view.element.querySelector<HTMLInputElement>('[name=part-properties-name]')!; assert.equal(input.value, 'External');
  input.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(h.view.element.querySelector('[name=part-properties-part]'), null); assert.equal(h.calls.length, 0);
});

test('part display resets preserve nullable abbreviation and cancellation prevents a late reply reopening fields', async t => {
  const initial = importScoreDocument(blankScore().xml
    .replace(/<part-abbreviation>[^<]*<\/part-abbreviation>/gu, '')
    .replace('</part-name>', '</part-name><part-name-display><display-text>Fancy</display-text></part-name-display><part-abbreviation-display><display-text>Short</display-text></part-abbreviation-display>'));
  const h = await harness(t, initial); await h.view.whenIdle(); h.control('Parts…').click();
  const name = h.view.element.querySelector<HTMLInputElement>('[name=part-properties-name]')!, reset = h.view.element.querySelector<HTMLInputElement>('[name=part-properties-reset-abbreviation]')!;
  assert.equal(name.readOnly, true); assert.equal(h.view.element.querySelector<HTMLButtonElement>('[data-score-action=apply-parts]')!.disabled, true);
  reset.checked = true; reset.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  let release!: () => void; h.setGate(new Promise<void>(resolve => { release = resolve; }));
  h.view.element.querySelector<HTMLButtonElement>('[data-score-action=apply-parts]')!.click();
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls[0]!.edits)), [{ type: 'set-part-abbreviation', partId: 'P1', abbreviation: null, resetDisplay: true }]);
  h.view.cancelDraft(); release(); await h.view.whenIdle();
  assert.equal(h.view.element.querySelector('[name=part-properties-part]'), null);
  const result = inspectScoreDocument(h.editor.snapshot()).parts[0]!; assert.equal(result.abbreviation, null); assert.equal(result.nameDisplay, true); assert.equal(result.abbreviationDisplay, false);
});

test('invalid part order keeps the draft and can be corrected before a single accepted edit', async t => {
  const initial = createScoreDocument({ title: 'Groups', parts: [{ id: 'P1', name: 'One', presetId: 'treble-staff' }, { id: 'P2', name: 'Two', presetId: 'treble-staff' }, { id: 'P3', name: 'Three', presetId: 'treble-staff' }], measures: 1, meter: { beats: 4, beatType: 4 } });
  initial.xml = initial.xml.replace('<score-part id="P1">', '<part-group type="start" number="1"/><score-part id="P1">').replace('<score-part id="P3">', '<part-group type="stop" number="1"/><score-part id="P3">');
  const h = await harness(t, initial); await h.view.whenIdle(); h.control('Parts…').click();
  const part = h.view.element.querySelector<HTMLSelectElement>('[name=part-properties-part]')!, position = h.view.element.querySelector<HTMLSelectElement>('[name=part-properties-position]')!;
  part.value = 'P2'; part.dispatchEvent(new h.dom.window.Event('change', { bubbles: true })); position.value = '2'; position.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  const apply = h.view.element.querySelector<HTMLButtonElement>('[data-score-action=apply-parts]')!; apply.click(); await h.view.whenIdle();
  assert.equal(h.editor.snapshot().revision, 0); assert.equal(h.view.element.querySelector<HTMLElement>('[role=alert]')!.hidden, false); assert.equal(position.value, '2');
  position.value = '1'; position.dispatchEvent(new h.dom.window.Event('change', { bubbles: true })); assert.equal(apply.disabled, true);
  assert.equal(h.calls.length, 1);
});

for (const cancelled of [false, true]) test(`part submission ${cancelled ? 'after cancellation leaves focus alone' : 'restores canvas focus on success'}`, async t => {
  const h = await harness(t, blankScore()); await h.view.whenIdle(); h.control('Parts…').click();
  const name = change(h, 'part-properties-name', 'Changed'); name.focus();
  let release!: () => void; h.setGate(new Promise<void>(resolve => { release = resolve; }));
  h.view.element.querySelector<HTMLButtonElement>('[data-score-action=apply-parts]')!.click();
  if (cancelled) h.view.cancelDraft();
  release(); await h.view.whenIdle();
  assert.equal(h.editor.snapshot().revision, 1);
  assert.equal(h.view.element.querySelector('[name=part-properties-name]'), null);
  assert.equal(h.dom.window.document.activeElement, cancelled ? h.dom.window.document.body : h.view.element.querySelector('[data-canvas]'));
});

test('add part selects default names and staves and places the input cursor with undo and redo', async t => {
  for (const [preset, name] of [['bass-staff', 'Bass staff'], ['guitar-tab', 'Guitar tablature'], ['piano', 'Piano'], ['horn-f', 'Horn in F']] as const) {
    const h = await harness(t, blankScore()); await h.view.whenIdle(); h.control('Add part…').click();
    const reference = h.view.element.querySelector<HTMLSelectElement>('[name=add-part-reference]')!;
    assert.equal(reference.selectedOptions[0]!.textContent, 'Part');
    const selector = h.view.element.querySelector<HTMLSelectElement>('[name=add-part-instrument]')!;
    selector.value = preset; selector.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
    h.control('Create').click(); await h.view.whenIdle();
    const command = h.calls[0]!.edits[0]!;
    assert.ok(command.type === 'add-part' && 'presetId' in command);
    assert.deepEqual([command.name, command.presetId, command.referencePartId, command.referenceStaff], [name, preset, 'P1', 1]);
    assert.equal(h.calls.length, 1); assert.equal(inspectScoreDocument(h.editor.snapshot()).parts[1]?.name, name);
    assert.equal(h.reveals.at(-1)?.partId, command.partId);
    h.control('Note input').click(); assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=cursor-part]')!.value, command.partId);
    h.control('Undo').click(); await h.view.whenIdle(); assert.equal(inspectScoreDocument(h.editor.snapshot()).parts.length, 1);
    h.control('Redo').click(); await h.view.whenIdle(); assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=cursor-part]')!.value, command.partId);
  }
});

test('add part reload resolves a committed edit whose reply was lost without another mutation', async t => {
  const h = await harness(t, blankScore()); await h.view.whenIdle(); h.failAfterCommit(); h.control('Add part…').click();
  change(h, 'add-part-name', 'Viola'); h.control('Create').click(); await h.view.whenIdle();
  assert.equal(h.calls.length, 1); const edit = h.calls[0]!.edits[0]!; assert.equal(edit.type, 'add-part'); if (edit.type !== 'add-part') throw new Error('expected add-part');
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=add-part-name]')!.value, 'Viola');
  h.control('Reload part fields').click(); await h.view.whenIdle(); assert.equal(h.calls.length, 1); assert.equal(h.view.element.querySelector('[name=add-part-name]'), null);
  h.control('Note input').click(); assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=cursor-part]')!.value, edit.partId);
});

test('add part preserves its draft on rejection and creates a new identity after cancellation', async t => {
  const h = await harness(t, blankScore()); await h.view.whenIdle(); h.reject(); h.control('Add part…').click(); change(h, 'add-part-name', 'Same');
  h.control('Create').click(); await h.view.whenIdle(); h.control('Create').click(); await h.view.whenIdle();
  assert.deepEqual(h.calls[0]!.edits, h.calls[1]!.edits);
  h.view.cancelDraft(); h.control('Add part…').click(); h.control('Create').click(); await h.view.whenIdle();
  const ids = h.calls.map(call => (call.edits[0] as Extract<ScoreEdit, {type: 'add-part'}>).partId); assert.notEqual(ids[1], ids[2]);
});

test('add part requires an explicit reference for cross-part selection and preserves fields through reload and translation', async t => {
  const initial = createScoreDocument({ title: 'Parts', parts: [{ id: 'P1', name: 'Same', presetId: 'treble-staff' }, { id: 'P2', name: 'Same', presetId: 'treble-staff' }], measures: 1, meter: { beats: 4, beatType: 4 } });
  const h = await harness(t, initial); await h.view.whenIdle(); const notes = inspectScoreDocument(initial).notes;
  await h.clickNote(notes[0]!.id); await h.clickNote(notes[1]!.id, { ctrlKey: true }); h.control('Add part…').click();
  const ref = h.view.element.querySelector<HTMLSelectElement>('[name=add-part-reference]')!; assert.equal(ref.value, ''); assert.equal(h.control('Create').disabled, true);
  ref.value = JSON.stringify(['P2', 1]); ref.dispatchEvent(new h.dom.window.Event('change', { bubbles: true })); change(h, 'add-part-name', '  Same  ');
  h.dom.window.document.documentElement.lang = 'zh-CN'; h.view.translate(); assert.equal(ref.value, JSON.stringify(['P2', 1]));
  await h.editor.apply([{ type: 'set-part-name', partId: 'P1', name: 'New' }], 0); h.view.update(h.snapshot()); assert.equal(h.control('Create').disabled, true);
  h.control('Reload part fields').click(); assert.equal(ref.value, JSON.stringify(['P2', 1])); assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=add-part-name]')!.value, '  Same  ');
  h.control('Create').click(); await h.view.whenIdle(); const edit = h.calls[0]!.edits[0]!; assert.equal(edit.type, 'add-part'); if (edit.type === 'add-part') { assert.equal(edit.name, '  Same  '); assert.equal(edit.referencePartId, 'P2'); }
});

test('the reference staff follows selected notes and staff-specific symbols; mixed staves need an explicit choice', async t => {
  const initial = createScoreDocument({title:'Staves',parts:[{id:'P1',name:'Piano',presetId: 'piano'}],measures:2,meter:{beats:4,beatType:4}});
  initial.xml = initial.xml.replace(/<key\b[^>]*>.*?<\/key>/, '<key number="1"><fifths>-1</fifths></key><key number="2"><fifths>3</fifths></key>')
    .replace('</attributes>', '</attributes><direction><direction-type><words id="lower-symbol">Lower</words></direction-type><staff>2</staff></direction>');
  const h = await harness(t, initial); await h.view.whenIdle();
  const score = inspectScoreDocument(initial);
  const field = (name: string) => h.view.element.querySelector<HTMLSelectElement>(`[name="${name}"]`)!;
  const open = () => { h.control('Add part…').click(); return field('add-part-reference'); };
  assert.equal(open().value, ''); h.view.cancelDraft();
  const upper = score.notes.find(note => note.staff === 1)!, lower = score.notes.filter(note => note.staff === 2);
  await h.clickNote(lower[0]!.id); await h.clickNote(lower[1]!.id, {ctrlKey:true}); assert.equal(open().value, JSON.stringify(['P1',2])); h.view.cancelDraft();
  await h.clickNote(upper.id); await h.clickNote(lower[0]!.id, {ctrlKey:true}); assert.equal(open().value, ''); assert.equal(h.control('Create').disabled, true); h.view.cancelDraft();
  await chooseAnnotation(h, score.annotations.find(symbol => symbol.kind === 'words')!.id);
  const reference = open(); assert.equal(reference.value, JSON.stringify(['P1',2]));
  reference.value = JSON.stringify(['P1',1]); reference.dispatchEvent(new h.dom.window.Event('change'));
  const instrument = field('add-part-instrument'); instrument.value = 'clarinet-bb'; instrument.dispatchEvent(new h.dom.window.Event('change'));
  h.control('Create').click(); await h.view.whenIdle();
  const edit = h.calls[0]!.edits[0]!; assert.ok(edit.type === 'add-part' && edit.referenceStaff === 1);
  const parts = childElements(parseMusicXml(h.editor.snapshot().xml).documentElement!, 'part');
  assert.equal(child(child(child(child(parts[1]!, 'measure')!, 'attributes')!, 'key')!, 'fifths')!.textContent, '1');
});

test('a staff introduced after the first measure cannot supply the initial reference', async t => {
  const initial = createScoreDocument({title:'Later staff',parts:[{id:'P1',name:'Piano',presetId: 'treble-staff'}],measures:2,meter:{beats:4,beatType:4}});
  const second = initial.xml.indexOf('<measure number="2">');
  initial.xml = initial.xml.slice(0, second) + initial.xml.slice(second)
    .replace('<measure number="2">', '<measure number="2"><attributes><staves>2</staves></attributes>')
    .replace('</note>', '<staff>2</staff></note>');
  const h = await harness(t, initial); await h.view.whenIdle();
  await h.clickNote(inspectScoreDocument(initial).notes.find(note => note.staff === 2)!.id);
  h.control('Add part…').click();
  const reference = h.view.element.querySelector<HTMLSelectElement>('[name=add-part-reference]')!;
  assert.equal(reference.value, ''); assert.equal(reference.options.length, 2); assert.equal(h.control('Create').disabled, true);
});

test('editing a default part name or clearing it retains ownership across language changes, preset switches and stale references', async t => {
  const initial = createScoreDocument({title:'Names',parts:[{id:'P1',name:'Keep',presetId: 'treble-staff'},{id:'P2',name:'Delete',presetId: 'bass-staff'}],measures:1,meter:{beats:4,beatType:4}});
  const h = await harness(t, initial); await h.view.whenIdle();
  await h.clickNote(inspectScoreDocument(initial).notes.find(note => note.partId === 'P2')!.id);
  h.control('Add part…').click();
  const picker = h.view.element.querySelector<HTMLSelectElement>('[name=add-part-instrument]')!, name = h.view.element.querySelector<HTMLInputElement>('[name=add-part-name]')!;
  const reference = h.view.element.querySelector<HTMLSelectElement>('[name=add-part-reference]')!;
  const preset = (value: string) => { picker.value = value; picker.dispatchEvent(new h.dom.window.Event('change')); };
  const locale = (value: string) => { h.dom.window.document.documentElement.lang = value; h.view.translate(); };
  preset('horn-f'); assert.equal(name.value, 'Horn in F'); locale('zh-CN'); assert.equal(name.value, 'F 调圆号');
  change(h, 'add-part-name', 'Solo'); preset('clarinet-bb'); locale('en'); assert.equal(name.value, 'Solo');
  await h.editor.apply([{type:'delete-part',partId:'P2'}],0); h.view.update(h.snapshot());
  h.control('Reload part fields').click(); assert.equal(picker.value,'clarinet-bb'); assert.equal(name.value,'Solo');
  assert.equal(reference.value, ''); assert.equal(h.control('Create').disabled,true);
  change(h,'add-part-name',''); preset('viola'); locale('zh-CN'); assert.equal(name.value,'');
  reference.selectedIndex = 1; reference.dispatchEvent(new h.dom.window.Event('change')); h.control('Create').click(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).parts[1]!.name, '');
});

for (const outcome of ['reply', 'broadcast first', 'lost reply', 'focus moved'] as const) {
  test(`adding from a filtered part layout reveals the added part and preserves cursor history after ${outcome}`, async t => {
    const editor = await createScoreEditor(transformScore());
    await editor.apply([{type:'set-layout',layout:{id:'solo',name:'Solo',partIds:['P1']}}],0);
    const h = await harness(t,editor.snapshot(),editor); await h.view.whenIdle();
    const layout = (id: string) => h.view.element.querySelector<HTMLButtonElement>(`[data-layout-id="${id}"]`)!;
    layout('solo').click(); await h.view.whenIdle(); await h.clickNote('answer');
    const gate = Promise.withResolvers<void>();
    if (outcome === 'broadcast first' || outcome === 'focus moved') { h.pushBeforeReply(); h.setReplyGate(gate.promise); }
    if (outcome === 'lost reply') h.failAfterCommit();
    h.control('Add part…').click(); h.control('Create').click();
    const other = h.dom.window.document.createElement('button'); h.dom.window.document.body.append(other);
    if (outcome === 'broadcast first' || outcome === 'focus moved') {
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(editor.snapshot().revision,2); assert.equal(layout('solo').getAttribute('aria-pressed'),'true');
      assert.equal(h.control('Reload part fields').hidden,false);
      if (outcome === 'focus moved') other.focus();
      gate.resolve();
    }
    await h.view.whenIdle();
    if (outcome === 'lost reply') { h.control('Reload part fields').click(); await h.view.whenIdle(); }
    const parts = inspectScoreDocument(editor.snapshot()).parts; assert.equal(parts.length,2);
    const added = parts[1]!.id;
    assert.equal(h.view.layoutId,'full-score'); assert.equal(layout('full-score').getAttribute('aria-pressed'),'true');
    assert.equal(h.view.visibleParts().at(-1)!.id,added); assert.deepEqual(editor.snapshot().layouts![0]!.partIds,['P1']);
    assert.equal(h.calls.length,1); assert.equal(h.view.element.querySelector('[name=add-part-name]'),null);
    assert.equal(h.dom.window.document.activeElement, outcome === 'focus moved' ? other : h.view.element.querySelector('[data-canvas]'));
    const cursor = () => h.view.element.querySelector<HTMLSelectElement>('[name=cursor-part]')!.value;
    h.control('Note input').click(); assert.equal(cursor(),added);
    h.control('Undo').click(); await h.view.whenIdle(); assert.equal(cursor(),'P1'); assert.deepEqual([...h.view.selection()],['answer']);
    h.control('Redo').click(); await h.view.whenIdle(); assert.equal(cursor(),added); assert.equal(h.view.visibleParts().at(-1)!.id,added);
  });
}

test('an in-flight edit cannot replace a same-revision owner supplied to the workspace', async t => {
  const h = await harness(t, blankScore()), other = await createScoreEditor(h.editor.snapshot());
  const hold = Promise.withResolvers<void>(); h.setReplyGate(hold.promise); h.pushBeforeReply();
  h.control('Add part…').click(); h.control('Create').click();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(h.view.visibleParts().length, 2);
  await other.apply([{type:'set-part-name',partId:'P1',name:'Replacement'}], 0);
  await h.view.update(scoreWorkspaceState(other));
  hold.resolve(); await h.view.whenIdle();
  assert.deepEqual(Array.from(h.view.visibleParts(), part => part.name), ['Replacement']);
  h.control('Reload part fields').click(); await h.view.whenIdle();
  assert.ok(h.view.element.querySelector('[name=add-part-name]')); assert.equal(h.calls.length, 1);
});

test('adding the eleventh part reveals its first measure while another input holds keyboard focus', async t => {
  const leaf = createScoreDocument({title:'Ensemble', parts:Array.from({length:10}, (_, i) => ({id:'P'+i,name:'Part '+i,presetId:'treble-staff' as const})), measures:2, meter:{beats:4,beatType:4}});
  const h = await harness(t, leaf), hold = Promise.withResolvers<void>(); await h.view.whenIdle(); h.setGate(hold.promise);
  await h.clickNote(inspectScoreDocument(leaf).notes[0]!.id); h.control('Add part…').click(); h.control('Create').click();
  const outside = h.dom.window.document.createElement('input'); h.dom.window.document.body.append(outside); outside.focus();
  hold.resolve(); await h.view.whenIdle();
  assert.equal(h.view.visibleParts().length, 11);
  assert.deepEqual(h.reveals, [{partId:h.view.visibleParts().at(-1)!.id,measureIndex:0,staff:1,voice:'1',offset:'0'}]);
  assert.equal(h.dom.window.document.activeElement, outside);
});

for (const lost of [false,true]) test(`adding inside a score source preserves source ownership on ${lost ? 'a lost reply and a newer project broadcast' : 'the source receipt'}`,async t => {
  const leaf = blankScore(), project = appendScoreSource(leaf,leaf), owner = await createScoreOwnerEditor(project);
  const source = project.sources[1]!.id, reads: {id:string|undefined; revision:number}[] = [];
  let writes = 0;
  const h = await harness(t,leaf,undefined,{workspace:scoreWorkspaceState(owner),actions:{
    async sourceView(id,revision,pitch,layout) { reads.push({id,revision}); return scoreWorkspaceState(owner,id,pitch,layout); },
    async edit(commands,revision) {
      writes++; const result = await owner.apply(JSON.parse(JSON.stringify(commands)),revision,{sourceId:source});
      h.view.update(scoreWorkspaceState(owner));
      if (lost) throw new Error('Reply lost');
      return {...scoreWorkspaceState(owner,source),edit:{selection:result.selection ?? [],...(result.cursor ? {cursor:result.cursor} : {})}};
    },
    async history(direction,revision) { await owner[direction](revision); return scoreWorkspaceState(owner,source); },
  }});
  await h.view.whenIdle(); const chooser = h.view.element.querySelector<HTMLSelectElement>('[name=score-source]')!;
  chooser.value = source; chooser.dispatchEvent(new h.dom.window.Event('change')); await h.view.whenIdle();
  h.view.update(scoreWorkspaceState(owner,source)); await h.view.whenIdle();
  h.control('Add part…').click(); change(h,'add-part-name','New viola'); h.control('Create').click(); await h.view.whenIdle();
  if (lost) { const before=reads.length; h.control('Reload part fields').click(); await h.view.whenIdle(); assert.deepEqual(reads.slice(before),[{id:source,revision:1}]); }
  assert.equal(writes,1); assert.equal(h.view.sourceId,source); assert.equal(chooser.value,source);
  assert.equal(inspectScoreDocument(owner.documentView(project.sources[0]!.id)).parts.length,1);
  const added = inspectScoreDocument(owner.documentView(source)).parts[1]!;
  assert.equal(added.name,'New viola'); assert.equal(h.view.visibleParts().at(-1)!.id,added.id);
  h.control('Note input').click(); assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=cursor-part]')!.value,added.id);
});

test('add part IME keys retain the form and cancellation rejects a late reply', async t => {
  const h = await harness(t, blankScore()); await h.view.whenIdle(); h.control('Add part…').click(); const input = h.view.element.querySelector<HTMLInputElement>('[name=add-part-name]')!;
  input.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
  input.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true })); assert.equal(h.calls.length, 0); assert.ok(input.isConnected);
  let release!: () => void; h.setGate(new Promise<void>(resolve => { release = resolve; })); h.failAfterCommit(); h.control('Create').click(); h.view.cancelDraft(); release(); await h.view.whenIdle();
  assert.equal(h.calls.length, 1); assert.equal(h.view.element.querySelector('[name=add-part-name]'), null); assert.equal(h.view.element.querySelector('[data-label="Reload part fields"]'), null);
});


for (const end of ['cancel', 'readonly', 'dispose'] as const) test(`late annotation receipt after ${end} keeps canonical write without restoring its form or focus`, async t => {
  const h = await harness(t); await h.view.whenIdle(); const note = inspectScoreDocument(h.editor.snapshot()).notes[0]!; await h.clickNote(note.id);
  h.control('Add annotation…').click(); const field = change(h, 'annotation-text', 'Delayed'); field.focus();
  let release!: () => void; h.setGate(new Promise<void>(resolve => { release = resolve; })); h.control('Apply annotation').click();
  if (end === 'cancel') h.view.cancelDraft(); else if (end === 'readonly') h.view.setReadOnly(true); else h.view.dispose();
  const outside = h.dom.window.document.createElement('input'); h.dom.window.document.body.append(outside); outside.focus(); release(); await h.view.whenIdle();
  assert.equal(h.editor.snapshot().revision, 1); assert.ok(inspectScoreDocument(h.editor.snapshot()).annotations.some(value => value.kind === 'words' && value.text === 'Delayed'));
  assert.equal(h.view.element.querySelector('[name=annotation-text]'), null); assert.equal(h.dom.window.document.activeElement, outside);
  if (end !== 'dispose') { assert.deepEqual([...h.view.selection()], [note.id]); h.view.setReadOnly(false); h.control('Undo').click(); await h.view.whenIdle(); assert.equal(inspectScoreDocument(h.editor.snapshot()).annotations.some(value => value.kind === 'words' && value.text === 'Delayed'), false); }
});

for (const end of ['cancel', 'readonly', 'dispose'] as const) test(`late transform receipt after ${end} preserves selection and external focus`, async t => {
  const h = await harness(t, transformScore()); await h.view.whenIdle(); await h.clickNote('melody'); const before = [...h.view.selection()];
  h.control('Copy to…').click(); change(h, 'transform-measure', '2'); change(h, 'transform-beat', '3');
  let release!: () => void; h.setGate(new Promise<void>(resolve => { release = resolve; })); h.view.element.querySelector<HTMLButtonElement>('.score-transform-properties [data-label=Apply]')!.click();
  if (end === 'cancel') h.view.cancelDraft(); else if (end === 'readonly') h.view.setReadOnly(true); else h.view.dispose();
  const outside = h.dom.window.document.createElement('input'); h.dom.window.document.body.append(outside); outside.focus(); release(); await h.view.whenIdle();
  assert.equal(h.editor.snapshot().revision, 1); assert.equal(h.view.element.querySelector('.score-transform-properties'), null); assert.equal(h.dom.window.document.activeElement, outside);
  if (end !== 'dispose') { assert.deepEqual([...h.view.selection()], before); h.view.setReadOnly(false); h.control('Undo').click(); await h.view.whenIdle(); assert.equal(h.editor.snapshot().revision, 2); }
});

test('late lyric continuation respects cancel while an accepted normal transform retains focus', async t => {
  const h = await harness(t, tiedScore()); await h.view.whenIdle(); await h.clickNote('start'); const before = [...h.view.selection()]; h.control('Add annotation…').click(); annotationCategory(h, 'lyric'); change(h, 'annotation-text', '青');
  let release!: () => void; h.setGate(new Promise<void>(resolve => { release = resolve; })); h.control('Apply and continue').click(); h.view.cancelDraft(); release(); await h.view.whenIdle();
  assert.equal(h.editor.snapshot().revision, 1); assert.equal(h.view.element.querySelector('[name=annotation-verse]'), null); assert.deepEqual([...h.view.selection()], before);
  const moved = await harness(t, transformScore()); await moved.view.whenIdle(); await moved.clickNote('melody'); moved.control('Copy to…').click(); change(moved, 'transform-measure', '2'); change(moved, 'transform-beat', '3');
  moved.view.element.querySelector<HTMLButtonElement>('.score-transform-properties [data-label=Apply]')!.click(); await moved.view.whenIdle();
  assert.ok(moved.view.element.querySelector('[data-canvas]')!.contains(moved.dom.window.document.activeElement));
});


test('cancelled transform gesture accepts its document without selecting its copy or moving focus', async t => {
  const h = await harness(t, transformScore()); await h.view.whenIdle(); await h.clickNote('melody'); const before = [...h.view.selection()];
  const canvas = h.view.element.querySelector<HTMLElement>('[data-canvas]')!; canvas.focus();
  const transform = h.interactions().transform!, ticket = transform.begin('melody', 'copy')!; assert.ok(ticket);
  let release!: () => void; h.setGate(new Promise<void>(resolve => { release = resolve; }));
  transform.commit(ticket, { partId: 'P1', measureIndex: 1, offset: '2', staff: 1, pitchIntent: 'preserve' }); h.view.cancelDraft();
  const outside = h.dom.window.document.createElement('input'); h.dom.window.document.body.append(outside); outside.focus(); release(); await h.view.whenIdle();
  assert.equal(h.editor.snapshot().revision, 1); assert.deepEqual([...h.view.selection()], before); assert.equal(h.dom.window.document.activeElement, outside);
});

test('delete part preserves surviving selection and supports one undo and redo', async t => {
  const doc = createScoreDocument({ title: 'Parts', parts: [{ id: 'P1', name: '', presetId: 'treble-staff' }, { id: 'P2', name: '', presetId: 'treble-staff' }], measures: 1, meter: { beats: 4, beatType: 4 } });
  const h = await harness(t, doc); await h.view.whenIdle();
  const notes = inspectScoreDocument(doc).notes; await h.clickNote(notes[0]!.id);
  h.control('Delete part…').click();
  const select = h.view.element.querySelector<HTMLSelectElement>('select[name=delete-part]')!;
  assert.equal(select.value, 'P1'); assert.notEqual(select.options[1]!.textContent, select.options[2]!.textContent);
  select.value = 'P2'; select.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  select.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  assert.equal(h.calls.length, 0);
  h.view.element.querySelector<HTMLButtonElement>('[data-score-action=delete-part]')!.click(); await h.view.whenIdle();
  assert.equal(h.calls.length, 1); assert.deepEqual(JSON.parse(JSON.stringify(h.calls[0]!.edits)), [{ type: 'delete-part', partId: 'P2' }]);
  assert.deepEqual([...h.view.selection()], [notes[0]!.id]); assert.equal(h.control('Delete part…').disabled, true);
  h.control('Undo').click(); await h.view.whenIdle(); assert.equal(inspectScoreDocument(h.editor.snapshot()).parts.length, 2);
  h.control('Redo').click(); await h.view.whenIdle(); assert.equal(inspectScoreDocument(h.editor.snapshot()).parts.length, 1);
});

test('delete part stale reload retains a present target and closes for an absent target', async t => {
  const doc = createScoreDocument({ title: 'Parts', parts: [{ id: 'P1', name: 'A', presetId: 'treble-staff' }, { id: 'P2', name: 'B', presetId: 'treble-staff' }, { id: 'P3', name: 'C', presetId: 'treble-staff' }], measures: 1, meter: { beats: 4, beatType: 4 } });
  const h = await harness(t, doc); await h.view.whenIdle(); h.control('Delete part…').click();
  const select = h.view.element.querySelector<HTMLSelectElement>('select[name=delete-part]')!;
  assert.equal(select.value, ''); select.value = 'P2'; select.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  await h.editor.apply([{ type: 'delete-part', partId: 'P3' }], h.editor.documentView().revision); h.view.update(h.snapshot());
  assert.equal(h.view.element.querySelector<HTMLButtonElement>('[data-score-action=delete-part]')!.disabled, true);
  h.control('Reload part fields').click(); assert.equal(select.value, 'P2'); assert.equal(h.view.element.querySelector<HTMLButtonElement>('[data-score-action=delete-part]')!.disabled, false);
  await h.editor.apply([{ type: 'delete-part', partId: 'P2' }], h.editor.documentView().revision); h.view.update(h.snapshot());
  h.control('Reload part fields').click(); assert.equal(h.view.element.querySelector('select[name=delete-part]'), null); assert.equal(h.calls.length, 0);
});

for (const mode of ['cancel', 'readonly', 'dispose'] as const) test(`late delete part result after ${mode} retains canonical state and external focus`, async t => {
  const doc = createScoreDocument({ title: 'Parts', parts: [{ id: 'P1', name: 'A', presetId: 'treble-staff' }, { id: 'P2', name: 'B', presetId: 'treble-staff' }], measures: 1, meter: { beats: 4, beatType: 4 } });
  const h = await harness(t, doc); await h.view.whenIdle(); const note = inspectScoreDocument(doc).notes[0]!; await h.clickNote(note.id);
  let release!: () => void; h.setGate(new Promise<void>(resolve => { release = resolve; }));
  h.control('Delete part…').click(); const select = h.view.element.querySelector<HTMLSelectElement>('select[name=delete-part]')!; select.value = 'P2'; select.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  h.view.element.querySelector<HTMLButtonElement>('[data-score-action=delete-part]')!.click();
  const outside = h.dom.window.document.createElement('button'); h.dom.window.document.body.append(outside); outside.focus();
  if (mode === 'cancel') h.view.cancelDraft(); else if (mode === 'readonly') h.view.setReadOnly(true); else h.view.dispose();
  release(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).parts.length, 1); assert.equal(h.dom.window.document.activeElement, outside);
  assert.equal(h.view.element.querySelector('select[name=delete-part]'), null);
  if (mode !== 'dispose') assert.deepEqual([...h.view.selection()], [note.id]);
});

test('delete part rejection retains target and language changes preserve the draft', async t => {
  const doc = createScoreDocument({ title: 'Parts', parts: [{ id: 'P1', name: 'A', presetId: 'treble-staff' }, { id: 'P2', name: 'B', presetId: 'treble-staff' }], measures: 1, meter: { beats: 4, beatType: 4 } });
  const h = await harness(t, doc); await h.view.whenIdle(); h.control('Delete part…').click();
  const select = h.view.element.querySelector<HTMLSelectElement>('select[name=delete-part]')!; select.value = 'P2'; select.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  h.dom.window.document.documentElement.lang = 'zh-CN'; h.view.translate(); h.view.update(h.snapshot()); assert.equal(select.value, 'P2');
  h.reject(); h.view.element.querySelector<HTMLButtonElement>('[data-score-action=delete-part]')!.click(); await h.view.whenIdle();
  assert.equal(select.value, 'P2'); assert.equal(h.view.element.querySelector<HTMLButtonElement>('[data-score-action=delete-part]')!.disabled, false);
});

test('workspace distinguishes absent feedback from an explicit empty selection', async t => {
  const h = await harness(t, blankScore()); await h.view.whenIdle(); const note = inspectScoreDocument(h.editor.snapshot()).notes[0]!; await h.clickNote(note.id);
  h.view.update(h.snapshot()); assert.deepEqual([...h.view.selection()], [note.id]);
  h.view.update({ ...h.snapshot(), edit: { selection: [] } }); assert.deepEqual([...h.view.selection()], []);
});

test('deleting a tempo owning part retains the migrated annotation selection', async t => {
  const base = createScoreDocument({ title: 'Tempo', parts: [{ id: 'P1', name: 'A', presetId: 'treble-staff' }, { id: 'P2', name: 'B', presetId: 'treble-staff' }], measures: 1, meter: { beats: 4, beatType: 4 } });
  const doc = importScoreDocument(base.xml.replace('</attributes>', '</attributes><direction><direction-type><metronome id="tempo-migrate"><beat-unit>quarter</beat-unit><per-minute>90</per-minute></metronome></direction-type></direction>'));
  const h = await harness(t, doc); await h.view.whenIdle(); await chooseAnnotation(h, 'tempo-migrate');
  assert.equal(h.decoration().annotationId, 'tempo-migrate'); h.control('Delete part…').click();
  assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=delete-part]')!.value, 'P1');
  h.view.element.querySelector<HTMLButtonElement>('[data-score-action=delete-part]')!.click(); await h.view.whenIdle();
  assert.equal(h.calls.length, 1); assert.equal(inspectScoreDocument(h.editor.snapshot()).annotations.find(value => value.id === 'tempo-migrate')?.position.partId, 'P2');
  assert.equal(h.decoration().annotationId, 'tempo-migrate');
});

test('same revision replacement requires reload for present and absent delete targets', async t => {
  const base = createScoreDocument({ title: 'Parts', parts: [{ id: 'P1', name: 'A', presetId: 'treble-staff' }, { id: 'P2', name: 'B', presetId: 'treble-staff' }, { id: 'P3', name: 'C', presetId: 'treble-staff' }], measures: 1, meter: { beats: 4, beatType: 4 } });
  const h = await harness(t, base); await h.view.whenIdle(); h.control('Delete part…').click();
  const select = h.view.element.querySelector<HTMLSelectElement>('[name=delete-part]')!; select.value = 'P2'; select.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  const changedDocument = { ...base, xml: base.xml.replace('<part-name>A</part-name>', '<part-name>Changed</part-name>') };
  const changed = { ...h.snapshot(), document: scoreDocumentView(changedDocument) };
  h.view.update(changed); assert.equal(h.view.element.querySelector<HTMLButtonElement>('[data-score-action=delete-part]')!.disabled, true);
  h.control('Reload part fields').click(); assert.equal(select.value, 'P2'); assert.equal(h.view.element.querySelector<HTMLButtonElement>('[data-score-action=delete-part]')!.disabled, false);
  const external = await createScoreEditor(changedDocument); await external.apply([{ type: 'delete-part', partId: 'P2' }], changed.document.revision);
  h.view.update({ ...changed, document: { ...external.documentView(), revision: changed.document.revision } });
  assert.equal(h.view.element.querySelector<HTMLButtonElement>('[data-score-action=delete-part]')!.disabled, true);
  h.control('Reload part fields').click(); assert.equal(h.view.element.querySelector('[name=delete-part]'), null); assert.equal(h.calls.length, 0);
});

test('broadcast before a cancelled delete reply clears invalid selection and cursor without stealing focus', async t => {
  const doc = createScoreDocument({ title: 'Parts', parts: [{ id: 'P1', name: 'A', presetId: 'treble-staff' }, { id: 'P2', name: 'B', presetId: 'treble-staff' }], measures: 1, meter: { beats: 4, beatType: 4 } });
  const h = await harness(t, doc); await h.view.whenIdle(); const note = inspectScoreDocument(doc).notes.find(value => value.partId === 'P2')!; await h.clickNote(note.id);
  const reply = Promise.withResolvers<void>(); h.setReplyGate(reply.promise); h.pushBeforeReply(); h.control('Delete part…').click();
  h.view.element.querySelector<HTMLButtonElement>('[data-score-action=delete-part]')!.click();
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  assert.equal(h.editor.snapshot().revision, 1); assert.deepEqual([...h.view.selection()], []);
  assert.equal(h.view.element.querySelector<HTMLDetailsElement>('.score-position')!.hidden, true);
  h.view.cancelDraft(); const outside = h.dom.window.document.createElement('button'); h.dom.window.document.body.append(outside); outside.focus(); reply.resolve(); await h.view.whenIdle();
  assert.equal(h.view.element.querySelector('[name=delete-part]'), null); assert.deepEqual([...h.view.selection()], []);
  assert.equal(h.view.element.querySelector<HTMLDetailsElement>('.score-position')!.hidden, true); assert.equal(h.dom.window.document.activeElement, outside);
  h.control('Undo').click(); await h.view.whenIdle(); assert.deepEqual([...h.view.selection()], [note.id]);
});

test('insert measures form applies boundary and count, preserves history and retires unknown results', async t => {
  const h = await harness(t, blankScore()); await h.view.whenIdle();
  h.control('Insert measures…').click();
  const location = h.view.element.querySelector<HTMLSelectElement>('[name=insert-measures-location]')!;
  location.value = 'after'; location.dispatchEvent(new h.dom.window.Event('change', { bubbles:true }));
  change(h,'insert-measures-count','2');
  assert.match(h.view.element.querySelector('[data-score-insert-preview]')!.textContent!, /8/);
  h.control('Insert measures').click(); await h.view.whenIdle();
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls[0])), { edits:[{type:'insert-measures',partId:'P1',staff:1,voice:'1',beforeMeasureIndex:1,count:2}], revision:0 });
  assert.equal(inspectScoreDocument(h.editor.snapshot()).parts[0]!.measures.length,3);
  h.control('Undo').click(); await h.view.whenIdle(); assert.equal(inspectScoreDocument(h.editor.snapshot()).parts[0]!.measures.length,1);
  h.control('Redo').click(); await h.view.whenIdle(); assert.equal(inspectScoreDocument(h.editor.snapshot()).parts[0]!.measures.length,3);
  h.failAfterCommit(); h.control('Insert measures…').click(); const end = h.view.element.querySelector<HTMLSelectElement>('[name=insert-measures-location]')!; end.value='end'; end.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
  h.control('Insert measures').click(); await h.view.whenIdle(); assert.equal('beforeMeasureIndex' in h.calls[1]!.edits[0]!,false);
  h.control('Reload measure fields').click(); assert.equal(h.view.element.querySelector('[name=insert-measures-count]'),null);
});

test('insert draft retains fields after rejection, invalidates on replacement and reloads without replay', async t => {
  const h = await harness(t, blankScore()); await h.view.whenIdle(); h.reject(); h.control('Insert measures…').click();
  change(h,'insert-measures-count','2'); h.control('Insert measures').click(); await h.view.whenIdle();
  assert.equal(h.calls.length,1); assert.equal(h.control('Insert measures').disabled,false);
  h.control('Insert measures').click(); await h.view.whenIdle(); assert.deepEqual(h.calls.map(call=>call.revision),[0,0]);
  const current = h.snapshot(); h.view.update({...current,document:{...current.document,xml:current.document.xml.replace('<work-title>Input</work-title>','<work-title>Replacement</work-title>')}}); await h.view.whenIdle();
  assert.equal(h.control('Insert measures').disabled,true); h.control('Reload measure fields').click();
  assert.equal(h.view.element.querySelector('[name=insert-measures-count]'),null); assert.equal(h.calls.length,2);
});

test('unsubmitted stale insert preserves count on reload and native select Enter does not submit', async t => {
  const h = await harness(t, blankScore()); await h.view.whenIdle(); h.control('Insert measures…').click(); change(h,'insert-measures-count','3');
  const location = h.view.element.querySelector<HTMLSelectElement>('[name=insert-measures-location]')!;
  location.dispatchEvent(new h.dom.window.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})); assert.equal(h.calls.length,0);
  const current = h.snapshot(); h.view.update({...current,document:{...current.document,xml:current.document.xml.replace('<work-title>Input</work-title>','<work-title>Replacement</work-title>')}}); await h.view.whenIdle();
  assert.equal(h.control('Insert measures').disabled,true); h.control('Reload measure fields').click();
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=insert-measures-count]')!.value,'3'); h.control('Insert measures').click(); await h.view.whenIdle(); assert.equal(h.calls.length,1);
});

test('insert form uses the clicked continuation staff and voice with the complete compound staff meter', async t => {
  const xml = `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>2</divisions><time number="1"><beats>4</beats><beat-type>4</beat-type></time><time number="2"><beats>3+2</beats><beat-type>8</beat-type></time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes><note id="head"><pitch><step>C</step><octave>4</octave></pitch><duration>5</duration><tie type="start"/><voice>7</voice><staff>2</staff></note></measure><measure number="2"><note id="tail"><pitch><step>C</step><octave>4</octave></pitch><duration>5</duration><tie type="stop"/><voice>7</voice><staff>2</staff></note></measure></part></score-partwise>`;
  const h = await harness(t, importScoreDocument(xml)); await h.view.whenIdle(); await h.clickNote('tail'); h.control('Insert measures…').click();
  change(h, 'insert-measures-count', '2');
  assert.match(h.view.element.querySelector('[data-score-insert-preview]')!.textContent!, /3\+2\/8.*5/);
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=insert-measures-duration]')!.disabled, true);
  h.control('Insert measures').click(); await h.view.whenIdle();
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls[0]!.edits[0])), { type:'insert-measures',partId:'P1',staff:2,voice:'7',beforeMeasureIndex:1,count:2 });
  const doc = h.editor.snapshot(), part = inspectScoreDocument(doc).parts[0]!;
  assert.deepEqual(part.measures.map(measure=>measure.duration), ['5/2','5/2','5/2','5/2']);
  assert.equal(inspectScoreDocument(doc).notes.find(note=>note.id==='tail')!.at, '15/2');
  assert.deepEqual(JSON.parse(JSON.stringify(h.reveals[0])), {partId:'P1',staff:2,voice:'7',measureIndex:1,offset:'0'});
});

test('free meter insertion previews and submits the exact explicit duration', async t => {
  const xml = `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Part</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><senza-misura/></time></attributes><note id="n"><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><voice>3</voice></note></measure></part></score-partwise>`;
  const h = await harness(t, importScoreDocument(xml)); await h.view.whenIdle(); await h.clickNote('n'); h.control('Insert measures…').click();
  assert.equal(h.control('Insert measures').disabled,true); change(h,'insert-measures-duration','3/2'); change(h,'insert-measures-count','2');
  assert.match(h.view.element.querySelector('[data-score-insert-preview]')!.textContent!, /3$/); h.control('Insert measures').click(); await h.view.whenIdle();
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls[0]!.edits[0])), {type:'insert-measures',partId:'P1',staff:1,voice:'3',beforeMeasureIndex:0,count:2,durationBeats:'3/2'});
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).parts[0]!.measures.map(measure=>measure.duration),['3/2','3/2','2']);
});

test('broadcast before insert receipt reveals exactly once after the owned render', async t => {
  const h = await harness(t, blankScore()); await h.view.whenIdle(); h.control('Insert measures…').click();
  const reply = Promise.withResolvers<void>(), render = Promise.withResolvers<void>(); h.setReplyGate(reply.promise); h.setRenderGate(render.promise); h.pushBeforeReply();
  h.control('Insert measures').click(); await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.editor.snapshot().revision,1); assert.equal(h.reveals.length,0);
  reply.resolve(); await new Promise(resolve=>setImmediate(resolve)); assert.equal(h.reveals.length,0);
  render.resolve(); await h.view.whenIdle(); await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.calls.length,1); assert.equal(h.reveals.length,1); assert.equal(h.view.element.querySelector('[name=insert-measures-count]'),null);
  h.view.update(h.snapshot()); await h.view.whenIdle(); assert.equal(h.reveals.length,1);
});

for (const retirement of ['external focus', 'cancel', 'readonly', 'history'] as const) test(`insert reveal respects ${retirement} while a broadcast precedes the receipt`, async t => {
  const h = await harness(t, blankScore()); await h.view.whenIdle(); h.control('Insert measures…').click();
  const reply = Promise.withResolvers<void>(), render = Promise.withResolvers<void>(); h.setReplyGate(reply.promise); h.setRenderGate(render.promise); h.pushBeforeReply();
  h.control('Insert measures').click(); await new Promise(resolve=>setImmediate(resolve));
  const outside = h.dom.window.document.createElement('button'); h.dom.window.document.body.append(outside); outside.focus();
  if (retirement === 'cancel') h.view.cancelDraft();
  if (retirement === 'readonly') h.view.setReadOnly(true);
  if (retirement === 'history') h.view.element.dispatchEvent(new h.dom.window.KeyboardEvent('keydown',{key:'z',ctrlKey:true,bubbles:true,cancelable:true}));
  reply.resolve(); render.resolve(); await h.view.whenIdle(); await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.reveals.length,0); assert.equal(h.dom.window.document.activeElement,outside);
  assert.equal(h.view.element.querySelector('[name=insert-measures-count]'),null);
  assert.equal(h.calls.length,1);
  if (retirement === 'history') assert.equal(h.editor.snapshot().revision,2);
});

test('insert receipt cannot reclaim external focus while its canvas render is pending', async t => {
  const h = await harness(t, blankScore()); await h.view.whenIdle(); h.control('Insert measures…').click();
  const render = Promise.withResolvers<void>(); h.setRenderGate(render.promise); h.control('Insert measures').click();
  await new Promise(resolve=>setImmediate(resolve)); assert.equal(h.editor.snapshot().revision,1); assert.equal(h.reveals.length,0);
  const outside = h.dom.window.document.createElement('button'); h.dom.window.document.body.append(outside); outside.focus();
  render.resolve(); await h.view.whenIdle(); await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.reveals.length,0); assert.equal(h.dom.window.document.activeElement,outside); assert.equal(h.view.element.querySelector('[name=insert-measures-count]'),null);
});

for (const choice of ['before', 'end'] as const) test(`short-part tail cursor keeps ${choice} through reload and submits its explicit boundary`, async t => {
  const xml = `<score-partwise version="4.0"><work><work-title>Short</work-title></work><part-list><score-part id="P1"><part-name>Short</part-name></score-part><score-part id="P2"><part-name>Long</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note id="short"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><voice>2</voice></note></measure></part><part id="P2"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note id="first"><pitch><step>D</step><octave>4</octave></pitch><duration>4</duration></note></measure><measure number="2"><note id="later"><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration></note></measure></part></score-partwise>`;
  const h = await harness(t, importScoreDocument(xml)); await h.view.whenIdle(); await h.clickNote('short'); change(h,'cursor-measure','2');
  h.control('Insert measures…').click(); const location = h.view.element.querySelector<HTMLSelectElement>('[name=insert-measures-location]')!;
  assert.equal(location.value,'before'); assert.equal(location.options[1]!.disabled,true);
  if (choice === 'end') { location.value = 'end'; location.dispatchEvent(new h.dom.window.Event('change',{bubbles:true})); }
  const current = h.snapshot(); h.view.update({...current,document:{...current.document,xml:current.document.xml.replace('<work-title>Short</work-title>','<work-title>Updated</work-title>')}}); await h.view.whenIdle();
  h.control('Reload measure fields').click(); assert.equal(location.value,choice); assert.equal(location.options[1]!.disabled,true);
  h.control('Insert measures').click(); await h.view.whenIdle();
  const command = h.calls[0]!.edits[0]!; assert.equal(command.type,'insert-measures');
  if (command.type !== 'insert-measures') throw Error('Expected insertion');
  assert.equal(command.beforeMeasureIndex,choice === 'before' ? 1 : undefined); assert.equal(Object.hasOwn(command,'beforeMeasureIndex'),choice === 'before');
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(note=>note.id==='later')!.at,choice === 'before' ? '8' : '4');
});

test('mixed meter preview groups denominators and additive beats while insertion preserves the meter and duration', async t => {
  const xml = `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Part</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>2</divisions><time><beats>2</beats><beat-type>4</beat-type><beats>3+2</beats><beat-type>8</beat-type></time></attributes><note id="n"><pitch><step>C</step><octave>4</octave></pitch><duration>9</duration><voice>1</voice></note></measure></part></score-partwise>`;
  const h = await harness(t, importScoreDocument(xml)); await h.view.whenIdle(); await h.clickNote('n'); h.control('Insert measures…').click(); change(h,'insert-measures-count','2');
  const preview = h.view.element.querySelector('[data-score-insert-preview]')!.textContent!;
  assert.match(preview,/2\/4 \+ \(3\+2\)\/8/); assert.match(preview,/9$/);
  h.control('Insert measures').click(); await h.view.whenIdle();
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls[0]!.edits[0])),{type:'insert-measures',partId:'P1',staff:1,voice:'1',beforeMeasureIndex:0,count:2});
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).parts[0]!.measures.map(measure=>measure.duration),['9/2','9/2','9/2']);
  const index = indexMusicXml(parseMusicXml(h.editor.snapshot().xml));
  for (const measure of index.measures) {
    const time = measureDeclarations(index.measures,measure.measureIndex,true).time(1)!;
    assert.deepEqual(childElements(time).map(element=>[element.localName,element.textContent]),[['beats','2'],['beat-type','4'],['beats','3+2'],['beat-type','8']]);
  }
});

test('creating a triplet in the score Edit menu starts normal keyboard entry on its first slot', async t => {
  const h=await harness(t,blankScore()); await h.view.whenIdle();
  h.control('Create tuplet…').click();
  const form=h.view.element.querySelector<HTMLFormElement>('.score-tuplet-properties')!;
  assert.equal(h.dom.window.document.activeElement?.getAttribute('name'),'tuplet-actual');
  form.requestSubmit(h.control('Create tuplet'));
  await h.view.whenIdle();
  await Promise.resolve();
  assert.equal(h.control('Note input').getAttribute('aria-pressed'),'true');
  for (const key of ['c','d','e']) sendKey(h,key);
  await h.view.whenIdle();
  assert.deepEqual(h.calls.map(call=>call.revision),[0,1,2,3]);
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.filter(note=>note.kind==='pitched').map(n=>[n.midiPitch,n.at,n.duration]),[
    [60,'0','1/3'],[62,'1/3','1/3'],[64,'2/3','1/3'],
  ]);
});

async function tripletProperties(t: Parameters<typeof harness>[0]) {
  const editor = await createScoreEditor(blankScore());
  const unit = { value: 'eighth', dots: 0 } as const;
  const position = { partId: 'P1', voice: '1', staff: 1, measureIndex: 0, offset: '0' };
  const created = await editor.apply([{ type: 'create-tuplet', position, actual: 3, normal: 2, unit }], 0);
  let cursor = created.cursor!;
  for (const step of ['C', 'E', 'G'] as const) {
    const revision = editor.snapshot().revision;
    const result = await editor.apply([{
      type: 'insert-event', position: cursor, duration: unit,
      content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step, octave: 4 } }] },
    }], revision);
    cursor = result.cursor!;
  }
  const h = await harness(t, editor.snapshot(), editor);
  const document = h.dom.window.document;
  const canvas = h.view.element.querySelector<HTMLElement>('[data-canvas]')!;
  const start = () => parseMusicXml(editor.snapshot().xml).getElementById(created.tupletSelection!);
  const pitched = () => inspectScoreDocument(editor.snapshot()).notes.filter(note => note.kind === 'pitched');
  const ratio = () => Array.from(parseMusicXml(editor.snapshot().xml).getElementsByTagName('time-modification'))
    .map(value => [child(value, 'actual-notes')?.textContent, child(value, 'normal-notes')?.textContent]);
  const open = () => {
    h.control('Edit tuplet…').click();
    return h.view.element.querySelector<HTMLFormElement>('.score-tuplet-properties')!;
  };
  const applyRatio = (form: HTMLFormElement) => {
    change(h, 'tuplet-actual', '5').focus();
    change(h, 'tuplet-normal', '4');
    form.requestSubmit(h.control('Apply tuplet ratio'));
  };
  await h.view.whenIdle();
  await h.clickNote(pitched()[0]!.id);
  return { ...h, document, canvas, start, pitched, ratio, open, applyRatio, id: created.tupletSelection! };
}

test('tuplet ratio, bracket and dissolve restore score shortcuts and share the same undo history', async t => {
  const h = await tripletProperties(t);
  const original = h.pitched().map(note => [note.id, note.midiPitch, note.at, note.duration]);
  const undo = async (revision: number, ctrlKey = false) => {
    const active = h.document.activeElement;
    assert.equal(active?.hasAttribute('data-canvas'), true, `Expected score focus, got ${active?.tagName}`);
    const key = new h.dom.window.KeyboardEvent('keydown', { key: 'z', metaKey: !ctrlKey, ctrlKey, bubbles: true, cancelable: true });
    active!.dispatchEvent(key); await h.view.whenIdle();
    assert.equal(key.defaultPrevented, true);
    assert.equal(h.editor.snapshot().revision, revision);
    assert.deepEqual(h.pitched().map(note => [note.id, note.midiPitch, note.at, note.duration]), original);
    assert.deepEqual(h.ratio(), Array(3).fill(['3', '2']));
    assert.equal(h.decoration().tupletId, h.id);
  };

  const ratioForm = h.open(); h.applyRatio(ratioForm); await h.view.whenIdle();
  assert.equal(ratioForm.isConnected, false);
  assert.equal(h.editor.snapshot().revision, 5);
  assert.deepEqual(h.ratio(), Array(5).fill(['5', '4']));
  assert.deepEqual(h.pitched().map(note => [note.midiPitch, note.at, note.duration]), [[60, '0', '2/5'], [64, '2/5', '2/5'], [67, '4/5', '2/5']]);
  assert.equal(h.decoration().tupletId, h.id);
  await undo(6);

  const bracketForm = h.open(), bracket = h.control('Hide tuplet bracket');
  bracket.focus(); bracket.click(); await h.view.whenIdle();
  assert.equal(bracketForm.isConnected, false);
  assert.equal(h.start()?.getAttribute('bracket'), 'no');
  await undo(8, true);
  assert.equal(h.start()?.getAttribute('bracket'), 'yes');

  const dissolveForm = h.open(), dissolve = h.control('Dissolve tuplet');
  dissolve.focus(); dissolve.click(); await h.view.whenIdle();
  assert.equal(dissolveForm.isConnected, false);
  assert.equal(h.start(), null);
  await undo(10);
});

test('a rejected tuplet edit retains its original form and field for a corrected retry', async t => {
  const h = await tripletProperties(t);
  const form = h.open();
  change(h, 'tuplet-actual', '2');
  const normal = change(h, 'tuplet-normal', '2');
  normal.focus();
  // A pointer activation can leave focus on the form itself before submitting.
  form.focus();
  form.requestSubmit(h.control('Apply tuplet ratio')); await h.view.whenIdle();
  assert.equal(h.editor.snapshot().revision, 4);
  assert.equal(form.isConnected, true);
  assert.equal(h.document.activeElement, normal);
  assert.equal(normal.value, '2');
  h.applyRatio(form); await h.view.whenIdle();
  assert.equal(h.editor.snapshot().revision, 5);
  assert.equal(form.isConnected, false);
  assert.equal(h.document.activeElement, h.canvas);
});

test('canceling tuplet properties by button or Escape returns score focus without editing', async t => {
  const h = await tripletProperties(t);
  const form = h.open();
  form.querySelector<HTMLButtonElement>('[data-label=Cancel]')!.click();
  assert.equal(form.isConnected, false);
  assert.equal(h.document.activeElement, h.canvas);
  const reopened = h.open();
  h.document.activeElement!.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(reopened.isConnected, false);
  assert.equal(h.document.activeElement, h.canvas);
  assert.equal(h.editor.snapshot().revision, 4);
});

test('a tuplet broadcast can close the form before its receipt restores focus', async t => {
  const h = await tripletProperties(t);
  h.pushBeforeReply();
  const reply = Promise.withResolvers<void>();
  h.setReplyGate(reply.promise);
  const form = h.open();
  const closed = new Promise<void>(resolve => {
    const observer = new h.dom.window.MutationObserver(() => {
      if (form.isConnected) return;
      observer.disconnect(); resolve();
    });
    observer.observe(form.parentElement!, { childList: true });
    t.after(() => observer.disconnect());
  });
  h.applyRatio(form);
  await closed;
  assert.equal(h.editor.snapshot().revision, 5);
  assert.equal(h.document.activeElement, h.document.body);
  reply.resolve(); await h.view.whenIdle();
  assert.equal(h.document.activeElement, h.canvas);
  assert.equal(h.decoration().tupletId, h.id);
});

for (const change of ['external', 'external then blurred', 'cancel', 'reload', 'dispose'] as const) {
  test(`a delayed tuplet edit leaves focus alone after ${change}`, async t => {
    const h = await tripletProperties(t);
    const gate = Promise.withResolvers<void>();
    h.setGate(gate.promise);
    const form = h.open();
    h.applyRatio(form);
    const outside = h.document.createElement('input');
    h.document.body.append(outside);
    if (change === 'external' || change === 'external then blurred') {
      outside.focus();
      if (change === 'external then blurred') outside.blur();
    } else if (change === 'cancel') {
      h.view.cancelDraft();
    } else if (change === 'reload') {
      h.view.update({ document: scoreDocumentView({ ...blankScore(), revision: 4 }), canUndo: false, canRedo: false });
    } else {
      h.view.dispose();
    }
    gate.resolve(); await h.view.whenIdle();
    assert.equal(h.editor.snapshot().revision, 5);
    assert.equal(form.isConnected, false);
    assert.equal(h.document.activeElement, change === 'external' ? outside : h.document.body);
  });
}

test('pointer entry uses the clicked staff position and chosen duration, supports chords and undo', async t => {
  const h = await harness(t, blankScore());
  await enter(h);
  const entry = h.interactions().entry!;
  assert.equal(entry.active(), true);
  assert.equal(entry.current()!.snap, '1');
  entry.commit({ partId: 'P1', staff: 1, measureIndex: 0, offset: '1', kind: 'pitched', pitch: { step: 'F', octave: 4, alter: 1 } });
  await h.view.whenIdle();
  let notes = inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched');
  assert.deepEqual(notes.map(note => [note.at, note.midiPitch, note.duration]), [['1', 66, '1']]);
  h.view.element.querySelector<HTMLButtonElement>('[aria-label="Chord input"]')!.click();
  entry.commit({ partId: 'P1', staff: 1, measureIndex: 0, offset: '1', kind: 'pitched', pitch: { step: 'A', octave: 4 } });
  await h.view.whenIdle();
  notes = inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched');
  assert.deepEqual(notes.map(note => [note.at, note.midiPitch]), [['1', 66], ['1', 69]]);
  const count = h.calls.length;
  entry.commit({ partId: 'P1', staff: 1, measureIndex: 0, offset: '1', kind: 'pitched', pitch: { step: 'A', octave: 4 } });
  await h.view.whenIdle();
  assert.equal(h.calls.length, count);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched').map(note => note.midiPitch), [66]);
  h.control('Redo').click(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched').length, 2);
});

test('pointer entry queues each clicked TAB string and fret while the previous edit waits', async t => {
  const h = await harness(t, blankScore('tab'));
  await enter(h); change(h, 'fret', '7');
  let release!: () => void;
  h.setGate(new Promise<void>(resolve => { release = resolve; }));
  const entry = h.interactions().entry!;
  entry.commit({ partId: 'P1', staff: 1, measureIndex: 0, offset: '2', kind: 'tab', string: 4, fret: 7 });
  assert.equal(entry.active(), true);
  assert.equal(entry.current()!.input.kind, 'tab');
  change(h, 'fret', '3');
  entry.commit({ partId: 'P1', staff: 1, measureIndex: 0, offset: '3', kind: 'tab', string: 2, fret: 3 });
  release(); await h.view.whenIdle();
  const notes = inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched');
  assert.deepEqual(h.calls.map(call => call.revision), [0, 1]);
  assert.deepEqual(notes.map(note => [note.at, note.tab, note.midiPitch]), [['2', { string: 4, fret: 7 }, 57], ['3', { string: 2, fret: 3 }, 62]]);
  h.control('Rest input').click();
  assert.equal(entry.current()!.input.kind, 'rest');
  entry.commit({ partId: 'P1', staff: 1, measureIndex: 0, offset: '3', kind: 'rest' });
  await h.view.whenIdle();
  assert.equal(h.calls.at(-1)!.edits[0]!.type, 'insert-event');
  h.view.setReadOnly(true);
  assert.equal(entry.current(), undefined);
});

test('a queued pointer pitch resolves against octave changes published before its edit', async t => {
  const h = await harness(t, blankScore()); await enter(h);
  const apply = h.editor.apply.bind(h.editor);
  const position = { partId: 'P1', staff: 1, voice: '1', measureIndex: 0, offset: '1' };
  t.mock.method(h.editor, 'apply', async (edits: Parameters<typeof apply>[0], revision: number) => {
    const result = await apply(edits, revision);
    if (revision === 0) {
      await apply([{ type: 'insert-annotation', annotation: { kind: 'octave-shift', start: position, end: { ...position, offset: '3' }, shift: 'down', size: 8, placement: 'above' } }], 1);
      h.view.update(h.snapshot());
    }
    return result;
  });
  const held = Promise.withResolvers<void>(); h.setGate(held.promise);
  const entry = h.interactions().entry!;
  entry.commit({ ...position, offset: '0', kind: 'pitched', pitch: { step: 'C', octave: 4 } });
  entry.commit({ ...position, kind: 'pitched', pitch: { step: 'G', octave: 4 } });
  held.resolve(); await h.view.whenIdle();
  assert.deepEqual(h.calls.map(call => call.revision), [0, 2]);
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched').map(note => [note.at, note.midiPitch]), [['0', 60], ['1', 79]]);
});

test('clicking a clef edits its staff through the existing transaction and supports dismissal and history', async t => {
  const h = await harness(t, blankScore());
  await h.view.whenIdle();
  h.interactions().clef!({ partId: 'P1', staff: 1 });
  let select = h.view.element.querySelector<HTMLSelectElement>('[name=clef]')!;
  select.value = 'bass';
  select.closest('form')!.dispatchEvent(new h.dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await h.view.whenIdle();
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls.at(-1)!.edits)), [{ type: 'set-clef', partId: 'P1', staff: 1, measureIndex: 0, offset: '0', clef: 'bass' }]);
  h.interactions().clef!({ partId: 'P1', staff: 1 });
  assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=clef]')!.value, 'bass');
  h.view.element.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(h.view.element.querySelector('[name=clef]'), null);
  h.control('Undo').click(); await h.view.whenIdle();
  h.interactions().clef!({ partId: 'P1', staff: 1 });
  assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=clef]')!.value, 'treble');
});

for (const [sign, line] of [['G', '1'], ['F', '3'], ['C', '1']] as const) {
  test(`the clef editor preserves imported ${sign}${line} until a different clef is chosen`, async t => {
    const initial = importScoreDocument(blankScore().xml.replace(
      '<sign>G</sign><line>2</line>', `<sign>${sign}</sign><line>${line}</line>`,
    ));
    const h = await harness(t, initial);
    await h.view.whenIdle();
    h.interactions().clef!({ partId: 'P1', staff: 1 });
    const select = h.view.element.querySelector<HTMLSelectElement>('[name=clef]')!;
    const form = select.form!;
    const apply = form.querySelector<HTMLButtonElement>('[type=submit]')!;
    assert.equal(apply.disabled, true);
    const original = select.value;
    form.dispatchEvent(new h.dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await h.view.whenIdle();
    assert.deepEqual(h.calls, []);
    assert.deepEqual(h.editor.snapshot(), initial);

    const choose = (value: string) => {
      select.value = value;
      select.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
    };
    choose('treble');
    assert.equal(apply.disabled, false);
    choose(original);
    assert.equal(apply.disabled, true);
    choose('treble');
    apply.click();
    await h.view.whenIdle();
    assert.deepEqual(JSON.parse(JSON.stringify(h.calls)), [{
      edits: [{ type: 'set-clef', partId: 'P1', staff: 1, measureIndex: 0, offset: '0', clef: 'treble' }], revision: 0,
    }]);
  });
}

test('pointer input replaces a tied continuation without adding a tone at the earlier sustain onset', async t => {
  const h = await harness(t, tiedScore());
  await enter(h); change(h, 'note-value', 'half');
  h.interactions().entry!.commit({ partId: 'P1', staff: 1, measureIndex: 0, offset: '1', kind: 'pitched', pitch: { step: 'E', octave: 4 } });
  await h.view.whenIdle();
  const notes = inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched');
  assert.ok(notes.some(note => note.midiPitch === 64 && note.at === '1'));
  assert.ok(notes.some(note => note.midiPitch === 60 && note.at === '0' && note.duration === '1'));
  assert.equal(notes.some(note => note.midiPitch === 64 && note.at === '0'), false);
  assert.equal(h.view.element.querySelector<HTMLElement>('[role=alert]')!.hidden, true);
});

test('clicking a TAB staff keeps the clicked string for subsequent keyboard entry', async t => {
  const h = await harness(t, createScoreDocument({ title: 'Duo', parts: [{ id: 'P', name: 'Piano', presetId: 'treble-staff' }, { id: 'G', name: 'Guitar', presetId: 'guitar-tab' }], measures: 2, meter: { beats: 4, beatType: 4 } }));
  await enter(h);
  h.interactions().entry!.commit({ partId: 'G', staff: 1, measureIndex: 0, offset: '0', kind: 'pitched', pitch: { step: 'C', octave: 4 }, string: 4 });
  await h.view.whenIdle();
  assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=string]')!.value, '4');
  const mode = h.view.element.querySelector<HTMLSelectElement>('[name=note-input-mode]')!;
  assert.equal(mode.value, 'pitched');
  mode.value = 'tab'; mode.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  await h.key('Enter');
  const notes = inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched');
  assert.deepEqual(notes.map(note => [note.partId, note.tab?.string, note.midiPitch]), [['G', 4, 60], ['G', 4, 60]]);
  await h.clickNote(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.partId === 'P')!.id);
  h.view.element.querySelector<HTMLButtonElement>('[aria-label="Chord input"]')!.click();
  h.interactions().entry!.commit({ partId: 'G', staff: 1, measureIndex: 0, offset: '0', kind: 'pitched', pitch: { step: 'C', octave: 4 }, string: 4 });
  await h.view.whenIdle();
  assert.equal(h.calls.length, 2);
  assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=string]')!.value, '4');
});

test('a pointer save completion respects focus moved into another composer', async t => {
  const h = await harness(t, blankScore()); await enter(h);
  let release!: () => void;
  h.setGate(new Promise<void>(resolve => { release = resolve; }));
  h.interactions().entry!.commit({ partId: 'P1', staff: 1, measureIndex: 0, offset: '0', kind: 'pitched', pitch: { step: 'F', octave: 4 } });
  const composer = h.dom.window.document.createElement('input'); h.dom.window.document.body.append(composer); composer.focus();
  release(); await h.view.whenIdle();
  assert.equal(h.dom.window.document.activeElement, composer);
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched').length, 1);
});

test('rest entry tolerates hidden invalid pitch fields and dotted input exposes the required grid', async t => {
  const h = await harness(t, blankScore('tab')); await enter(h);
  change(h, 'fret', '-1'); change(h, 'dots', '1');
  h.control('Rest input').click();
  assert.equal(h.interactions().entry!.current()!.snap, '1/2');
  h.interactions().entry!.commit({ partId: 'P1', staff: 1, measureIndex: 0, offset: '3/2', kind: 'rest' });
  await h.view.whenIdle();
  assert.equal(h.calls.length, 1);
  assert.equal(h.view.element.querySelector<HTMLElement>('[role=alert]')!.hidden, true);
});

test('annotation selection pauses note entry until the contextual edit is dismissed', async t => {
  const h = await harness(t); await enter(h);
  h.control('Select annotation…').click();
  assert.equal(h.interactions().entry!.active(), false);
  h.interactions().entry!.commit({ partId: 'P1', staff: 1, measureIndex: 1, offset: '0', kind: 'pitched', pitch: { step: 'F', octave: 4 } });
  await h.key('c');
  assert.equal(h.calls.length, 0);
  h.control('Cancel').click(); await h.view.whenIdle();
  assert.equal(h.interactions().entry!.active(), true);
});

test('the insert-measures draft blocks dragging through the shared context guard', async t => {
  const h = await harness(t, tiedScore()); await h.view.whenIdle(); await h.clickNote('start');
  h.control('Insert measures…').click();
  assert.equal(h.interactions().transform!.begin('start', 'move'), undefined);
});

test('pointer entry captures only the visible input mode and refreshes once for each field event', async t => {
  const h = await harness(t, blankScore('tab')); await enter(h);
  change(h, 'fret', '-1');
  const mode = h.view.element.querySelector<HTMLSelectElement>('[name=note-input-mode]')!;
  mode.value = 'pitched'; mode.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  change(h, 'pitch', 'D'); change(h, 'octave', '4');
  const refreshes = h.previewRefreshes();
  change(h, 'accidental', '-1');
  assert.equal(h.previewRefreshes() - refreshes, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(h.interactions().entry!.current()!.input)), { kind: 'pitched', pitch: { step: 'D', alter: -1, octave: 4 } });
  h.interactions().entry!.commit({ partId: 'P1', staff: 1, measureIndex: 0, offset: '0', kind: 'pitched', pitch: { step: 'D', alter: -1, octave: 4 }, string: 4 });
  await h.view.whenIdle();
  const note = inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.kind === 'pitched')!;
  assert.equal(note.midiPitch, 61);
  assert.deepEqual(note.pitch, { step: 'D', octave: 4, alter: -1 });
  assert.deepEqual(note.tab, { string: 4, fret: 11 });
  assert.equal(mode.value, 'pitched');
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=fret]')!.closest('label')!.hidden, true);
});

test('nested note selection edits either bracket and keyboard and pointer input share its subdivisions',async t=>{
  const editor=await createScoreEditor(blankScore()), position={partId:'P1',voice:'1',staff:1,measureIndex:0,offset:'0'};
  const outer=(await editor.apply([{type:'create-tuplet',position,actual:5,normal:4,unit:{value:'eighth',dots:0}}],0)).tupletSelection!;
  const inner=(await editor.apply([{type:'create-tuplet',position,actual:3,normal:2,unit:{value:'16th',dots:0}}],1)).tupletSelection!;
  const h=await harness(t,editor.snapshot(),editor);
  await h.view.whenIdle(); await h.clickNote(inspectScoreDocument(editor.snapshot()).notes[0]!.id);
  h.control('Edit tuplet…').click();
  const choose=h.view.element.querySelector<HTMLSelectElement>('[name=tuplet-group]')!;
  assert.equal(choose.value,inner);
  choose.value=outer; choose.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
  h.control('Hide tuplet bracket').click();await h.view.whenIdle();
  assert.equal(parseMusicXml(editor.snapshot().xml).getElementById(outer)?.getAttribute('bracket'),'no');
  assert.equal(parseMusicXml(editor.snapshot().xml).getElementById(inner)?.getAttribute('bracket'),'yes');
  await enter(h);change(h,'note-value','16th');
  await h.key('ArrowRight'); assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-beat]')!.value,'17/15');
  await h.key('ArrowLeft'); await h.key('c'); await h.key('d');
  h.interactions().entry!.commit({...position,offset:'4/15',kind:'pitched',pitch:{step:'E',octave:4}});
  await h.view.whenIdle();
  assert.deepEqual(inspectScoreDocument(editor.snapshot()).notes.filter(n=>n.kind==='pitched').map(n=>[n.at,n.duration]),[['0','2/15'],['2/15','2/15'],['4/15','2/15']]);
});

function layoutBoundaryScore(repeat=true) {
  const attributes='<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>';
  const note=(id:string,length:number)=>'<note id="'+id+'"><pitch><step>C</step><octave>4</octave></pitch><duration>'+length+'</duration></note>';
  return importScoreDocument('<score-partwise><part-list><score-part id="A"><part-name>A</part-name></score-part><score-part id="B"><part-name>B</part-name></score-part></part-list>'+
    '<part id="A"><measure number="1" implicit="yes">'+attributes+note('a',2)+(repeat?'<barline location="right"><repeat direction="backward"/></barline>':'')+'</measure><measure number="2" implicit="yes" non-controlling="yes"><forward><duration>2</duration></forward></measure></part>'+
    '<part id="B"><measure number="1" implicit="yes">'+attributes+note('b',4)+'</measure></part></score-partwise>');
}

test('a rejected part layout leaves the displayed score, selection and edit identity intact',async t=>{
  const initial=layoutBoundaryScore(),editor=await createScoreEditor(initial);
  await editor.apply([{type:'set-layout',layout:{id:'lower',name:'Lower',partIds:['B']}}],0);
  const h=await harness(t,initial,editor); await h.view.whenIdle(); await h.clickNote('a');
  const errors:unknown[]=[]; h.dom.window.addEventListener('error',event=>{errors.push(event.error);event.preventDefault();});
  h.view.element.querySelector<HTMLButtonElement>('[data-layout-id="lower"]')!.click(); await h.view.whenIdle();
  assert.deepEqual(errors,[]); assert.equal(h.view.layoutId,'full-score'); assert.equal(h.view.sourceId,undefined);
  assert.deepEqual([...h.view.element.querySelectorAll<HTMLElement>('[data-note-id]')].map(n=>n.dataset.noteId),['a','b']);
  assert.deepEqual([...h.view.selection()],['a']);
  assert.match(h.view.element.querySelector<HTMLElement>('[role=alert]:not([hidden])')!.textContent!,/part A.*measure 1.*beat 2/i);
  await h.key('ArrowUp'); assert.equal(h.calls.at(-1)!.revision,1); assert.equal(inspectScoreDocument(editor.snapshot()).notes.find(n=>n.id==='a')!.midiPitch,61);
});

test('creating an unrenderable part layout keeps its saved revision and a usable full score',async t=>{
  const h=await harness(t,layoutBoundaryScore()); await h.view.whenIdle(); await h.clickNote('a');
  h.control('New part layout…').click(); change(h,'layout-name','Lower');
  h.view.element.querySelector<HTMLInputElement>('[name=layout-part][value=A]')!.click();
  h.view.element.querySelector<HTMLInputElement>('[name=layout-part][value=B]')!.click();
  h.view.element.querySelector<HTMLFormElement>('.score-layout-properties')!.dispatchEvent(new h.dom.window.Event('submit',{bubbles:true,cancelable:true}));
  await h.view.whenIdle();
  assert.equal(h.editor.snapshot().revision,1); assert.deepEqual(h.editor.snapshot().layouts![0]!.partIds,['B']);
  assert.equal(h.view.layoutId,'full-score'); assert.ok(h.view.element.querySelector('[data-note-id="a"]'));
  assert.match(h.view.element.querySelector<HTMLElement>('[role=alert]:not([hidden])')!.textContent!,/part A.*measure 1.*beat 2/i);
  h.control('Undo').click(); await h.view.whenIdle(); assert.equal(h.editor.snapshot().layouts,undefined);
});

test('a newly invalid part layout accepts the latest owner revision and falls back to the full score',async t=>{
  const initial=layoutBoundaryScore(false),editor=await createScoreEditor(initial);
  await editor.apply([{type:'set-layout',layout:{id:'lower',name:'Lower',partIds:['B']}}],0);
  const h=await harness(t,initial,editor); await h.view.whenIdle();
  h.view.element.querySelector<HTMLButtonElement>('[data-layout-id="lower"]')!.click(); await h.view.whenIdle();
  assert.equal(h.view.layoutId,'lower'); assert.equal(h.view.element.querySelector('[data-note-id="a"]'),null);
  await editor.apply([{type:'insert-annotation',annotation:{kind:'repeat',position:{partId:'A',measureIndex:0,location:'right'},direction:'backward',times:2}}],1);
  h.view.update(h.snapshot()); await h.view.whenIdle();
  assert.equal(h.view.layoutId,'full-score'); assert.ok(h.view.element.querySelector('[data-note-id="a"]'));
  assert.match(h.view.element.querySelector<HTMLElement>('[role=alert]:not([hidden])')!.textContent!,/part A.*measure 1.*beat 2/i);
  await h.clickNote('b'); await h.key('ArrowUp'); assert.equal(h.calls.at(-1)!.revision,2);
  assert.equal(inspectScoreDocument(editor.snapshot()).notes.find(n=>n.id==='b')!.midiPitch,61);
  h.control('Undo').click(); await h.view.whenIdle(); assert.equal(inspectScoreDocument(editor.snapshot()).notes.find(n=>n.id==='b')!.midiPitch,60);
});

test('part layout form shares notes with the full score and commits its page and breaks in one revision', async t => {
  const initial = createScoreDocument({ title: 'Duo', parts: [{ id: 'upper', name: 'Flute', presetId: 'treble-staff' }, { id: 'lower', name: 'Cello', presetId: 'bass-staff' }], measures: 2, meter: { beats: 4, beatType: 4 } });
  initial.xml = initial.xml.replace('<part-list>', '<defaults><scaling><millimeters>8</millimeters><tenths>40</tenths></scaling><page-layout><page-height>1400</page-height><page-width>1200</page-width></page-layout></defaults><part-list>');
  const h = await harness(t, initial, undefined, { locale: 'zh-CN' });
  await h.view.whenIdle();
  const form = () => h.view.element.querySelector<HTMLFormElement>('.score-layout-properties')!;
  const action = (label: string) => form().querySelector<HTMLButtonElement>(`button[data-label="${label}"]`)!;
  const field = (name: string) => form().querySelector<HTMLInputElement>(`[name="${name}"]`)!;
  const layout = (id: string) => h.view.element.querySelector<HTMLButtonElement>(`[data-layout-id="${id}"]`)!;
  const [a, b] = ['upper', 'lower'].map(id => inspectScoreDocument(initial).notes.find(note => note.partId === id)!.id);
  await h.clickNote(a!); await h.clickNote(b!, { ctrlKey: true });
  h.control('New part layout…').click(); assert.equal(h.dom.window.document.activeElement, field('layout-name'));
  assert.equal(h.control('New part layout…').textContent, '新建分谱…');
  assert.equal(field('layout-paper').value, 'custom'); assert.equal(field('layout-staff-size').value, '8');
  change(h, 'layout-name', 'Cello'); form().querySelector<HTMLInputElement>('[name=layout-part][value=upper]')!.click();
  action('Apply').click(); await h.view.whenIdle();
  const saved = h.editor.snapshot().layouts![0]!;
  assert.deepEqual(saved.partIds, ['lower']); assert.equal(saved.page, undefined); assert.equal(h.view.layoutId, saved.id);
  assert.deepEqual([...h.view.selection()], [b]); assert.equal(h.view.element.querySelector(`[data-note-id="${a}"]`), null);
  h.control('Layout settings…').click(); change(h, 'layout-name', 'Wrong');
  const stale = form(); layout('full-score').click(); stale.dispatchEvent(new h.dom.window.Event('submit', { bubbles: true, cancelable: true }));
  assert.equal(h.editor.snapshot().revision, 1); assert.equal(h.editor.snapshot().layouts![0]!.name, 'Cello');
  layout(saved.id).click(); h.control('Layout settings…').click(); change(h, 'layout-name', 'Solo cello');
  change(h, 'layout-paper', 'letter'); change(h, 'layout-orientation', 'landscape'); change(h, 'layout-left', '21');
  field('layout-multi-rests').click(); action('Add rest split').click();
  const removeSplit=form().querySelector<HTMLButtonElement>('[aria-label="移除休止分界"]')!;
  removeSplit.click(); assert.equal(form().querySelector('[name=rest-split-measure]'),null);
  assert.equal(h.dom.window.document.activeElement,action('Add rest split'));
  action('Add rest split').click(); change(h,'rest-split-measure','1');
  field('layout-custom-breaks').click(); action('Add break').click(); change(h, 'break-measure', '2'); change(h, 'break-kind', 'page');
  action('Apply').click(); await h.view.whenIdle();
  const edited = h.editor.snapshot().layouts![0]!;
  assert.equal(h.editor.snapshot().revision, 2); assert.equal(edited.name, 'Solo cello');
  assert.equal(edited.page?.orientation, 'landscape'); assert.equal(edited.page?.margins.left, 21);
  assert.deepEqual(edited.multiMeasureRests, { splitBefore: [{ target: { kind: 'native', partId: 'lower', at: '4' } }] });
  assert.deepEqual(edited.breaks, [{ target: { kind: 'native', partId: 'lower', at: '4' }, kind: 'page' }]);
  h.control('Page view').click(); await h.view.whenIdle(); assert.equal(h.decoration().pageView, true);
  h.control('Undo').click(); await h.view.whenIdle(); assert.deepEqual(h.editor.snapshot().layouts, [saved]);
  await h.clickNote(b!); change(h, 'pitch', 'G');
  h.view.element.querySelector<HTMLFormElement>('form.score-note-properties')!.dispatchEvent(new h.dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await h.view.whenIdle(); layout('full-score').click(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.id === b)!.pitch?.step, 'G');
  layout(saved.id).click(); h.control('Layout settings…').click();
  change(h, 'layout-name', 'Cancelled'); field('layout-name').dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(form(), null); assert.equal(h.editor.snapshot().layouts![0]!.name, 'Cello');
  h.control('Layout settings…').click(); action('Delete layout').click(); await h.view.whenIdle(); assert.equal(h.view.layoutId, 'full-score');
  h.control('Undo').click(); await h.view.whenIdle(); assert.ok(layout(saved.id));
});

test('a source fetch and a detached layout form cannot replace the selected project layout', async t => {
  const leaf = blankScore(), project = appendScoreSource(leaf, leaf), editor = await createScoreOwnerEditor(project);
  const part = inspectScoreDocument(editor.documentView()).parts[1]!.id;
  await editor.apply([{ type: 'set-layout', layout: { id: 'second', name: 'Second', partIds: [part] } }], 0);
  const held = Promise.withResolvers<void>(), source = project.sources[0]!.id;
  let writes = 0;
  const h = await harness(t, leaf, undefined, { workspace: scoreWorkspaceState(editor), actions: {
    async sourceView(id, _revision, pitch, layout) { if (id) await held.promise; return scoreWorkspaceState(editor, id, pitch, layout); },
    async edit() { writes++; return scoreWorkspaceState(editor); }, async history() { return scoreWorkspaceState(editor); },
  } });
  const box = h.view.element, choose = (id: string) => box.querySelector<HTMLButtonElement>(`[data-layout-id="${id}"]`)!.click();
  const picker = box.querySelector<HTMLSelectElement>('[name=score-source]')!;
  const chooseSource = () => { picker.value = source; picker.dispatchEvent(new h.dom.window.Event('change')); };
  choose('second'); await h.view.whenIdle(); h.control('Layout settings…').click();
  change(h, 'layout-name', 'Stale'); const old = box.querySelector<HTMLFormElement>('.score-layout-properties')!;
  chooseSource(); assert.equal(h.view.sourceId, source); choose('second'); held.resolve(); await h.view.whenIdle();
  old.dispatchEvent(new h.dom.window.Event('submit', { bubbles: true, cancelable: true }));
  assert.equal(writes, 0); assert.equal(h.view.sourceId, undefined);
  const projectIds = inspectScoreDocument(editor.documentView()).notes.filter(note => note.partId === part).map(note => note.id);
  assert.deepEqual([...box.querySelectorAll<HTMLElement>('[data-note-id]')].map(node => node.dataset.noteId), projectIds);
  chooseSource(); await h.view.whenIdle();
  assert.equal(h.control('Layout settings…').hidden, true);
  assert.deepEqual([...box.querySelectorAll<HTMLElement>('[data-note-id]')].map(node => node.dataset.noteId), inspectScoreDocument(leaf).notes.map(note => note.id));
});

async function partLayoutFocusHarness(t: test.TestContext) {
  const editor = await createScoreEditor(transformScore());
  await editor.apply([{ type: 'add-part', partId: 'P2', name: 'Bass', presetId: 'bass-staff', referencePartId: 'P1', referenceStaff: 1 }], 0);
  const layout = { id: 'solo', name: 'Piano', partIds: ['P1'], page: { ...DEFAULT_SCORE_PAGE, paper: 'letter' as const, orientation: 'landscape' as const } };
  await editor.apply([{ type: 'set-layout', layout }, { type: 'set-layout', layout: { ...layout, id: 'rehearsal', name: 'Rehearsal' } }], 1);
  const h = await harness(t, editor.snapshot(), editor);
  const choose = (id: string) => h.view.element.querySelector<HTMLButtonElement>(`[data-layout-id="${id}"]`)!.click();
  choose('solo'); await h.view.whenIdle(); await h.clickNote('melody'); h.pushBeforeReply();
  return { ...h, choose };
}

for (const command of ['Move…', 'Copy to…', 'Insert measures…'] as const) {
  test(`a part layout restores keyboard focus to the edited target after ${command}`, async t => {
    const h = await partLayoutFocusHarness(t);
    h.control(command).click();
    if (command === 'Insert measures…') {
      h.control('Insert measures').click(); await h.view.whenIdle();
      assert.deepEqual(h.reveals, [{ partId: 'P1', measureIndex: 0, staff: 1, voice: '1', offset: '0' }]);
      assert.equal(h.dom.window.document.activeElement, h.view.element.querySelector('[data-canvas]'));
      assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.id === 'melody')!.measureIndex, 1);
    } else {
      change(h, 'transform-measure', '2');
      h.view.element.querySelector<HTMLButtonElement>('.score-transform-properties [data-label=Apply]')!.click(); await h.view.whenIdle();
      const [id] = h.view.selection(), moved = inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.id === id)!;
      assert.equal(moved.measureIndex, 1); assert.equal(moved.partId, 'P1'); assert.equal(moved.id === 'melody', command === 'Move…');
      assert.equal(h.dom.window.document.activeElement, h.view.element.querySelector(`[data-note-id="${id}"]`));
    }
    assert.equal(h.editor.snapshot().revision, 3); assert.equal(h.view.layoutId, 'solo');
  });
}

for (const command of ['Copy to…', 'Insert measures…'] as const) {
  test(`switching part layouts before the ${command} render finishes retires its focus request`, async t => {
    const h = await partLayoutFocusHarness(t), render = Promise.withResolvers<void>();
    h.control(command).click(); h.setRenderGate(render.promise);
    if (command === 'Copy to…') {
      change(h, 'transform-measure', '2'); h.view.element.querySelector<HTMLButtonElement>('.score-transform-properties [data-label=Apply]')!.click();
    } else h.control('Insert measures').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.editor.snapshot().revision, 3);
    h.choose('rehearsal'); assert.equal(h.view.layoutId, 'rehearsal');
    render.resolve(); await h.view.whenIdle();
    assert.equal(h.dom.window.document.activeElement, h.dom.window.document.body);
    assert.deepEqual(h.reveals, []);
  });
}

test('the Edit cue checkbox reflects mixed notes, mutates the selection once, returns focus and reads undo', async t => {
  const h = await harness(t, importScoreDocument(annotatedScore), undefined, { locale: 'zh-CN' });
  await h.view.whenIdle();
  const menu = h.view.element.querySelector<HTMLElement>('[role=menu][aria-label="编辑"]')!;
  const trigger = menu.previousElementSibling as HTMLButtonElement;
  const cue = h.control('Cue note');
  const canvas = h.view.element.querySelector<HTMLElement>('[data-canvas]')!;
  assert.equal(cue.getAttribute('role'), 'menuitemcheckbox');
  assert.equal(cue.disabled, true);
  assert.equal(cue.textContent, '提示音符');

  await h.clickNote('melody');
  trigger.click();
  assert.equal(menu.hidden, false);
  assert.equal(cue.getAttribute('aria-checked'), 'false');
  cue.click();
  await h.view.whenIdle();
  assert.equal(h.dom.window.document.activeElement, canvas);
  assert.equal(menu.hidden, true);
  assert.equal(cue.getAttribute('aria-checked'), 'true');
  await h.clickNote('chord', { ctrlKey: true });
  assert.equal(cue.getAttribute('aria-checked'), 'mixed');

  let finish!: () => void;
  h.setGate(new Promise<void>(resolve => { finish = resolve; }));
  trigger.click();
  cue.click();
  assert.equal(cue.disabled, true);
  assert.equal(trigger.getAttribute('aria-busy'), 'true');
  finish();
  await h.view.whenIdle();
  assert.equal(cue.disabled, false);
  assert.equal(cue.getAttribute('aria-checked'), 'true');
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls[1])), { revision: 1, edits: [
    { type: 'set-cue', noteId: 'melody', enabled: true }, { type: 'set-cue', noteId: 'chord', enabled: true },
  ] });
  assert.deepEqual([...h.view.selection()], ['melody', 'chord']);
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.cue).map(note => note.id), ['melody', 'chord']);

  h.control('Undo').click();
  await h.view.whenIdle();
  assert.equal(cue.getAttribute('aria-checked'), 'mixed');
  h.view.setReadOnly(true);
  assert.equal(cue.disabled, true);
  cue.click();
  assert.equal(h.calls.length, 2);
});

test('a concurrent edit cancels every queued gesture awaiting rest expansion before submission',async t=>{
  const doc=createScoreDocument({title:'Solo',parts:[{id:'P1',name:'Flute',presetId: 'treble-staff'}],measures:4,meter:{beats:4,beatType:4}});
  const h=await harness(t,doc); await enter(h);
  change(h,'cursor-measure','2');
  const gate=Promise.withResolvers<void>();
  h.setUnfoldGate(gate.promise);
  sendKey(h,'c');sendKey(h,'d');
  assert.equal(h.calls.length,0);
  const position={partId:'P1',staff:1,voice:'1',measureIndex:1,offset:'0'};
  await h.editor.apply([{type:'insert-event',placement:'overwrite',position,duration:{value:'whole',dots:0},content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'G',octave:4}}]}}],0);
  h.view.update(h.snapshot());
  gate.resolve(); await h.view.whenIdle();
  assert.deepEqual(h.calls,[]);
  assert.equal(h.editor.snapshot().revision,1);
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.filter(n=>n.measureIndex===1).map(n=>[n.pitch?.step,n.duration]),[['G','4']]);
});
