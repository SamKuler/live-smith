import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMidi } from 'midi-file';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../../src/score/editor.js';
import { indexScoreView, soundingPitchFraction } from '../../../src/score/index.js';
import { exportScoreMidi } from '../../../src/score/midi-export.js';
import { appendScoreSource } from '../../../src/score/project.js';
import { scoreWorkspaceState } from '../../../src/score/workspace-state.js';
import { rangeBoundaryScore } from '../../score/support/instrument-range.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

type Harness = Awaited<ReturnType<typeof scoreWorkspaceHarness>>;
const blank = () => createScoreDocument({
  title: 'Screen entry', parts: [{ id: 'P1', name: 'Piano', presetId: 'treble-staff' }],
  measures: 2, meter: { beats: 4, beatType: 4 },
});
const notes = (h: Harness) => inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched');
function pick(h: Harness, label: string, menu = 'Input') {
  const panel = h.view.element.querySelector('[role=menu][aria-label="' + menu + '"]')!;
  (panel.previousElementSibling as HTMLButtonElement).click();
  const action = [...panel.querySelectorAll('button')].find(button => button.textContent === label);
  assert.ok(action, label);
  action.click();
}
function control(h: Harness, name: string) {
  const button = h.view.element.querySelector<HTMLButtonElement>('.score-screen-input [aria-label="' + name + '"]');
  assert.ok(button, name);
  return button;
}
function change(h: Harness, name: string, value: string) {
  const field = h.view.element.querySelector<HTMLInputElement>('[name="' + name + '"]')!;
  field.value = value;
  field.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
}
function key(h: Harness, target: HTMLElement, key: string) {
  return target.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

test('screen keyboard queues consecutive clicks using confirmed cursor and captured rhythm across a barline', async t => {
  const h = await scoreWorkspaceHarness(t, blank());
  await h.view.whenIdle();
  pick(h, 'Piano keyboard');
  change(h, 'cursor-beat', '4');
  change(h, 'dots', '1');
  change(h, 'accidental', '-1');
  const gate = Promise.withResolvers<void>();
  h.setReplyGate(gate.promise);
  h.pushBeforeReply();
  control(h, 'C4').click();
  change(h, 'note-value', 'eighth');
  change(h, 'dots', '0');
  control(h, 'D4').click();
  assert.equal(h.calls.length, 1);
  gate.resolve();
  await h.view.whenIdle();
  assert.deepEqual(h.calls.map(({ revision }) => revision), [0, 1]);
  assert.deepEqual(notes(h).map(note => [note.at, note.duration, note.midiPitch]), [['3', '1', 60], ['4', '1/2', 60], ['9/2', '1/2', 62]]);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.deepEqual(notes(h).map(note => note.midiPitch), [60, 60]);
  h.control('Redo').click(); await h.view.whenIdle();
  control(h, 'E4').click(); await h.view.whenIdle();
  assert.deepEqual(notes(h).map(note => [note.at, note.midiPitch]), [['3', 60], ['4', 60], ['9/2', 62], ['5', 64]]);
});

test('opening the keyboard focuses the selected sounding note and keeps manual octave changes during entry', async t => {
  const h = await scoreWorkspaceHarness(t, blank());
  await h.view.whenIdle();
  pick(h, 'Piano keyboard');
  control(h, 'Previous octave').click();
  control(h, 'G3').click(); await h.view.whenIdle();
  control(h, 'Next octave').click();
  h.control('Note input').click();
  await h.clickNote(notes(h)[0]!.id);
  pick(h, 'Piano keyboard');
  assert.equal(h.dom.window.document.activeElement, control(h, 'G3'));
  control(h, 'Next octave').click(); control(h, 'E4').click();
  await h.view.whenIdle();
  assert.equal(control(h, 'E4').disabled, false);
  assert.ok(notes(h).some(note => note.midiPitch === 64));
});

test('native key activation adds one chord tone and repeated pitch spends no revision', async t => {
  const h = await scoreWorkspaceHarness(t, blank());
  await h.view.whenIdle();
  pick(h, 'Piano keyboard');
  pick(h, 'Chord input');
  const c = control(h, 'C4'), black = control(h, 'C♯4');
  c.focus();
  assert.equal(key(h, c, 'Enter'), true);
  assert.equal(h.calls.length, 0);
  c.click(); await h.view.whenIdle();
  black.focus();
  assert.equal(key(h, black, ' '), true);
  assert.equal(h.calls.length, 1);
  black.click(); await h.view.whenIdle();
  black.click(); await h.view.whenIdle();
  assert.equal(h.calls.length, 2);
  assert.deepEqual(notes(h).map(note => [note.at, note.midiPitch]), [['0', 60], ['0', 61]]);
  assert.equal(h.dom.window.document.activeElement, black);
  key(h, black, 'Escape');
  assert.equal(h.view.element.querySelector<HTMLElement>('.score-screen-input')!.hidden, true);
  assert.equal(h.control('Note input').getAttribute('aria-pressed'), 'true');
  const canvas = h.view.element.querySelector<HTMLElement>('[data-canvas]')!;
  assert.equal(h.dom.window.document.activeElement, canvas);
  pick(h, 'Chord input');
  key(h, canvas, 'g'); await h.view.whenIdle();
  assert.deepEqual(notes(h).map(note => note.midiPitch), [67]);
});

const tunings = (values: string[]) => '<staff-details><staff-lines>' + values.length + '</staff-lines>' +
  values.map((step, i) => '<staff-tuning line="' + (i + 1) + '"><tuning-step>' + step[0] + '</tuning-step><tuning-octave>' + step[1] + '</tuning-octave></staff-tuning>').join('');
const capo = (fret: number) => '<capo>' + fret + '</capo></staff-details>';
const attributes = (tuning: string) => '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time>' +
  '<clef><sign>TAB</sign><line>3</line></clef>' + tuning + '</attributes>';
const rest = '<note><rest/><duration>4</duration><voice>1</voice><type>whole</type></note>';
for (const mode of ['written', 'concert'] as const) {
  test(`a chord key selects its exact sounding pitch beside a microtone in ${mode} view`, async t => {
    const initial = rangeBoundaryScore();
    const h = await scoreWorkspaceHarness(t, { ...initial, layouts: [{ id: 'solo', name: 'Solo', partIds: ['P'] }] });
    await h.view.whenIdle();
    if (mode === 'concert') {
      h.view.element.querySelector<HTMLButtonElement>('[data-layout-id="solo"]')!.click();
      await h.view.whenIdle();
      pick(h, 'Concert pitch', 'Score');
      await h.view.whenIdle();
      assert.equal(h.view.layoutId, 'solo');
    }
    assert.equal(h.view.pitchView, mode);
    await h.clickNote('edge');
    pick(h, 'Piano keyboard');
    pick(h, 'Chord input');
    const press = async () => { control(h, 'A♯3').click(); await h.view.whenIdle(); };
    await press();
    const chord = [...indexScoreView(h.editor.snapshot()).notes.values()].filter(note => note.view.pitch);
    assert.equal(chord.length, 3);
    const exact = chord.find(note => soundingPitchFraction(note.view.pitch!, note.transpose).equals(58));
    assert.ok(exact);
    await h.clickNote('edge');
    await press();
    const selected = Array.from(h.view.element.querySelectorAll('[data-note-id][aria-pressed=true]'), head => head.getAttribute('data-note-id'));
    assert.deepEqual(selected, [exact.view.id]);
    assert.equal(h.editor.snapshot().revision, 1);
    assert.equal(h.calls.length, 1);
    h.control('Undo').click();
    await h.view.whenIdle();
    assert.equal(h.editor.snapshot().xml, initial.xml);
  });
}

function tabScore(first: string, second = '') {
  return importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Strings</part-name></score-part></part-list><part id="P">' +
    '<measure number="1">' + attributes(first) + rest + '</measure>' +
    (second ? '<measure number="2"><attributes>' + second + '</attributes>' + rest + '</measure>' : '') +
    '</part></score-partwise>');
}

