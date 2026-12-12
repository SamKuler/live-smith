import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { routedPitchedMidi, routedPitchedXml, routedTabXml } from '../../score/support/pitched-instrument-input.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

type Harness = Awaited<ReturnType<typeof scoreWorkspaceHarness>>;
const field = (h: Harness) => h.view.element.querySelector<HTMLSelectElement>('[name=note-instrument]')!;
const shown = (h: Harness) => !field(h).closest('label')!.hidden;
function choose(h: Harness, id: string) {
  field(h).value = id;
  field(h).dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
}
function menu(h: Harness, name: string) {
  const panel = h.view.element.querySelector('[role=menu][aria-label="Input"]')!;
  (panel.previousElementSibling as HTMLButtonElement).click();
  const item = [...panel.querySelectorAll('button')].find(button => button.textContent === name);
  assert.ok(item, name); item.click();
}

test('shared workspace uses one instrument choice for staff mouse, letter and chord entry', async t => {
  const h = await scoreWorkspaceHarness(t, importScoreDocument(routedPitchedXml));
  await h.view.whenIdle();

  await h.clickNote('gap');
  h.control('Note input').click();
  h.view.element.querySelector<HTMLButtonElement>('button[aria-label="Quarter"]')!.click();
  const dots = h.view.element.querySelector<HTMLSelectElement>('[name=dots]')!;
  dots.value = '0'; dots.dispatchEvent(new h.dom.window.Event('change', {bubbles:true}));
  assert.equal(shown(h), true);
  assert.deepEqual([...field(h).options].slice(1).map(option => [option.value, option.text]), [
    ['Cl', 'Woodwind (Cl)'], ['Fl', 'Woodwind (Fl)'],
  ]);
  const before = h.editor.snapshot();
  await h.key('d');
  assert.deepEqual(h.editor.snapshot(), before);
  assert.equal(h.calls.length, 0);
  assert.equal(h.dom.window.document.activeElement, field(h));
  choose(h, 'Fl');
  await h.key('d');
  assert.equal(h.editor.snapshot().revision, 1);
  assert.equal(field(h).value, 'Fl');
  choose(h, 'Cl');
  h.interactions().entry!.commit({ partId: 'P', staff: 1, measureIndex: 0, offset: '3', kind: 'pitched', pitch: { step: 'A', octave: 4 } });
  await h.view.whenIdle();
  assert.equal(h.editor.snapshot().revision, 2);
  assert.equal(shown(h), false);
  await h.key('b');
  assert.equal(h.editor.snapshot().revision, 3);
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.id === 'cl-two')?.instrumentId, 'Cl');
  h.control('Note input').click();
  await h.clickNote('fl-chord');
  menu(h, 'Add chord tone');
  assert.equal(shown(h), true);
  assert.equal(field(h).value, 'Fl');
  await h.key('f');
  const midi = await routedPitchedMidi(h.editor.snapshot());
  assert.deepEqual(midi.notes.filter(([at,channel,pitch]) =>
    (at === 1 && channel === 1 && pitch === 62) || (at === 3 && channel === 0 && pitch === 69) || (at === 4 && channel === 1 && pitch === 71) ||
    (at === 0 && channel === 1 && pitch === 65)), [[0,1,65], [1,1,62], [3,0,69], [4,1,71]]);
  assert.ok(midi.notes.some(note => note[0] === 4 && note[1] === 0 && note[2] === 69));
});

