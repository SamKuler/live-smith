import assert from 'node:assert/strict';
import test from 'node:test';
import { Buffer } from 'node:buffer';
import Fraction from 'fraction.js';
import { writeMidi, type MidiEvent } from 'midi-file';
import { importClipScore } from '../../src/score/clip-source.js';
import { importScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { importMidiScore } from '../../src/score/midi.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { parseMidiPerformance, performanceNotes } from '../../src/score/midi-performance.js';
import { extractMovement, joinMovements } from '../../src/score/movements.js';
import { projectFromLeaf } from '../../src/score/project.js';
import { snapshotScoreDocument } from '../../src/score/snapshot.js';
import type { ScoreDocument } from '../../src/score/types.js';
import { clipGroup, midiGroup } from './support/performance.js';

const reopen = (score: ScoreDocument) => snapshotScoreDocument(JSON.parse(JSON.stringify(score)));

async function capture(events: MidiEvent[], ppq = 480) {
  const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: ppq }, tracks: [events] }));
  return (await importMidiScore(bytes, { title: 'Piano', grid: '1/16' })).document;
}

const on = (deltaTime: number, noteNumber: number, velocity: number): MidiEvent => ({ type:'noteOn', deltaTime, noteNumber, velocity, channel:1 });
const off = (deltaTime: number, noteNumber: number, velocity: number): MidiEvent => ({ type:'noteOff', deltaTime, noteNumber, velocity, channel:1 });
const end = (deltaTime: number): MidiEvent => ({ type:'endOfTrack', deltaTime, meta:true });
const tempo = (microsecondsPerBeat: number): MidiEvent => ({ type:'setTempo', microsecondsPerBeat, deltaTime:0, meta:true });
const meter = (numerator: number): MidiEvent => ({ type:'timeSignature', numerator, denominator:4, metronome:18, thirtyseconds:8, deltaTime:0, meta:true });

async function rendered(score: ScoreDocument) {
  const state = parseMidiPerformance(await exportScoreMidi(score));
  const beat = (tick: number) => new Fraction(tick, state.ticksPerQuarterNote).toFraction();
  const notes = performanceNotes(state).sort((a,b) => a.startTick - b.startTick).map(n =>
    [beat(n.startTick), beat(n.endTick), n.pitch, n.velocity, n.releaseVelocity, n.port]);
  const events = state.tracks.flatMap(track => track.events).sort((a,b) => a.tick-b.tick);
  return { notes, events, beat };
}

test('a middle movement chases the recorded port, program and meter, clips tied notes and preserves pedal releases', async () => {
  const source = await capture([
    { type:'portPrefix', port:3, deltaTime:0, meta:true }, { type:'programChange', channel:1, programNumber:47, deltaTime:0 },
    tempo(625000), meter(4), on(0, 50, 91), off(480, 50, 34),
    on(1221, 60, 98), off(410, 60, 31),
    { type:'controller', channel:1, controllerType:64, value:127, deltaTime:157 },
    on(913, 67, 71), off(1024, 67, 42), end(1555),
  ]);
  const initial = structuredClone(source);
  const middle = reopen(extractMovement(source, 1, 1, 'Middle'));
  const {notes, events, beat} = await rendered(middle);
  assert.deepEqual(notes, [['0', '191/480', 60, 98, 31, 3], ['1261/480', '4', 67, 71, 42, 3]]);
  assert.deepEqual(events.flatMap(e => e.kind === 'channel' && [0xb1,0xc1].includes(e.status) ? [[beat(e.tick), e.data]] : []),
    [['0',[47]],['29/40',[64,127]],['4',[64,0]]]);
  assert.deepEqual(events.flatMap(e => e.kind === 'meta' && [0x51,0x58].includes(e.metaType) ? [[beat(e.tick), e.metaType]] : []),
    [['0',0x51],['0',0x58]]);
  assert.deepEqual(source,initial);
});

