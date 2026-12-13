import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseMidi, writeMidi, type MidiEvent } from 'midi-file';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { appendScoreSource } from '../../src/score/project.js';
import { importMidiScore } from '../../src/score/midi.js';
import type { ScoreMidiControlQuery } from '../../src/score/midi-control-types.js';
import { applyMidiControlEdits, hasMidiTracks, inspectMidiControls } from '../../src/score/midi-controls.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { parseMidiPerformance, performanceNotes, writeMidiPerformance } from '../../src/score/midi-performance.js';
import { snapshotScoreDocument } from '../../src/score/snapshot.js';
import { ScoreError } from '../../src/score/types.js';
import { midiGroup } from './support/performance.js';

const editControls = (...args: Parameters<typeof applyMidiControlEdits>) => applyMidiControlEdits(...args).document;
const end = (deltaTime = 0): MidiEvent => ({ type: 'endOfTrack', deltaTime });
const on = (deltaTime = 0): MidiEvent => ({ type: 'noteOn', channel: 1, deltaTime, noteNumber: 60, velocity: 103 });
const off = (deltaTime = 480): MidiEvent => ({ type: 'noteOff', channel: 1, deltaTime, noteNumber: 60, velocity: 36 });
const cc = (value: number, deltaTime = 0, controllerType = 64): MidiEvent =>
  ({ type: 'controller', channel: 1, controllerType, value, deltaTime });
const port = (port: number, deltaTime = 0): MidiEvent => ({ type: 'portPrefix', port, deltaTime });
const program = (programNumber: number, deltaTime = 0): MidiEvent => ({ type: 'programChange', channel: 1, programNumber, deltaTime });
const bend = (value: number, deltaTime = 0): MidiEvent => ({ type: 'pitchBend', channel: 15, value, deltaTime });
const file = (...tracks: MidiEvent[][]) => Uint8Array.from(writeMidi({
  header: { format: tracks.length === 1 ? 0 : 1, ticksPerBeat: 480, numTracks: tracks.length }, tracks,
}));
const load = async (...tracks: MidiEvent[][]) => (await importMidiScore(file(...tracks), {title:'Control events'})).document;
const target = { groupId: 'midi', trackId: 'track-0' };
const insert = { ...target, type: 'insert-midi-control', channel: 2, tick: 0, control: {kind:'cc', controller:64, value:127} } as const;

test('inspection prefers the first musical track, filters before pagination and reads ports in raw event order', async () => {
  const document = await load(
    [{type:'setTempo', microsecondsPerBeat:500000, deltaTime:0}, end(960)],
    [{type:'trackName', text:' Cello ', deltaTime:0}, cc(127), port(7), bend(-8192), cc(12), port(0), cc(64,13),
      program(25), on(), off(), end()],
    [end()],
  );
  const view = inspectMidiControls(document, {});
  assert.deepEqual([view.groupId, view.trackId, view.offset, view.limit, view.total], ['midi','track-1',0,32,5]);
  assert.deepEqual(view.tracks.map(track => [track.index, track.name, track.ticksPerQuarterNote, track.endTick, track.channels]),
    [[1,'',480,960,[]],[2,'Cello',480,493,[2,16]],[3,'',480,0,[]]]);
  assert.equal(inspectMidiControls(document, target).total, 0);
  assert.deepEqual(view.events.map(({tick,port,channel,control}) => [tick,port,channel,control]), [
    [0,0,2,{kind:'cc',controller:64,value:127}],
    [0,7,16,{kind:'pitch-bend',value:-8192}],
    [0,7,2,{kind:'cc',controller:64,value:12}],
    [13,0,2,{kind:'cc',controller:64,value:64}],
    [13,0,2,{kind:'program-change',value:25}],
  ]);
  assert.deepEqual(inspectMidiControls(document, {tick: 13}).events, view.events.slice(3));
  assert.deepEqual(inspectMidiControls(document, {tick: 0, offset: 1, limit: 1}).events, [view.events[1]]);
  const page = inspectMidiControls(document, {channel:2,kind:'cc',controller:64,offset:1,limit:1});
  assert.equal(page.total, 3);
  assert.deepEqual(page.events, [view.events[2]]);
  assert.equal(inspectMidiControls(document, {channel:16,kind:'cc'}).total, 0);
  assert.equal(inspectMidiControls(document, {kind:'cc',controller:1}).total, 0);
  assert.deepEqual(inspectMidiControls(document, {offset:5}).events, []);
  assert.throws(() => inspectMidiControls(document, {kind:'cc',offset:4}), ScoreError);
});