test('mouse landing on a different staff cannot reuse a choice, and insert-time plus the screen piano use the new lane', async t => {
  const h = await scoreWorkspaceHarness(t, importScoreDocument(routedPitchedXml));
  await h.view.whenIdle();

  await h.clickNote('gap');
  h.control('Note input').click();
  choose(h, 'Cl');
  h.interactions().entry!.commit({ partId: 'P', staff: 2, measureIndex: 0, offset: '2', kind: 'pitched', pitch: { step: 'A', octave: 3 } });
  await h.view.whenIdle();
  assert.equal(h.calls.length, 0);
  assert.equal(shown(h), true);
  assert.equal(field(h).value, '');
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-staff]')!.value, '2');
  h.control('Insert mode').click();
  menu(h, 'Piano keyboard');
  choose(h, 'Fl');
  h.view.element.querySelector<HTMLButtonElement>('.score-screen-input [aria-label="C4"]')!.click();
  await h.view.whenIdle();
  assert.equal(h.editor.snapshot().revision, 1);
  assert.equal(field(h).value, 'Fl');
  const lower = inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.midiPitch === 60 && note.staff === 2);
  assert.deepEqual([lower?.at, lower?.instrumentId], ['2', 'Fl']);
  assert.deepEqual((await routedPitchedMidi(h.editor.snapshot())).notes.filter(note => note[0] === 2), [[2,1,60]]);

  choose(h, 'Cl');
  await h.editor.apply([{ type: 'set-part-name', partId: 'Q', name: 'Keyboard' }], 1);
  h.view.update(h.snapshot()); await h.view.whenIdle();
  assert.equal(field(h).value, '');
  await h.key('e');
  assert.equal(h.editor.snapshot().revision, 2);
  await h.clickNote('piano-gap');
  assert.equal(shown(h), false);
  await h.key('e');
  assert.equal(h.editor.snapshot().revision, 3);
});
test('canvas TAB and fretboard keep physical positions separate from the chosen MIDI instruments', async t => {
  const h = await scoreWorkspaceHarness(t, importScoreDocument(routedTabXml));
  await h.view.whenIdle();
  await h.clickNote('lower-gap');
  h.control('Note input').click();
  h.view.element.querySelector<HTMLButtonElement>('button[aria-label="Quarter"]')!.click();
  choose(h, 'Cl');
  h.interactions().entry!.commit({ partId: 'P', staff: 2, measureIndex: 0, offset: '1', kind: 'tab', string: 1, fret: 3 });
  await h.view.whenIdle();
  assert.equal(h.editor.snapshot().revision, 1);
  assert.equal(field(h).value, 'Cl');
  menu(h, 'Fretboard');
  choose(h, 'Fl');
  h.view.element.querySelector<HTMLButtonElement>('.score-screen-input [aria-label="String 2, fret 3 (D4)"]')!.click();
  await h.view.whenIdle();
  assert.equal(h.editor.snapshot().revision, 2);
  const entered = inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched' && note.staff === 2);
  assert.deepEqual(entered.map(note => [note.at, note.tab, note.instrumentId]), [
    ['1', {string:1,fret:3}, 'Cl'], ['2', {string:2,fret:3}, 'Fl'],
  ]);
  assert.deepEqual((await routedPitchedMidi(h.editor.snapshot())).notes.filter(note => note[0] === 1 || note[0] === 2), [[1,0,67], [2,1,62]]);
});

test('selection properties use the same instrument chooser when converting pitched and TAB rests', async t => {
  const h = await scoreWorkspaceHarness(t, importScoreDocument(routedTabXml));
  await h.view.whenIdle();
  await h.clickNote('gap');
  assert.equal(shown(h), true);
  const pitch = h.view.element.querySelector<HTMLSelectElement>('[name=pitch]')!;
  pitch.value = 'D'; pitch.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  await h.view.whenIdle();
  assert.equal(h.calls.length, 0);
  assert.equal(h.dom.window.document.activeElement, field(h));
  choose(h,'Fl');
  assert.equal(h.control('Apply').hidden, false);
  h.control('Apply').click();
  await h.view.whenIdle();
  assert.equal(shown(h), false);
  await h.clickNote('lower-gap');
  assert.equal(shown(h), true);
  assert.equal(field(h).value, '');
  choose(h,'Cl');
  const fret = h.view.element.querySelector<HTMLInputElement>('[name=fret]')!;
  fret.value = '3'; fret.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  await h.view.whenIdle();
  assert.equal(h.editor.snapshot().revision, 2);
  const converted = inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.id === 'gap' || note.id === 'lower-gap');
  assert.deepEqual(converted.map(note => [note.id,note.duration,note.midiPitch,note.instrumentId,note.tab]), [
    ['gap','3',62,'Fl',undefined], ['lower-gap','4',67,'Cl',{string:1,fret:3}],
  ]);
  assert.deepEqual((await routedPitchedMidi(h.editor.snapshot())).notes.filter(note => note[2] === 62), [[1,1,62]]);
  h.control('Undo').click();
  await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.id === 'lower-gap')?.kind, 'rest');
});

