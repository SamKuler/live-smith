import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fraction from 'fraction.js';
import { parseMidi } from 'midi-file';
import { captureWindowScoreClip } from '../../../src/app/score/live-window.js';
import { createScoreWindowState } from '../../../src/app/score/window-state.js';
import { LiveMutationQueue } from '../../../src/app/live-mutation-queue.js';
import { createSession } from '../../../src/storage/sessions.js';
import { importClipScore } from '../../../src/score/clip-source.js';
import { importPortableScore } from '../../../src/score/project.js';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { indexMusicXml } from '../../../src/score/index.js';
import { measureKey, measureTimeline } from '../../../src/score/measure-timeline.js';
import { parseMusicXml } from '../../../src/score/xml.js';
import { scoreEditFixture } from '../../live/support/score-edit.test-harness.js';
import { waitForScore } from './support/window-fixture.js';

const notes = [{pitch:48,startTime:0,duration:.25}, {pitch:60,startTime:1,duration:.5}, {pitch:65,startTime:2.25,duration:.5},
  {pitch:67,startTime:4.75,duration:1}, {pitch:72,startTime:7,duration:.5}].map(n => ({ ...n, velocity:82, releaseVelocity:35, probability:0.8 }));
const paper = Buffer.from('<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Paper</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note><rest/><duration>4</duration><type>whole</type></note></measure></part></score-partwise>');
type Geometry = { startTime: number; endTime: number; startMarker: number; endMarker: number; loopStart: number; loopEnd: number; looping: boolean };
const loop = {startTime:16,endTime:24,startMarker:.5,endMarker:6,loopStart:2,loopEnd:5,looping:true};
const linear = {startTime:16,endTime:20,startMarker:2,endMarker:8,loopStart:2,loopEnd:8,looping:false};
function written(xml: string) {
  const index = indexMusicXml(parseMusicXml(xml)), clock = measureTimeline(index);
  return index.view.notes.filter(n => n.kind === 'pitched').map(n => ({ id:n.id,pitch:n.midiPitch,
    at:clock.at(clock.measureMap.get(measureKey(n.partId,n.measureIndex))!,new Fraction(n.at)).toFraction() }));
}
function decoded(bytes: Uint8Array) {
  const midi = parseMidi(bytes), ppq = midi.header.ticksPerBeat!;
  const tracks = midi.tracks.map(track => {
    let tick = 0; return track.map(e => ({ ...e, at:(tick+=e.deltaTime)/ppq }));
  });
  const notes: number[][] = [];
  for (const track of tracks) {
    const on = new Map<number, number>();
    for (const e of track) {
      if (e.type === 'noteOn') on.set(e.noteNumber,e.at);
      if (e.type === 'noteOff') { notes.push([e.noteNumber,on.get(e.noteNumber)!,e.at]); on.delete(e.noteNumber); }
    }
  }
  return { notes, end:Math.max(...tracks.map(t => t.at(-1)!.at)) };
}
async function setup(t: test.TestContext, geometry: Geometry, first: 'clip'|'file', slot = false, legacy = false) {
  const f = scoreEditFixture(slot?'session':'arrangement', structuredClone(notes));
  Object.defineProperty(f.context,'withinTransaction',{ value: (callback: () => unknown) => callback() });
  Object.assign(f.clipData,geometry,{duration:geometry.endTime-geometry.startTime});
  const dir = await mkdtemp(join(tmpdir(),'score-captured-region-'));
  const session = await createSession(dir,{projectKey:'score', title:'Geometry', scope:{kind:'selection',identity:'set',label:'Set'}});
  const options = {storageDirectory:dir,sessionId:session.id,projectKey:'score',live:{context:f.context,interaction:{target:{}} as never,mutationQueue:new LiveMutationQueue()}};
  const initialClip = first === 'clip' ? await captureWindowScoreClip(f.context,f.clip) : undefined;
  if (legacy && initialClip) {
    const old = await importClipScore(f.clipData.notes,{ title:f.clipData.name });
    initialClip.document = old.document;
  }
  const window = await createScoreWindowState({ ...options, ...(initialClip ? { initialClip } : {}) });
  t.after(async () => { await window.close(); await rm(dir,{recursive:true,force:true}); });
  const params = () => ({ draftId:window.snapshot().draft.id, expectedRevision:window.snapshot().draft.revision });
  if (first === 'clip') await window.importFile('part.musicxml',paper,params());
  else {
    await window.importFile('part.musicxml',paper);
    const token = (await window.trustedOperate('live_list',{})).liveClips![0]!.token;
    await window.trustedOperate('live_append',{ ...params(), token, ...(slot?{projectBeat:3.5}:{}) });
  }
  const occurrences = window.snapshot().workspace.occurrences!;
  assert.equal(occurrences.length,2);
  const occurrence = occurrences[first === 'clip' ? 0 : 1]!;
  await window.trustedOperate('edit',{ ...params(), edits:[{type:'remove-occurrence',occurrenceId:occurrences[first==='clip'?1:0]!.id}] });
  const midi = async () => decoded(await window.exportFile(params(),'midi'));
  return { f, window, params, midi, occurrence, options, written:() => written(window.snapshot().workspace.document.xml) };
}
test('file append converts a captured Clip using its nonloop markers and preserves its complete source',async t => {
  const h = await setup(t,linear,'clip');
  assert.deepEqual(await h.midi(),{ notes:[[65,.25,.75],[67,2.75,3.75]],end:4 });
  assert.deepEqual(h.written().map(n=>[n.pitch,n.at]),[[65,'1/4'],[67,'11/4'],[67,'3']]);
  const source = await h.window.trustedOperate('source_view',{ ...h.params(),sourceId:h.occurrence.sourceId });
  assert.deepEqual([...new Set(written(source.workspace.document.xml).map(n=>n.pitch))].sort((a,b)=>a!-b!),[48,60,65,67,72]);
  assert.deepEqual(h.f.clipData.notes,notes); assert.equal(h.f.writes(),0);
});
test('one captured loop exposes each traversal, edits the selected repeat once, moves and round-trips offline',async t => {
  const h = await setup(t,loop,'file');
  const expected = [[60,.5,1],[65,1.75,2.25],[67,4.25,4.5],[65,4.75,5.25],[67,7.25,7.5],[65,7.75,8]];
  assert.deepEqual(await h.midi(),{notes:expected,end:8});
  const heads = h.written(), repeat = heads.find(n => n.at === '19/4')!;
  assert.deepEqual(heads.map(n=>[n.pitch,n.at]),[[60,'1/2'],[65,'7/4'],[67,'17/4'],[65,'19/4'],[67,'29/4'],[65,'31/4']]);
  assert.equal(h.window.snapshot().workspace.occurrences!.length,1);
  await h.window.trustedOperate('live_enable',h.params());
  const change = await h.window.trustedOperate('edit',{...h.params(),edits:[{type:'set-pitch',noteId:repeat.id,pitch:{step:'A',octave:4}}]});
  await waitForScore(()=>h.window.snapshot().live?.status==='synced');
  assert.deepEqual(change.edit?.selection,[repeat.id]); assert.equal(h.f.writes(),1);
  assert.deepEqual(h.f.clipData.notes, notes.map(n=>n.pitch===65?{...n,pitch:69}:n));
  assert.deepEqual((await h.midi()).notes,expected.map(([p,a,b])=>[p===65?69:p,a,b]));
  await h.window.trustedOperate('history',{...h.params(),direction:'undo'}); await waitForScore(()=>h.window.snapshot().live?.status==='synced');
  assert.deepEqual(h.f.clipData.notes,notes); assert.equal(h.f.writes(),2);
  await h.window.trustedOperate('edit',{...h.params(),edits:[{type:'move-occurrence',occurrenceId:h.occurrence.id,at:'3'}]}); await waitForScore(()=>h.window.snapshot().live?.status==='synced');
  const moved = { notes:expected.map(([p,a,b])=>[p,a!+3,b!+3]), end:11 };
  assert.deepEqual(await h.midi(),moved); assert.equal(h.f.writes(),2);
  const file = await h.window.exportFile(h.params(),'musicxml');
  const copy = await h.window.importFile('portable.musicxml',file);
  assert.equal(copy.workspace.occurrences!.length,1); assert.equal(copy.live!.canLink,undefined);
  assert.deepEqual(await h.midi(),moved); assert.equal(h.f.setters(),0);
});
test('Session placement uses the chosen Q and one finite first traversal, including silent negative pickup',async t=>{
  const h=await setup(t,{...loop,startMarker:-.5,startTime:97,endTime:140},'file',true);
  assert.deepEqual(await h.midi(),{notes:[[48,4,4.25],[60,5,5.5],[65,6.25,6.75],[67,8.75,9]],end:9});
  assert.deepEqual(h.window.snapshot().workspace.occurrences!.map(o=>[o.at,o.sourceStart,o.sourceEnd]),[['7/2','7/2','9']]);
  const selected = h.written().find(n => n.at === '35/4')!;
  await h.window.trustedOperate('live_enable',h.params());
  const edit = await h.window.trustedOperate('edit',{ ...h.params(),edits:[{type:'set-pitch',noteId:selected.id,pitch:{step:'A',octave:4}}] });
  await waitForScore(()=>h.window.snapshot().live?.status==='synced');
  assert.deepEqual(edit.edit?.selection,[selected.id]); assert.equal(h.f.writes(),1);
  assert.deepEqual(h.f.clipData.notes,notes.map(n=>n.pitch===67?{...n,pitch:69}:n));
});
test('nonloop silent tail keeps Arrangement end even when additional source notes follow its marker',async t=>{
  const h=await setup(t,{...linear,startMarker:2,endMarker:3,endTime:21},'file');
  assert.deepEqual(await h.midi(),{notes:[[65,.25,.75]],end:5});
  assert.deepEqual(h.written().map(n=>[n.pitch,n.at]),[[65,'1/4']]);
  const source=await h.window.trustedOperate('source_view',{...h.params(),sourceId:h.occurrence.sourceId});
  const hidden = inspectScoreDocument(source.workspace.document).notes.find(n=>n.midiPitch===72)!;
  await h.window.trustedOperate('live_enable',h.params());
  await h.window.trustedOperate('edit',{...h.params(),sourceId:h.occurrence.sourceId,edits:[{type:'set-pitch',noteId:hidden.id,pitch:{step:'D',octave:5}}]});
  await waitForScore(()=>h.window.snapshot().live?.status==='synced');
  assert.equal(h.f.clipData.notes.at(-1)?.pitch,74); assert.equal(h.f.writes(),1);
  assert.deepEqual(await h.midi(),{notes:[[65,.25,.75]],end:5});
});

