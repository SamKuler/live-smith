import assert from 'node:assert/strict';
import test from 'node:test';
import { Buffer } from 'node:buffer';
import { gzipSync,gunzipSync } from 'node:zlib';
import { serializeScoreDocument } from '../../src/storage/score-content.js';
import { projectNotation } from '../../src/score/project-notation.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { importScoreDocument,inspectScoreDocument } from '../../src/score/document.js';
import { importPortableScore, importPortableScoreWithView, exportScoreOwnerXml, projectFromLeaf, appendScoreSource, publishedScoreView, type ScoreOwnerDocument } from '../../src/score/project.js';
import { parseMusicXml,serializeMusicXml, SCORE_PROJECT_FIELD,SCORE_NOTATION_FIELD,SCORE_PERFORMANCE_FIELD } from '../../src/score/xml.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { importScoreFile } from '../../src/score/files.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import type { ReviewTarget, ReviewPosition } from '../../src/score/types.js';

const leaf=()=>importScoreDocument('<score-partwise version="4.0"><part-list><score-part id="P"><part-name>Keys</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes><note id="a"><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>half</type></note><note id="b"><chord/><pitch><step>E</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>half</type></note><note id="c"><pitch><step>G</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>half</type></note></measure><measure number="2"><note id="rest"><rest measure="yes"/><duration>4</duration><voice>1</voice></note></measure></part></score-partwise>');
const point=(offset:string,staff=1,measureIndex=0,partId='P'):ReviewPosition=>({partId,staff,measureIndex,offset});
const note=(noteId:string):ReviewTarget=>({kind:'note',noteId});
const add=(text:string,...target:ReviewTarget[])=>({type:'add-review-comment' as const,text,target});
const byId=(o:ScoreOwnerDocument,id:string)=>o.reviewComments!.find(c=>c.id===id)!;
const marker=(editor:Awaited<ReturnType<typeof createScoreOwnerEditor>>,id:string,sourceId?:string)=>editor.documentView(sourceId).reviewCommentViews!.find(c=>c.id===id)!;

test('review transactions preserve written members, Unicode, history, time positions and silent publication',async()=>{
  const original=leaf(),editor=await createScoreOwnerEditor(original),accepted:boolean[]=[];
  const work={revisionAccepted:(_r:number,changed:boolean)=>{accepted.push(changed);}};
  const lyrics='🎵'.repeat(2046)+'\n雪';
  const first=await editor.apply([add(lyrics,note('b'),note('c')),add('空拍',{kind:'point',position:point('2',2,1)}),add('range',{kind:'range',start:point('1'),end:point('3')})],0,work);
  const [chord,blank,range]=first.createdCommentIds!;
  assert.deepEqual(byId(first.document,chord!).anchors.map(a=>a.kind==='note'&&a.noteId),['b','c']);
  assert.deepEqual(marker(editor,blank!).markers,[{position:point('2',2,1)}]);
  assert.equal(byId(first.document,chord!).text,lyrics);
  assert.equal((await editor.apply([{type:'update-review-comment',commentId:chord!,text:lyrics}],1,work)).document.revision,1);
  await assert.rejects(editor.apply([add('discarded',note('a')),add('bad',note('missing'))],1,work));
  await assert.rejects(editor.apply([add('🎵'.repeat(2049),note('a'))],1));
  await assert.rejects(editor.apply([add(' \n ',note('b'))],1));
  await assert.rejects(editor.apply([add('stale',note('a'))],0));
  assert.equal(editor.snapshot().reviewComments?.length,3);
  const undo=await editor.undo(1,work);assert.equal(undo.reviewComments,undefined);
  const redo=await editor.redo(2,work);assert.deepEqual(redo.reviewComments,first.document.reviewComments);
  assert.deepEqual(accepted,[false,false,false]);
  assert.deepEqual(await exportScoreMidi(redo),await exportScoreMidi(original));
  const move=await editor.apply([{type:'insert-time',scope:'part',position:{...point('1'),voice:'1'},durationBeats:'1'}],3);
  assert.deepEqual(byId(move.document,range!).anchors.map(a=>a.kind==='staff'&&[a.at,a.end]),[['2','4']]);
  const del=await editor.apply([{type:'remove-time',scope:'part',position:{...point('2'),voice:'1'},durationBeats:'2'}],4);
  assert.equal(byId(del.document,range!).anchors[0]!.kind,'detached');
  assert.equal(marker(editor,range!).detached,1);
  await editor.apply([{type:'update-review-comment',commentId:range!,target:[{kind:'point',position:point('0',2)}]}],5);
  assert.deepEqual(marker(editor,range!).markers,[{position:point('0',2)}]);
  await editor.apply([{type:'delete-review-comment',commentId:range!}],6);
  assert.equal((await editor.undo(7)).reviewComments?.find(c=>c.id===range)?.anchors[0]?.kind,'staff');
});