test('native track scope excludes part-routed recordings and rejects invalid filters or incomplete addresses', async () => {
  const document = await load([end()]);
  assert.equal(hasMidiTracks(document), true);
  const routed = { ...document, groups: [{ ...midiGroup(document), routing:'part' as const }] };
  assert.equal(hasMidiTracks(routed), true);
  assert.deepEqual(inspectMidiControls(routed, {}).tracks.map(track => [track.notation, track.trackId]), [[true, 'P1']]);
  assert.throws(() => inspectMidiControls(routed, target), ScoreError);
  assert.throws(() => editControls(routed, [insert]), ScoreError);
  assert.equal(inspectMidiControls(document, {limit:64}).trackId, 'track-0');
  for (const query of [null, [], {start:1}, {groupId:'midi'}, {trackId:'track-0'}, {...target,groupId:'wrong'},
    {channel:0}, {channel:17}, {kind:'pressure'}, {controller:0}, {kind:'pitch-bend',controller:1}, {kind:'cc',controller:128},
    {offset:-1}, {offset:0.5}, {limit:0}, {limit:65}]) {
    assert.throws(() => inspectMidiControls(document, query as ScoreMidiControlQuery), ScoreError);
  }
});

test('raw export preserves bank order, exact ticks, both bend endpoints, opaque events and note pairs', async () => {
  const opaque: MidiEvent = { type:'sysEx', deltaTime:0, data:[0x43,0x15,0xf7] };
  const pressure: MidiEvent = { type:'channelAftertouch', channel:1, amount:13, deltaTime:0 };
  const document = await load([port(3), opaque, cc(4,17,0), program(8), on(), pressure, cc(32), bend(300,21), off(459), end(8)]);
  const before = inspectMidiControls(document, {});
  const [,patch,afterAttack,wheel] = before.events;
  const changed = editControls(document, [
    { ...insert, tick:17, beforeEventId:patch!.eventId, control:{kind:'cc',controller:32,value:117} },
    { ...insert, type:'update-midi-control', eventId:patch!.eventId, tick:17, control:{kind:'program-change',value:127} },
    { ...insert, type:'update-midi-control', eventId:afterAttack!.eventId, tick:17, control:{kind:'cc',controller:64,value:99} },
    { ...insert, type:'update-midi-control', eventId:wheel!.eventId, tick:41, channel:16, control:{kind:'pitch-bend',value:8191} },
    { ...insert, tick:505, channel:16, control:{kind:'pitch-bend',value:-8192} },
  ]);
  assert.equal(changed.revision, document.revision);
  assert.equal(changed.xml, document.xml);
  assert.deepEqual(changed.bindings, document.bindings);
  assert.deepEqual(inspectMidiControls(document, {}), before);
  const reopened = snapshotScoreDocument(changed), events = inspectMidiControls(reopened, {}).events;
  assert.deepEqual(events.map(value => value.eventId).filter(id => before.events.some(value => value.eventId === id)),
    before.events.map(value => value.eventId));
  assert.deepEqual(inspectMidiControls(changed, {}).events, events);
  const expected = file([port(3), opaque, cc(4,17,0), cc(117,0,32), program(127), on(), pressure, cc(99), bend(8191,24), off(456), bend(-8192,8), end()]);
  const bytes = await exportScoreMidi(reopened);
  assert.deepEqual(parseMidi(bytes), parseMidi(expected));
  const notes = performanceNotes(parseMidiPerformance(bytes));
  assert.deepEqual(notes.map(n => [n.port,n.channel,n.startTick,n.endTick,n.velocity,n.releaseVelocity]), [[3,2,17,497,103,36]]);
});

