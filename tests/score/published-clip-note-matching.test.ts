import assert from 'node:assert/strict';
import test from 'node:test';
import { matchPublishedClipNotes } from '../../src/score/clip-refresh.js';

const note=(id:string,pitch:number,startTime:number,duration=1,velocity=80)=>({id,pitch,startTime,duration,velocity});

test('an unchanged chord subset identifies additions and removals across shuffled Live observations',()=>{
  const a=note('a',60,0), b=note('b',64,0), c=note('c',67,0);
  const add=matchPublishedClipNotes([a,b],[c,b,a]);
  assert.deepEqual(add.matched,[a,b]);
  assert.deepEqual(add.added,[{pitch:67,startTime:0,duration:1,velocity:80}]);
  assert.deepEqual(add.deleted,[]);
  const remove=matchPublishedClipNotes([a,b,c],[c,a]);
  assert.deepEqual(remove.matched,[a,c]);
  assert.deepEqual(remove.added,[]);
  assert.deepEqual(remove.deleted,[b]);
});

test('separate components accept a structure change and uniquely matched property edit together',()=>{
  const a=note('a',60,0), b=note('b',72,2), c=note('c',67,3);
  const resolved=matchPublishedClipNotes([a,b],[c,{...b,velocity:77},a]);
  assert.deepEqual(resolved.matched,[a,{...b,velocity:77}]);
  assert.deepEqual(resolved.added,[{pitch:67,startTime:3,duration:1,velocity:80}]);
});

test('a structural change does not hide competition for a survivor or simultaneous replacement',()=>{
  const a=note('a',60,0), b=note('b',72,1,2), c=note('c',60,4);
  const x=note('x',65,7);
  for (const [before,after] of [
    [[a,c],[note('moved',60,2)]],
    [[a,{...a,id:'same'}],[a]],
    [[a,b,c],[{...a,startTime:1,duration:2},{...b,startTime:0,duration:1},c,x]],
    [[a,b],[note('replacement',61,5),b,x]],
  ] as const) assert.throws(()=>matchPublishedClipNotes(before,after),/matched to this score safely/);
});