test('music-equivalent head replacement commits detached comments once and reports the actual Live source change',async()=>{
  for(const mode of ['leaf','source','project'] as const)for(const step of ['G','F'] as const){
    const native=leaf(),owner=mode==='leaf'?native:projectFromLeaf(native,{currentSourceId:'keys'});
    const editor=await createScoreOwnerEditor(owner),changes:boolean[]=[];
    const work={...(mode==='source'?{sourceId:'keys'}:{}),revisionAccepted:(_revision:number,changed:boolean)=>changes.push(changed)};
    const head=mode==='project'&&owner.version===3?projectNotation(owner).displayId(owner.occurrences[0]!.id,'c')!:'c';
    const added=await editor.apply([add('first head',note(head))],0,work);
    const id=added.createdCommentIds![0]!;
    const changed=await editor.apply([{type:'delete-note',noteId:head},{type:'set-pitch',noteId:head,pitch:{step,octave:4}}],1,work);
    assert.equal(changed.document.revision,2,mode);
    assert.equal(byId(changed.document,id).anchors[0]!.kind,'detached');
    assert.deepEqual(serializeScoreDocument(changed.document).document.reviewComments,changed.document.reviewComments);
    const undo=await editor.undo(2,work),redo=await editor.redo(3,work);
    assert.equal(byId(undo,id).anchors[0]?.kind,'note');assert.equal(byId(redo,id).anchors[0]?.kind,'detached');
    assert.deepEqual(changes,[false,step!=='G',step!=='G',step!=='G']);
  }
});

test('deleting and rewriting a rest in the same batch leaves the former written head detached',async()=>{
  const editor=await createScoreOwnerEditor(leaf());
  const first=await editor.apply([add('old head',note('c'))],0);
  const id=first.createdCommentIds![0]!;
  await editor.apply([{type:'delete-note',noteId:'c'},{type:'set-pitch',noteId:'c',pitch:{step:'F',octave:4}}],1);
  const replacement=inspectScoreDocument(editor.documentView()).notes.find(n=>n.id==='c');
  assert.equal(replacement?.kind,'pitched');assert.equal(replacement.pitch?.step,'F');
  assert.equal(marker(editor,id).detached,1);assert.equal(marker(editor,id).markers.length,0);
  await editor.undo(2);assert.equal(marker(editor,id).markers[0]?.noteId,'c');
});

test('project repeats and source-level versus occurrence-level anchors use the actual displayed member',async()=>{
  const e=await createScoreOwnerEditor(leaf());
  const added=await e.apply([add('source',note('b'))],0), sourceComment=added.createdCommentIds![0]!;
  const l=await e.apply([{type:'update-review-comment',commentId:sourceComment,resolution:'resolved'}],1);
  if(l.document.version===3)assert.fail();
  const p=projectFromLeaf(l.document,{currentSourceId:'src'}), first=p.occurrences[0]!;
  p.occurrences.push({id:'take',sourceId:'src',laneId:first.id,at:'10',sourceStart:'0',sourceEnd:'2',repeatFrom:'0',playLength:'6'});
  const project=await createScoreOwnerEditor(p);
  assert.equal(p.sources[0]!.document.reviewComments,undefined);
  const visits=marker(project,sourceComment).markers;assert.equal(visits.length,4);
  assert.equal(byId(p,sourceComment).resolution,'resolved');assert.equal(marker(project,sourceComment).resolution,'resolved');
  const second=visits[2]!,part=second.position.partId;
  const gap=point('0',1,2,part);
  const r=await project.apply([add('take',note(second.noteId!)),add('gap',{kind:'point',position:gap})],p.revision);
  const [take,gapId]=r.createdCommentIds!;
  assert.equal(byId(r.document,take!).anchors[0]?.occurrenceId,'take');assert.equal(marker(project,take!).markers.length,3);
  const a=byId(r.document,gapId!).anchors[0]!;assert.equal(a.kind==='staff'&&a.laneId,first.id);
  const placed=appendScoreSource(r.document,l.document,{placement:{at:0,shift:2}});
  assert.equal(placed.reviewComments?.length,4);assert.equal(new Set(placed.reviewComments?.map(c=>c.id)).size,4);
  const shifted=byId(placed,gapId!).anchors[0]!;assert.equal(shifted.kind==='staff'&&shifted.at,'10');
  await project.apply([{type:'move-occurrence',occurrenceId:'take',at:'12'}],r.document.revision);
  assert.equal(marker(project,gapId!).markers[0]?.position.measureIndex,2);
  await project.apply([{type:'remove-occurrence',occurrenceId:'take'}],project.snapshot().revision);
  assert.equal(marker(project,take!).detached,1);assert.equal(marker(project,sourceComment).markers.length,1);
  await project.undo(project.snapshot().revision);assert.equal(marker(project,take!).markers.length,3);
});

