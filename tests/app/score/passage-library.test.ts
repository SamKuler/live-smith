import { passagePreviewXml } from '../../score/support/passage-preview.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseMidi } from 'midi-file';
import { exportScoreMidi } from '../../../src/score/midi-export.js';
import { projectScoreNotes } from '../../../src/score/note-performance.js';
import { projectedPartLanes } from '../../../src/app/score/live-target.js';
import { projectFromLeaf } from '../../../src/score/project.js';
import { createScoreArtifactToolset } from '../../../src/app/score/artifact-tools.js';
import { createScoreWindowState } from '../../../src/app/score/window-state.js';
import { createHostAbortController } from '../../../src/runtime/host.js';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { createSession } from '../../../src/storage/sessions.js';
import { createScoreDraft, deleteScoreDraft, readScoreDraft } from '../../../src/storage/score-drafts.js';
import { listScoreArtifacts, readScoreArtifact, readScoreArtifactOriginal, saveScoreArtifact } from '../../../src/storage/score-artifacts.js';
import { importClipScore } from '../../../src/score/clip-source.js';
import { parseScoreClipboard } from '../../../src/score/clipboard-validation.js';
import { listStoredEntries } from '../../../src/storage/sqlite.js';
import { interceptStoredWrites } from '../../storage/support/sqlite-fault-test-helpers.js';
import { StorageCommitOutcomeUnknownError } from '../../../src/storage/persistence.js';
import { deleteLibraryMaterial, listLibraryMaterials, MATERIAL_LIBRARY_ROOT, saveLibraryPassage, readLibraryPassage } from '../../../src/storage/material-library.js';

const xml = '<score-partwise xmlns:q="urn:extra"><part-list><score-part id="P"><part-name>Keys</part-name></score-part></part-list><part id="P"><measure><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note id="a"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type><notations><articulations><accent/></articulations></notations><q:ornament>pearl</q:ornament></note><note id="b"><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note></measure></part></score-partwise>';
const target = { partId: 'K', measureIndex: 0, offset: '1', voice: '1', staff: 1 };
const destination = () => createScoreDocument({ title: 'Target', parts: [{ id: 'K', name: 'Keys', presetId: 'treble-staff' }], measures: 1, meter: { beats: 4, beatType: 4 } });

