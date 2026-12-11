import assert from 'node:assert/strict';
import test from 'node:test';
import { importClipScore } from '../../src/score/clip-source.js';
import { parseScoreClipboard } from '../../src/score/clipboard-validation.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { pasteLeafScoreClipboard } from '../../src/score/leaf-transaction.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { projectFromLeaf } from '../../src/score/project.js';
import { importMidiScore } from '../../src/score/midi.js';
import { appendElement, parseMusicXml, serializeMusicXml } from '../../src/score/xml.js';
import { midiBytes, noteTrack } from '../attachments/support/midi-test-helpers.js';
import { routedClipPitchedScore, routedPitchedMidi, routedPitchedXml } from './support/pitched-instrument-input.js';

async function mappedRecording(duration = 0.000028, pitch = 67) {
  const {document} = await importClipScore([{pitch, startTime:0, duration, velocity:83, releaseVelocity:29}],
    {title:'Flute', sourceEndBeat:4, grid:'1/16'});
  const id = inspectScoreDocument(document).notes.find(note => note.kind === 'pitched')!.id;
  const {text} = (await createScoreEditor(document)).prepareClipboard([id], id, 0);
  const destination = await routedClipPitchedScore();
  const partId = inspectScoreDocument(destination).parts[0]!.id;
  const lane = {partId, voice:'2', staff:1};
  const target = {...lane, measureIndex:0, offset:'1/16'};
  const lanes = [{lane:parseScoreClipboard(text).lanes[0]!.id, to:{...lane, instrumentId:'Fl'}}];
  return {destination, text, lane, target, lanes};
}

test('mapped recording paste and subsequent instrument moves keep the last playable document and history', async () => {
  // At 32760 ticks per beat the release rounds onto its attack only at offset 1/16.
  const {destination, text, lane, target, lanes} = await mappedRecording();
  const editor = await createScoreEditor(destination), before = editor.snapshot();
  const result = await editor.pasteClipboard(text, {...target, offset:'1/2'}, lanes, 0);
  const midi = await routedPitchedMidi(result.document);
  assert.deepEqual(midi.notes, [[0,0,60], [0.5,1,67]]);
  assert.ok(midi.stops.some(([at, channel, pitch]) => pitch === 67 && channel === 1 && at > 0.5));
  const anchor = result.selection[0]!;
  await assert.rejects(editor.apply([{type:'transform-events', mode:'move', noteIds:[anchor], anchorNoteId:anchor,
    target:{partId:target.partId, measureIndex:target.measureIndex, offset:target.offset},
    lanes:[{from:lane, to:{...lane, instrumentId:'Cl'}}]}], 1), /collapses a positive note duration/);
  assert.deepEqual(editor.snapshot(), result.document);
  const undone = await editor.undo(1);
  assert.deepEqual(undone, {...before, revision:2});
  await assert.rejects(editor.pasteClipboard(text, target, lanes, 2), /collapses a positive note duration/);
  assert.deepEqual(editor.snapshot(), undone);
  assert.equal(editor.canUndo, false);
  assert.deepEqual(await routedPitchedMidi(await editor.redo(2)), midi);
});

test('the receiving project checks a mapped clipboard recording only within its played windows', async () => {
  const {destination, text, target, lanes} = await mappedRecording();
  assert.throws(() => pasteLeafScoreClipboard(destination, text, target, lanes), /collapses a positive note duration/);
  const project = projectFromLeaf(destination, {currentSourceId:'winds'});
  Object.assign(project.occurrences[0]!, {sourceStart:'1/4', sourceEnd:'1', repeatFrom:'1/4', playLength:'3/2'});
  const editor = await createScoreOwnerEditor(project), before = editor.snapshot();
  const {document} = await editor.pasteClipboard(text, target, lanes, project.revision, {sourceId:'winds'});
  assert.equal(document.version, 3);
  assert.ok(inspectScoreDocument(document.sources[0]!.document).notes.some(note => note.instrumentId === 'Fl' && note.midiPitch === 67));
  assert.deepEqual(await routedPitchedMidi(document), await routedPitchedMidi(before));
});