test('layout padding and deleted lane parts are validated against the native staff during the edit',async()=>{
  const note=(id:string,duration:number)=>'<note id="'+id+'"><pitch><step>C</step><octave>4</octave></pitch><duration>'+duration+'</duration></note>';
  const part=(id:string,length:number)=>'<part id="'+id+'"><measure number="1" implicit="yes"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>'+note(id+'a',length)+'</measure><measure number="2">'+note(id+'b',4)+'</measure></part>';
  const native=importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Keys</part-name></score-part><score-part id="Q"><part-name>Flute</part-name></score-part></part-list>'+part('P',4)+part('Q',1)+'</score-partwise>');
  native.layouts=[{id:'short',name:'Flute',partIds:['Q']}];
  const editor=await createScoreOwnerEditor(native),target=(partId:string,measureIndex:number,offset:string):ReviewTarget=>({kind:'point',position:{partId,measureIndex,offset,staff:1}});
  await assert.rejects(editor.apply([add('padding',target('Q',0,'2'))],0,{layoutId:'short'}),/original staff measure/);
  assert.equal(editor.canUndo,false);
  const valid=await editor.apply([add('authored',target('Q',1,'0'))],0,{layoutId:'short'});
  assert.deepEqual(valid.document.reviewComments,serializeScoreDocument(valid.document).document.reviewComments);
  const owner=projectFromLeaf(native,{currentSourceId:'keys'}),lane=owner.occurrences[0]!.id;
  owner.occurrences.push({id:'later',sourceId:'keys',at:'12',laneId:lane});
  const project=await createScoreOwnerEditor(owner),partId=projectNotation(owner).displayId(lane,'Q')!;
  const gap=await project.apply([add('lane gap',target(partId,2,'1'))],0),id=gap.createdCommentIds![0]!;
  const removed=await project.apply([{type:'delete-part',partId:'Q'}],1,{sourceId:'keys'});
  assert.equal(byId(removed.document,id).anchors[0]?.kind,'detached');assert.equal(marker(project,id).detached,1);
  assert.deepEqual(removed.document.reviewComments,serializeScoreDocument(removed.document).document.reviewComments);
  assert.equal(byId(await project.undo(2),id).anchors[0]?.kind,'staff');
});

test('a comment on a replaced placement uses its last visible location even while the shared lane temporarily overlaps',async()=>{
  for(const outgoing of [true,false]){
    const owner=projectFromLeaf(leaf(),{currentSourceId:'keys'}),first=owner.occurrences[0]!.id;
    owner.occurrences.push({id:'second',sourceId:'keys',laneId:first,at:'8'});
    const editor=await createScoreOwnerEditor(owner),id=projectNotation(owner).displayId(outgoing?first:'second','a')!;
    const marked=await editor.apply([add('placement',note(id))],0),comment=marked.createdCommentIds![0]!;
    await editor.apply([{type:'move-occurrence',occurrenceId:first,at:'16'}],1);
    const replace={type:'move-occurrence' as const,occurrenceId:'second',at:'16'};
    const prior=editor.snapshot();
    await assert.rejects(editor.apply([replace],2),/overlap/);assert.deepEqual(editor.snapshot(),prior);
    const changed=await editor.apply([replace,{type:'remove-occurrence',occurrenceId:first}],2);
    assert.equal(changed.document.version,3);
    assert.deepEqual(changed.document.occurrences.map(o=>[o.id,o.at]),[['second','16']]);
    const anchor=byId(changed.document,comment).anchors[0]!;
    assert.equal(anchor.kind,outgoing?'detached':'note');
    if(outgoing)assert.equal(anchor.last.measureIndex,4);
    assert.deepEqual(serializeScoreDocument(changed.document).document.reviewComments,changed.document.reviewComments);
    assert.deepEqual((await editor.undo(3)).reviewComments,prior.reviewComments);
  }
});

test('removing the final conductor meter and its placement in one batch uses the native bar clock',async()=>{
  const owner=projectFromLeaf(leaf(),{currentSourceId:'keys'}),lane=owner.occurrences[0]!.id;
  owner.occurrences.push({id:'second',sourceId:'keys',laneId:lane,at:'8'});
  for(const grouped of [false,true]){
    const editor=await createScoreOwnerEditor(owner);
    const metered=await editor.apply([{type:'set-project-meter',at:'0',groups:[{beats:2,beatType:4}]}],0);
    assert.equal(metered.document.version,3);
    const head=projectNotation(metered.document).displayId('second','a')!,eventId=metered.document.timing!.meter![0]!.id;
    const marked=await editor.apply([add('metered',note(head))],1),comment=marked.createdCommentIds![0]!;
    assert.equal(marker(editor,comment).markers[0]?.position.measureIndex,4);
    const meter={type:'remove-project-timing' as const,eventId},placement={type:'remove-occurrence' as const,occurrenceId:'second'};
    if(!grouped)await editor.apply([meter],2);
    const changed=await editor.apply(grouped?[meter,placement]:[placement],grouped?2:3);
    assert.equal(changed.document.version,3);assert.equal(changed.document.timing,undefined);
    const a=byId(changed.document,comment).anchors[0]!;
    assert.equal(a.kind,'detached');assert.equal(a.last.measureIndex,2);
    assert.equal(serializeScoreDocument(changed.document).document.reviewComments?.[0]?.anchors[0]?.last.measureIndex,2);
    assert.equal(byId(await editor.undo(changed.document.revision),comment).anchors[0]?.kind,'note');
  }
});