test('an assigned rest converts through the original pitch and TAB fields without a selector', async t => {
  const xml = routedTabXml.replace('id="gap"><rest/><duration>3</duration>', 'id="gap"><rest/><duration>3</duration><instrument id="Fl"/>')
    .replace('id="lower-gap"><rest measure="yes"/><duration>4</duration>', 'id="lower-gap"><rest measure="yes"/><duration>4</duration><instrument id="Cl"/>');
  const h = await scoreWorkspaceHarness(t, importScoreDocument(xml));
  await h.view.whenIdle();
  await h.clickNote('gap');
  assert.equal(shown(h),false);
  const pitch = h.view.element.querySelector<HTMLSelectElement>('[name=pitch]')!;
  pitch.value = 'D'; pitch.dispatchEvent(new h.dom.window.Event('change', {bubbles:true}));
  await h.view.whenIdle();
  await h.clickNote('lower-gap');
  assert.equal(shown(h),false);
  const fret = h.view.element.querySelector<HTMLInputElement>('[name=fret]')!;
  fret.value = '3'; fret.dispatchEvent(new h.dom.window.Event('change', {bubbles:true}));
  await h.view.whenIdle();
  const notes = inspectScoreDocument(h.editor.snapshot()).notes.filter(note=>['gap','lower-gap'].includes(note.id));
  assert.deepEqual(notes.map(note=>[note.id,note.instrumentId,note.midiPitch]), [['gap','Fl',62],['lower-gap','Cl',67]]);
  assert.deepEqual(h.calls.map(call=>call.edits[0]!.type), ['set-pitch','set-tab']);
});

test('continuous entry keeps the chosen instrument through local broadcasts and clears it on undo', async t => {
  const h = await scoreWorkspaceHarness(t, importScoreDocument(routedPitchedXml));
  await h.view.whenIdle();
  await h.clickNote('lower-gap');
  h.control('Note input').click();
  h.view.element.querySelector<HTMLButtonElement>('button[aria-label="Quarter"]')!.click();
  h.pushBeforeReply();
  field(h).focus();
  choose(h, 'Fl');
  const canvas = h.view.element.querySelector<HTMLElement>('[data-canvas]')!;
  assert.equal(h.dom.window.document.activeElement, canvas);
  await h.key('c');
  assert.equal(field(h).value, 'Fl');
  await h.key('d');
  choose(h, 'Cl');
  await h.key('e');
  const notes = () => inspectScoreDocument(h.editor.snapshot()).notes
    .filter(note => note.staff === 2 && note.kind === 'pitched').map(note => [note.at, note.pitch?.step, note.instrumentId]);
  assert.deepEqual(notes(), [['0','C','Fl'], ['1','D','Fl'], ['2','E','Cl']]);
  h.control('Undo').click();
  await h.view.whenIdle();
  assert.equal(field(h).value, '');
  await h.key('f');
  assert.equal(h.calls.length, 3);
  assert.deepEqual(notes(), [['0','C','Fl'], ['1','D','Fl']]);
});

