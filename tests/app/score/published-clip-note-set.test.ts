import assert from 'node:assert/strict';
import test from 'node:test';
import { writeMidi } from 'midi-file';
import { importClipScore } from '../../../src/score/clip-source.js';
import { performanceNotes } from '../../../src/score/midi-performance.js';
import { arrangeScore, projectFromLeaf } from '../../../src/score/project.js';
import { bookmarkTarget } from '../../../src/score/xml-bookmarks.js';
import { parseMusicXml } from '../../../src/score/xml.js';
import { interceptStoredWrites } from '../../storage/support/sqlite-fault-test-helpers.js';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { projectScoreNotes } from '../../../src/score/note-performance.js';
import { readScoreDraft } from '../../../src/storage/score-drafts.js';
import { playedNote, score } from '../../live/support/score-publication-host.js';
import { publicationWindow, publishForReadback } from './support/publication-window.js';
import { waitForScore } from './support/window-fixture.js';

const rest = '<note id="space"><rest/><duration>4</duration><voice>3</voice><type>whole</type></note>';
const words = '<direction><direction-type><words>Keep this</words></direction-type></direction>';
const read = (h: Awaited<ReturnType<typeof publicationWindow>>) => readScoreDraft(h.dir,h.session.id,h.params().draftId);

test('splitting a published passage preserves the linked Clip and reads a new note across the cut', async t => {
  const project = projectFromLeaf(importScoreDocument(score(rest.replace('<voice>3</voice>', '') + playedNote('right', 5))));
  const h = await publicationWindow(t, project);
  const partId = inspectScoreDocument(h.window.snapshot().workspace.document).parts[1]!.id;
  const target = await publishForReadback(h, partId), writes = { ...h.writes };
  await h.call('live_enable');
  const split = await h.call('edit', { edits: [{ type: 'split-occurrence', occurrenceId: project.occurrences[0]!.id, at: '2' }] });
  assert.equal(split.workspace.occurrences!.length, 2);
  assert.equal(split.live?.status, 'synced');
  assert.deepEqual(h.writes, writes);
  assert.deepEqual((await h.ledger())!.targets[0]!.baseline.sources, target.baseline.sources);
  assert.equal((await h.call('live_enable')).live?.status, 'synced');

  const clip = h.created[0]!;
  clip.notes[0]!.velocity = 95;
  clip.notes.push({ pitch: 67, startTime: 1, duration: 2, velocity: 90 });
  await h.call('live_reload', { targetId: target.targetId });
  const after = (await read(h)).document;
  assert.ok(after.version === 3);
  const native = await projectScoreNotes(after.sources[0]!.document, { parts: new Set(['P2']) });
  assert.deepEqual(native.notes.map(n => [n.start.toFraction(), n.end.toFraction(), n.pitch, n.velocity]),
    [['1', '3', 67, 90], ['4', '5', 72, 95]]);
  assert.deepEqual(h.writes, writes);
});

test('a published copy of a split sustain keeps both independent visits and protects the shared source', async t => {
  const note = playedNote('held', 4).replace('<duration>1', '<duration>4').replace('quarter', 'whole');
  const project = projectFromLeaf(importScoreDocument(score(note)));
  const h = await publicationWindow(t, project);
  await h.call('edit', { edits: [
    { type: 'split-occurrence', occurrenceId: project.occurrences[0]!.id, at: '2' },
    { type: 'copy-project-range', start: '0', end: '4', at: '4' },
  ] });
  const partId = inspectScoreDocument(h.window.snapshot().workspace.document).parts[1]!.id;
  const target = await publishForReadback(h, partId), clip = h.created[0]!;
  assert.deepEqual(clip.notes.map(n => [n.startTime, n.duration]), [[0, 4], [4, 4]]);
  const before = await read(h), ledger = await h.ledger(), writes = { ...h.writes };
  clip.notes[1]!.velocity = 95;
  await assert.rejects(h.call('live_reload', { targetId: target.targetId }), /playback visits share/u);
  assert.deepEqual(await read(h), before);
  assert.deepEqual(await h.ledger(), ledger);
  assert.deepEqual(h.writes, writes);
});

