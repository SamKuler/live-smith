import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMidi, writeMidi } from 'midi-file';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { importMidiScore } from '../../src/score/midi.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { occurrencePlayback } from '../../src/score/occurrence-playback.js';
import { scorePerformanceView } from '../../src/score/performance-groups.js';
import type { ScoreProjectV3 } from '../../src/score/project.js';

test('compact visits re-enter retained MIDI controls and preserve exact endpoints on the source grid',async () => {
  const bytes = Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[[
    {type:'controller',channel:2,deltaTime:0,controllerType:7,value:50},
    {type:'programChange',channel:2,deltaTime:0,programNumber:3},
    {type:'noteOn',channel:2,deltaTime:481,noteNumber:60,velocity:92},
    {type:'noteOff',channel:2,deltaTime:479,noteNumber:60,velocity:25},
    {type:'controller',channel:2,deltaTime:240,controllerType:7,value:77},
    {type:'endOfTrack',deltaTime:240},
  ]]}));
  const source = (await importMidiScore(bytes,{title:'Keys'})).document;
  const window = {sourceStart:'0',sourceEnd:'3',playLength:'5',repeatFrom:'1'};
  const project: ScoreProjectV3 = {format:'score-project',version:3,revision:0,title:'Keys',sources:[{id:'keys',document:scorePerformanceView(source)}],occurrences:[{id:'phrase',sourceId:'keys',...window}]};
  const editor = await createScoreOwnerEditor(project);
  const exportBytes = await exportScoreMidi(editor.snapshot());
  const midi = parseMidi(exportBytes), ppq = midi.header.ticksPerBeat!;
  const events = midi.tracks.flatMap(track => { let tick=0; return track.map(e=>({...e,tick:tick+=e.deltaTime})); });
  assert.equal(ppq,480);
  assert.deepEqual(events.flatMap(e=>e.type==='noteOn'||e.type==='noteOff'?[[e.type,e.tick,e.velocity]]:[]),[
    ['noteOn',481,92],['noteOff',960,25],['noteOn',1441,92],['noteOff',1920,25],
  ]);
  assert.deepEqual(events.flatMap(e=>e.type==='controller'&&e.controllerType===7?[[e.tick,e.value]]:[]),[[0,50],[1200,77],[1440,50],[2160,77]]);
  assert.equal(Math.max(...events.filter(e=>e.type==='endOfTrack').map(e=>e.tick)),2400);
  await editor.apply([{type:'set-occurrence-window',occurrenceId:'phrase',sourceStart:'0',sourceEnd:'3'}],0);
  assert.deepEqual(editor.occurrences,[{id:'phrase',sourceId:'keys',at:'0',...window}]);
  await editor.apply([{type:'set-occurrence-window',occurrenceId:'phrase',sourceStart:'1',sourceEnd:'2'}],0);
  assert.equal(editor.occurrences![0]!.repeatFrom,undefined);
  const undone=await editor.undo(1); assert.deepEqual(await exportScoreMidi(undone),exportBytes);
});
test('a compact loop rejects a non-forward repeat or an unbounded number of traversals before projection',()=>{
  assert.throws(()=>occurrencePlayback('1','2','4','2'));
  assert.throws(()=>occurrencePlayback('0','1','3','999999/1000000'),/1024/);
});