test('deleting a moved occurrence uses its last projected bar even in a single arrangement batch',async()=>{
  for(const sameBatch of [true,false]){
    const owner=projectFromLeaf(leaf(),{currentSourceId:'keys'}),lane=owner.occurrences[0]!.id;
    owner.occurrences.push({id:'second',laneId:lane,sourceId:'keys',at:'8'});
    const editor=await createScoreOwnerEditor(owner),head=projectNotation(owner).displayId('second','c')!;
    const added=await editor.apply([add('move',note(head))],0),id=added.createdCommentIds![0]!;
    const move={type:'move-occurrence' as const,occurrenceId:'second',at:'16'},remove={type:'remove-occurrence' as const,occurrenceId:'second'};
    if(!sameBatch)await editor.apply([move],1);
    const deleted=await editor.apply(sameBatch?[move,remove]:[remove],sameBatch?1:2);
    const a=byId(deleted.document,id).anchors[0]!;
    assert.equal(a.kind,'detached');assert.equal(a.last.measureIndex,4);assert.equal(a.last.offset,'2');assert.equal(a.last.partName,'Keys');
    assert.deepEqual(serializeScoreDocument(deleted.document).document.reviewComments,deleted.document.reviewComments);
    assert.equal(byId(await editor.undo(deleted.document.revision),id).anchors[0]!.kind,'note');
  }
});