test('default insertion follows the final port and controls, before attacks; explicit reordering uses the anchor port', async () => {
  const document = await load([port(2), cc(1), port(7), program(2), on(), off(), end()]);
  const changed = editControls(document, [insert, {...insert, control:{kind:'program-change',value:98}}]);
  assert.deepEqual(parseMidi(await exportScoreMidi(changed)), parseMidi(file([port(2), cc(1), port(7), program(2), cc(127), program(98), on(), off(), end()])));
  const [first, second, third, last] = inspectMidiControls(changed, {}).events;
  const moved = editControls(changed, [
    {...insert, type:'update-midi-control', eventId:third!.eventId, beforeEventId:first!.eventId},
    {...target, type:'remove-midi-control', eventId:second!.eventId},
  ]);
  assert.deepEqual(inspectMidiControls(moved, {}).events.map(e => [e.eventId,e.port]), [[third!.eventId,2],[first!.eventId,2],[last!.eventId,7]]);
  assert.deepEqual(parseMidi(await exportScoreMidi(moved)), parseMidi(file([port(2), cc(127), cc(1), port(7), program(98), on(), off(), end()])));
});

test('equivalent batches preserve object identity and invalid event references roll back all tracks', async () => {
  const document = await load([cc(127), program(7), on(5), off(), end()], [cc(5,1), end()]);
  const [first, second] = inspectMidiControls(document, {}).events;
  const eventId = first!.eventId, update = {...insert, type:'update-midi-control' as const, eventId};
  assert.equal(editControls(document, [update]), document);
  assert.equal(editControls(document, [{...update, beforeEventId:second!.eventId}]), document);
  assert.equal(editControls(document, [{...update, channel:11},update]), document);
  const before = writeMidiPerformance(midiGroup(document).performance);
  const noteId = performanceNotes(midiGroup(document).performance)[0]!.id;
  for (const invalid of [
    {...insert, tick:486}, {...insert, trackId:'track-1', tick:2}, {...insert, beforeEventId:noteId, tick:5},
    {...insert, tick:1, beforeEventId:eventId}, {...update, beforeEventId:eventId},
    {...update, trackId:'track-1'}, {...update,eventId:noteId}, {...target,type:'remove-midi-control' as const,eventId:noteId},
  ]) {
    assert.throws(() => editControls(document, [insert, invalid]), ScoreError);
    assert.deepEqual(writeMidiPerformance(midiGroup(document).performance), before);
  }
});

test('FF20 associations survive an atomic replacement and prevent orphaning metadata or SysEx', async () => {
  const prefix: MidiEvent = {type:'channelPrefix',channel:3,deltaTime:0};
  const lyric: MidiEvent = {type:'lyrics',text:'Solo',deltaTime:11};
  const sysex: MidiEvent = {type:'sysEx',data:[3,1,0xf7],deltaTime:0};
  const document = await load([prefix, lyric, cc(9,3), sysex, on(), off(), end()]);
  const eventId = inspectMidiControls(document, {}).events[0]!.eventId;
  const remove = {...target, type:'remove-midi-control' as const, eventId};
  assert.throws(() => editControls(document, [{...insert,tick:3}]), ScoreError);
  assert.throws(() => editControls(document, [remove]), ScoreError);
  const replaced = editControls(document, [remove,{...insert,tick:12}]);
  assert.deepEqual(parseMidi(await exportScoreMidi(replaced)), parseMidi(file([prefix,lyric,cc(127,1),{...sysex,deltaTime:2},on(),off(),end()])));
});

