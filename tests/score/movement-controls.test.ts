import assert from 'node:assert/strict';
import test from 'node:test';
import Fraction from 'fraction.js';
import { parseMidi } from 'midi-file';
import { importScoreDocument } from '../../src/score/document.js';
import { applyMidiControlEdits, inspectMidiControls } from '../../src/score/midi-controls.js';
import { NOTATION_CONTROL_PPQ, type ScoreMidiControl } from '../../src/score/midi-control-types.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { extractMovementControls, joinMovementControls } from '../../src/score/movement-controls.js';
import { extractMovement, joinMovements } from '../../src/score/movements.js';
import { snapshotScoreDocument } from '../../src/score/snapshot.js';

const cc = (controller:number, value:number): ScoreMidiControl => ({kind:'cc', controller, value});
const program = (value:number): ScoreMidiControl => ({kind:'program-change', value});
const bend = (value:number): ScoreMidiControl => ({kind:'pitch-bend', value});
const beat = (value:number|string) => new Fraction(value);

function score(id: string, beats: number, points: [number, ScoreMidiControl][], declaration = '', opening = '') {
  const document = importScoreDocument(`<score-partwise><part-list><score-part id="${id}"><part-name>Solo</part-name>
    <midi-instrument id="I"><midi-channel>3</midi-channel>${declaration}</midi-instrument></score-part></part-list>
    <part id="${id}"><measure number="1"><attributes><divisions>1</divisions></attributes>${opening}
    <note><pitch><step>C</step><octave>4</octave></pitch><duration>${beats}</duration></note></measure></part></score-partwise>`);
  if (points.length) document.controlTracks = [{partId:id, events:points.map(([tick,control], i) => ({tick, control, channel:3, eventId:'event'+i}))}];
  return snapshotScoreDocument(document);
}

test('a cut restores committed and pending banks in order, retains attacks at the first tick and lifts sustained pedals at the cut', async () => {
  const source = score('P', 3, [
    [20,cc(0,7)], [21,program(42)], [22,cc(0,8)], [23,bend(-31)], [24,cc(11,21)],
    [960,cc(11,56)], [960,cc(11,71)], [961,cc(64,127)], [1919,program(81)], [1920,cc(11,113)], [2880,bend(0)],
  ]);
  const controlTracks = extractMovementControls(source,beat(1),beat(2));
  const cut = snapshotScoreDocument({...score('P',1,[]), controlTracks});
  assert.deepEqual(inspectMidiControls(cut, {}).events.map(({tick,control}) => [tick,control]), [
    [0,cc(0,7)], [0,program(42)], [0,cc(0,8)], [0,bend(-31)], [0,cc(11,56)], [0,cc(11,71)],
    [1,cc(64,127)], [959,program(81)], [960,cc(64,0)],
  ]);
  const midi = parseMidi(await exportScoreMidi(cut));
  const pedal = midi.tracks.flatMap(track => {
    let tick = 0;
    return track.flatMap(event => {
      tick += event.deltaTime;
      return event.type === 'controller' && event.controllerType === 64
        ? [[tick * NOTATION_CONTROL_PPQ / midi.header.ticksPerBeat!, event.value]] : [];
    });
  });
  assert.deepEqual(pedal,[[1,127],[960,0]]);
  const tail = extractMovementControls(source,beat(2),beat(3))![0]!.events;
  assert.deepEqual(tail.at(-1), {...source.controlTracks![0]!.events.at(-1)!, tick:960});
});

test('entry programs read the pending bank before a later bank write at that tick', () => {
  const source = score('P',2,[[1,cc(0,4)],[2,program(27)],[3,cc(0,6)],[960,program(50)],[960,cc(0,11)]]);
  const points = extractMovementControls(source,beat(1),beat(2))![0]!.events;
  assert.deepEqual(points.map(point => point.control),[cc(0,6),program(50),cc(0,11)]);
});

test('joined controls restore the declared patch and mix, release between pedal presses and remain independently editable', () => {
  const declaration = '<midi-bank>130</midi-bank><midi-program>36</midi-program><volume>50</volume>';
  const left = score('L',1, [[1,cc(0,4)], [2,program(27)], [4,cc(7,40)], [20,bend(821)], [34,cc(64,127)], [960,cc(11,21)]], declaration);
  const right = score('R',1, [[0,cc(64,127)], [0,cc(11,106)], [11,cc(64,0)]], declaration);
  const controlTracks = joinMovementControls(left,right,beat(1),new Map([['R','L']]));
  const joined = snapshotScoreDocument({...score('L',2,[],declaration),controlTracks});
  const page = inspectMidiControls(joined,{tick:960});
  assert.deepEqual(page.events.map(event => event.control), [
    cc(11,21),cc(0,1),program(35),cc(7,64),bend(0),cc(64,0),cc(64,127),cc(11,106),
  ]);
  const {eventId} = page.events.at(-2)!;
  const edited = applyMidiControlEdits(joined,[{type:'remove-midi-control',groupId:'notation',trackId:'L',eventId}]).document;
  assert.deepEqual(inspectMidiControls(edited,{kind:'cc',controller:64}).events.map(({tick,control}) => [tick,control.value]),
    [[34,127],[960,0],[971,0]]);
  assert.deepEqual(inspectMidiControls(right,{}).events.map(event => event.tick),[0,0,11]);
});