test('retiring a native chord member preserves the last address in each comment’s own score', async () => {
  for (const sourceEdit of [false, true]) for (const editPeer of [false, true]) {
    const sourceId = 'keys', owner = projectFromLeaf(leaf(), { currentSourceId: sourceId });
    owner.occurrences.push({ id: 'second', sourceId, at: '8' });
    const notation = projectNotation(owner), partId = notation.displayId('second', 'P')!;
    const head = notation.displayId('second', 'b')!;
    owner.layouts = [{ id: 'solo', name: 'Second take', partIds: [partId] }];
    const editor = await createScoreOwnerEditor(owner);
    const placed = await editor.apply([add('Second take', note(head))], 0, { layoutId: 'solo' });
    const native = await editor.apply([add('Source', note('b'))], 1, { sourceId });
    const placedId = placed.createdCommentIds![0]!, nativeId = native.createdCommentIds![0]!;
    await editor.apply([{ type: 'move-occurrence', occurrenceId: 'second', at: '16' }], 2);
    if (editPeer) await editor.apply([{ type: 'set-pitch', noteId: 'a', pitch: { step: 'D', octave: 4 } }], 3, { sourceId });
    const last = { ...point('0', 1, 4, partId), partName: 'Keys' };
    const nativeLast = { ...point('0'), partName: 'Keys' };
    const { partName, ...position } = last;
    assert.deepEqual(editor.documentView(undefined, undefined, 'solo').reviewCommentViews!.find(c => c.id === placedId)?.markers[0]?.position, position);
    const deleted = await editor.apply([{ type: 'delete-note', noteId: sourceEdit ? 'b' : head }],
      editor.snapshot().revision, sourceEdit ? { sourceId } : {});
    const expected = [{ kind: 'detached', last }, { kind: 'detached', last: nativeLast }];
    const attachments = (doc: ScoreOwnerDocument) => [placedId, nativeId].map(id => byId(doc, id).anchors[0]);
    assert.deepEqual(attachments(deleted.document), expected);
    assert.deepEqual(attachments(importPortableScore(importScoreDocument(exportScoreOwnerXml(deleted.document)))), expected);
    const restored = await editor.undo(deleted.document.revision);
    assert.deepEqual(marker(editor, placedId).markers[0]?.position, position);
    assert.deepEqual(attachments(await editor.redo(restored.revision)), expected);
  }
});
test('cropped offsets follow a retained continuation through native split, crop changes and visible rebar',async()=>{
  const sourceId='keys',owner=projectFromLeaf(leaf(),{currentSourceId:sourceId}),occurrence=owner.occurrences[0]!.id;
  Object.assign(owner.occurrences[0]!,{sourceStart:'1',sourceEnd:'2'});
  const displayId=projectNotation(owner).displayId(occurrence,'a')!,editor=await createScoreOwnerEditor(owner);
  const addNote=await editor.apply([add('cropped',note(displayId))],0),id=addNote.createdCommentIds![0]!;
  const original=byId(addNote.document,id).anchors[0]!;
  assert.deepEqual(original.kind==='note'&&[original.noteId,original.offset],['a','1']);
  await editor.apply([{type:'split-event',noteId:'a',offset:'1'}],1,{sourceId});
  const retained=byId(editor.snapshot(),id).anchors[0]!;
  assert.equal(retained.kind,'note');assert.notEqual(retained.kind==='note'&&retained.noteId,'a');
  assert.equal(retained.kind==='note'&&retained.offset,'0');
  assert.equal(marker(editor,id).markers.length,1);
  await editor.apply([{type:'set-occurrence-window',occurrenceId:occurrence,sourceStart:'0',sourceEnd:'1'}],2);
  assert.equal(marker(editor,id).markers.length,0);assert.equal(marker(editor,id).detached,0);
  assert.equal(marker(editor,id,sourceId).markers.length,1);
  await editor.undo(3);assert.equal(marker(editor,id).markers.length,1);
  await editor.apply([{type:'set-project-meter',at:'0',groups:[{beats:1,beatType:8}]}],4);
  const drawn=marker(editor,id).markers;assert.equal(drawn.length,1);
  const range=await editor.apply([add('rebared point',{kind:'point',position:{...drawn[0]!.position,offset:'1/4'}})],5);
  const staff=byId(range.document,range.createdCommentIds![0]!).anchors[0]!;
  assert.equal(staff.kind==='staff'&&staff.at,'5/4');
});
test('written note moves follow their member, copies and clipboard carry only music, and time scope controls staff anchors',async()=>{
  const editor=await createScoreOwnerEditor(leaf());
  const added=await editor.apply([add('staff',{kind:'range',start:point('0',2,1),end:point('2',2,1)}),add('written',note('c'))],0);
  const [staff,id]=added.createdCommentIds!;
  await editor.apply([{type:'transform-events',mode:'move',noteIds:['c'],anchorNoteId:'c',target:{partId:'P',measureIndex:1,offset:'0'}}],1);
  assert.equal(marker(editor,id!).markers[0]?.position.measureIndex,1);
  await editor.apply([{type:'transform-events',mode:'copy',noteIds:['c'],anchorNoteId:'c',target:{partId:'P',measureIndex:0,offset:'2'}}],2);
  assert.equal(marker(editor,id!).markers.length,1);
  const clip=editor.prepareClipboard(['c'],'c',3).text,target={...point('0',1,1),voice:'1'};
  await editor.pasteClipboard(clip,{...target,insertion:{scope:'part'}},undefined,3);
  const range=byId(editor.snapshot(),staff!).anchors[0]!;assert.deepEqual(range.kind==='staff'&&[range.at,range.end],['6','8']);
  assert.equal(editor.snapshot().reviewComments!.length,2);
  await editor.undo(4);
  await editor.apply([{type:'insert-time',scope:'voice',position:target,durationBeats:'1'}],5);
  const same=byId(editor.snapshot(),staff!).anchors[0]!;assert.equal(same.kind==='staff'&&same.at,'4');
  await editor.undo(6);
  await editor.cutClipboard(['c'],'c',7);
  assert.equal(marker(editor,id!).detached,1);await editor.undo(8);
  assert.equal(marker(editor,id!).markers.length,1);
  await editor.apply([{type:'insert-measures',partId:'P',staff:1,count:1,beforeMeasureIndex:1}],9);
  const later=byId(editor.snapshot(),staff!).anchors[0]!;assert.equal(later.kind==='staff'&&later.at,'8');
});
test('full XML and MXL round-trip each owner carrier, detached fallback and damaged comments',async()=>{
  const editor=await createScoreOwnerEditor(leaf());
  const added=await editor.apply([add('相談 <&>\n🎵',note('b'))],0);
  const saved=await editor.apply([{type:'update-review-comment',commentId:added.createdCommentIds![0]!,resolution:'resolved'}],1);
  if(saved.document.version===3)assert.fail();
  const owners=[saved.document,{ ...saved.document, meterPlayback:'primary-part' as const },projectFromLeaf(saved.document)];
  for(const [i,owner] of owners.entries()){
    const xml=exportScoreOwnerXml(owner), parsed=parseMusicXml(xml,true);
    const field=[...Array.from(parsed.getElementsByTagName('miscellaneous-field'))].find(f=>f.getAttribute('name')===[SCORE_NOTATION_FIELD,SCORE_PERFORMANCE_FIELD,SCORE_PROJECT_FIELD][i])!;
    const payload=JSON.parse(gunzipSync(Buffer.from(field.textContent!.slice(12),'base64')).toString());
    assert.deepEqual(payload.reviewComments,owner.reviewComments);
    assert.deepEqual(importPortableScore(importScoreDocument(xml)).reviewComments,owner.reviewComments);
    assert.deepEqual(importPortableScore(importScoreFile(Buffer.from(compressMusicXml(Buffer.from(xml))),'review.mxl')).reviewComments,owner.reviewComments);
    assert.ok(!publishedScoreView(owner).xml.includes('相談'));
    if(owner.version===3) {
      const editedXml=xml.replace('<step>C</step>','<step>D</step>');
      const replay=importPortableScore(importScoreDocument(editedXml));
      assert.equal(replay.version,3);assert.deepEqual(replay.reviewComments,owner.reviewComments);
    }
    const declaration=parseMusicXml(xml,true),root=declaration.documentElement!;
    const defaults=root.getElementsByTagName('defaults')[0]??declaration.createElement('defaults');
    if(!defaults.parentNode)root.insertBefore(defaults,root.getElementsByTagName('part-list')[0]!);
    defaults.appendChild(declaration.createElement('concert-score'));
    const external=serializeMusicXml(declaration);
    for(const standard of [importScoreDocument(external),importScoreFile(Buffer.from(compressMusicXml(Buffer.from(external))),'external.mxl')]){
      const restored=importPortableScore(standard);
      assert.equal(restored.version,2);assert.equal(restored.reviewComments?.[0]?.text,owner.reviewComments![0]!.text);
      assert.equal(restored.reviewComments?.[0]?.anchors[0]?.kind,'detached');assert.equal(restored.reviewComments?.[0]?.resolution,'resolved');
    }
    const damaged={...payload,reviewComments:payload.reviewComments.map((c:object)=>({...c,resolution:'done'}))};
    field.textContent='gzip-base64:'+gzipSync(Buffer.from(JSON.stringify(damaged))).toString('base64');
    const imported=importPortableScoreWithView(importScoreDocument(serializeMusicXml(parsed)));
    assert.equal(imported.document.version,owner.version);assert.equal(imported.document.reviewComments,undefined);assert.ok(imported.warnings?.length);
    const changed=xml.replace('<part-name>Keys</part-name>','<part-name>External edit</part-name>');
    if(changed!==xml){const fallback=importPortableScore(importScoreDocument(changed));assert.equal(fallback.reviewComments?.[0]?.text,owner.reviewComments![0]!.text);assert.equal(fallback.reviewComments?.[0]?.anchors[0]?.kind,'detached');}
  }
  const owner=saved.document;owner.layouts=[{id:'keys',name:'Keys',partIds:['P']}];
  assert.equal(importPortableScore(importScoreDocument(exportScoreOwnerXml(owner,'keys'))).reviewComments,undefined);
});