test('a saved selection crosses Sessions, survives removal of its source and becomes one independent edit', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'score-passage-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const session = async () => (await createSession(directory, { title: 'Test', projectKey: 'set', scope: { kind: 'selection', identity: 'set', label: 'Set' } })).id;
  const first = await session(), second = await session();
  const setup = (sessionId: string) => ({ storageDirectory: directory, sessionId, projectKey: 'set' });
  const signal = createHostAbortController().signal;
  const model = (sessionId: string, revisionOf?: string, external = false) => {
    const tools = createScoreArtifactToolset({ ...setup(sessionId), ...(revisionOf ? { revisionOf } : {}), signal, actor: external ? {kind:'mcp',clientId:'external',clientName:'Client'} : { kind: 'model', profileId: 'p', model: 'composer' }, assertLiveSetCurrent() {} });
    return async (args: Record<string, unknown>) => tools.callTool({ id: 'passage', name: 'score_passage_library', arguments: JSON.stringify(args) });
  };
  const marks = '<direction><direction-type><words relative-y="12">dolce</words></direction-type></direction>' +
    '<direction><direction-type><dynamics><p/></dynamics></direction-type><sound dynamics="40"/></direction>';
  const marked = xml.replace('<note id="a">', marks + '<note id="a">');
  await createScoreDraft(directory, first, { id: 'source', document: importScoreDocument(marked) });
  const source = await createScoreWindowState({ ...setup(first), source: { kind: 'draft', id: 'source' } });
  const save = { draftId: 'source', expectedRevision: 0, label: 'Downbeat', noteIds: ['a'], anchorNoteId: 'a' };
  const { favoriteId: id } = await source.trustedOperate('passage_save', save);
  assert.ok(id);
  assert.equal((await source.trustedOperate('passage_save', save)).favoriteId, id);
  await assert.rejects(source.trustedOperate('passage_save', { ...save, noteIds: ['absent'] }));
  await source.close();
  await deleteScoreDraft(directory, first, 'source');
  const call = model(second);
  const listed = await call({ action: 'list', query: 'downB', offset: 0 });
  assert.equal(listed.failed, undefined, listed.content);
  assert.deepEqual(JSON.parse(listed.content).entries.map((e: { id: string }) => e.id), [id]);
  const owner = destination();
  await createScoreDraft(directory, second, { id: 'destination', document: owner });
  const start = () => createScoreWindowState({ ...setup(second), source: { kind: 'draft', id: 'destination' } });
  const editor = await start(), input = { draftId: 'destination', expectedRevision: 0, id, target };
  const initial = editor.snapshot().workspace;
  const previewRequest = {draftId:'destination',expectedRevision:0,id};
  const preview = await editor.trustedOperate('passage_preview',previewRequest);
  assert.ok('events' in preview.passagePreview);
  assert.deepEqual(preview.passagePreview.events.map(n=>[n.pitch,n.startTime,n.duration]),[[60,0,1]]);
  assert.deepEqual(editor.snapshot().workspace,initial);
  const retainedText = await readLibraryPassage(directory,id,signal);
  for (const to of [{partId:'K',staff:1,voice:'2'},{partId:'K',staff:2,voice:'1'}]) {
    const conflict = {...input,lanes:[{lane:'lane-1',to}]};
    await assert.rejects(editor.trustedOperate('passage_inspect',conflict));
    await assert.rejects(editor.trustedOperate('passage_paste',conflict));
  }
  assert.deepEqual(editor.snapshot().workspace,initial);
  const changed = await editor.trustedOperate('passage_paste', input);
  const notes = inspectScoreDocument(changed.workspace.document).notes.filter(n => n.kind === 'pitched');
  assert.deepEqual(notes.map(n => [n.pitch?.step, n.at]), [['C', '1']]);
  assert.notEqual(notes[0]!.id, 'a');
  const annotations = inspectScoreDocument(changed.workspace.document).annotations;
  const word = annotations.find(a => a.kind === 'words');
  assert.ok(word && word.text === 'dolce');
  assert.deepEqual([word.at, word.relativeY], ['1', 12]);
  const dynamics = annotations.find(a => a.kind === 'dynamics');
  assert.deepEqual(dynamics?.marks, [{ symbol: 'p' }]);
  assert.match(changed.workspace.document.xml, /pearl/);
  assert.equal(await readLibraryPassage(directory,id,signal),retainedText);
  assert.deepEqual(notes.map(n=>[n.midiPitch,Number(n.at)-1,Number(n.duration)]),preview.passagePreview.events.map(n=>[n.pitch,n.startTime,n.duration]));
  await assert.rejects(editor.trustedOperate('passage_paste', input));
  const undo = await editor.trustedOperate('history', { draftId: 'destination', expectedRevision: 1, direction: 'undo' });
  assert.equal(undo.workspace.document.xml, owner.xml);
  await editor.trustedOperate('history', { draftId: 'destination', expectedRevision: 2, direction: 'redo' });
  await editor.close();
  const original = new TextEncoder().encode(owner.xml);
  const artifact = await saveScoreArtifact(directory, second, { label: 'Target', document: owner, source: { kind: 'editor' },
    original:{name:'destination.musicxml',mediaType:'application/xml',bytes:original} });
  const external = model(second, artifact.id, true);
  assert.equal((await external({action:'preview',id})).invalidArguments,true);
  const scoped = await external({ action: 'list', query: 'Downbeat' });
  assert.equal(JSON.parse(scoped.content).total, 0);
  for (const action of ['inspect','paste']) {
    const denied = await external({action,id,artifactRef:artifact.id,expectedRevision:0,target});
    assert.equal(denied.failed,true);
  }
  const pasted = await model(second, artifact.id)({ action: 'paste', id, artifactRef: artifact.id, expectedRevision: 0, target });
  assert.equal(pasted.failed, undefined, pasted.content);
  const result = await readScoreArtifact(directory, second, pasted.artifacts![0]!.id);
  assert.equal(result.artifact.version.derivedFromId, artifact.id);
  assert.deepEqual(new Uint8Array((await readScoreArtifactOriginal(directory,second,result.artifact.id))!.bytes),original);
  assert.ok(result.document.version !== 3);
  assert.deepEqual(inspectScoreDocument(result.document).annotations.map(a => a.kind).sort(), annotations.map(a => a.kind).sort());
  const copiedNote = inspectScoreDocument(result.document).notes.find(n => n.kind === 'pitched')!.id;
  const stored = await call({ action: 'save', artifactRef: result.artifact.id, expectedRevision: 1, label: 'Answer', noteIds: [copiedNote], anchorNoteId: copiedNote });
  assert.equal(stored.failed, undefined, stored.content);
  const permitted = await external({action:'list',query:'Answer'});
  assert.equal(JSON.parse(permitted.content).total,1);
  const ref = JSON.parse(stored.content).id;
  const baseline = await listScoreArtifacts(directory,second);
  for (const caller of [external,model(second)]) {
    for (const action of ['inspect','paste']) {
      for (const to of [{partId:'K',voice:'2',staff:1},{partId:'K',voice:'1',staff:2}]) {
        const rejected = await caller({action,id:ref,artifactRef:artifact.id,expectedRevision:0,target,lanes:[{lane:'lane-1',to}]});
        assert.equal(rejected.invalidArguments,true,rejected.content);
      }
    }
  }
  assert.deepEqual(await listScoreArtifacts(directory,second),baseline);
  assert.equal((await external({action:'inspect',id:ref,artifactRef:artifact.id,expectedRevision:0,target})).failed,undefined);
  assert.equal((await external({action:'paste',id:ref,artifactRef:result.artifact.id,expectedRevision:1,target})).invalidArguments,true);
  const cueRequest = { id, artifactRef: artifact.id, expectedRevision: 0, target, cue: {} };
  const inspected = await model(second,artifact.id)({ ...cueRequest, action:'inspect' });
  assert.equal(JSON.parse(inspected.content).cue.label,'Keys');
  const overlay = await model(second,artifact.id)({ ...cueRequest, action:'paste' });
  assert.equal(overlay.failed,undefined,overlay.content);
  const written = (await readScoreArtifact(directory,second,overlay.artifacts![0]!.id)).document;
  assert.ok(written.version!==3);
  const cue = inspectScoreDocument(written).notes.find(n=>n.kind==='pitched')!;
  assert.ok(cue.cue); assert.notEqual(cue.voice,target.voice);
  assert.equal(await deleteLibraryMaterial(directory, id, () => {}), true);
  assert.equal((await listLibraryMaterials(directory, { offset: 0, query: 'Downbeat', signal })).total, 0);
  const reopened = await start(); assert.equal(reopened.snapshot().workspace.document.xml, changed.workspace.document.xml);
  await assert.rejects(reopened.trustedOperate('passage_paste', { ...input, expectedRevision: 3 }));
  await reopened.close();
});