test('converting an older leaf with no negative source bars retains silent pickups on the first and later visits', async t => {
  const h = await setup(t,{...loop,startMarker:-.5,loopStart:-.25,loopEnd:1.25,endTime:20},'clip',false,true);
  assert.deepEqual(await h.midi(),{ notes:[[48,.5,.75],[60,1.5,1.75],[48,2,2.25],[60,3,3.25],[48,3.5,3.75]],end:4 });
  assert.deepEqual(h.written().sort((a,b)=>new Fraction(a.at).compare(b.at)).map(n=>[n.pitch,n.at]),[[48,'1/2'],[60,'3/2'],[48,'2'],[60,'3'],[48,'7/2']]);
  const source = await h.window.trustedOperate('source_view',{...h.params(),sourceId:h.occurrence.sourceId});
  assert.equal(written(source.workspace.document.xml).find(n=>n.pitch===48)!.at,'0');
});

test('cold re-entry retains offline playback geometry when the active Clip markers have changed',async t=>{
  const h=await setup(t,loop,'file'), before=await h.midi(), heads=h.written();
  await h.window.close(); Object.assign(h.f.clipData,{...linear,duration:4});
  const reopened=await createScoreWindowState(h.options); t.after(()=>reopened.close());
  const params={ draftId:reopened.snapshot().draft.id, expectedRevision:reopened.snapshot().draft.revision };
  assert.equal(reopened.snapshot().live?.linked,false); assert.equal(reopened.snapshot().workspace.occurrences!.length,1);
  await assert.rejects(reopened.trustedOperate('live_enable',params));
  assert.deepEqual(decoded(await reopened.exportFile(params,'midi')),before);
  assert.deepEqual(written(reopened.snapshot().workspace.document.xml),heads);
  assert.equal(h.f.writes(),0);
});
test('a notation-only source can coexist with a captured loop through MIDI rejection, XML export and a cold offline copy',async t=>{
  const h=await setup(t,loop,'file');
  const micro=Buffer.from(paper.toString().replace('<rest/>','<pitch><step>C</step><alter>0.5</alter><octave>4</octave></pitch>'));
  const mixed=await h.window.importFile('quartertone.musicxml',micro,h.params());
  const expected=mixed.workspace.occurrences!;
  assert.equal(expected.length,2); assert.equal(expected[0]?.repeatFrom,'2');
  await assert.rejects(h.window.exportFile(h.params(),'midi'),/pitch/);
  assert.ok(inspectScoreDocument(h.window.snapshot().workspace.document).notes.some(n=>n.pitch?.alter===0.5));
  const portable=await h.window.exportFile(h.params(),'musicxml');
  const imported=await h.window.importFile('notation-only.musicxml',portable);
  await h.window.close();
  const reopened=await createScoreWindowState({...h.options,source:{kind:'draft',id:imported.draft.id}}); t.after(()=>reopened.close());
  const snap=reopened.snapshot(), params={draftId:snap.draft.id,expectedRevision:snap.draft.revision};
  assert.deepEqual(snap.workspace.occurrences,expected); assert.equal(snap.live?.canLink,undefined);
  assert.ok(inspectScoreDocument(snap.workspace.document).notes.some(n=>n.pitch?.alter===0.5));
  const recovered = await reopened.exportFile(params,'musicxml');
  const decodeProject = (bytes: Uint8Array) => importPortableScore(importScoreDocument(Buffer.from(bytes).toString()));
  assert.deepEqual(decodeProject(recovered),decodeProject(portable));
  await assert.rejects(reopened.exportFile(params,'midi'),/pitch/);
});
