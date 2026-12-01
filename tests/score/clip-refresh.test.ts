import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { importClipScore } from '../../src/score/clip-source.js';
import { refreshClipNotation } from '../../src/score/clip-refresh.js';
import { projectLinkedClip } from '../../src/score/linked-clip-projection.js';
import { parseMusicXml } from '../../src/score/xml.js';

test('captured same-pitch notes with swapped beats and intact expression retain their original bindings', async () => {
  const capture = await importClipScore([
    {pitch:60,startTime:0,duration:1,velocity:48},
    {pitch:60,startTime:1,duration:1,velocity:96},
  ], {title:'Voices',sourceEndBeat:2});
  const before = await projectLinkedClip(capture.document, 'clip', 'P1');
  const observed = before.map((note, i) => ({...note, startTime:before[1-i]!.startTime, muted:false, releaseVelocity:64}));
  await assert.rejects(refreshClipNotation(capture.document, 'clip', 'P1', before, observed), /cannot be matched/);
  observed[0]!.releaseVelocity = 23;
  await assert.rejects(refreshClipNotation(capture.document, 'clip', 'P1', before, observed), /cannot be matched/);
  assert.deepEqual(await projectLinkedClip(capture.document, 'clip', 'P1'), before);
});

test('independent note groups can lose and gain the same velocity at their own fixed positions', async () => {
  const capture = await importClipScore([
    {pitch:60,startTime:0,duration:1,velocity:48}, {pitch:60,startTime:1,duration:1,velocity:96},
    {pitch:67,startTime:2,duration:.5,velocity:81}, {pitch:67,startTime:3,duration:.5,velocity:99},
  ], {title:'Two phrases',sourceEndBeat:4});
  const before = await projectLinkedClip(capture.document, 'clip', 'P1');
  const observed = before.map(note => ({...note}));
  observed.find(note => note.startTime === 0)!.velocity = 70;
  observed.find(note => note.startTime === 2)!.velocity = 48;
  const result = await refreshClipNotation(capture.document, 'clip', 'P1', before, [...observed].reverse());
  assert.deepEqual(await projectLinkedClip(result.document, 'clip', 'P1'), observed);
  assert.deepEqual(result.sources, observed);
});

test('refresh clears adopted attacks on final bound fragments after pitch, start and duration changes', async () => {
  const original = [
    {pitch:60,startTime:0,duration:1,velocity:76,probability:.8},
    {pitch:62,startTime:1.5,duration:.5,velocity:83,releaseVelocity:27},
    {pitch:64,startTime:3,duration:.25,velocity:91,velocityDeviation:2},
  ];
  const capture = await importClipScore(original,{title:'Trio',sourceEndBeat:4});
  const xml = parseMusicXml(capture.document.xml);
  for (const {noteId} of capture.document.bindings) xml.getElementById(noteId)!.setAttribute('dynamics','100');
  const score = {...capture.document,xml:xml.toString()};
  const before = await projectLinkedClip(score,'clip','P1');
  const observed = [{...before[0]!,pitch:67,velocity:60},{...before[1]!,startTime:2,velocity:61},{...before[2]!,duration:.5,velocity:62}];
  const {document,sources} = await refreshClipNotation(score,'clip','P1',before,observed);
  assert.deepEqual(sources,observed);
  assert.deepEqual(await projectLinkedClip(document,'clip','P1'),observed);
  const final = parseMusicXml(document.xml);
  for (const binding of document.bindings) assert.equal(final.getElementById(binding.noteId)!.getAttribute('dynamics'),null);
});

test('bulk external attacks use the same number of whole-document reads and writes as the capture grows', async t => {
  const parse=t.mock.method(DOMParser.prototype,'parseFromString');
  const serialize=t.mock.method(XMLSerializer.prototype,'serializeToString');
  const work=[];
  for(const size of [4,32]) {
    const input=Array.from({length:size},(_,i)=>({pitch:48+i,startTime:i,duration:.5,velocity:75}));
    const {document}=await importClipScore(input,{title:'Strings',sourceEndBeat:size});
    const xml=parseMusicXml(document.xml);
    for(const {noteId} of document.bindings) xml.getElementById(noteId)!.setAttribute('dynamics','100');
    const score={...document,xml:xml.toString()}, before=await projectLinkedClip(score,'clip','P1');
    const observed=before.map(n=>({...n,velocity:54}));
    parse.mock.resetCalls();serialize.mock.resetCalls();
    const changed=await refreshClipNotation(score,'clip','P1',before,observed);
    work.push([parse.mock.callCount(),serialize.mock.callCount()]);
    assert.deepEqual(changed.sources,observed);
    assert.deepEqual(await projectLinkedClip(changed.document,'clip','P1'),observed);
  }
  assert.deepEqual(work[1],work[0]);
});