test('automatic clipboard routing protects a held pitch and allows its adjacent next attack', async () => {
  const make = async (duration: number) => (await importClipScore([{pitch:60, startTime:0, duration, velocity:85}],
    {title:'Keys', sourceEndBeat:4, grid:'1/16'})).document;
  const source = await make(1), destination = await make(2);
  const note = inspectScoreDocument(source).notes.find(value => value.kind === 'pitched')!;
  const {text} = (await createScoreEditor(source)).prepareClipboard([note.id], note.id, 0);
  const editor = await createScoreEditor(destination), before = editor.snapshot(), midi = await exportScoreMidi(before);
  const target = {partId:inspectScoreDocument(destination).parts[0]!.id, staff:1, voice:'2', measureIndex:0};
  await assert.rejects(editor.pasteClipboard(text, {...target, offset:'1'}, undefined, 0), /same-pitch note identities/);
  assert.deepEqual(editor.snapshot(), before);
  assert.equal(editor.canUndo, false);
  assert.deepEqual(await exportScoreMidi(editor.snapshot()), midi);
  const result = await editor.pasteClipboard(text, {...target, offset:'2'}, undefined, 0);
  const played = await routedPitchedMidi(result.document);
  assert.deepEqual(played.notes, [[0,0,60], [2,0,60]]);
  assert.deepEqual(played.stops, [[2,0,60], [3,0,60]]);
});

test('sounding a pasted cue uses its assigned instrument and checks conflicts only on activation', async () => {
  const {destination, text, lane} = await mappedRecording(0.5, 60);
  const target = {...lane, voice:'1', measureIndex:0, offset:'0'};
  for (const instrumentId of ['Cl', 'Fl']) {
    const editor = await createScoreEditor(destination);
    const cue = await editor.pasteClipboard(text, target, undefined, 0, {}, {instrumentId, label:'Winds'});
    assert.deepEqual((await routedPitchedMidi(cue.document)).notes, [[0,0,60]]);
    const activate = editor.apply([{type:'set-cue', noteId:cue.selection[0]!, enabled:false}], 1);
    if (instrumentId === 'Cl') {
      await assert.rejects(activate, /same-pitch note identities/);
      assert.deepEqual(editor.snapshot(), cue.document);
    } else {
      const next = await activate;
      assert.deepEqual((await routedPitchedMidi(next.document)).notes, [[0,0,60], [0,1,60]]);
      assert.deepEqual(await editor.undo(2), {...cue.document, revision:3});
    }
  }
});

test('reactivating a muted pasted recording checks the receiver before changing score history', async () => {
  const capture = async (muted: boolean) => (await importClipScore([{pitch:60, startTime:0, duration:1, velocity:85, muted}],
    {title:'Keys', sourceEndBeat:4, grid:'1/16'})).document;
  const source = await capture(true), destination = await capture(false);
  const note = inspectScoreDocument(source).notes.find(value => value.kind === 'pitched')!;
  const {text} = (await createScoreEditor(source)).prepareClipboard([note.id], note.id, 0);
  const editor = await createScoreEditor(destination), partId = inspectScoreDocument(destination).parts[0]!.id;
  const pasted = await editor.pasteClipboard(text, {partId, staff:1, voice:'2', measureIndex:0, offset:'0'}, undefined, 0);
  const noteId = pasted.selection[0]!;
  const unmute = {type:'set-note-playback', noteId, muted:false} as const;
  await assert.rejects(editor.apply([unmute], 1), /same-pitch note identities/);
  assert.deepEqual(editor.snapshot(), pasted.document);
  const heard = await editor.apply([unmute, {type:'set-pitch', noteId, pitch:{step:'E', octave:4}}], 1);
  assert.deepEqual((await routedPitchedMidi(heard.document)).notes, [[0,0,60], [0,0,64]]);
  assert.deepEqual(await editor.undo(2), {...pasted.document, revision:3});
});

test('a new independent instrument cannot change the program of a fixed recording through entry or paste', async () => {
  const {document} = await importMidiScore(midiBytes({tracks:[noteTrack()]}), {title:'MIDI', grid:'1/16'});
  const winds = await routedClipPitchedScore();
  const xml = winds.xml.replace('<midi-instrument id="Fl">', '<midi-instrument id="Fl"><midi-channel>1</midi-channel>');
  const editor = await createScoreEditor({...document, xml}), before = editor.snapshot();
  const {notes} = inspectScoreDocument(before), head = notes.find(note => note.kind === 'pitched')!;
  const lane = {partId:head.partId, staff:1, voice:'2'};
  const position = {...lane, measureIndex:0, offset:'1'};
  const input = {kind:'pitched', pitch:{step:'D', octave:4}, instrumentId:'Fl'} as const;
  const conflict = /conflicting shared MIDI channel state/;
  await assert.rejects(editor.apply([{type:'add-chord-note', noteId:head.id, input}], 0), conflict);
  await assert.rejects(editor.apply([{type:'insert-event', position, content:{kind:'chord', notes:[input]},
    duration:{value:'quarter', dots:0}}], 0), conflict);
  await assert.rejects(editor.apply([{type:'set-pitch', noteId:notes.find(note => note.kind === 'rest')!.id,
    pitch:input.pitch, instrumentId:'Fl'}], 0), conflict);
  const reader = await createScoreEditor(importScoreDocument(routedPitchedXml));
  const {text} = reader.prepareClipboard(['fl-two'], 'fl-two', 0);
  const mapping = [{lane:parseScoreClipboard(text).lanes[0]!.id, to:{...lane, instrumentId:'Fl'}}];
  await assert.rejects(editor.pasteClipboard(text, position, mapping, 0), conflict);
  assert.deepEqual(editor.snapshot(), before);
  assert.equal(editor.canUndo, false);
  assert.deepEqual(await exportScoreMidi(editor.snapshot()), await exportScoreMidi(before));
});

