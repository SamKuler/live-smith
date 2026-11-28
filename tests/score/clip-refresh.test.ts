import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { importClipScore } from '../../src/score/clip-source.js';
import { refreshClipNotation } from '../../src/score/clip-refresh.js';
import { projectLinkedClip } from '../../src/score/linked-clip-projection.js';
import { parseMusicXml } from '../../src/score/xml.js';

test('refresh clears adopted attacks on final bound fragments after pitch, start and duration changes', async () => {
  const original = [
    {pitch:60,startTime:0,duration:1,velocity:76,probability:.8},
    {pitch:62,startTime:1.5,duration:.5,velocity:83,releaseVelocity:27},
    {pitch:64,startTime:3,duration:.25,velocity:91,velocityDeviation:2},
  ];
  const capture = await importClipScore(original,{title:'Trio',sourceEndBeat:4});
  const xml = parseMusicXml(capture.document.xml);
  for (const {noteId} of capture.clipSource.bindings.filter(b=>b.sourceIds.length)) xml.getElementById(noteId)!.setAttribute('dynamics','100');
  const score = {...capture.document,xml:xml.toString()};
  const before = await projectLinkedClip(score,'legacy-clip','P1');
  const observed = [{...before[0]!,pitch:67,velocity:60},{...before[1]!,startTime:2,velocity:61},{...before[2]!,duration:.5,velocity:62}];
  const {document,sources} = await refreshClipNotation(score,'legacy-clip','P1',before,observed);
  assert.deepEqual(sources,observed);
  assert.deepEqual(await projectLinkedClip(document,'legacy-clip','P1'),observed);
  assert.ok(document.version===2);
  const final = parseMusicXml(document.xml);
  for (const binding of document.bindings) assert.equal(final.getElementById(binding.noteId)!.getAttribute('dynamics'),null);
});

test('bulk external attacks use the same number of whole-document reads and writes as the capture grows', async t => {
  const parse=t.mock.method(DOMParser.prototype,'parseFromString');
  const serialize=t.mock.method(XMLSerializer.prototype,'serializeToString');
  const work=[];
  for(const size of [4,32]) {
    const input=Array.from({length:size},(_,i)=>({pitch:48+i,startTime:i,duration:.5,velocity:75}));
    const {document,clipSource}=await importClipScore(input,{title:'Strings',sourceEndBeat:size});
    const xml=parseMusicXml(document.xml);
    for(const {noteId} of clipSource.bindings.filter(b=>b.sourceIds.length)) xml.getElementById(noteId)!.setAttribute('dynamics','100');
    const score={...document,xml:xml.toString()}, before=await projectLinkedClip(score,'legacy-clip','P1');
    const observed=before.map(n=>({...n,velocity:54}));
    parse.mock.resetCalls();serialize.mock.resetCalls();
    const changed=await refreshClipNotation(score,'legacy-clip','P1',before,observed);
    work.push([parse.mock.callCount(),serialize.mock.callCount()]);
    assert.deepEqual(changed.sources,observed);
    assert.deepEqual(await projectLinkedClip(changed.document,'legacy-clip','P1'),observed);
  }
  assert.deepEqual(work[1],work[0]);
});