for(const scope of ['leaf','source'] as const)test('review resolution is canonical, undoable and silent in a '+scope,async()=>{
  const native=leaf(),owner=scope==='leaf'?native:projectFromLeaf(native,{currentSourceId:'keys'});
  const editor=await createScoreOwnerEditor(owner),accepted:boolean[]=[];
  const work={...(scope==='source'?{sourceId:'keys'}:{}),revisionAccepted:(_revision:number,changed:boolean)=>accepted.push(changed)};
  const originalMidi=await exportScoreMidi(owner);
  const first=await editor.apply([add('Listen together',note('b'))],0,work),id=first.createdCommentIds![0]!;
  assert.equal(marker(editor,id,work.sourceId).resolution,'open');
  assert.equal(Object.hasOwn(byId(first.document,id),'resolution'),false);
  const update=(resolution:'open'|'resolved')=>({type:'update-review-comment' as const,commentId:id,resolution});
  assert.equal((await editor.apply([update('open')],1,work)).document.revision,1);
  const resolved=await editor.apply([update('resolved')],1,work);
  assert.equal(byId(resolved.document,id).resolution,'resolved');
  assert.equal(marker(editor,id,work.sourceId).resolution,'resolved');
  assert.equal((await editor.apply([update('resolved')],2,work)).document.revision,2);
  await assert.rejects(editor.apply([update('open')],1,work),/revision/i);
  await assert.rejects(editor.apply([update('open'),{type:'update-review-comment',commentId:'missing',resolution:'resolved'}],2,work));
  for(const resolution of ['done',null,1])await assert.rejects(editor.apply([{...update('open'),resolution} as never],2,work));
  await assert.rejects(editor.apply([{type:'update-review-comment',commentId:id}],2,work));
  assert.equal(byId(editor.snapshot(),id).resolution,'resolved');
  assert.equal(byId(await editor.undo(2,work),id).resolution,undefined);
  assert.equal(byId(await editor.redo(3,work),id).resolution,'resolved');
  const changed=await editor.apply([{type:'update-review-comment',commentId:id,text:'After the breath',target:[note('c')]}],4,work);
  assert.equal(byId(changed.document,id).resolution,'resolved');
  assert.deepEqual(await exportScoreMidi(changed.document),originalMidi);
  assert.deepEqual(accepted,[false,false,false,false,false]);
  await editor.apply([{type:'delete-note',noteId:'c'}],5,work);
  assert.equal(marker(editor,id,work.sourceId).detached,1);
  const reopened=await editor.apply([update('open')],6,work);
  assert.equal(Object.hasOwn(byId(reopened.document,id),'resolution'),false);
  assert.equal(marker(editor,id,work.sourceId).resolution,'open');
  assert.equal(byId(reopened.document,id).anchors[0]!.kind,'detached');
  const normalized=serializeScoreDocument({...resolved.document,reviewComments:resolved.document.reviewComments!.map(c=>({...c,resolution:'open'}))} as unknown as ScoreOwnerDocument).document;
  assert.equal(Object.hasOwn(byId(normalized,id),'resolution'),false);
  assert.throws(()=>serializeScoreDocument({...resolved.document,reviewComments:resolved.document.reviewComments!.map(c=>({...c,resolution:'done'}))} as unknown as ScoreOwnerDocument));
});