test('removing the only control between two legal MIDI deltas rejects an unencodable gap', async () => {
  const document = await load([end()]);
  const bytes = Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:32767}, tracks:[[cc(10,0x0fffffff),end(1)]]}));
  midiGroup(document).performance = parseMidiPerformance(bytes);
  const eventId = inspectMidiControls(document, {}).events[0]!.eventId;
  assert.throws(() => editControls(document, [{...target,type:'remove-midi-control',eventId}]), ScoreError);
  assert.deepEqual(writeMidiPerformance(midiGroup(document).performance), bytes);
});

test('bank and program changes precede the addressed attack, even when other channels send later at the same tick', async () => {
  const modulation: MidiEvent = {type:'controller',channel:3,controllerType:1,value:30,deltaTime:0};
  const prior: MidiEvent = {type:'programChange',channel:3,programNumber:17,deltaTime:0};
  const source = await load([prior,on(),modulation,off(),end()]);
  const edited = editControls(source, [
    {...insert,control:{kind:'cc',controller:0,value:41}},
    {...insert,control:{kind:'cc',controller:32,value:13}},
    {...insert,control:{kind:'program-change',value:82}},
  ]);
  assert.deepEqual(parseMidi(await exportScoreMidi(edited)),
    parseMidi(file([prior,cc(41,0,0),cc(13,0,32),program(82),on(),modulation,off(),end()])));
});

test('insertion uses the destination prefix and respects note-only port overrides', async () => {
  const pressure: MidiEvent = {type:'channelAftertouch',channel:3,amount:30,deltaTime:0};
  const source = await load([port(8),on(),pressure,on(),off(),off(0),end()]);
  const {events} = midiGroup(source).performance.tracks[0]!;
  for (const index of [1,4]) {
    const note = events[index]!;
    assert.ok(note.kind === 'channel');
    note.notePort = 7;
  }
  const edited = editControls(snapshotScoreDocument(source), [insert]);
  const expected = file([port(8),port(7),on(),port(8),pressure,cc(127),on(),port(7,480),off(0),port(8),off(0),end()]);
  assert.deepEqual(parseMidi(writeMidiPerformance(midiGroup(edited).performance)), parseMidi(expected));
});

const sysexStart: MidiEvent = { type:'sysEx',deltaTime:0,data:[0x43,0x12] };
const sysexEnd: MidiEvent = { type:'endSysEx',deltaTime:24,data:[0x09,0xf7] };

test('controls cannot split a SysEx packet sequence on its physical port, including across tracks', async () => {
  const source = await load([port(3),sysexStart,sysexEnd,end()], [port(3),program(9,36),end()], [port(4),end(36)]);
  const trackId = 'track-1', eventId = inspectMidiControls(source, {...target, trackId}).events[0]!.eventId;
  for (const tick of [0,12,24]) {
    assert.throws(() => editControls(source, [{...insert,trackId,tick}]), ScoreError);
  }
  assert.throws(() => editControls(source, [{...insert,tick:12}]), ScoreError);
  assert.throws(() => editControls(source, [{...insert,type:'update-midi-control',trackId,eventId,tick:12,control:{kind:'pitch-bend',value:-40}}]), ScoreError);
  const edited = editControls(source, [{...insert,tick:24},{...insert,trackId:'track-2',tick:12}]);
  assert.deepEqual(parseMidi(await exportScoreMidi(edited)), parseMidi(file(
    [port(3),sysexStart,sysexEnd,cc(127),end()], [port(3),program(9,36),end()], [port(4),cc(127,12),end(24)],
  )));
});