test('joining repeated MIDI identities shifts conductor state, keeps exact releases and edits only the second recording', async () => {
  const left = await capture([tempo(620000),meter(4),on(17,60,82),off(446,60,33),end(1457)]);
  const right = await capture([tempo(400000),meter(3),on(23,60,102),off(721,60,51),end(2136)],960);
  const joined = reopen(joinMovements(left, right, 'Suite'));
  assert.deepEqual(joined.defaults, left.defaults);
  assert.deepEqual(joined.meterProjections?.[0]?.changes.map(m => [m.at,m.numerator]), [['0',4],['4',3]]);
  const selected = joined.bindings.find(binding => binding.source.groupId !== midiGroup(left).id)!;
  const edited = (await (await createScoreEditor(joined)).apply([
    { type:'set-pitch', noteId:selected.noteId, pitch:{step:'D',octave:4} },
  ],0)).document;
  const {notes, events, beat} = await rendered(edited);
  assert.deepEqual(notes, [['17/480','463/480',60,82,33,0],['3863/960','191/40',62,102,51,0]]);
  const maps = events.flatMap(e => e.kind === 'meta' && [0x51,0x58].includes(e.metaType) ? [[beat(e.tick),e.dataBase64]] : []);
  const recorded = (score: ScoreDocument, at: string) => midiGroup(score).performance.tracks[0]!.events
    .flatMap(e => e.kind === 'meta' && [0x51,0x58].includes(e.metaType) ? [[at,e.dataBase64]] : []);
  assert.deepEqual(maps, [...recorded(left,'0'), ...recorded(right,'4')]);
  const last = extractMovement(edited,1,1,'Last');
  assert.deepEqual(last.meterProjections?.[0]?.changes, [{at:'0',numerator:3,denominator:4}]);
  assert.deepEqual((await rendered(last)).notes, [['23/960','31/40',62,102,51,0]]);
});

test('Clip excerpts and joins preserve independent source expression, mute, residual timing and negative origins', async () => {
  const expression = { velocity:91.25, releaseVelocity:37.5, probability:0.6, velocityDeviation:-3.75, selected:true };
  const source = (await importClipScore([
    { pitch:55, startTime:-0.25, duration:1.125, ...expression },
    { pitch:60, startTime:1.025, duration:0.475, ...expression, muted:true },
    { pitch:67, startTime:4.25, duration:1 },
  ], { title:'Piano', sourceEndBeat:8, grid:'1/16', meter:{beats:4,beatType:4} })).document;
  const middle = reopen(extractMovement(source,1,1,'Middle'));
  assert.deepEqual(clipGroup(middle).sources, [
    {id:'clip-note-1',pitch:55,startTime:0,duration:0.875,...expression},
    {id:'clip-note-2',pitch:60,startTime:1.025,duration:0.475,...expression,muted:true},
  ]);
  const joined = reopen(joinMovements(middle,middle,'Suite'));
  assert.equal(joined.meterPlayback,'primary-part');
  const { notes, events } = await rendered(joined);
  assert.deepEqual(notes, [['0','7/8',55,91,38,0], ['4','39/8',55,91,38,0]]);
  assert.deepEqual(events.flatMap(e => e.kind === 'channel' && (e.status & 0xf0) === 0x90 ? [e.status & 15] : []), [0,0]);
  const tail = reopen(extractMovement(joined,1,1,'Last'));
  const active = tail.groups.filter(group => group.kind === 'clip' && group.sources.length);
  assert.equal(active.length,1);
  assert.deepEqual(active[0],{...clipGroup(middle),id:active[0]!.id,routing:'part'});
  assert.deepEqual((await rendered(tail)).notes,(await rendered(middle)).notes);
});

test('an authored meter and an implicit imported meter both take effect in a mixed join', async () => {
  const recorded = await capture([on(0,60,81),off(480,60,22),end(1440)]);
  const three = await capture([meter(3),on(0,64,85),off(480,64,26),end(960)]);
  const written = importScoreDocument(three.xml);
  const four = importScoreDocument(recorded.xml);
  for (const [left, right, expected] of [
    [written,recorded,[['0',3],['3',4]]], [four,three,[['0',4],['4',3]]],
    [three,four,[['0',3],['3',4]]],
  ] as const) {
    const {events, beat} = await rendered(reopen(joinMovements(left,right,'Meter changes')));
    assert.deepEqual(events.flatMap(e => e.kind === 'meta' && e.metaType === 0x58
      ? [[beat(e.tick),Buffer.from(e.dataBase64,'base64')[0]]] : []),expected);
  }
});

test('joining a recorded and a conflicting written tempo fails before creating an unplayable score', async () => {
  const recorded = await capture([tempo(750000),on(0,60,81),off(480,60,22),end(1440)]);
  const written = importScoreDocument(recorded.xml.replace('<note ', '<sound tempo="90"/><note '));
  assert.throws(() => joinMovements(written,recorded,'Conflict'), /conflicting effective tempo or meter/);
});

test('the entry tempo follows the latest track and an inherited MIDI channel prefix still targets its text', async () => {
  const source = (await importMidiScore(Uint8Array.from(writeMidi({
    header:{format:1, numTracks:2, ticksPerBeat:480}, tracks:[
      [tempo(750000),end(3840)],
      [{...tempo(400000),deltaTime:1440}, {type:'channelPrefix',channel:7,deltaTime:0},
        {type:'text',text:'Solo',deltaTime:540},on(60,60,99),off(480,60,38),end(1320)],
    ],
  })), {title:'Tracks'})).document;
  const second = extractMovement(source,1,1,'Solo');
  const {events, beat} = await rendered(second);
  assert.deepEqual(events.flatMap(e => e.kind === 'meta' && [0x51,0x20,0x01].includes(e.metaType)
    ? [[beat(e.tick),e.metaType,...Buffer.from(e.dataBase64,'base64')]] : []),
    [['0',0x51,6,26,128],['1/8',0x20,7],['1/8',0x01,83,111,108,111]]);
});