test('mixed attack edits, voice exchange and a move reconcile an anchored review with its actual note',async()=>{
  const editor=await createScoreOwnerEditor(leaf());
  const marked=await editor.apply([add('Entry',note('c'))],0),comment=marked.createdCommentIds![0]!;
  await editor.apply([{type:'update-review-comment',commentId:comment,resolution:'resolved'}],1);
  const result=await editor.apply([
    {type:'set-note-velocity',noteId:'a',velocity:88},
    {type:'swap-voices',voices:['1','2'],range:{start:{partId:'P',measureIndex:0,offset:'0'},end:{partId:'P',measureIndex:0,offset:'4'},staves:[{partId:'P',staff:1}]}},
    {type:'transform-events',mode:'move',noteIds:['c'],anchorNoteId:'c',target:{partId:'P',measureIndex:1,offset:'0'}},
    {type:'set-note-velocity',noteId:'c',velocity:107}
  ],2);
  const current=marker(editor,comment),written=inspectScoreDocument(editor.documentView()).notes.find(n=>n.id==='c')!;
  assert.deepEqual([current.resolution,current.markers[0]?.position.measureIndex,written.measureIndex,written.voice,editor.documentView().noteVelocities?.c],['resolved',1,1,'2',107]);
  assert.equal(result.document.revision,3);
  await editor.undo(3);assert.equal(marker(editor,comment).markers[0]?.position.measureIndex,0);
  assert.equal(editor.documentView().noteVelocities?.c,undefined);
});

function threeStaffScore(partIds = ['P']) {
  const partList = partIds.map(id => `<score-part id="${id}"><part-name>Keys ${id}</part-name></score-part>`).join('');
  const parts = partIds.map(id => {
    const notes = ['C', 'E', 'G'].map((step, index) => {
      const staff = index + 1;
      return `${index ? '<backup><duration>4</duration></backup>' : ''}
        <note id="${id}-${step}"><pitch><step>${step}</step><octave>4</octave></pitch><duration>4</duration>
          <voice>${staff}</voice><type>whole</type><staff>${staff}</staff></note>`;
    }).join('');
    return `<part id="${id}"><measure number="1"><attributes><divisions>1</divisions><staves>3</staves>
      <clef number="1"><sign>G</sign><line>2</line></clef>
      <clef number="2"><sign>G</sign><line>2</line></clef>
      <clef number="3"><sign>F</sign><line>4</line></clef></attributes>${notes}</measure></part>`;
  }).join('');
  return importScoreDocument(`<score-partwise version="4.0"><part-list>${partList}</part-list>${parts}</score-partwise>`);
}

test('native staff edits move point and range anchors and reconcile retained and deleted note IDs', async () => {
  const editor = await createScoreOwnerEditor(threeStaffScore());
  const marked = await editor.apply([add('Across staves',
    { kind: 'point', position: point('1', 2) },
    { kind: 'range', start: point('0', 3), end: point('2', 3) },
    note('P-E'), note('P-G'),
  )], 0);
  const id = marked.createdCommentIds![0]!;
  const anchors = (owner: ScoreOwnerDocument) => byId(owner, id).anchors;
  const initial = anchors(marked.document);
  const insert = { type: 'add-staff', partId: 'P', referenceStaff: 2, side: 'above' } as const;
  await assert.rejects(editor.apply([insert, { type: 'delete-staff', partId: 'P', staff: 12 }], 1));
  assert.deepEqual(editor.snapshot(), marked.document);

  const inserted = await editor.apply([insert], 1);
  assert.deepEqual(anchors(inserted.document).map(a => a.kind === 'staff' ? [a.staff, a.at, a.end] : a.kind === 'note' ? a.noteId : a.kind),
    [[3, '1', undefined], [4, '0', '2'], 'P-E', 'P-G']);
  assert.deepEqual(marker(editor, id).markers, [
    { position: point('0', 3), noteId: 'P-E' },
    { position: point('0', 4), end: point('2', 4) },
    { position: point('0', 4), noteId: 'P-G' },
    { position: point('1', 3) },
  ]);

  const deleted = await editor.apply([{ type: 'delete-staff', partId: 'P', staff: 3 }], 2);
  const [lostPoint, keptRange, lostNote, keptNote] = anchors(deleted.document);
  const afterInsertion = anchors(inserted.document);
  assert.deepEqual(lostPoint, { kind: 'detached', last: afterInsertion[0]!.last });
  assert.deepEqual(lostNote, { kind: 'detached', last: afterInsertion[2]!.last });
  assert.deepEqual(keptRange, initial[1]);
  assert.deepEqual(keptNote, initial[3]);
  assert.deepEqual(serializeScoreDocument(deleted.document).document.reviewComments, deleted.document.reviewComments);
  assert.deepEqual(anchors(await editor.undo(3)), afterInsertion);
  assert.deepEqual(anchors(await editor.undo(4)), initial);
  assert.deepEqual(anchors(await editor.redo(5)), afterInsertion);
  assert.deepEqual(anchors(await editor.redo(6)), anchors(deleted.document));
});