test('incoming XML program and mix win at the seam over earlier manual values', () => {
  const left = score('P',1,[[1,cc(7,10)],[4,program(8)],[5,cc(11,40)]]);
  const right = score('P',1,[], '', '<sound><midi-instrument id="I"><midi-program>51</midi-program><volume>30</volume></midi-instrument></sound>');
  const joined = joinMovementControls(left,right,beat(1),new Map([['P','P']]));
  assert.deepEqual(joined![0]!.events.filter(event => event.tick === 960).map(event => event.control),[cc(11,127)]);
});

test('unrepresentable tick shifts and command history fail only when a boundary needs them', () => {
  const command = score('P',2,[[960,cc(96,0)]]);
  assert.equal(extractMovementControls(command,beat(0),beat('1/7')),undefined);
  assert.deepEqual(extractMovementControls(command,beat(1),beat(2))![0]!.events[0]!.control,cc(96,0));
  assert.throws(() => extractMovementControls(command,beat('3/2'),beat(2)),{code:'invalid-edit'});
  assert.throws(() => extractMovementControls(command,beat('1/7'),beat(2)),{code:'invalid-edit'});
  const plain = score('P',1,[]), ids = new Map([['P','P']]);
  assert.throws(() => joinMovementControls(command, plain, beat(2), ids),{code:'invalid-edit'});
  assert.throws(() => joinMovementControls(plain, command, beat('1/7'), ids),{code:'invalid-edit'});
});

test('an outgoing end-tick program cannot replace the incoming XML patch or extend sustain across attacks', async () => {
  const left = score('L',1,[[10,cc(64,127)],[960,program(88)]]);
  const right = score('R',1,[], '', '<sound damper-pedal="yes"><midi-instrument id="I"><midi-program>51</midi-program></midi-instrument></sound>');
  const joined = joinMovements(left,right,'Suite');
  const midi = parseMidi(await exportScoreMidi(joined));
  const channel = midi.tracks.flat().filter(event => 'channel' in event && event.channel === 2);
  let patch = 0, held = false, releases = 0;
  const attacks = [];
  for (const event of channel) {
    if (event.type === 'programChange') patch = event.programNumber;
    if (event.type === 'controller' && event.controllerType === 64) {
      if (held && event.value < 64) releases++;
      held = event.value >= 64;
    }
    if (event.type === 'noteOn') attacks.push({patch,held,releases});
  }
  assert.deepEqual(attacks,[{patch:0, held:false, releases:0},{patch:50, held:true, releases:1}]);
});

test('a written pedal lift supersedes the manual press before a fractional end', () => {
  const source = score('P',2,[[10,cc(66,127)]], '', '<sound sostenuto-pedal="no"><offset>1</offset></sound>');
  const cut = extractMovementControls(source,beat(0),beat('8/7'));
  assert.deepEqual(cut,source.controlTracks);
  assert.throws(() => extractMovementControls(source,beat(0),beat('6/7')),{code:'invalid-edit'});
});

test('an immediate controller masks only the same instrument in the extracted part', () => {
  const source = importScoreDocument(`<score-partwise><part-list>
    <score-part id="P"><part-name>Duo</part-name>
      <midi-instrument id="I"><midi-channel>2</midi-channel></midi-instrument>
      <midi-instrument id="J"><midi-channel>3</midi-channel></midi-instrument></score-part>
    </part-list><part id="P">
      <measure number="1"><attributes><divisions>1</divisions></attributes>
        <note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><instrument id="I"/></note></measure>
      <measure number="2">
        <note><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><instrument id="J"/></note></measure>
    </part></score-partwise>`);
  source.controlTracks = [{partId:'P',events:[
    {eventId:'one',tick:10,channel:2,control:bend(19)},
    {eventId:'two',tick:50,channel:3,control:bend(-87)},
    {eventId:'three',tick:960,channel:2,control:bend(0)},
  ]}];
  const cut = extractMovement(source,1,1,'Duo');
  assert.deepEqual(inspectMidiControls(cut,{}).events.map(({tick,channel,control}) => [tick,channel,control]),[
    [0,3,bend(-87)],[0,2,bend(0)],
  ]);
});