test('a compact linked staff writes the selected instrument and voice to its native lower staff', async t => {
  const document = importScoreDocument(routedPitchedXml);
  document.layouts = [{id:'desk', name:'Desk', partSelections:[{partId:'P',staves:[{staff:2,voices:['3']}]}]}];
  const h = await scoreWorkspaceHarness(t, document, undefined, { locale:'zh-CN' });
  await h.view.whenIdle();
  h.view.element.querySelector<HTMLButtonElement>('[data-layout-id=desk]')!.click();
  await h.view.whenIdle();
  await h.clickNote('lower-gap');
  h.control('Note input').click();
  await h.key('d');
  assert.equal(h.calls.length, 0);
  assert.equal(field(h).selectedOptions[0]!.text, '选择乐器');
  assert.equal(h.view.element.querySelector('.score-error')!.textContent, '请为这个音符选择乐器。');
  choose(h, 'Fl');
  await h.key('d');
  assert.equal(h.calls.length, 1);
  const note = inspectScoreDocument(h.editor.snapshot()).notes.find(item => item.pitch?.step === 'D')!;
  assert.deepEqual([note.partId,note.staff,note.voice,note.instrumentId], ['P',2,'3','Fl']);
  assert.equal(inspectScoreDocument({xml:h.renderedXml()}).notes.find(item => item.id === note.id)?.staff, 1);
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(item => item.id === 'cl-one')?.instrumentId, 'Cl');
});

test('queued notes capture the instrument when the gesture starts', async t => {
  const h = await scoreWorkspaceHarness(t, importScoreDocument(routedPitchedXml));
  await h.view.whenIdle();
  await h.clickNote('lower-gap');
  h.control('Note input').click();
  h.view.element.querySelector<HTMLButtonElement>('button[aria-label="Quarter"]')!.click();
  const hold = Promise.withResolvers<void>();
  h.setGate(hold.promise);
  choose(h, 'Cl');
  const first = h.key('d');
  choose(h, 'Fl');
  const second = h.key('e');
  choose(h, 'Cl');
  hold.resolve();
  await Promise.all([first, second]);
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.staff === 2 && note.kind === 'pitched')
    .map(note => [note.at,note.pitch?.step,note.instrumentId]), [['0','D','Cl'],['1','E','Fl']]);
  assert.equal(field(h).value, 'Cl');
});

test('jumping to an occupied beat follows its instrument for the next queued notes', async t => {
  const h = await scoreWorkspaceHarness(t, importScoreDocument(routedPitchedXml));
  await h.view.whenIdle();
  await h.clickNote('gap');
  h.control('Note input').click();
  h.view.element.querySelector<HTMLButtonElement>('button[aria-label="Quarter"]')!.click();
  const dots = h.view.element.querySelector<HTMLSelectElement>('[name=dots]')!;
  dots.value = '0'; dots.dispatchEvent(new h.dom.window.Event('change', {bubbles:true}));
  choose(h, 'Cl');
  const hold = Promise.withResolvers<void>();
  h.setGate(hold.promise);
  h.interactions().entry!.commit({partId:'P', staff:1, measureIndex:1, offset:'0', kind:'pitched', pitch:{step:'D', octave:5}});
  const next = h.key('e');
  hold.resolve();
  await next;
  assert.equal(field(h).value, 'Fl');
  await h.key('f');
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes
    .filter(note => note.measureIndex === 1 && note.staff === 1 && note.voice === '1' && note.kind === 'pitched')
    .map(note => [note.at,note.pitch?.step,note.instrumentId]), [['4','D','Fl'],['5','E','Fl'],['6','F','Fl']]);
});

test('a chord uses the selected note as the default and allows a different instrument for each new tone', async t => {
  const h = await scoreWorkspaceHarness(t, importScoreDocument(routedPitchedXml));
  await h.view.whenIdle();
  await h.clickNote('cl-one');
  menu(h, 'Add chord tone');
  assert.equal(field(h).value, 'Cl');
  choose(h, 'Fl');
  await h.key('f');
  choose(h, 'Cl');
  await h.key('a');
  const chord = inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.partId === 'P' && note.at === '0' && note.voice === '1');
  assert.deepEqual(chord.map(note => [note.pitch?.step,note.instrumentId]).sort(), [['A','Cl'],['C','Cl'],['E','Fl'],['F','Fl']]);
  const midi = await routedPitchedMidi(h.editor.snapshot());
  assert.ok(midi.notes.some(([at,channel,pitch]) => at === 0 && channel === 1 && pitch === 65));
  assert.ok(midi.notes.some(([at,channel,pitch]) => at === 0 && channel === 0 && pitch === 69));
});