test('a rejected publication releases its media and an uncertain commit recovers the same detached performance', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'score-passage-fault-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { id:sessionId } = await createSession(directory, { title:'Clip',projectKey:'set',scope:{kind:'selection',identity:'set',label:'Set'} });
  const { document } = await importClipScore([
    { pitch:60, startTime:0, duration:1, velocity:77, probability:0.37, velocityDeviation:4.25, releaseVelocity:31.5, muted:true, selected:true },
    { pitch:69, startTime:1, duration:1 },
  ],{title:'Private capture'});
  await createScoreDraft(directory,sessionId,{id:'clip',document});
  const note = inspectScoreDocument(document).notes.find(n=>n.midiPitch===60)!;
  const signal = createHostAbortController().signal;
  const input = { sessionId, projectKey:'set',owner:{kind:'draft' as const,id:'clip'},expectedRevision:0,noteIds:[note.id],anchorNoteId:note.id,label:'Motif',signal,assertCurrent(){} };
  let failure:'notation'|'write'|'commit'|undefined='notation';
  const restore = interceptStoredWrites(t,{
    beforeWrite(write) { if(failure==='notation' && write.key.endsWith('/notation.xml')) throw new Error('notation write failed'); if (failure==='write' && write.key.endsWith('/item.json')) throw new Error('disk failure'); },
    afterCommit(writes) { if (failure==='commit' && writes.some(write=>write.key.endsWith('/item.json'))) { failure=undefined; throw new Error('receipt lost'); } },
  });
  try {
    await assert.rejects(saveLibraryPassage(directory,input));
    assert.deepEqual(await listStoredEntries(directory,MATERIAL_LIBRARY_ROOT),[]);
    failure='write'; await assert.rejects(saveLibraryPassage(directory,input));
    assert.deepEqual(await listStoredEntries(directory,MATERIAL_LIBRARY_ROOT),[]);
    failure='commit';
    await assert.rejects(saveLibraryPassage(directory,input),StorageCommitOutcomeUnknownError);
    const entry = await saveLibraryPassage(directory,input);
    assert.equal((await listLibraryMaterials(directory,{offset:0,signal})).total,1);
    const fragment = parseScoreClipboard(await readLibraryPassage(directory,entry.id,signal));
    assert.equal(fragment.events.length,1);
    const group = fragment.groups[0]; assert.ok(group?.kind==='clip');
    assert.deepEqual(group.notes.map(({velocity,probability,velocityDeviation,releaseVelocity,muted})=>({velocity,probability,velocityDeviation,releaseVelocity,muted})),
      [{velocity:77,probability:0.37,velocityDeviation:4.25,releaseVelocity:31.5,muted:true}]);
    await deleteLibraryMaterial(directory,entry.id,()=>{});
    const replacement = await saveLibraryPassage(directory,input);
    assert.notEqual(entry.id,replacement.id);
    assert.equal(await deleteLibraryMaterial(directory,entry.id,()=>{}),false);
    await assert.rejects(readLibraryPassage(directory,entry.id,signal));
    assert.equal(parseScoreClipboard(await readLibraryPassage(directory,replacement.id,signal)).groups.length,1);
  } finally { restore(); }
});