test('joining independent placements keeps published row identities on reconnect and the next linked edit', async t => {
  const phrase = score(playedNote('head', 4) + '<forward><duration>3</duration></forward>');
  const project = projectFromLeaf(importScoreDocument(phrase)), first = project.occurrences[0]!;
  project.occurrences.push({ id: 'second', sourceId: first.sourceId, laneId: first.id, at: '4' });
  const h = await publicationWindow(t, project);
  const partId = inspectScoreDocument(h.window.snapshot().workspace.document).parts[1]!.id;
  const target = await publishForReadback(h, partId), writes = { ...h.writes };
  const original = target.baseline.sources.map(n => [n.id, n.originHash]);
  await h.call('live_enable');
  const joined = await h.call('edit', { edits: [{ type: 'join-occurrences', firstId: first.id, secondId: 'second' }] });
  assert.equal(joined.workspace.occurrences!.length, 1);
  assert.equal((await h.call('live_enable')).live?.status, 'synced');
  assert.deepEqual(h.writes, writes);
  await h.call('edit', { sourceId: first.sourceId, edits: [{ type: 'set-note-velocity', noteId: 'head', velocity: 95 }] });
  await waitForScore(() => h.window.snapshot().live?.status === 'synced');
  assert.deepEqual(h.created[0]!.notes.map(n => [n.startTime, n.velocity]), [[0, 95], [4, 95]]);
  assert.deepEqual((await h.ledger())!.targets[0]!.baseline.sources.map(n => [n.id, n.originHash]), original);
  assert.equal(h.writes.notes, writes.notes + 1);
});

test('a numbered visit moved ahead of its original placement still confirms a matching deletion', async t => {
  const phrase = score(playedNote('head', 4) + '<forward><duration>3</duration></forward>');
  const project = projectFromLeaf(importScoreDocument(phrase)), first = project.occurrences[0]!;
  project.occurrences.push({ id: 'loop', sourceId: first.sourceId, laneId: first.id, at: '4',
    sourceStart: '0', sourceEnd: '4', repeatFrom: '0', playLength: '8' });
  const split = await arrangeScore(project, [
    { type: 'join-occurrences', firstId: first.id, secondId: 'loop' },
    { type: 'split-occurrence', occurrenceId: first.id, at: '8' },
  ]);
  const moved = await arrangeScore(split, [
    { type: 'move-occurrence', occurrenceId: first.id, at: '4' },
    { type: 'move-occurrence', occurrenceId: split.occurrences[1]!.id, at: '0' },
  ]);
  const h = await publicationWindow(t, moved);
  const partId = inspectScoreDocument(h.window.snapshot().workspace.document).parts[1]!.id;
  const target = await publishForReadback(h, partId), writes = { ...h.writes };
  assert.deepEqual(target.baseline.sources.map(n => n.startTime), [0, 4, 8]);
  await h.call('edit', { sourceId: first.sourceId, edits: [{ type: 'delete-note', noteId: 'head' }] });
  h.created[0]!.notes.length = 0;
  const before = await read(h);
  await h.call('live_reload', { targetId: target.targetId });
  assert.deepEqual(await read(h), before);
  assert.deepEqual((await h.ledger())!.targets[0]!.baseline.sources, []);
  assert.deepEqual(h.writes, writes);
});