test('fretboard reads each attack’s tuning and capo, and the keyboard leaves TAB string assignment to ScoreOwner', async t => {
  const h = await scoreWorkspaceHarness(t, tabScore(tunings(['C3', 'G3', 'C4', 'E4']) + capo(2), tunings(['F3', 'A3', 'D4']) + capo(1)));
  await h.view.whenIdle(); pick(h, 'Fretboard');
  change(h, 'cursor-beat', '4');
  const gate = Promise.withResolvers<void>(); h.setReplyGate(gate.promise);
  control(h, 'String 1, fret 0 (F♯4)').click();
  control(h, 'String 2, fret 2 (E4)').click();
  gate.resolve(); await h.view.whenIdle();
  assert.deepEqual(notes(h).map(note => [note.at, note.tab, note.midiPitch]), [
    ['3', { string: 1, fret: 0 }, 66], ['4', { string: 2, fret: 2 }, 60],
  ]);
  control(h, 'String 3, fret 0 (F♯3)');
  assert.equal(h.view.element.querySelector('[aria-label^="String 4, fret"]'), null);
  pick(h, 'Piano keyboard'); control(h, 'E4').click(); await h.view.whenIdle();
  assert.deepEqual(notes(h).map(note => [note.at, note.tab, note.midiPitch]).at(-1), ['5', { string: 1, fret: 1 }, 64]);
});

