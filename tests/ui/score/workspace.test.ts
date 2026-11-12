import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { build } from 'esbuild';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { createScoreEditor } from '../../../src/score/editor.js';
import type { ScoreDocument, ScoreEdit } from '../../../src/score/types.js';
import type { ScoreWorkspaceState } from '../../../src/score/workspace-state.js';
import type { createScoreWorkspace } from '../../../src/ui/client/score/workspace.js';
import { annotatedScore } from '../../score/support/musicxml.js';
import { uiCatalogs } from '../../../src/ui/i18n/messages.js';

const bundle = (await build({ entryPoints: ['src/ui/client/score/workspace.ts'], bundle: true, platform: 'browser', format: 'iife', globalName: 'ScoreWorkspace', write: false })).outputFiles[0]!.text;
function harness(t: test.TestContext, initial = importScoreDocument(annotatedScore)) {
  const dom = new JSDOM('<!doctype html><html lang="en"><body></body></html>', { runScripts: 'outside-only' });
  Object.defineProperty(dom.window, 'LiveSmithI18n', { value: { t: (text: string, values: Record<string, string> = {}) => Object.entries(values).reduce((result, [key, value]) => result.replaceAll(`{${key}}`, value), dom.window.document.documentElement.lang === 'zh-CN' ? uiCatalogs['zh-CN'][text] ?? text : text) } });
  const editor = createScoreEditor(initial), calls: { edits: readonly ScoreEdit[]; revision: number }[] = [];
  const snapshot = (): ScoreWorkspaceState => ({ document: editor.snapshot(), canUndo: editor.canUndo, canRedo: editor.canRedo });
  let gate: Promise<void> | undefined, failure = false, unresolved: string[] = [];
  dom.window.eval(bundle + '\nglobalThis.createWorkspace = ScoreWorkspace.createScoreWorkspace;');
  const factory = (dom.window as unknown as { createWorkspace: typeof createScoreWorkspace }).createWorkspace;
  const view = factory({ initial: snapshot(), actions: {
    async edit(edits, revision) { calls.push({ edits, revision }); await gate; if (failure) throw new Error('Rejected'); editor.apply(edits, revision); return snapshot(); },
    async history(direction, revision) { editor[direction](revision); return snapshot(); },
  }, canvas(onSelect) {
    const element = dom.window.document.createElement('div'); element.tabIndex = 0; element.dataset.canvas = 'true';
    let xml = '';
    return { element, async update(document: ScoreDocument, selected: readonly string[]) {
      if (xml !== document.xml) {
        xml = document.xml; element.replaceChildren();
        for (const note of inspectScoreDocument(document).notes) {
          const button = dom.window.document.createElement('button'); button.textContent = note.id; button.dataset.noteId = note.id;
          button.addEventListener('click', event => onSelect({ noteId: note.id, additive: event.metaKey || event.ctrlKey, range: event.shiftKey })); element.append(button);
        }
      }
      for (const button of element.querySelectorAll<HTMLButtonElement>('button')) button.setAttribute('aria-pressed', String(selected.includes(button.dataset.noteId!)));
    }, unresolvedNotes() { return inspectScoreDocument(editor.snapshot()).notes.filter(note => unresolved.includes(note.id)); }, dispose() { element.remove(); } };
  } });
  dom.window.document.body.append(view.element);
  t.after(() => { view.dispose(); dom.window.close(); });
  const clickNote = async (id: string, flags: { shiftKey?: boolean; ctrlKey?: boolean } = {}) => {
    const note = view.element.querySelector<HTMLElement>(`[data-note-id="${id}"]`)!;
    note.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, ...flags })); await view.whenIdle();
  };
  const control = (label: string) => view.element.querySelector<HTMLButtonElement>(`button[data-label="${label}"]`)!;
  const key = async (key: string, flags: { ctrlKey?: boolean; shiftKey?: boolean } = {}) => {
    view.element.querySelector<HTMLElement>('[data-canvas]')!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, key, ...flags })); await view.whenIdle();
  };
  return { dom, editor, view, calls, snapshot, clickNote, control, key, setUnresolved(ids: string[]) { unresolved = ids; }, setGate(value?: Promise<void>) { gate = value; }, reject() { failure = true; } };
}

test('score workspace converts a selected rest, adds a chord and undoes the same edit', async t => {
  const h = harness(t, createScoreDocument({ title: 'New score', parts: [{ id: 'P1', name: 'Piano', clef: 'treble' }], measures: 1, meter: { beats: 4, beatType: 4 } }));
  await h.view.whenIdle();
  const id = inspectScoreDocument(h.editor.snapshot()).notes[0]!.id; await h.clickNote(id);
  const form = h.view.element.querySelector('form')!;
  form.dispatchEvent(new h.dom.window.Event('submit', { bubbles: true, cancelable: true })); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes[0]!.midiPitch, 60);
  h.view.element.querySelector<HTMLSelectElement>('select[name=pitch]')!.value = 'E';
  h.control('Add chord tone').click(); await h.view.whenIdle();
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.map(note => note.midiPitch), [60, 64]);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.map(note => note.midiPitch), [60]);
  h.control('Redo').click(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.length, 2);
});