test('an empty published part can add, delete and re-add a split Live note',async t=>{
  const h=await publicationWindow(t,score(words+rest)),target=await publishForReadback(h,'P2');
  const clip=h.created[0]!,reload=()=>h.call('live_reload',{targetId:target.targetId});
  const original=await read(h),writes={...h.writes};
  assert.deepEqual(target.baseline.sources,[]);
  clip.notes.push({pitch:67,startTime:1,duration:1.25,velocity:90,releaseVelocity:23});
  await reload();
  const inserted=(await read(h)).document;
  assert.ok(inserted.version!==3);
  const native=inspectScoreDocument(inserted);
  const added=native.notes.find(n=>n.partId==='P2' && n.kind==='pitched')!;
  assert.equal(added.voice,'3');
  assert.equal(added.staff,1);
  assert.equal(native.directions[0]!.id,inspectScoreDocument(original.document.version===3?original.document.sources[0]!.document:original.document).directions[0]!.id);
  const baseline=(await h.ledger())!.targets[0]!.baseline;
  assert.deepEqual(baseline.sources.map(row=>[row.startTime,row.duration,row.velocity,row.releaseVelocity]),[[1,1.25,90,23]]);
  assert.ok(baseline.sources[0]!.originHash);
  await h.call('history',{direction:'undo'});
  assert.deepEqual((await projectScoreNotes((await read(h)).document,{parts:new Set(['P2'])})).notes,[]);
  await h.call('history',{direction:'redo'});
  assert.deepEqual((await projectScoreNotes((await read(h)).document,{parts:new Set(['P2'])})).notes,(await projectScoreNotes(inserted,{parts:new Set(['P2'])})).notes);
  clip.notes[0]!.velocity=103;
  await reload();
  const next=(await h.ledger())!.targets[0]!.baseline;
  assert.equal(next.sources[0]!.id,baseline.sources[0]!.id);
  assert.equal(next.sources[0]!.velocity,103);
  clip.notes.length=0;
  await reload();
  const silent=await read(h);
  assert.deepEqual((await projectScoreNotes(silent.document,{parts:new Set(['P2'])})).notes,[]);
  assert.deepEqual((await h.ledger())!.targets[0]!.baseline.sources,[]);
  const played = async () => (await projectScoreNotes((await read(h)).document,{parts:new Set(['P2'])})).notes
    .map(note=>[note.pitch,note.start.toFraction(),note.end.toFraction(),note.velocity,note.releaseVelocity]);
  const sounding=[[67,'1','9/4',103,23]];
  await h.call('history',{direction:'undo'});
  assert.deepEqual(await played(),sounding);
  const undone=await read(h);
  await reload();
  assert.deepEqual(await read(h),undone);
  assert.ok(h.window.snapshot().workspace.canRedo);
  await h.call('history',{direction:'redo'});
  assert.deepEqual(await played(),[]);
  const redone=(await read(h)).document;
  assert.ok(redone.version!==3 && silent.document.version!==3);
  assert.equal(redone.xml,silent.document.xml);
  clip.notes.push({pitch:67,startTime:1,duration:1.25,velocity:103,releaseVelocity:23});
  await reload();
  assert.deepEqual(await played(),sounding);
  assert.deepEqual((await h.ledger())!.targets[0]!.baseline.sources.map(n=>[n.pitch,n.startTime,n.duration,n.velocity,n.releaseVelocity]),[[67,1,1.25,103,23]]);
  await h.call('history',{direction:'undo'});
  assert.deepEqual(await played(),[]);
  await h.call('history',{direction:'redo'});
  assert.deepEqual(await played(),sounding);
  assert.deepEqual(h.writes,writes);
});

test('a chord member can be added and a marked chord leader removed without changing the other notes',async t=>{
  const head=playedNote('lead',4).replace('</note>','<notations><articulations><staccato/></articulations><technical><fingering>2</fingering></technical></notations></note>');
  const chord=head+playedNote('peer',4).replace('<pitch><step>C','<chord/><pitch><step>E');
  const h=await publicationWindow(t,score(words+chord+playedNote('later',5))),target=await publishForReadback(h,'P2');
  const clip=h.created[0]!,reload=()=>h.call('live_reload',{targetId:target.targetId}),writes={...h.writes};
  const before=(await projectScoreNotes((await read(h)).document,{parts:new Set(['P2'])})).notes;
  clip.notes.unshift({pitch:67,startTime:0,duration:1,velocity:77,releaseVelocity:23});
  await reload();
  clip.notes.splice(clip.notes.findIndex(n=>n.pitch===60),1);
  await reload();
  const after=(await read(h)).document;
  assert.ok(after.version!==3);
  const notes=inspectScoreDocument(after).notes;
  assert.equal(notes.some(n=>n.id==='lead'),false);
  assert.equal(notes.filter(n=>n.partId==='P2' && n.at==='0' && n.kind==='pitched' && !n.chord).length,1);
  const projected=(await projectScoreNotes(after,{parts:new Set(['P2'])})).notes;
  assert.deepEqual(projected.filter(note=>note.pitch!==67),before.filter(note=>note.pitch!==60));
  assert.deepEqual(projected.filter(note=>note.pitch===67).map(n=>[n.velocity,n.releaseVelocity]),[[77,23]]);
  assert.deepEqual(h.writes,writes);
});