test('a renamed native project source supplies a tied drum passage to an independent Session', async t => {
  const directory = await mkdtemp(join(tmpdir(),'score-passage-kit-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  async function open(title:string, document:ReturnType<typeof projectFromLeaf> | ReturnType<typeof destination>) {
    const {id:sessionId} = await createSession(directory,{title,projectKey:'set',scope:{kind:'selection',identity:'set',label:'Set'}});
    await createScoreDraft(directory,sessionId,{id:'draft',document});
    const state = await createScoreWindowState({storageDirectory:directory,sessionId,projectKey:'set',source:{kind:'draft',id:'draft'}});
    t.after(()=>state.close());
    return {state,sessionId};
  }
  const kit = createScoreDocument({title:'Rehearsal',parts:[{id:'D',presetId:'drum-kit'}],measures:1,meter:{beats:4,beatType:4}});
  const original = inspectScoreDocument(kit), anchorNoteId = original.notes[0]!.id;
  const instrumentId = original.parts[0]!.percussion!.find(drum=>drum.key===42)!.id;
  const patch = '<sound><midi-instrument id="'+instrumentId+'"><midi-channel>5</midi-channel><midi-unpitched>69</midi-unpitched></midi-instrument></sound>';
  const project = projectFromLeaf(importScoreDocument(kit.xml.replace('<note',patch+'<note'))), sourceId = project.sources[0]!.id;
  const from = await open('Rhythm',project), to = await open('Arrangement',destination());
  const native = {draftId:'draft',sourceId};
  await from.state.trustedOperate('edit',{...native,expectedRevision:0,edits:[{type:'set-document-info',changes:{title:'Studio kit'}}]});
  await from.state.trustedOperate('edit',{...native,expectedRevision:1,edits:[
    {type:'set-unpitched',noteId:anchorNoteId,input:{kind:'unpitched',instrumentId,displayStep:'G',displayOctave:5,notehead:'x'}},
    {type:'split-event',noteId:anchorNoteId,offset:'2'},
  ]});
  const {favoriteId:id} = await from.state.trustedOperate('passage_save',{...native,expectedRevision:2,label:'Held cymbal',anchorNoteId,noteIds:[anchorNoteId]});
  const cursor = {...target,offset:'0'}, at = {draftId:'draft',expectedRevision:0};
  const listed = (await to.state.trustedOperate('passage_list',{...at,query:'Held cymbal',offset:0})).passagePage!;
  assert.deepEqual(listed.entries.map(e=>[e.id,e.sourceName,e.eventCount,e.sourceLabel]),[[id,'Studio kit',1,'Studio kit · Rehearsal · Rhythm']]);
  const preview=(await to.state.trustedOperate('passage_preview',{...at,id})).passagePreview;
  assert.ok('events' in preview);
  const before = (await readScoreDraft(directory,to.sessionId,'draft')).document;
  const pasted = await to.state.trustedOperate('passage_paste',{...at,id,target:cursor});
  assert.equal(pasted.workspace.document.revision,1);
  const notes = inspectScoreDocument(pasted.workspace.document).notes.filter(n=>n.kind==='unpitched');
  assert.deepEqual(notes.map(n=>[n.partId,n.duration,n.percussion?.notehead]),[['K','2','x'],['K','2','x']]);
  assert.notEqual(notes[0]!.percussion!.instrumentId,instrumentId);
  const score = (await readScoreDraft(directory,to.sessionId,'draft')).document;
  const clip = projectedPartLanes((await projectScoreNotes(score)).notes).flat();
  assert.deepEqual(clip.map(n=>[n.pitch,n.startTime,n.duration]),[[68,0,4]]);
  assert.deepEqual(preview.events.map(n=>[n.pitch,n.startTime,n.duration]),clip.map(n=>[n.pitch,n.startTime,n.duration]));
  const file = parseMidi(await exportScoreMidi(score));
  const midi = file.tracks.flatMap(track=>{
    let tick=0; return track.flatMap(event=>{tick+=event.deltaTime; return event.type==='noteOn' || event.type==='noteOff' ?
      [[event.type,event.channel,event.noteNumber,tick/file.header.ticksPerBeat!]] : [];});
  });
  assert.deepEqual(midi,[['noteOn',4,68,0],['noteOff',4,68,4]]);
  await to.state.trustedOperate('history',{draftId:'draft',expectedRevision:1,direction:'undo'});
  assert.deepEqual((await readScoreDraft(directory,to.sessionId,'draft')).document,{...before,revision:2});
  const written = await readScoreDraft(directory,from.sessionId,'draft');
  assert.ok(written.document.version === 3);
  const conditionalXml = written.document.sources[0]!.document.xml.replace('<sound>','<barline location="left"><repeat direction="forward"/></barline><sound time-only="2">')
    .replace('</measure>','<barline location="right"><repeat direction="backward"/></barline></measure>');
  const conditional = await open('Two passes',importScoreDocument(conditionalXml));
  await assert.rejects(conditional.state.trustedOperate('passage_save',{...at,label:'Variable cymbal',anchorNoteId,noteIds:[anchorNoteId]}),/one MIDI channel and key/);
  assert.equal((await listLibraryMaterials(directory,{offset:0,signal:createHostAbortController().signal})).total,1);

});


test('relative preview events match pasted fractional chord, tie and percussion timing',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'score-preview-transfer-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  const session=await createSession(directory,{title:'Transfer',projectKey:'set',scope:{kind:'selection',identity:'set',label:'Set'}});
  const source=importScoreDocument(passagePreviewXml.replace('</note></measure><measure number="6">','</note><note id="c"><chord/><pitch><step>E</step><octave>4</octave></pitch><duration>12</duration><voice>a</voice><type>half</type></note></measure><measure number="6">'));
  await createScoreDraft(directory,session.id,{id:'source',document:source});
  const signal=createHostAbortController().signal;
  const saved=await saveLibraryPassage(directory,{sessionId:session.id,projectKey:'set',owner:{kind:'draft',id:'source'},expectedRevision:0,label:'Chord',noteIds:['r','a','c','h'],anchorNoteId:'a',signal,assertCurrent(){}});
  const destination=createScoreDocument({title:'Target',parts:[{id:'K',name:'Keys',presetId: 'treble-staff'},{id:'D',presetId:'drum-kit'}],measures:2,meter:{beats:4,beatType:4}});
  await createScoreDraft(directory,session.id,{id:'destination',document:destination});
  const state=await createScoreWindowState({storageDirectory:directory,sessionId:session.id,projectKey:'set',source:{kind:'draft',id:'destination'}});t.after(()=>state.close());
  const request={draftId:'destination',expectedRevision:0,id:saved.id};
  const preview=(await state.trustedOperate('passage_preview',request)).passagePreview;
  assert.ok('events' in preview);
  const captured=await readLibraryPassage(directory,saved.id,signal),fragment=parseScoreClipboard(captured);
  const lanes=fragment.lanes.map(lane=>({lane:lane.id,to:{partId:fragment.parts.find(p=>p.id===lane.part)!.name==='Kit'?'D':'K',voice:'1',staff:1}}));
  const pasted=await state.trustedOperate('passage_paste',{...request,target:{partId:'K',measureIndex:0,offset:'1',voice:'1',staff:1},lanes});
  const notes=projectedPartLanes((await projectScoreNotes((await readScoreDraft(directory,session.id,'destination')).document)).notes).flat();
  const order=(a:number[],b:number[])=>a[0]!-b[0]!||a[1]!-b[1]!;
  assert.deepEqual(notes.map(n=>[n.pitch,n.startTime,n.duration]).sort(order),preview.events.filter(n=>n.kind!=='rest').map(n=>[n.pitch!,n.startTime,n.duration]).sort(order));
  assert.deepEqual(preview.events.filter(n=>n.kind==='rest').map(n=>[n.startTime,n.duration]),[[0,1]]);
  assert.equal(await readLibraryPassage(directory,saved.id,signal),captured);
  assert.match(pasted.workspace.document.xml,/private-value/);
});