test('TAB rest selection accepts string and fret, adds a second string and preserves invalid drafts', async t => {
  const h = harness(t, createScoreDocument({ title: 'TAB', parts: [{ id: 'P1', name: 'Guitar', clef: 'tab' }], measures: 1, meter: { beats: 4, beatType: 4 } }));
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
  string.value = '2'; string.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  h.control('Add chord tone').click(); await h.view.whenIdle();
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.map(note => [note.midiPitch, note.tab]), [[67, { string: 1, fret: 3 }], [62, { string: 2, fret: 3 }]]);
  const before = h.editor.snapshot();
  string.value = '1'; fret.value = '5'; fret.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  h.control('Add chord tone').click(); await h.view.whenIdle();
  assert.deepEqual(h.editor.snapshot(), before); assert.equal(fret.value, '5');
  assert.equal(h.view.element.querySelector<HTMLElement>('[role=alert]')!.hidden, false);
});

test('TAB drafts survive selection, locale and saved-state updates and submit multiselection atomically', async t => {
  const h = harness(t, createScoreDocument({ title: 'TAB', parts: [{ id: 'P1', name: 'Guitar', clef: 'tab' }], measures: 2, meter: { beats: 4, beatType: 4 } }));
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
  const initial = createScoreDocument({ title: 'Partial', parts: [{ id: 'P1', name: 'Guitar', clef: 'tab' }], measures: 1, meter: { beats: 4, beatType: 4 } });
  initial.xml = initial.xml.replace(/<staff-tuning line="[1-5]">.*?<\/staff-tuning>/gu, '');
  const h = harness(t, initial); await h.view.whenIdle(); await h.clickNote(inspectScoreDocument(initial).notes[0]!.id);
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
  const h = harness(t); await h.view.whenIdle();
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
  const h = harness(t); await h.view.whenIdle(); await h.clickNote('melody');
  let release!: () => void; h.setGate(new Promise<void>(resolve => { release = resolve; })); h.reject();
  const before = h.editor.snapshot(); h.control('Delete note').click(); h.control('Delete note').click();
  assert.equal(h.calls.length, 1); assert.equal(h.control('Delete note').disabled, true);
  release(); await h.view.whenIdle();
  assert.deepEqual(h.editor.snapshot(), before); assert.deepEqual([...h.view.selection()], ['melody']);
  assert.equal(h.view.element.querySelector<HTMLElement>('[role=alert]')!.hidden, false);
  assert.equal(h.control('Delete note').disabled, false);
});

test('score shortcuts belong to the canvas and respect a child that already handled the event', async t => {
  const h = harness(t); await h.view.whenIdle(); await h.clickNote('melody');
  const toolbarControl = h.control('Set TAB position');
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
  const h = harness(t); await h.view.whenIdle(); await h.clickNote('chord');
  const octave = h.view.element.querySelector<HTMLInputElement>('input[name=octave]')!;
  octave.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
  assert.equal(h.calls.length, 0);
  h.editor.apply([{ type: 'delete-note', noteId: 'chord' }], 0); h.view.update(h.snapshot()); await h.view.whenIdle();
  assert.deepEqual([...h.view.selection()], []); assert.equal(h.control('Set pitch').disabled, true);
  h.view.update({ document: importScoreDocument(annotatedScore), canUndo: false, canRedo: false }); await h.view.whenIdle();
  assert.equal(h.view.element.querySelector('[data-note-id=chord]'), null);
});

test('microtonal input keeps the existing alteration and labels follow language changes', async t => {
  const source = annotatedScore.replace('<pitch><step>F</step><alter>1</alter><octave>4</octave></pitch>', '<pitch><step>F</step><alter>0.5</alter><octave>4</octave></pitch>');
  const h = harness(t, importScoreDocument(source)); await h.view.whenIdle(); await h.clickNote('next');
  const mode = h.view.element.querySelector<HTMLSelectElement>('[name=note-input-mode]')!;
  mode.value = 'pitched'; mode.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  const form = h.view.element.querySelector('form')!;
  h.view.element.querySelector<HTMLInputElement>('input[name=octave]')!.value = '5';
  form.dispatchEvent(new h.dom.window.Event('submit', { bubbles: true, cancelable: true })); await h.view.whenIdle();
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.id === 'next')!.pitch, { step: 'F', alter: 0.5, octave: 5 });
  h.dom.window.document.documentElement.lang = 'zh-CN'; h.view.translate(); await h.view.whenIdle();
  assert.equal(h.control('Set pitch').textContent, '设置音高');
  assert.equal(h.view.element.querySelector('output')!.textContent, '已选 1 项');
  h.dom.window.document.documentElement.lang = 'en'; h.view.translate(); await h.view.whenIdle();
  assert.equal(h.control('Set pitch').textContent, 'Set pitch');
});

test('notes without an unambiguous engraved hit target remain selectable for editing', async t => {
  const h = harness(t); h.setUnresolved(['chord']); await h.view.whenIdle();
  const list = h.view.element.querySelector<HTMLSelectElement>('select[name=note-selection]')!;
  assert.equal(list.hidden, false); list.value = 'chord'; list.dispatchEvent(new h.dom.window.Event('change')); await h.view.whenIdle();
  assert.deepEqual([...h.view.selection()], ['chord']);
  await h.key('ArrowUp');
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.id === 'chord')!.midiPitch, 68);
  h.setUnresolved([]); h.view.update(h.snapshot()); await h.view.whenIdle(); assert.equal(list.hidden, true);
});