test('lane-only reviews follow their native source and part without shifting project beats', async () => {
  const owner = projectFromLeaf(threeStaffScore(['P', 'Q']), { currentSourceId: 'keys' });
  const lane = owner.occurrences[0]!.id;
  owner.sources.push({ id: 'other', document: threeStaffScore() });
  owner.occurrences.push(
    { id: 'later', sourceId: 'keys', laneId: lane, at: '8' },
    { id: 'other-first', sourceId: 'other' },
    { id: 'other-later', sourceId: 'other', laneId: 'other-first', at: '8' },
  );
  const projection = projectNotation(owner);
  const part = projection.displayId(lane, 'P')!;
  const peerPart = projection.displayId(lane, 'Q')!;
  const otherPart = projection.displayId('other-first', 'P')!;
  const gap = (partId: string, staff: number): ReviewTarget => ({
    kind: 'range', start: point('1', staff, 1, partId), end: point('3', staff, 1, partId),
  });
  const editor = await createScoreOwnerEditor(owner);
  const marked = await editor.apply([add('Edited lane', gap(part, 2), gap(part, 3)),
    add('Same source, different part', gap(peerPart, 2)), add('Different source, same part', gap(otherPart, 2))], 0);
  const [editedId, peerId, otherId] = marked.createdCommentIds! as [string, string, string];
  const anchors = (document: ScoreOwnerDocument, id = editedId) => byId(document, id).anchors;
  const address = (document: ScoreOwnerDocument, id: string) => anchors(document, id).map(a =>
    a.kind === 'staff' ? [a.laneId, a.partId, a.staff, a.at, a.end] : [a.kind]);
  assert.deepEqual(address(marked.document, editedId), [[lane, 'P', 2, '5', '7'], [lane, 'P', 3, '5', '7']]);

  const work = { sourceId: 'keys' };
  const inserted = await editor.apply([{ type: 'add-staff', partId: 'P', referenceStaff: 2, side: 'above' }], 1, work);
  assert.deepEqual(address(inserted.document, editedId), [[lane, 'P', 3, '5', '7'], [lane, 'P', 4, '5', '7']]);
  for (const id of [peerId, otherId]) assert.deepEqual(anchors(inserted.document, id), anchors(marked.document, id));
  assert.deepEqual(marker(editor, editedId).markers, [3, 4].map(staff => ({
    position: point('1', staff, 1, part), end: point('3', staff, 1, part),
  })));

  const occurrenceMarks = await editor.apply([add('Both occurrences',
    { kind: 'point', position: point('1', 3, 0, part) },
    { kind: 'range', start: point('1', 3, 2, part), end: point('2', 3, 2, part) },
  )], 2);
  const occurrenceId = occurrenceMarks.createdCommentIds![0]!;
  assert.deepEqual(anchors(occurrenceMarks.document, occurrenceId).map(a => a.kind !== 'detached' && a.occurrenceId), [lane, 'later']);
  const deleted = await editor.apply([{ type: 'delete-staff', partId: 'P', staff: 3 }], 3, work);
  assert.deepEqual(address(deleted.document, editedId), [['detached'], [lane, 'P', 3, '5', '7']]);
  assert.deepEqual(anchors(deleted.document)[0], { kind: 'detached', last: { ...point('1', 3, 1, part), partName: 'Keys P' } });
  assert.deepEqual(anchors(deleted.document, occurrenceId), anchors(occurrenceMarks.document, occurrenceId).map(a => ({ kind: 'detached', last: a.last })));
  for (const id of [peerId, otherId]) assert.deepEqual(anchors(deleted.document, id), anchors(marked.document, id));
  assert.deepEqual(serializeScoreDocument(deleted.document).document.reviewComments, deleted.document.reviewComments);
  assert.deepEqual((await editor.undo(4)).reviewComments, occurrenceMarks.document.reviewComments);
  assert.deepEqual((await editor.redo(5)).reviewComments, deleted.document.reviewComments);
});
