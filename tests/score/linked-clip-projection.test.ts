import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import test from 'node:test';
import { createScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { refreshClipNotation } from '../../src/score/clip-refresh.js';
import { parseMusicXml } from '../../src/score/xml.js';
import { projectLinkedClip } from '../../src/score/linked-clip-projection.js';

test('geometry and release are adopted together before moving a recorded release across a barline',async()=>{
  for (const [startTime, duration, geometry] of [[3,1,{duration:2}],[0,2,{startTime:3}]] as const) {
    const capture=await importClipScore([{pitch:60,startTime,duration,velocity:80,releaseVelocity:42.5}],{title:'Crossing',sourceEndBeat:8,grid:'1/16'});
    const editor=await createScoreEditor(capture.document), id=capture.clipSource.bindings.find(b=>b.sourceIds.length)!.noteId;
    const authored=(await editor.apply([{type:'set-note-release-velocity',noteId:id,releaseVelocity:45}],0)).document;
    const project=(d:typeof authored)=>projectLinkedClip(d,'legacy-clip','P1');
    const baseline=await project(authored);
    const observed=baseline.map(n=>({...n,...geometry,releaseVelocity:19.25}));
    const refreshed=await refreshClipNotation(authored,'legacy-clip','P1',baseline,observed);
    assert.deepEqual(await project(refreshed.document),observed);
    assert.ok(refreshed.document.version===2);
    assert.ok(refreshed.document.bindings.filter(b=>b.source.sourceId===baseline[0]!.id).length>1);
    const xml=parseMusicXml(refreshed.document.xml);
    for (const b of refreshed.document.bindings) assert.equal(xml.getElementById(b.noteId)!.getAttribute('end-dynamics'),null);
    assert.deepEqual(await project(authored),baseline);
    assert.equal(capture.clipSource.sources[0]!.releaseVelocity,42.5);
  }
});

test('captured velocity compares the complete MusicXML decimal before MIDI rounding or saturation', async () => {
  const capture = await importClipScore([{pitch:60,startTime:.125,duration:.875,velocity:77.5}], {title:'Tied capture',sourceEndBeat:4});
  const ids = capture.clipSource.bindings.filter(b=>b.sourceIds.length).map(b => b.noteId);
  assert.equal(ids.length,2);
  for (const [left, right, value] of [
    ['100.1','100.2',null], ['160','250',null], ['100.0000000000000000000001','100',null],
    ['0x64','100',null], ['1e2','1e2',null], ['-1','-1',null], ['+99.0','099.',89],
  ] as const) {
    const xml = parseMusicXml(capture.document.xml);
    ids.forEach((id,i) => xml.getElementById(id)!.setAttribute('dynamics',i ? right : left));
    const score = {...capture.document,xml:xml.toString()}, editor = await createScoreEditor(score);
    const before = await projectLinkedClip(score,'legacy-clip','P1');
    assert.equal(before[0]!.velocity,value ?? 77.5,left);
    assert.equal(editor.documentView().noteVelocities?.[ids[0]!],value ?? 'mixed',left);
    const observed = before.map(n => ({...n,velocity:67}));
    const after = await refreshClipNotation(score,'legacy-clip','P1',before,observed);
    const retained = parseMusicXml(after.document.xml);
    assert.deepEqual(ids.map(id => retained.getElementById(id)!.getAttribute('dynamics')),value === null ? [left,right] : [null,null],left);
    assert.deepEqual(await projectLinkedClip(after.document,'legacy-clip','P1'),observed);
    const revised = await editor.apply([{type:'set-note-velocity',noteId:ids[1]!,velocity:90}],0);
    assert.equal((await projectLinkedClip(revised.document,'legacy-clip','P1'))[0]!.velocity,90);
    const uniform = parseMusicXml(revised.document.xml);
    assert.deepEqual(ids.map(id => uniform.getElementById(id)!.getAttribute('dynamics')),['100','100']);
  }
});

test('target part excludes other parts and rejects actual source ID collisions', async () => {
  const source = (await importClipScore([{ pitch: 60, startTime: 0, duration: 1, velocity: 80 }], { title: 'source' })).document;
  const note = inspectScoreDocument(source).notes.find(value => value.kind === 'pitched')!;
  const text = (await createScoreEditor(source)).prepareClipboard([note.id], note.id, 0).text;
  const editor = await createScoreEditor(createScoreDocument({ title: 'target', parts: [{ id: 'P1', name: 'A', clef: 'treble' }, { id: 'P2', name: 'B', clef: 'treble' }], measures: 2, meter: { beats: 4, beatType: 4 } }));
  await editor.pasteClipboard(text, { partId: 'P1', measureIndex: 0, offset: '0', voice: '1', staff: 1 }, undefined, 0);
  await editor.pasteClipboard(text, { partId: 'P2', measureIndex: 0, offset: '0', voice: '1', staff: 1 }, undefined, 1);
  const score = editor.snapshot(); if (score.version !== 2 || score.groups[0]?.kind !== 'clip' || score.groups[1]?.kind !== 'clip') throw new Error('Expected two Clip groups');
  const target = score.groups[0], foreign = score.groups[1];
  assert.equal((await projectLinkedClip(score, target.id, 'P1')).length, 1);
  assert.equal((await projectLinkedClip(score, target.id, 'P2')).length, 1);
  const encoded = `ls-score-ref-v1:${Buffer.from(JSON.stringify([foreign.id, foreign.sources[0]!.id])).toString('base64url')}`;
  const previous = target.sources[0]!.id;
  target.sources[0]!.id = encoded;
  for (const binding of score.bindings) if (binding.source.groupId === target.id && binding.source.sourceId === previous) binding.source.sourceId = encoded;
  target.endpointResiduals[0]!.sourceId = encoded;
  await assert.rejects(projectLinkedClip(score, target.id, 'P2'), /identity conflicts/);
});

test('shared continuation across pass-specific starts has no unique linked source inverse', async () => {
  const { readFileSync } = await import('node:fs');
  const { importScoreDocument } = await import('../../src/score/document.js');
  const { scorePerformanceView } = await import('../../src/score/performance-groups.js');
  const score = scorePerformanceView(importScoreDocument(readFileSync(new URL('./support/midi-export/pass-ties.musicxml', import.meta.url), 'utf8')));
  score.groups.push({ id: 'target', kind: 'clip', sources: [], sourceOrigin: '0', endpointResiduals: [] }); score.defaults = [{ partId: 'P', groupId: 'target' }];
  await assert.rejects(projectLinkedClip(score, 'target', 'P'), /multiple occurrences.*Export MIDI/u);
});
test('a tied event in the second ending is written once with its complete identity', async () => {
  const { importScoreDocument } = await import('../../src/score/document.js');
  const { scorePerformanceView } = await import('../../src/score/performance-groups.js');
  const score = scorePerformanceView(importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>P</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes><barline location="left"><repeat direction="forward"/></barline><note><rest/><duration>1</duration></note></measure><measure number="2"><barline location="left"><ending number="1" type="start"/></barline><note><rest/><duration>1</duration></note><barline location="right"><ending number="1" type="stop"/><repeat direction="backward"/></barline></measure><measure number="3"><barline location="left"><ending number="2" type="start"/></barline><note id="head"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><tie type="start"/></note><note id="tail"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><tie type="stop"/></note><barline><ending number="2" type="stop"/></barline></measure></part></score-partwise>'));
  score.groups.push({ id: 'target', kind: 'clip', sources: [], sourceOrigin: '0', endpointResiduals: [] }); score.defaults = [{ partId: 'P', groupId: 'target' }];
  const result = await projectLinkedClip(score, 'target', 'P');
  assert.equal(result.length, 1); assert.deepEqual([result[0]!.pitch, result[0]!.startTime, result[0]!.duration], [60, 3, 2]);
  assert.equal(result[0]!.id, `ls-score-xml-v1:${Buffer.from(JSON.stringify('head')).toString('base64url')}`);
});

test('ending jumps keep complete tie sources shared across all effective silent alternatives', async () => {
  const { sourceContextScore } = await import('./support/playback-source-context.js');
  for (const mode of ['none', 'note', 'rounded', 'direction', 'pass', 'cue'] as const) await assert.rejects(projectLinkedClip(sourceContextScore(mode), 'target', 'P'), /multiple occurrences.*Export MIDI/u, mode);
});
test('linked playback rejects uncertain complete ownership while independent sounding sources remain writable', async () => {
  const { sourceContextScore } = await import('./support/playback-source-context.js');
  await assert.rejects(projectLinkedClip(sourceContextScore('conditional-direction'), 'target', 'P'), /ambiguous tie source.*Export MIDI/u);
  const independent = await projectLinkedClip(sourceContextScore('independent'), 'target', 'P');
  assert.deepEqual(independent.map(note => [note.pitch, note.startTime, note.duration]), [[60, 4, 4], [60, 12, 4]]);
  assert.equal(new Set(independent.map(note => note.id)).size, 2);
});

test('a singleton continuation with a missing source boundary is not a complete linked source', async () => {
  const { sourceContextScore } = await import('./support/playback-source-context.js');
  const { parseMusicXml, serializeMusicXml, child } = await import('../../src/score/xml.js');
  const { projectXmlPlayback } = await import('../../src/score/midi-export.js');
  const score = sourceContextScore('none'), xml = parseMusicXml(score.xml), head = xml.getElementById('b')!;
  head.replaceChild(xml.createElement('rest'), child(head, 'pitch')!); head.removeChild(child(head, 'tie')!); score.xml = serializeMusicXml(xml);
  const played = await projectXmlPlayback(score, 'P', new Set());
  assert.deepEqual(played.map(note => [note.start.toFraction(), note.end.toFraction(), [...note.sourceNoteIds], note.sourceComplete]), [['12', '16', ['c'], false]]);
  await assert.rejects(projectLinkedClip(score, 'target', 'P'), /ambiguous tie source.*Export MIDI/u);
});