const pitched = (id:string, step:string) => playedNote(id,4).replace('<step>C','<step>'+step);
const localInsert = (offset:string,step:string) => ({type:'insert-event',position:{partId:'P2',measureIndex:0,offset,staff:1,voice:'1'},
  duration:{value:'quarter',dots:0},content:{kind:'chord',notes:[{kind:'pitched',pitch:{step,octave:4}}]}});

test('a Live addition and existing velocity change merge with independent local edits',async t=>{
  const phrase=score(pitched('a','C')+pitched('b','D')+pitched('c','E')+rest.replace('<voice>3</voice>',''));
  const h=await publicationWindow(t,phrase),target=await publishForReadback(h,'P2');
  const clip=h.created[0]!,reload=()=>h.call('live_reload',{targetId:target.targetId}),writes={...h.writes};
  await h.call('edit',{edits:[{type:'set-note-velocity',noteId:'a',velocity:102},{type:'delete-note',noteId:'b'},localInsert('3','G')]});
  clip.notes.find(note=>note.pitch===64)!.velocity=99;
  clip.notes.push({pitch:69,startTime:4,duration:1,velocity:91});
  await reload();
  const after=(await read(h)).document;
  assert.deepEqual((await projectScoreNotes(after,{parts:new Set(['P2'])})).notes.map(n=>[n.pitch,n.velocity]),
    [[60,102],[64,99],[67,80],[69,91]]);
  const remote=(await h.ledger())!.targets[0]!.baseline.sources;
  assert.deepEqual(remote.map(n=>[n.pitch,n.velocity]),[[60,80],[62,80],[64,99],[69,91]]);
  const prior=await read(h);
  await reload();
  assert.deepEqual(await read(h),prior);
  assert.deepEqual(h.writes,writes);
});

test('a shared deletion of an entire sustain confirms the empty remote and retains redo',async t=>{
  const tie=playedNote('a',4).replace('<type>','<tie type="start"/><type>')+
    playedNote('b',4).replace('<type>','<tie type="stop"/><type>');
  const h=await publicationWindow(t,score(tie)),target=await publishForReadback(h,'P2');
  const clip=h.created[0]!,reload=()=>h.call('live_reload',{targetId:target.targetId}),writes={...h.writes};
  await h.call('edit',{edits:[{type:'delete-note',noteId:'a'}]});
  await h.call('edit',{edits:[localInsert('0','E')]});
  await h.call('history',{direction:'undo'});
  const prior=await read(h);
  const leaf=prior.document;
  assert.ok(leaf.version!==3);
  assert.deepEqual(inspectScoreDocument(leaf).notes.filter(n=>n.partId==='P2').map(n=>[n.id,n.kind]),[['a','rest'],['b','rest']]);
  clip.notes.length=0;
  await reload();
  assert.deepEqual(await read(h),prior);
  assert.deepEqual((await h.ledger())!.targets[0]!.baseline.sources,[]);
  assert.ok(h.window.snapshot().workspace.canRedo);
  await h.call('history',{direction:'redo'});
  assert.deepEqual((await projectScoreNotes((await read(h)).document,{parts:new Set(['P2'])})).notes.map(n=>n.pitch),[64]);
  assert.deepEqual(h.writes,writes);
});