test('a percussion clef with pitched instruments uses the actual pitch input mode', async t => {
  const document = importScoreDocument(routedPitchedXml.replace('<sign>G</sign>', '<sign>percussion</sign>'));
  const h = await scoreWorkspaceHarness(t, document);
  await h.view.whenIdle();
  await h.clickNote('gap');
  h.control('Note input').click();
  await h.key('d');
  assert.equal(h.calls.length, 0);
  assert.equal(shown(h), true);
  choose(h, 'Fl');
  await h.key('d');
  assert.ok((await routedPitchedMidi(h.editor.snapshot())).notes.some(([at,channel,pitch]) => at === 1 && channel === 1 && pitch === 62));
});

test('a timed drum change narrows both chord and Copy to instrument choices at the destination beat', async t => {
  const document = importScoreDocument(routedPitchedXml.replace('<midi-program>75</midi-program>', '<midi-unpitched>39</midi-unpitched>'));
  const h = await scoreWorkspaceHarness(t, document);
  await h.view.whenIdle();
  await h.clickNote('cl-one');
  menu(h, 'Add chord tone');
  assert.deepEqual([...field(h).options].map(item => item.value), ['', 'Cl', 'Fl']);
  h.control('Note input').click();
  await h.clickNote('cl-one');
  h.control('Copy to…').click();
  const instrument = h.view.element.querySelector<HTMLSelectElement>('[name=transform-instrument-0]')!;
  assert.deepEqual([...instrument.options].map(item => item.value), ['', 'Cl', 'Fl']);
  instrument.value = 'Fl';
  const beat = h.view.element.querySelector<HTMLInputElement>('[name=transform-beat]')!;
  beat.value = '2'; beat.dispatchEvent(new h.dom.window.Event('change', {bubbles:true}));
  assert.deepEqual([...instrument.options].map(item => item.value), ['', 'Cl']);
  assert.equal(instrument.value, '');
  h.view.element.querySelector<HTMLButtonElement>('.score-transform-properties button[data-label=Apply]')!.click();
  await h.view.whenIdle();
  const copied = inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.at === '1' && note.voice === '1' && note.partId === 'P');
  assert.equal(copied?.instrumentId, 'Cl');
});

test('Copy to checks all selected onsets and permits remapping a pitch whose former instrument becomes a drum', async t => {
  const changed = routedPitchedXml.replace('<midi-program>75</midi-program>', '<midi-unpitched>39</midi-unpitched>');
  const h = await scoreWorkspaceHarness(t, importScoreDocument(changed));
  await h.view.whenIdle();
  await h.clickNote('other-voice');
  h.control('Copy to…').click();
  const instrument = h.view.element.querySelector<HTMLSelectElement>('[name=transform-instrument-0]')!;
  const beat = h.view.element.querySelector<HTMLInputElement>('[name=transform-beat]')!;
  beat.value = '2'; beat.dispatchEvent(new h.dom.window.Event('change', {bubbles:true}));
  assert.equal(instrument.closest('label')!.hidden, false);
  assert.deepEqual([...instrument.options].map(item => item.value), ['', 'Cl']);
  instrument.value = 'Cl';
  h.view.element.querySelector<HTMLButtonElement>('.score-transform-properties button[data-label=Apply]')!.click();
  await h.view.whenIdle();
  const copy = inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.at === '1' && note.voice === '2' && note.partId === 'P')!;
  assert.equal(copy.instrumentId, 'Cl');
  await h.clickNote(copy.id);
  await h.clickNote('other-voice', {ctrlKey:true});
  h.control('Copy to…').click();
  const multiple = h.view.element.querySelector<HTMLSelectElement>('[name=transform-instrument-0]')!;
  assert.deepEqual([...multiple.options].map(item => item.value), ['', 'Cl']);
});