test('an unconfigured TAB staff offers no guessed fretboard input', async t => {
  const h = await scoreWorkspaceHarness(t, tabScore('<staff-details><staff-lines>4</staff-lines></staff-details>'));
  await h.view.whenIdle(); pick(h, 'Fretboard');
  assert.equal(h.view.element.querySelector('[aria-label^="String 1, fret"]'), null);
  assert.equal(h.calls.length, 0);
  assert.equal(h.editor.snapshot().revision, 0);
});

test('view changes and canceling entry retire screen clicks still awaiting canvas expansion', async t => {
  const h = await scoreWorkspaceHarness(t, blank());
  await h.view.whenIdle(); pick(h, 'Piano keyboard');
  const gate = Promise.withResolvers<void>(); h.setUnfoldGate(gate.promise);
  control(h, 'C4').click(); control(h, 'D4').click();
  pick(h, 'Concert pitch', 'Score');
  gate.resolve(); await h.view.whenIdle();
  assert.equal(h.view.pitchView, 'concert');
  assert.equal(h.calls.length, 0);
  h.control('Note input').click();
  const second = Promise.withResolvers<void>(); h.setUnfoldGate(second.promise);
  control(h, 'E4').click(); h.view.cancelDraft();
  second.resolve(); await h.view.whenIdle();
  assert.equal(h.calls.length, 0);
  assert.equal(h.editor.snapshot().revision, 0);
});

function clarinet() {
  return importScoreDocument(blank().xml.replace('</attributes>', '<key><fifths>2</fifths></key>' +
    '<transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes>'));
}

for (const view of ['written', 'concert'] as const) {
  test(`the screen keyboard preserves absolute pitch across an octave line in ${view} view`, async t => {
    const initial = clarinet(), editor = await createScoreEditor(initial);
    const position = { partId: 'P1', staff: 1, voice: '1', measureIndex: 0, offset: '0' };
    await editor.apply([{ type: 'insert-annotation', annotation: { kind: 'octave-shift', shift: 'down', size: 8,
      start: position, end: { ...position, offset: '1' }, placement: 'above' } }], 0);
    const h = await scoreWorkspaceHarness(t, initial, editor);
    await h.view.whenIdle();
    if (view === 'concert') { pick(h, 'Concert pitch', 'Score'); await h.view.whenIdle(); }
    pick(h, 'Piano keyboard');
    control(h, 'C4').click(); control(h, 'C♯4').click();
    await h.view.whenIdle();
    assert.deepEqual(notes(h).map(note => [note.pitch, note.midiPitch]), [
      [{ step: 'D', octave: 4 }, 60], [{ step: 'D', octave: 4, alter: 1 }, 61],
    ]);
    const midi = parseMidi(await exportScoreMidi(editor.snapshot()));
    assert.deepEqual(midi.tracks.flat().filter(event => event.type === 'noteOn').map(event => event.noteNumber), [60, 61]);
    h.control('Note input').click();
    await h.clickNote(notes(h)[0]!.id);
    const value = (name: string) => h.view.element.querySelector<HTMLInputElement>(`[name=${name}]`)!.value;
    assert.deepEqual([value('pitch'), value('octave')], [view === 'written' ? 'D' : 'C', '3']);
  });
}