test('an identical local addition supplies the remote row identity without editing the score',async t=>{
  const h=await publicationWindow(t,score(rest.replace('<voice>3</voice>',''))),target=await publishForReadback(h,'P2');
  await h.call('edit',{edits:[localInsert('1','E')]});
  const prior=await read(h),writes={...h.writes};
  const local=(await projectScoreNotes(prior.document,{parts:new Set(['P2'])})).notes[0]!;
  h.created[0]!.notes.push({pitch:64,startTime:1,duration:1,velocity:80});
  await h.call('live_reload',{targetId:target.targetId});
  assert.deepEqual(await read(h),prior);
  assert.equal((await h.ledger())!.targets[0]!.baseline.sources[0]!.id,local.id);
  assert.deepEqual(h.writes,writes);
});

for (const reason of ['changed in the score','locally silenced','score text','more than one voice','write fault','another linked Clip'] as const) {
  test('a failed note set merge preserves draft, ledger and SDK writes for '+reason,async t=>{
    const a=playedNote('a',4).replace('</note>',reason==='score text'?'<lyric><text>Keep it</text></lyric></note>':'</note>');
    const multi=reason==='more than one voice'?'<backup><duration>1</duration></backup>'+pitched('b','E').replace('<type>','<voice>2</voice><type>'):'';
    const xml=score(a+multi+rest.replace('<voice>3</voice>',''));
    const project=reason==='another linked Clip'?projectFromLeaf(importScoreDocument(xml)):undefined;
    const h=await publicationWindow(t,project??xml);
    if (project) await publishForReadback(h,'P2',project.sources[0]!.id);
    const part=project?inspectScoreDocument(h.window.snapshot().workspace.document).parts[1]!.id:'P2';
    const target=await publishForReadback(h,part),reload=()=>h.call('live_reload',{targetId:target.targetId});
    const clip=h.created.at(-1)!;
    if (reason==='changed in the score') await h.call('edit',{edits:[{type:'set-note-velocity',noteId:'a',velocity:115}]});
    if (reason==='locally silenced') await h.call('edit',{edits:[{type:'set-cue',noteId:'a',enabled:true}]});
    if (reason==='changed in the score' || reason==='score text' || reason==='locally silenced') clip.notes.length=0;
    else clip.notes.push({pitch:69,startTime:2,duration:1});
    const prior=await read(h),ledger=await h.ledger(),writes={...h.writes},notes=clip.notes.map(n=>({...n}));
    const stop=reason==='write fault'?interceptStoredWrites(t,{beforeWrite(write){if(write.key.includes('/live-project/'))throw Error('write fault');}}):undefined;
    try {
      await assert.rejects(reload(),reason==='more than one voice'?/unambiguous score staff and voice/u:reason==='locally silenced'?/changed in the score/u:new RegExp(reason,'u'));
    } finally {stop?.();}
    assert.deepEqual(await read(h),prior);
    assert.deepEqual(await h.ledger(),ledger);
    assert.deepEqual(h.writes,writes);
    assert.deepEqual(clip.notes,notes);
  });
}

test('an added chord note and a deletion of the original complete tie stay in the placed source',async t=>{
  const tied=score('<forward><duration>1</duration></forward>'+playedNote('attack',4).replace('<type>','<tie type="start"/><type>')+
    playedNote('release',4).replace('<type>','<tie type="stop"/><type>')+rest.replace('<voice>3</voice>',''));
  const project=projectFromLeaf(importScoreDocument(tied));
  Object.assign(project.occurrences[0]!,{at:'5',sourceStart:'1',sourceEnd:'7'});
  const h=await publicationWindow(t,project);
  const part=inspectScoreDocument(h.window.snapshot().workspace.document).parts[1]!.id;
  const target=await publishForReadback(h,part),clip=h.created[0]!,reload=()=>h.call('live_reload',{targetId:target.targetId});
  assert.deepEqual(clip.notes.map(n=>[n.pitch,n.startTime,n.duration]),[[60,5,2]]);
  clip.notes.push({pitch:64,startTime:5,duration:2,velocity:78,releaseVelocity:30});
  await reload();
  clip.notes.splice(0,1);
  await reload();
  const owner=(await read(h)).document;
  assert.ok(owner.version===3);
  const leaf=owner.sources[0]!.document;
  assert.deepEqual((await projectScoreNotes(leaf,{parts:new Set(['P2'])})).notes.map(n=>[n.pitch,n.start.toFraction(),n.end.toFraction(),n.releaseVelocity]),[[64,'1','3',30]]);
  assert.equal(inspectScoreDocument(leaf).notes.filter(n=>n.partId==='P2' && n.kind==='pitched').length,2);
  assert.deepEqual(owner.occurrences,project.occurrences);
});