test('standalone escapes and complete SysEx stay independent; existing interruptions allow value-only changes', async () => {
  const complete: MidiEvent = {type:'sysEx',deltaTime:0,data:[0x43,0x12,0xf7]};
  const escape: MidiEvent = {type:'endSysEx',deltaTime:24,data:[0xf8]};
  const separate = await load([complete,escape,end(24)]);
  const edited = editControls(separate, [{...insert,tick:8},{...insert,tick:32}]);
  assert.deepEqual(parseMidi(await exportScoreMidi(edited)), parseMidi(file([complete,cc(127,8),{...escape,deltaTime:16},cc(127,8),end(16)])));
  const interrupted = await load([sysexStart,cc(48,1),sysexEnd,end(25)]);
  const eventId = inspectMidiControls(interrupted, {}).events[0]!.eventId;
  const accepted = editControls(interrupted, [{...insert,type:'update-midi-control',eventId,tick:1},{...insert,tick:50}]);
  assert.deepEqual(parseMidi(await exportScoreMidi(accepted)), parseMidi(file([sysexStart,cc(127,1),sysexEnd,cc(127,25),end()])));
});

test('packet order survives multi-packet messages and same-tick reordering even when array indices match', async () => {
  const continuation: MidiEvent = {type:'endSysEx',deltaTime:10,data:[0x11,0x22]};
  const source = await load([cc(8),cc(127),sysexStart,program(12),continuation,sysexEnd,end()]);
  const [first,second,anchor] = inspectMidiControls(source, {}).events;
  assert.throws(() => editControls(source, [
    {...target,type:'remove-midi-control',eventId:first!.eventId},
    {...insert,type:'update-midi-control',eventId:second!.eventId,beforeEventId:anchor!.eventId},
  ]), ScoreError);
  assert.throws(() => editControls(source, [{...insert,tick:29}]), ScoreError);
  const beforePacket = editControls(source, [{...insert,beforeEventId:first!.eventId}]);
  assert.deepEqual(parseMidi(await exportScoreMidi(beforePacket)), parseMidi(file([cc(127),cc(8),cc(127),sysexStart,program(12),continuation,sysexEnd,end()])));
});

test('a source edit is checked against packet timing in the project before publication', async () => {
  const device = await load([sysexStart,sysexEnd,end(1896)]);
  const notes = await load([on(48),off(),end(1392)]);
  const project = appendScoreSource(device, notes);
  const scope = {sourceId:project.sources[1]!.id};
  const editor = await createScoreOwnerEditor(project);
  const original = await exportScoreMidi(editor.snapshot());
  await assert.rejects(editor.apply([{...insert,tick:12}], 0, scope), {code:'invalid-edit'});
  assert.equal(editor.canUndo, false);
  assert.deepEqual(await exportScoreMidi(editor.snapshot()), original);
  const safe = await editor.apply([{...insert,tick:25}], 0, scope);
  const {tracks} = parseMidi(await exportScoreMidi(safe.document));
  assert.deepEqual(tracks.flatMap(track => track.filter(event => event.type === 'controller').map(event => event.value)), [127]);
});

test('admission checks only newly placed sends, matching project ports and net changes after the full batch', async () => {
  const device = await load([port(5),sysexStart,sysexEnd,end(1896)]);
  const notes = await load([port(5),cc(48,12),on(36),off(),end(1392)]);
  const project = appendScoreSource(device, notes);
  const editor = await createScoreOwnerEditor(project);
  const scope = {sourceId:project.sources[1]!.id};
  const eventId = editor.inspectMidiControls({},scope).events[0]!.eventId;
  const update = {...insert,type:'update-midi-control' as const,eventId,tick:12};
  const result = await editor.apply([update],0,scope);
  assert.equal(result.document.revision, 1);
  await assert.rejects(editor.apply([{...update,tick:13}],1,scope), {code:'invalid-edit'});
  await editor.apply([{...update,tick:28},update,{...insert,tick:30,channel:3}],1,scope);
  assert.deepEqual(editor.inspectMidiControls({},scope).events.map(e => [e.tick,e.channel,e.control.value]), [[12,2,127],[30,3,127]]);

  const other = appendScoreSource(device, await load([port(6),on(48),off(),end(1392)]));
  const independent = await createScoreOwnerEditor(other);
  const otherScope = {sourceId:other.sources[1]!.id};
  await independent.apply([{...insert,tick:12}],0,otherScope);
  assert.equal(independent.inspectMidiControls({},otherScope).events[0]!.port, 6);
});
