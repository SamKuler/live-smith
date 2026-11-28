import assert from 'node:assert/strict';
import test from 'node:test';
import { importClipScore } from '../../src/score/clip-source.js';
import { inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { scorePerformanceView } from '../../src/score/performance-groups.js';
import { projectLinkedClip } from '../../src/score/linked-clip-projection.js';
import { bindScoreClipEdit, executeScoreClipEdit } from '../../src/live/score-edit.js';
import { scoreEditFixture } from './support/score-edit.test-harness.js';

test('a linked voice exchange keeps captured expression and needs zero simulated host note writes through apply, Undo and Redo',async()=>{
  const raw=[{pitch:60,startTime:0.12,duration:1.61,velocity:89,releaseVelocity:31,probability:0.75,velocityDeviation:4,muted:false,selected:true},
    {pitch:67,startTime:0.23,duration:0.51,velocity:79,releaseVelocity:27,probability:0.5,muted:true,selected:false}];
  const f=scoreEditFixture('arrangement',raw),score=(await importClipScore(raw,{title:'Linked',grid:'1/16',sourceEndBeat:4})).document;
  const perf=scorePerformanceView(score),group=perf.groups.find(g=>g.kind==='clip')!;if(group.kind!=='clip')throw Error();
  const editor=await createScoreEditor(score),notes=inspectScoreDocument(score).notes.filter(n=>n.kind==='pitched'),voices=[...new Set(notes.map(n=>n.voice))];assert.equal(voices.length,2);
  const changed=await editor.apply([{type:'swap-voices',range:{start:{partId:'P1',measureIndex:0,offset:'0'},end:{partId:'P1',measureIndex:0,offset:'4'},staves:[{partId:'P1',staff:1}]},voices:[voices[0]!,voices[1]!]}],0);
  for(const candidate of [changed.document,await editor.undo(1),await editor.redo(2)]) {
    f.entry.sources=group.sources;f.entry.candidateSources=await projectLinkedClip(candidate,group.id,'P1');
    const action=f.action();assert.deepEqual(action.changes,[]);
    const bound=bindScoreClipEdit(f.context,action,f.resolver),outcome=executeScoreClipEdit(f.context,action,bound);
    assert.equal(outcome.mutated,false);assert.equal(f.writes(),0);assert.deepEqual(f.clipData.notes,raw);
  }
});