test('polyphonic pressure follows the cropped attack on its own key for both independent and project playback', async () => {
  const source = await capture([
    on(0,60,83),on(0,65,99),
    { type:'noteAftertouch',channel:1,noteNumber:65,amount:71,deltaTime:240 },off(240,65,42),
    { type:'noteAftertouch',channel:1,noteNumber:60,amount:100,deltaTime:1020 },
    { type:'noteAftertouch',channel:1,noteNumber:60,amount:46,deltaTime:420 },
    off(480,60,37),end(1440),
  ]);
  const project = projectFromLeaf(source);
  project.occurrences[0] = { ...project.occurrences[0]!, sourceStart:'4', sourceEnd:'8' };
  for (const owner of [extractMovement(source,1,1,'Second bar'), project]) {
    const state = parseMidiPerformance(await exportScoreMidi(owner));
    assert.deepEqual(state.tracks.flatMap(track => track.events.flatMap(e => e.kind === 'channel'
      ? [[new Fraction(e.tick,state.ticksPerQuarterNote).toFraction(),e.status,...e.data]] : [])),
      [['0',0x91,60,83],['0',0xa1,60,100],['0',0xa1,60,46],['1',0x81,60,37]]);
  }
});

test('pedals lift at the seam on a departing channel, and opaque device state requires a distinct incoming port', async () => {
  const next = await capture([on(0,67,91),off(480,67,28),end(1440)]);
  const prior: MidiEvent[] = [
    {type:'noteOn',deltaTime:0,noteNumber:60,velocity:93,channel:0},
    {type:'noteOff',deltaTime:480,noteNumber:60,velocity:43,channel:0},end(1440),
  ];
  for (const controllerType of [64,66]) {
    const left = await capture([prior[0]!, {type:'controller',deltaTime:0,channel:0,controllerType,value:127}, ...prior.slice(1)]);
    const {events,beat} = await rendered(joinMovements(left,next,'Pedal'));
    assert.deepEqual(events.flatMap(e => e.kind === 'channel' && e.status === 0xb0 ? [[beat(e.tick),...e.data]] : []),
      [['0',controllerType,127],['4',controllerType,0]]);
  }
  const opaque = await capture([{type:'sysEx',deltaTime:0,data:[127,127,4,1,0,0,247]},...prior]);
  const clip = (await importClipScore([{startTime:0,duration:1,pitch:67}],{title:'MIDI 1'})).document;
  for (const incoming of [next, importScoreDocument(next.xml), clip])
    assert.throws(() => joinMovements(opaque,incoming,'Same port'), /separate MIDI port/);
  const separate = await capture([{type:'portPrefix',port:2,deltaTime:0},on(0,67,91),off(480,67,28),end(1440)]);
  assert.deepEqual((await rendered(joinMovements(opaque,separate,'Two ports'))).notes,
    [['0','1',60,93,43,0],['4','5',67,91,28,2]]);
});

test('a fractional pickup refines the incoming MIDI grid and keeps zero-velocity note-on encoding', async () => {
  const intro = importScoreDocument(`<score-partwise version="4.0"><part-list><score-part id="Intro"><part-name>MIDI 1</part-name></score-part></part-list>
    <part id="Intro"><measure number="0" implicit="yes"><attributes><divisions>7</divisions></attributes>
    <note><rest/><duration>1</duration></note></measure></part></score-partwise>`);
  const recorded = await capture([tempo(730000),on(17,60,98),
    {type:'noteOff',channel:1,velocity:0,byte9:true,noteNumber:60,deltaTime:446},end(120)]);
  const joined = reopen(joinMovements(intro,recorded,'Pickup'));
  const {notes,events,beat} = await rendered(joined);
  assert.deepEqual(joined.defaults,[{partId:'Intro',groupId:midiGroup(joined).id}]);
  assert.deepEqual(notes,[['599/3360','3721/3360',60,98,64,0]]);
  assert.deepEqual(events.flatMap(e => e.kind === 'meta' && e.metaType === 0x51 ? [beat(e.tick)] : []),['1/7']);
  assert.deepEqual(events.flatMap(e => e.kind === 'channel' ? [[e.status,...e.data]] : []), [[0x91,60,98],[0x91,60,0]]);
});