test('screen keys use inherited tuplet timing and the separate rest input', async t => {
  const h = await scoreWorkspaceHarness(t, blank());
  await h.view.whenIdle();
  pick(h, 'Create tuplet…', 'Score');
  const form = h.view.element.querySelector<HTMLFormElement>('.score-tuplet-properties')!;
  form.requestSubmit(h.control('Create tuplet')); await h.view.whenIdle();
  pick(h, 'Piano keyboard');
  const first = control(h, 'C4');
  first.click(); control(h, 'D4').click(); await h.view.whenIdle();
  pick(h, 'Rest input');
  assert.equal(first.disabled, true);
  first.click();
  const canvas = h.view.element.querySelector<HTMLElement>('[data-canvas]')!;
  key(h, canvas, 'Enter');
  await h.view.whenIdle();
  assert.deepEqual(h.calls.map(({ revision }) => revision), [0, 1, 2, 3]);
  assert.deepEqual(notes(h).map(note => [note.at, note.duration, note.midiPitch]), [['0', '1/3', 60], ['1/3', '1/3', 62]]);
  assert.ok(inspectScoreDocument(h.editor.snapshot()).notes.some(note => note.kind === 'rest' && note.at === '2/3' && note.duration === '1/3'));
});

test('screen input follows explicit scoped insertion and undo', async t => {
  const h = await scoreWorkspaceHarness(t, blank());
  await h.view.whenIdle(); pick(h, 'Piano keyboard');
  control(h, 'D4').click(); control(h, 'E4').click(); await h.view.whenIdle();
  change(h, 'cursor-beat', '1'); pick(h, 'Current part'); h.control('Insert mode').click();
  control(h, 'C4').click(); await h.view.whenIdle();
  assert.deepEqual(notes(h).map(note => [note.at, note.midiPitch]), [['0', 60], ['1', 62], ['2', 64]]);
  const edit = h.calls[2]!.edits[0]!;
  assert.equal(edit.type === 'insert-event' && edit.insertion?.scope, 'part');
  h.control('Undo').click(); await h.view.whenIdle();
  assert.deepEqual(notes(h).map(note => [note.at, note.midiPitch]), [['0', 62], ['1', 64]]);
});

test('screen input routes from the project occurrence and the source view to the same selected source', async t => {
  const initial = clarinet(), project = appendScoreSource(initial, blank());
  const editor = await createScoreOwnerEditor(project);
  const [first, second] = project.sources;
  const otherBefore = editor.leaf(second!.id).xml;
  const snapshot = () => scoreWorkspaceState(editor);
  const receipts: Array<{ sourceId: string | undefined; pitchView: string | undefined }> = [];
  const h = await scoreWorkspaceHarness(t, initial, undefined, { workspace: snapshot(), actions: {
    async sourceView(id, _revision, pitchView, layoutId) { return scoreWorkspaceState(editor, id, pitchView, layoutId); },
    async edit(edits, revision, pitchView) {
      const sourceId = h.view.sourceId;
      receipts.push({ sourceId, pitchView });
      const result = await editor.apply(JSON.parse(JSON.stringify(edits)), revision, { ...(sourceId ? { sourceId } : {}), ...(pitchView ? { pitchView } : {}) });
      h.view.update(snapshot());
      return { ...scoreWorkspaceState(editor, sourceId, pitchView), edit: { selection: result.selection!, cursor: result.cursor! } };
    },
    async history() { assert.fail('No history command expected'); },
  } });
  await h.view.whenIdle(); pick(h, 'Piano keyboard');
  control(h, 'C4').click(); await h.view.whenIdle();
  change(h, 'score-source', first!.id); await h.view.whenIdle();
  pick(h, 'Concert pitch', 'Score'); await h.view.whenIdle();
  pick(h, 'Piano keyboard'); change(h, 'cursor-beat', '2');
  control(h, 'D4').click(); await h.view.whenIdle();
  assert.deepEqual(receipts, [{ sourceId: undefined, pitchView: 'written' }, { sourceId: first!.id, pitchView: 'concert' }]);
  assert.deepEqual(inspectScoreDocument(editor.leaf(first!.id)).notes.filter(note => note.pitch).map(note => [note.at, note.midiPitch]), [['0', 60], ['1', 62]]);
  assert.equal(editor.leaf(second!.id).xml, otherBefore);
});