for (const kind of ['midi','clip'] as const) {
  test('recorded '+kind+' addition and deletion preserve other exact source events',async t=>{
    const recorded=[{pitch:60,startTime:.125,duration:1,velocity:83,releaseVelocity:26},{pitch:64,startTime:1.5,duration:.625,velocity:79,releaseVelocity:32}];
    const midi=Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[[
      {type:'controller',channel:0,controllerType:1,value:37,deltaTime:0},
      {type:'noteOn',channel:0,noteNumber:60,velocity:83,deltaTime:60},
      {type:'noteAftertouch',channel:0,noteNumber:60,amount:44,deltaTime:120},
      {type:'noteOff',channel:0,noteNumber:60,velocity:26,deltaTime:360},
      {type:'noteOn',channel:0,noteNumber:64,velocity:79,deltaTime:180},
      {type:'noteOff',channel:0,noteNumber:64,velocity:32,deltaTime:300},
      {type:'endOfTrack',deltaTime:900}
    ]]}));
    const h=await publicationWindow(t,kind==='midi'?midi:(await importClipScore(recorded,{title:'Source',sourceEndBeat:4})).document);
    const prior=(await read(h)).document;
    assert.ok(prior.version!==3);
    const part=inspectScoreDocument(prior).parts[0]!.id;
    const target=await publishForReadback(h,part),clip=h.created[0]!,reload=()=>h.call('live_reload',{targetId:target.targetId}),writes={...h.writes};
    clip.notes.splice(clip.notes.findIndex(n=>n.pitch===60),1);
    await reload();
    clip.notes.push({pitch:67,startTime:3,duration:.5,velocity:105,releaseVelocity:45});
    await reload();
    const after=(await read(h)).document;
    assert.ok(after.version!==3);
    assert.deepEqual((await projectScoreNotes(after)).notes.map(n=>[n.pitch,n.start.toFraction(),n.end.toFraction(),n.velocity,n.releaseVelocity]),
      [[64,'3/2','17/8',79,32],[67,'3','7/2',105,45]]);
    const oldGroup=prior.groups[0]!,newGroup=after.groups[0]!;
    if (oldGroup.kind==='midi' && newGroup.kind==='midi') {
      const oldNote=performanceNotes(oldGroup.performance).find(n=>n.pitch===60)!;
      const newNote=performanceNotes(newGroup.performance).find(n=>n.pitch===67)!;
      assert.deepEqual(newGroup.performance.tracks[0]!.events.filter(e=>e.id!==newNote.onEventId && e.id!==newNote.offEventId),
        oldGroup.performance.tracks[0]!.events.filter(e=>e.id!==oldNote.onEventId && e.id!==oldNote.offEventId));
    } else if (oldGroup.kind==='clip' && newGroup.kind==='clip') {
      assert.deepEqual(newGroup.sources[0],oldGroup.sources[1]);
      assert.deepEqual(newGroup.endpointResiduals[0],oldGroup.endpointResiduals[1]);
    } else assert.fail('Recorded source kind changed');
    assert.deepEqual(h.writes,writes);
  });
}

