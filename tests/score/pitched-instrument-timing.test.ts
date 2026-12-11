import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseMidi } from 'midi-file';
import { inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { MidiOutputLimitation } from '../../src/score/midi-output-limitation.js';
import { appendElement, child, parseMusicXml, serializeMusicXml } from '../../src/score/xml.js';
import { routedClipPitchedScore } from './support/pitched-instrument-input.js';

async function scoreWithTimingIssue(channel: number, issue: 'previous' | 'following' | 'attack' | 'release') {
  const document = await routedClipPitchedScore(), xml = parseMusicXml(document.xml);
  const head = inspectScoreDocument(document).notes.find(note => note.kind === 'pitched')!;
  document.layouts = [{id:'winds',name:'Winds',partIds:[head.partId]}];
  const root = xml.documentElement!, declarations = child(root,'part-list')!;
  for (const [index,definition] of Array.from(declarations.getElementsByTagName('midi-instrument')).entries())
    definition.insertBefore(appendElement(definition,'midi-channel',String(index + 1)),definition.firstChild);
  const violin = appendElement(declarations,'score-part');
  violin.setAttribute('id','violin');
  appendElement(violin,'part-name','Violin');
  const instrument = appendElement(violin,'score-instrument');
  instrument.setAttribute('id','strings');
  appendElement(instrument,'instrument-name','Strings');
  const route = appendElement(violin,'midi-instrument');
  route.setAttribute('id','strings');
  appendElement(route,'midi-channel',String(channel));
  appendElement(route,'midi-program','74');
  const part = appendElement(root,'part');
  part.setAttribute('id','violin');
  const bar = appendElement(part,'measure');
  bar.setAttribute('number','1');
  appendElement(appendElement(bar,'attributes'),'divisions','1');
  function addNote(grace?: 'previous' | 'following') {
    const note = appendElement(bar,'note');
    note.setAttribute('id',grace ? 'ornament' : 'held');
    if (grace) appendElement(note,'grace').setAttribute('steal-time-' + grace,'20');
    const pitch = appendElement(note,'pitch');
    appendElement(pitch,'step',grace ? 'B' : 'G');
    appendElement(pitch,'octave','4');
    if (!grace) appendElement(note,'duration','4');
    appendElement(note,'voice','1');
    appendElement(note,'type',grace ? 'eighth' : 'whole');
    return note;
  }
  if (issue === 'previous') addNote('previous');
  const held = addNote();
  if (issue === 'following') addNote('following');
  if (issue === 'attack') held.setAttribute('attack','-1');
  if (issue === 'release') held.setAttribute('release','-4');
  document.xml = serializeMusicXml(xml);
  const from = {partId:head.partId,staff:head.staff,voice:head.voice};
  const edit = {type:'transform-events' as const,mode:'copy' as const,noteIds:[head.id],anchorNoteId:head.id,
    target:{partId:head.partId,measureIndex:0,offset:'2'},lanes:[{from,to:{...from,instrumentId:'Fl'}}]};
  return {document,edit};
}

for (const [issue, failure] of [
  ['previous','missing previous grace donor'],
  ['following','missing following grace donor'],
  ['attack','negative attack time'],
  ['release','collapsed release time'],
] as const) {
  test(`a ${failure} on another receiver leaves the recorded part editable`, async () => {
    const {document,edit} = await scoreWithTimingIssue(8,issue);
    const editor = await createScoreEditor(document);
    await assert.rejects(exportScoreMidi(document), MidiOutputLimitation);
    const after = await editor.apply([edit],0);
    await assert.rejects(exportScoreMidi(after.document), MidiOutputLimitation);
    const winds = parseMidi(await exportScoreMidi(after.document,{layoutId:'winds'}));
    assert.deepEqual(winds.tracks.flat().flatMap(event => event.type === 'noteOn' ? [[event.channel,event.noteNumber,event.velocity]] : []).sort(),
      [[0,60,83],[1,60,83]]);
  });
  test(`a ${failure} on the target receiver blocks reassignment and preserves history`, async () => {
    const {document,edit} = await scoreWithTimingIssue(2,issue);
    const editor = await createScoreEditor(document);
    const before = editor.snapshot();
    await assert.rejects(editor.apply([edit],0), issue === 'previous' || issue === 'following' ? /Grace playback/ : /invalid endpoint/);
    assert.deepEqual(editor.snapshot(),before);
    assert.equal(editor.canUndo,false);
    assert.equal(editor.canRedo,false);
  });
}