test('queued piano keys follow the effective key signature at each attack', async t => {
  const score = importScoreDocument(blank().xml
    .replace('</attributes>', '<key><fifths>7</fifths></key></attributes>')
    .replace('<measure number="2">', '<measure number="2"><attributes><key><fifths>-7</fifths></key></attributes>'));
  const h = await scoreWorkspaceHarness(t, score);
  await h.view.whenIdle(); pick(h, 'Piano keyboard'); change(h, 'cursor-beat', '4');
  const gate = Promise.withResolvers<void>(); h.setReplyGate(gate.promise);
  control(h, 'C4').click(); control(h, 'B4').click();
  gate.resolve(); await h.view.whenIdle();
  assert.deepEqual(notes(h).map(note => [note.at, note.pitch, note.midiPitch]), [
    ['3', { step: 'B', octave: 3, alter: 1 }, 60], ['4', { step: 'C', octave: 5, alter: -1 }, 71],
  ]);
});

test('screen range controls change the sounding octave and visible fret window', async t => {
  const h = await scoreWorkspaceHarness(t, tabScore(tunings(['C3', 'G3', 'C4', 'E4']) + capo(2)));
  await h.view.whenIdle(); pick(h, 'Piano keyboard');
  control(h, 'Next octave').click(); control(h, 'C5').click(); await h.view.whenIdle();
  pick(h, 'Fretboard');
  control(h, 'Higher frets').click(); control(h, 'String 4, fret 8 (A♯3)').click(); await h.view.whenIdle();
  assert.deepEqual(notes(h).map(note => [note.at, note.midiPitch, note.tab]), [
    ['0', 72, { string: 1, fret: 6 }], ['1', 58, { string: 4, fret: 8 }],
  ]);
});


for (const [surface, first, second] of [
  ['Piano keyboard', 'C4', 'D4'],
  ['Fretboard', 'String 2, fret 0 (C4)', 'String 2, fret 2 (D4)'],
] as const) test(`${surface} rechecks the confirmed clef when the queue crosses a barline`, async t => {
  const score = tabScore(tunings(['C3', 'G3', 'C4', 'E4']) + capo(0), '<clef><sign>percussion</sign><line>2</line></clef>');
  const h = await scoreWorkspaceHarness(t, score);
  await h.view.whenIdle(); pick(h, surface); change(h, 'cursor-beat', '4');
  const gate = Promise.withResolvers<void>(); h.setReplyGate(gate.promise);
  control(h, first).click(); control(h, second).click();
  gate.resolve(); await h.view.whenIdle();
  assert.equal(control(h, second).disabled, true);
  assert.deepEqual(h.calls.map(({ revision }) => revision), [0]);
  assert.deepEqual(notes(h).map(({ at, midiPitch }) => [at, midiPitch]), [['3', 60]]);
});

test('screen input matches explicit key-step and key-alter before falling back to normal spelling', async t => {
  const score = importScoreDocument(blank().xml.replace('</attributes>', '<key><key-step>D</key-step>' +
    '<key-alter>-1</key-alter><key-step>G</key-step><key-alter>-1</key-alter></key></attributes>'));
  const h = await scoreWorkspaceHarness(t, score);
  await h.view.whenIdle(); pick(h, 'Piano keyboard');
  control(h, 'C♯4').click(); control(h, 'F♯4').click(); control(h, 'D♯4').click(); await h.view.whenIdle();
  assert.deepEqual(notes(h).map(({ pitch, midiPitch }) => [pitch, midiPitch]), [
    [{ step: 'D', octave: 4, alter: -1 }, 61],
    [{ step: 'G', octave: 4, alter: -1 }, 66],
    [{ step: 'D', octave: 4, alter: 1 }, 63],
  ]);
});

test('closing screen entry from the input menu restores canvas shortcuts', async t => {
  const h = await scoreWorkspaceHarness(t, blank());
  await h.view.whenIdle(); pick(h, 'Piano keyboard'); pick(h, 'Piano keyboard');
  const canvas = h.view.element.querySelector<HTMLElement>('[data-canvas]')!;
  assert.equal(h.dom.window.document.activeElement, canvas);
  key(h, canvas, 'g'); await h.view.whenIdle();
  assert.deepEqual(notes(h).map(({ at, midiPitch }) => [at, midiPitch]), [['0', 67]]);
});