test('a retired tie head cannot confirm deletion while another original member still sounds',async t=>{
  const tied = (id:string,type:'start'|'stop') => playedNote(id,4).replace('<type>',`<tie type="${type}"/><type>`)
    .replace('</note>',`<notations><tied id="${id}-tie" type="${type}"/></notations></note>`);
  const h=await publicationWindow(t,score(tied('head','start')+tied('tail','stop'))),target=await publishForReadback(h,'P2');
  const clip=h.created[0]!;
  assert.deepEqual(clip.notes.map(n=>[n.pitch,n.startTime,n.duration]),[[60,0,2]]);
  await h.call('edit',{edits:[{type:'delete-annotation',annotationId:'head-tie'},{type:'delete-note',noteId:'head'}]});
  const prior=await read(h),ledger=await h.ledger(),writes={...h.writes};
  assert.deepEqual((await projectScoreNotes(prior.document,{parts:new Set(['P2'])})).notes.map(n=>[n.start.toFraction(),n.end.toFraction()]),[['1','2']]);
  clip.notes.length=0;
  await assert.rejects(h.call('live_reload',{targetId:target.targetId}),/changed in the score/u);
  assert.deepEqual(await read(h),prior);
  assert.deepEqual(await h.ledger(),ledger);
  assert.deepEqual(h.writes,writes);
});

test('deleting a chord member preserves its editorial layer when the score cannot carry it',async t=>{
  const member=pitched('chord','E').replace('<pitch>','<chord/><pitch>')
    .replace('<type>','<footnote>Keep the editorial explanation</footnote><type>');
  const h=await publicationWindow(t,score(playedNote('head',4)+member)),target=await publishForReadback(h,'P2');
  const prior=await read(h),ledger=await h.ledger(),writes={...h.writes};
  const clip=h.created[0]!;
  clip.notes.splice(clip.notes.findIndex(n=>n.pitch===64),1);
  await assert.rejects(h.call('live_reload',{targetId:target.targetId}),/remove score text or another marking/u);
  assert.deepEqual(await read(h),prior);
  assert.deepEqual(await h.ledger(),ledger);
  assert.deepEqual(h.writes,writes);
});

test('a new Live note cannot consume a rest with a surviving internal reference',async t=>{
  const link='<link xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="#space"/>';
  const h=await publicationWindow(t,score(words+link+rest)),target=await publishForReadback(h,'P2');
  const prior=await read(h),ledger=await h.ledger(),writes={...h.writes};
  h.created[0]!.notes.push({pitch:67,startTime:0,duration:4,velocity:90});
  await assert.rejects(h.call('live_reload',{targetId:target.targetId}),/MusicXML reference to a surviving note/u);
  assert.deepEqual(await read(h),prior);
  assert.deepEqual(await h.ledger(),ledger);
  assert.deepEqual(h.writes,writes);
});


test('a positional MusicXML bookmark keeps its original rest target through readback',async t=>{
  const h=await publicationWindow(t,score('<bookmark id="mark"/>'+rest)),target=await publishForReadback(h,'P2');
  const prior=await read(h),ledger=await h.ledger(),writes={...h.writes};
  function bookDestination(xml:string) {
    const mark=parseMusicXml(xml).getElementById('mark')!;
    return bookmarkTarget(mark)?.getAttribute('id');
  }
  assert.ok(prior.document.version!==3);
  assert.equal(bookDestination(prior.document.xml),'space');
  h.created[0]!.notes.push({pitch:67,startTime:0,duration:1,velocity:90});
  await assert.rejects(h.call('live_reload',{targetId:target.targetId}),/remove score text or another marking/u);
  const after=await read(h);
  assert.ok(after.document.version!==3);
  assert.equal(bookDestination(after.document.xml),'space');
  assert.deepEqual(after,prior);
  assert.deepEqual(await h.ledger(),ledger);
  assert.deepEqual(h.writes,writes);

  h.created[0]!.notes[0]!.startTime=1;
  await h.call('live_reload',{targetId:target.targetId});
  const retained=(await read(h)).document;
  assert.ok(retained.version!==3);
  assert.equal(bookDestination(retained.xml),'space');
  assert.deepEqual((await h.ledger())!.targets[0]!.baseline.sources.map(n=>[n.pitch,n.startTime]),[[67,1]]);
  assert.deepEqual(h.writes,writes);
});