test('a new attack on a default instrument respects a pasted group on the same receiver', async () => {
  const {destination, lane, text, lanes} = await mappedRecording(1);
  const editor = await createScoreEditor(destination);
  const pasted = await editor.pasteClipboard(text, {...lane, measureIndex:0, offset:'1'},
    [{lane:lanes[0]!.lane, to:{...lane, instrumentId:'Cl'}}], 0);
  const enter = (instrumentId: string) => editor.apply([{type:'insert-event',
    position:{...lane, voice:'3', measureIndex:0, offset:'1'}, duration:{value:'quarter', dots:0},
    content:{kind:'chord', notes:[{kind:'pitched', pitch:{step:'G', octave:4}, instrumentId}]}}], 1);
  await assert.rejects(enter('Cl'), /same-pitch note identities/);
  assert.deepEqual(editor.snapshot(), pasted.document);
  const separate = await enter('Fl');
  assert.deepEqual((await routedPitchedMidi(separate.document)).notes, [[0,0,60], [1,0,67], [1,1,67]]);
});

for (const silence of ['written', 'inherited'] as const) test('raising the ' + silence + ' zero attack checks the recording on the receiving channel', async () => {
  const make = async (duration: number) => (await importClipScore([{pitch:60, startTime:0, duration, velocity:80}],
    {title:'Clip', grid:'1/16', sourceEndBeat:4})).document;
  const source = await make(1), destination = await make(2);
  const head = inspectScoreDocument(source).notes.find(note => note.kind === 'pitched')!;
  if (silence === 'written') {
    const xml = parseMusicXml(source.xml);
    xml.getElementById(head.id)!.setAttribute('dynamics', '0');
    source.xml = serializeMusicXml(xml);
  } else {
    const xml = parseMusicXml(destination.xml);
    const sounding = xml.getElementById(inspectScoreDocument(destination).notes.find(note => note.kind === 'pitched')!.id)!;
    const sound = appendElement(sounding.parentElement!, 'sound');
    sound.setAttribute('dynamics', '0');
    sounding.parentElement!.insertBefore(sound, sounding);
    sounding.setAttribute('dynamics', '100');
    destination.xml = serializeMusicXml(xml);
  }
  const {text} = (await createScoreEditor(source)).prepareClipboard([head.id], head.id, 0);
  const editor = await createScoreEditor(destination);
  const pasted = await editor.pasteClipboard(text, {partId:head.partId, staff:1, voice:'2', measureIndex:0, offset:'1'}, undefined, 0);
  const noteId = pasted.selection[0]!, bytes = await exportScoreMidi(pasted.document);
  assert.deepEqual((await routedPitchedMidi(pasted.document)).notes, [[0,0,60]]);
  const boost = {type:'set-note-velocity', noteId, velocity:85} as const;
  await assert.rejects(editor.apply([boost], 1), /same-pitch note identities/);
  if (silence === 'written') await assert.rejects(editor.apply([{...boost, velocity:null}], 1), /same-pitch note identities/);
  assert.deepEqual(editor.snapshot(), pasted.document);
  const quiet = await editor.apply([boost, {type:'set-note-playback', noteId, muted:true}], 1);
  assert.deepEqual(await exportScoreMidi(quiet.document), bytes);
  await assert.rejects(editor.apply([{type:'set-note-playback', noteId, muted:null}], 2), /same-pitch note identities/);
  assert.deepEqual(editor.snapshot(), quiet.document);
  const heard = await editor.apply([{type:'set-pitch', noteId, pitch:{step:'G',octave:4}},
    {type:'set-note-playback', noteId, muted:false}], 2);
  assert.deepEqual((await routedPitchedMidi(heard.document)).notes, [[0,0,60], [1,0,67]]);
});
