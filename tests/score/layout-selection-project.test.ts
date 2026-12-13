import type { ScoreEdit } from '../../src/score/types.js';
import { readNotePlayback } from '../../src/score/note-playback.js';
import { linkedStaffScore } from './support/layout-selection.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument } from '../../src/score/document.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { indexScoreView } from '../../src/score/index.js';
import { compareScoreNotationVersions } from '../../src/score/notation-version-diff.js';
import { exportScoreOwnerXml, importPortableScore, projectFromLeaf } from '../../src/score/project.js';
import { projectNotation } from '../../src/score/project-notation.js';
import { scoreWorkspaceState } from '../../src/score/workspace-state.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { importScoreFile } from '../../src/score/files.js';

const attributes='<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef><transpose number="2"><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes>';
const note=(id:string,staff:number,voice:string)=>'<note id="'+id+'"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>'+voice+'</voice><type>quarter</type><staff>'+staff+'</staff></note>';
const source=()=>importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P">'+[0,1].map(i=>'<measure number="'+(i+1)+'">'+(i===0?attributes:'')+note('upper'+i,1,'1')+'<backup><duration>1</duration></backup>'+note('lower'+i,2,i===0?'offscreen':'2')+'<forward><duration>3</duration></forward></measure>').join('')+'</part></score-partwise>');
const layout={id:'lower',name:'Lower',partSelections:[{partId:'P',staves:[{staff:2,voices:['2']}]}]};
const set=(value:typeof layout)=>({type:'set-layout' as const,layout:value});

test('promotion, cropped repeated lanes, edits and review markers preserve source addresses',async()=>{
  const leaf=source(),owner=projectFromLeaf({...leaf,layouts:[layout]},{currentSourceId:'piano'});
  const first=owner.occurrences[0]!.id;
  Object.assign(owner.occurrences[0]!,{sourceStart:'4',sourceEnd:'8',playLength:'8',repeatFrom:'4'});
  owner.occurrences.push({id:'other',sourceId:'piano',sourceStart:'4',sourceEnd:'8',at:'0'});
  const projection=projectNotation(owner), part=projection.displayId(first,'P')!,other=projection.displayId('other','P')!;
  const editor=await createScoreOwnerEditor(owner),scope={layoutId:layout.id};
  const upper={partId:other,staves:[{staff:1,voices:['1']}]},lower={...layout.partSelections[0]!,partId:part};
  assert.deepEqual(owner.layouts?.[0]?.partSelections,[lower]);
  assert.equal((await compareScoreNotationVersions({...leaf,layouts:[layout]},owner)).rows.filter(r=>r.category==='layout').length,0);
  await editor.apply([set({...layout,partSelections:[lower,upper]})],0);
  const workspace=scoreWorkspaceState(editor);
  assert.deepEqual(workspace.layoutPartChoices?.map(choice=>[choice.partId,choice.staves[1]?.voices]),[[part,['2','offscreen']],[other,['2','offscreen']]]);
  const view=editor.documentView(undefined,'concert',layout.id),shown=indexScoreView(view).view.notes.filter(n=>n.kind==='pitched');
  assert.deepEqual(shown.filter(n=>n.partId===part).map(n=>[n.staff,n.voice,n.midiPitch]),[[1,'2',58],[1,'2',58]]);
  assert.deepEqual(shown.filter(n=>n.partId===other).map(n=>[n.staff,n.voice,n.midiPitch]),[[1,'1',60]]);
  const second=shown.filter(n=>n.partId===part).at(-1)!;
  const position={partId:part,measureIndex:second.measureIndex,offset:'1',staff:1,voice:'2'};
  const role=editor.staffRoleAt(position,scope);
  assert.deepEqual([role.position.staff,role.source.position.partId,role.source.position.measureIndex,role.source.position.staff],[1,'P',1,2]);
  const marked=await editor.apply([{type:'add-review-comment',text:'Second pass',target:[{kind:'note',noteId:second.id}]}],1,scope);
  const inserted=await editor.apply([{type:'insert-event',position,duration:{value:'quarter',dots:0},content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'E',octave:4}}]}}],2,scope);
  assert.equal(inserted.cursor?.staff,1);
  const added=inserted.selection[0]!,node=projectNotation(inserted.document.version===3?inserted.document:assert.fail()).resolve(added);
  assert.equal(indexScoreView(editor.leaf('piano')).notes.get(node.localId)?.view.staff,2);
  assert.equal(editor.documentView(undefined,undefined,layout.id).reviewCommentViews?.[0]?.markers[0]?.position.staff,1);
  assert.equal(marked.document.reviewComments?.[0]?.anchors[0]?.last.staff,2);
  await editor.apply([set({...layout,partSelections:[{partId:part,staves:upper.staves},upper]})],3);
  const hidden=editor.documentView(undefined,undefined,layout.id).reviewCommentViews?.[0]!;
  assert.deepEqual([hidden.related,hidden.markers.length,hidden.detached],[false,0,0]);
  assert.equal(editor.documentView().reviewCommentViews?.[0]?.markers[0]?.position.staff,2);
  const rows=(await compareScoreNotationVersions(inserted.document,editor.snapshot())).rows;
  assert.deepEqual(rows.flatMap(r=>r.category==='layout' && r.field==='part-selection' && r.kind==='modified'?[[r.before.value.staves,r.after.value.staves]]:[]),[[lower.staves,upper.staves]]);
});

test('source staff transactions migrate every lane of that source and keep other sources and portable history',async()=>{
  const owner=projectFromLeaf(source(),{currentSourceId:'piano'});
  owner.sources.push({id:'another',document:source()});
  owner.occurrences.push({id:'duplicate',sourceId:'piano'},{id:'unrelated',sourceId:'another'});
  const projection=projectNotation(owner),parts=owner.occurrences.map(o=>projection.displayId(o.id,'P')!);
  const editor=await createScoreOwnerEditor(owner);
  const selections=parts.map(partId=>({partId,staves:[{staff:2,voices:['2']}]}));
  await editor.apply([set({...layout,partSelections:selections})],0);
  const before=editor.snapshot();
  await editor.apply([{type:'add-staff',partId:'P',referenceStaff:1,side:'above'}],1,{sourceId:'piano'});
  const first=editor.snapshot().layouts?.[0]?.partSelections!;
  for (const [i,id] of parts.entries()) assert.equal(first.find(p=>p.partId===id)!.staves[0]?.staff,i<2?3:2);
  const after=(await editor.apply([{type:'delete-staff',partId:'P',staff:3}],2,{sourceId:'piano'})).document;
  assert.deepEqual(after.layouts?.[0]?.partIds,[parts[2]!]);
  assert.deepEqual(after.layouts?.[0]?.partSelections,[selections[2]]);
  const mxl=(layoutId?:string)=>importPortableScore(importScoreFile(compressMusicXml(new TextEncoder().encode(exportScoreOwnerXml(after,layoutId))),'parts.mxl'));
  assert.deepEqual(mxl().layouts,after.layouts);
  const alone=mxl(layout.id);assert.equal(alone.version,2);
  assert.equal(alone.layouts?.[0]?.partSelections,undefined);
  assert.deepEqual([...new Set(indexScoreView(alone).view.notes.filter(n=>n.kind!=='rest').map(n=>[n.staff,n.voice].join('/')))],['1/2']);
  await editor.undo(3);assert.deepEqual((await editor.undo(4)).layouts,before.layouts);
  await editor.redo(5);assert.deepEqual((await editor.redo(6)).layouts,after.layouts);
});

test('cropped note comments retain their source anchor and disappear from filtered related results',async()=>{
  const editor=await createScoreOwnerEditor(projectFromLeaf(source(),{currentSourceId:'piano'}));
  const occurrence=editor.occurrences![0]!.id;
  await editor.apply([{type:'add-review-comment',text:'Source opening',target:[{kind:'note',noteId:'lower0'}]}],0,{sourceId:'piano'});
  await editor.apply([{type:'set-occurrence-window',occurrenceId:occurrence,sourceStart:'4',sourceEnd:'8'}],1);
  const part=editor.documentView().xml,partId=indexScoreView({xml:part}).view.parts[0]!.id;
  await editor.apply([set({...layout,partSelections:[{partId,staves:[{staff:2,voices:['offscreen','2']}]}]})],2);
  const filtered=editor.documentView(undefined,undefined,layout.id).reviewCommentViews![0]!;
  assert.deepEqual([filtered.related,filtered.detached,filtered.markers.length],[false,0,0]);
  assert.equal(editor.documentView('piano').reviewCommentViews![0]!.markers[0]?.noteId,'lower0');
});

test('an explicitly requested concert layout addresses a native clef hidden from the default written project',async()=>{
  const leaf=importScoreDocument(source().xml.replace('<part-list>','<defaults><concert-score/></defaults><part-list>')
    .replace('<transpose number="2"><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose>','<for-part number="2"><part-clef><sign>G</sign><line>2</line></part-clef><part-transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></part-transpose></for-part>')
    .replace('<measure number="2">','<measure number="2"><attributes><clef number="2" id="mid"><sign>C</sign><line>3</line></clef></attributes>'));
  const owner=projectFromLeaf(leaf,{currentSourceId:'piano'}),projection=projectNotation(owner),occ=owner.occurrences[0]!.id;
  const partId=projection.displayId(occ,'P')!,id=projection.displayId(occ,'mid')!;
  const editor=await createScoreOwnerEditor(owner);
  await editor.apply([set({...layout,partSelections:[{partId,staves:[{staff:2,voices:['2']}]}]})],0);
  assert.equal(indexScoreView(editor.documentView()).view.declarations.some(d=>d.id===id),false);
  assert.equal(indexScoreView(editor.documentView(undefined,'concert',layout.id)).view.declarations.some(d=>d.id===id),true);
  await editor.apply([{type:'delete-declaration',declarationId:id}],1,{layoutId:layout.id,pitchView:'concert'});
  assert.equal(indexScoreView(editor.leaf('piano')).view.declarations.some(d=>d.id==='mid'),false);
});

test('one bass meter can be written through different visible row numbers on two project lanes',async()=>{
  const owner=projectFromLeaf(source(),{currentSourceId:'piano'});
  owner.occurrences.push({id:'other',sourceId:'piano'});
  const projection=projectNotation(owner), [left,both]=owner.occurrences.map(o=>projection.displayId(o.id,'P')!);
  const editor=await createScoreOwnerEditor(owner),scope={layoutId:layout.id};
  await editor.apply([{type:'set-layout',layout:{...layout,partSelections:[
    {partId:left!,staves:[{staff:2,voices:['2']}]},{partId:both!,staves:[{staff:1},{staff:2}]},
  ]}}],0);
  const target={type:'set-time-signature' as const,scope:'staff' as const,partId:left!,staff:1,
    measureIndex:1,offset:'0',groups:[{beats:7,beatType:8}]};
  const other={...target,partId:both!,staff:2};
  const upper={...target,partId:both!,groups:[{beats:5,beatType:8}]};
  const inserted=await editor.apply([upper,other,target],1,scope);
  const written=()=>indexScoreView(editor.leaf('piano')).view.declarations.filter(d=>d.kind==='time-signature'&&d.staff!==null);
  const visible=()=>indexScoreView(editor.documentView(undefined,undefined,layout.id),true).view.declarations.filter(d=>d.kind==='time-signature'&&d.staff!==null);
  assert.deepEqual(written().map(d=>[d.staff,d.measureIndex]),[[1,1],[2,1]]);
  assert.deepEqual(visible().map(d=>[d.partId,d.staff]),[[left,1],[both,1],[both,2]]);
  assert.equal(inserted.declarationSelection,visible()[0]!.id);
  const hidden=indexScoreView(editor.documentView(),true).view.declarations.find(d=>d.kind==='time-signature'&&d.staff===1&&d.partId===left)!;
  await assert.rejects(editor.apply([{type:'delete-declaration',declarationId:hidden.id}],2,scope));
  await assert.rejects(editor.apply([{...other,groups:[{beats:3,beatType:8}]},target],2,scope));
  await assert.rejects(editor.apply([{type:'move-declaration',declarationId:visible()[0]!.id,
    position:{partId:left!,measureIndex:0,offset:'0',staff:2}}],2,scope));
  assert.deepEqual(editor.snapshot(),inserted.document);
  await editor.apply([{type:'delete-declaration',declarationId:visible()[0]!.id}],2,scope);
  assert.deepEqual(written().map(d=>d.staff),[1]);
  assert.deepEqual(visible().map(d=>[d.partId,d.staff]),[[both,1]]);
});

test('a linked source cannot copy its hidden release through a project lane or passage ticket',async()=>{
  const owner=projectFromLeaf(linkedStaffScore(),{currentSourceId:'piano'}),occ=owner.occurrences[0]!.id;
  const projection=projectNotation(owner),partId=projection.displayId(occ,'P1')!,head=projection.displayId(occ,'attack')!;
  const editor=await createScoreOwnerEditor(owner);
  await editor.apply([set({...layout,partSelections:[{partId,staves:[{staff:2,voices:['2']}]}]})],0);
  assert.throws(()=>editor.passageSourceSelections([head],head,1,layout.id),/complete event/);
  await assert.rejects(editor.apply([{type:'transform-events',mode:'copy',noteIds:[head],anchorNoteId:head,target:{partId,measureIndex:0,offset:'2'}}],1,{layoutId:layout.id}),/complete event/);
  assert.equal(editor.snapshot().revision,1);
});
test('different lane selections compare native edits and validate every initiating voice-only address',async()=>{
  const make=async(hidden:boolean)=>{
    const leaf=source(),owner=projectFromLeaf(leaf,{currentSourceId:'piano'}),first=owner.occurrences[0]!.id;
    owner.occurrences.push({id:'duplicate',sourceId:'piano'});
    const projection=projectNotation(owner),parts=[first,'duplicate'].map(id=>projection.displayId(id,'P')!);
    const editor=await createScoreOwnerEditor(owner);
    await editor.apply([{type:'set-layout',layout:{id:'parts',name:'Parts',partSelections:[
      {partId:parts[0]!,staves:[{staff:2}]},{partId:parts[1]!,staves:hidden?[{staff:1}]:[{staff:1},{staff:2}]}]}}],0);
    return {editor,parts};
  };
  const words=(partId:string)=>({type:'insert-annotation' as const,annotation:{kind:'words' as const,placement:'below' as const,text:'quiet',
    position:{partId,measureIndex:1,offset:'0',staff:null,voice:'2'}}});
  const scope={layoutId:'parts'}, {editor,parts}=await make(false);
  await editor.apply(parts.map(words),1,scope);
  const marks=indexScoreView(editor.leaf('piano')).view.annotations.filter(m=>m.kind==='words');
  assert.equal(marks.length,1);assert.equal(marks[0]?.position.voice,'2');
  for (const reverse of [false,true]) {
    const {editor,parts}=await make(true);
    await assert.rejects(editor.apply((reverse?parts.reverse():parts).map(words),1,scope),/visible staff and voice/);
    assert.equal(editor.snapshot().revision,1);
  }
  const current=editor.snapshot();assert.ok(current.version===3);
  const origin=projectNotation(current),mid=marks[0]!.id;
  const commands=current.occurrences.map((o,i)=>({type:'update-annotation' as const,annotationId:origin.displayId(o.id,mid)!,
    change:{kind:'words' as const,text:i?'forte':'piano'}}));
  await assert.rejects(editor.apply(commands,2,scope),/different edits/);
});

test('a transform alias validates its full sustain after the first native move executes',async()=>{
  for (const hideRelease of [false,true]) {
    const owner=projectFromLeaf(linkedStaffScore(),{currentSourceId:'piano'}),first=owner.occurrences[0]!.id;
    owner.occurrences.push({id:'duplicate',sourceId:'piano'});
    const projection=projectNotation(owner);
    const lanes=[first,'duplicate'].map(occ=>({partId:projection.displayId(occ,'P1')!,head:projection.displayId(occ,'attack')!}));
    const editor=await createScoreOwnerEditor(owner);
    await editor.apply([{type:'set-layout',layout:{id:'parts',name:'Parts',partSelections:lanes.map(({partId},i)=>({partId,
      staves:i===0?[{staff:1},{staff:2}]:(hideRelease?[2]:[1,2]).map(staff=>({staff,voices:['2']}))}))}}],0);
    const commands=lanes.map(({partId,head})=>({type:'transform-events' as const,mode:'move' as const,noteIds:[head],anchorNoteId:head,
      target:{partId,measureIndex:0,offset:'2'}}));
    const apply=editor.apply(commands,1,{layoutId:'parts'});
    if (hideRelease) {await assert.rejects(apply,/complete event/);assert.equal(editor.snapshot().revision,1);}
    else await apply;
    assert.deepEqual(indexScoreView(editor.leaf('piano')).view.notes.filter(n=>n.kind==='pitched').map(n=>n.at),hideRelease?['0','1']:['2','3']);
  }
});

for (const project of [false,true]) {
  const ownerName=project?'project':'leaf';
  test(ownerName+' named layouts keep hidden sustain segments intact across notation edits',async t=>{
    const leaf=importScoreDocument(linkedStaffScore().xml.replace('<forward><duration>2</duration></forward>',
      note('later',2,'2')+'<forward><duration>1</duration></forward>'));
    const owner=project?projectFromLeaf(leaf,{currentSourceId:'piano'}):leaf;
    const projection=owner.version===3?projectNotation(owner):undefined;
    const id=(local:string)=>projection?.displayId(projection.visits[0]!.id,local)??local;
    const head=id('attack'),tail=id('release');
    const edits:ScoreEdit[]=[
      {type:'delete-note',noteId:head}, {type:'set-duration',noteIds:[head],duration:{value:'quarter',dots:0}},
      {type:'scale-rhythm',noteIds:[head],factor:'half'},{type:'retrograde-events',noteIds:[head,id('later')]},
      {type:'split-event',noteId:tail,offset:'1/2'},{type:'add-chord-note',noteId:head,input:{kind:'pitched',pitch:{step:'E',octave:4}}},
      {type:'set-pitch',noteId:head,pitch:{step:'D',octave:4}}, {type:'set-cue',noteId:head,enabled:true},
    ];
    if (!project) edits.push({type:'delete-events',noteIds:[head]});
    for (const edit of edits) await t.test(edit.type,async()=>{
      const editor=await createScoreOwnerEditor(owner);
      await editor.apply([{type:'set-layout',layout:{id:'parts',name:'Parts',partSelections:[
        {partId:id('P1'),staves:[{staff:edit.type==='split-event'?1:2,voices:['2']}]}]}}],0);
      const before=editor.snapshot();
      await assert.rejects(editor.apply([edit],1,{layoutId:'parts'}),/complete event/);
      assert.deepEqual(editor.snapshot(),before);
    });
    await t.test('local writing, overwrite and full-sustain playback',async()=>{
      const editor=await createScoreOwnerEditor(owner);
      const partId=id('P1'), scope={layoutId:'parts'};
      await editor.apply([{type:'set-layout',layout:{id:'parts',name:'Parts',partSelections:[{partId,staves:[{staff:2}]}]}}],0);
      await editor.apply([{type:'set-pitch',noteId:id('later'),pitch:{step:'F',octave:4}},
        {type:'set-note-playback',noteId:head,probability:0.5}],1,scope);
      const native=()=>indexScoreView(editor.leaf(project?'piano':undefined));
      const before=native();
      assert.equal(before.notes.get('later')!.view.midiPitch,65);
      assert.deepEqual(['attack','release'].map(id=>readNotePlayback(before.notes.get(id)!.element).probability),[0.5,0.5]);
      await editor.apply([{type:'insert-event',placement:'overwrite',position:{partId,staff:1,voice:'2',offset:'0',measureIndex:0},
        content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'E',octave:4}}]},duration:{value:'quarter',dots:0}}],2,scope);
      const written=native().view.notes.filter(n=>n.kind==='pitched');
      assert.deepEqual(written.map(n=>[n.at,n.staff,n.midiPitch]),[['0',2,64],['1',1,60],['2',2,65]]);
    });
  });
}

test('duration batches validate only the requested sustain in each source lane',async()=>{
  const owner=projectFromLeaf(source(),{currentSourceId:'piano'}),a=owner.occurrences[0]!.id,b='duplicate';
  owner.occurrences.push({id:b,sourceId:'piano'});
  const p=projectNotation(owner), editor=await createScoreOwnerEditor(owner);
  await editor.apply([{type:'set-layout',layout:{id:'split',name:'Split',partSelections:[
    {partId:p.displayId(a,'P')!,staves:[{staff:1}]},{partId:p.displayId(b,'P')!,staves:[{staff:2}]}]}}],0);
  await editor.apply([{type:'set-duration',noteIds:[p.displayId(a,'upper0')!,p.displayId(b,'lower0')!],
    duration:{value:'eighth',dots:0}}],1,{layoutId:'split'});
  const {notes}=indexScoreView(editor.leaf('piano'));
  assert.deepEqual(['upper0','lower0'].map(id=>notes.get(id)!.view.duration),['1/2','1/2']);
});

test('every initiating lane admits its own complete sustain before sharing a native notation edit',async t=>{
  for (const kind of ['set-pitch','set-duration'] as const) for (const hidden of [true,false]) for (const reverse of [false,true]) {
    await t.test([kind,hidden?'hidden':'visible',reverse?'BA':'AB'].join(' '),async()=>{
      const owner=projectFromLeaf(linkedStaffScore(),{currentSourceId:'piano'}),a=owner.occurrences[0]!.id,b='duplicate';
      owner.occurrences.push({id:b,sourceId:'piano'});
      const p=projectNotation(owner),editor=await createScoreOwnerEditor(owner);
      const scope={layoutId:'parts'};
      await editor.apply([{type:'set-layout',layout:{id:'parts',name:'Parts',partSelections:[a,b].map(occ=>({
        partId:p.displayId(occ,'P1')!,staves:occ===b && hidden?[{staff:2}]:[{staff:1},{staff:2}]
      }))}}],0);
      const before=editor.snapshot();
      const commands=(reverse?[b,a]:[a,b]).map((occ):ScoreEdit=>{
        const id=p.displayId(occ,'attack')!;
        return kind==='set-pitch'?{type:kind,noteId:id,pitch:{step:'D',octave:4}}:{type:kind,noteIds:[id],duration:{value:'quarter',dots:0}};
      });
      if (hidden && kind==='set-duration') {
        const ids=commands.flatMap(e=>e.type==='set-duration'?e.noteIds:[]);
        await assert.rejects(editor.apply([{type:kind,noteIds:ids,duration:{value:'quarter',dots:0}}],1,scope),/complete event/);
        assert.deepEqual(editor.snapshot(),before);
      }
      // Reading a note playback target flushes pending notation before the second visit.
      commands.splice(1,0,{type:'set-note-velocity',noteId:p.displayId(a,'attack')!,velocity:63});
      const result=editor.apply(commands,1,scope);
      if(hidden) {
        await assert.rejects(result,/complete event/);
        assert.deepEqual(editor.snapshot(),before);
      } else {
        await result;
        const written=indexScoreView(editor.leaf('piano')).view.notes.filter(n=>n.kind==='pitched');
        if(kind==='set-pitch')assert.deepEqual(written.map(n=>n.midiPitch),[62,62]);
        else assert.deepEqual(written.map(n=>[n.at,n.duration]),[['0','1']]);
      }
    });
  }
});

test('a scoped timeline shift checks only the notes whose positions change',async()=>{
  const editor=await createScoreOwnerEditor(source());
  await editor.apply([{type:'set-layout',layout:{id:'one',name:'Upper',partSelections:[{partId:'P',staves:[{staff:1}]}]}}],0);
  const work={layoutId:'one'}, position={partId:'P',staff:1,voice:'1',measureIndex:0,offset:'0'};
  const before=editor.snapshot();
  for(const scope of ['part','score'] as const) {
    await assert.rejects(editor.apply([{type:'insert-time',position,scope,durationBeats:'1'}],1,work),/complete event/);
    assert.deepEqual(editor.snapshot(),before);
  }
  const clip=editor.prepareClipboard(['upper0'],'upper0',1,undefined,'one');
  await assert.rejects(editor.pasteClipboard(clip.text,{...position,insertion:{scope:'part'}},undefined,1,work),/complete event/);
  await assert.rejects(editor.cutClipboard(['upper0'],'upper0',1,work,{scope:'part'}),/complete event/);
  assert.deepEqual(editor.snapshot(),before);
  await editor.apply([{type:'insert-time',position,scope:'voice',durationBeats:'1'}],1,work);
  const {notes}=indexScoreView(editor.leaf());
  assert.deepEqual(['upper0','lower0','upper1','lower1'].map(id=>notes.get(id)!.view.at),['1','0','5','4']);
});

test('a hidden chord carrier can keep its role while another head is edited',async()=>{
  const head=note('head',2,'2'), member=note('tone',1,'2').replace('<pitch>','<chord/><pitch>').replace('<step>C','<step>E');
  const leaf=importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P"><measure number="1">'+attributes+head+member+'<forward><duration>3</duration></forward></measure></part></score-partwise>');
  for(const project of [false,true]) {
    const owner=project?projectFromLeaf(leaf,{currentSourceId:'piano'}):leaf;
    const p=owner.version===3?projectNotation(owner):undefined, id=(local:string)=>p?.displayId(p.visits[0]!.id,local)??local;
    const editor=await createScoreOwnerEditor(owner), work={layoutId:'one'};
    await editor.apply([{type:'set-layout',layout:{id:'one',name:'Lower',partSelections:[{partId:id('P'),staves:[{staff:2}]}]}}],0);
    const before=editor.snapshot();
    for(const edit of [
      {type:'delete-note',noteId:id('head')},
      {type:'scale-rhythm',noteIds:[id('head')],factor:'half'},
      {type:'set-duration',noteIds:[id('head')],duration:{value:'eighth',dots:0}},
    ] as ScoreEdit[]) {
      await assert.rejects(editor.apply([edit],1,work),/complete event/);
      assert.deepEqual(editor.snapshot(),before);
    }
    await editor.apply([{type:'set-duration',noteIds:[id('head')],duration:{value:'half',dots:0}}],1,work);
    const native=indexScoreView(editor.leaf(project?'piano':undefined));
    assert.deepEqual(['head','tone'].map(key=>[native.notes.get(key)!.view.duration,native.notes.get(key)!.view.chord]),[['2',false],['1',true]]);
  }
});

test('a projected tuplet start refers to its original bracket and complete rhythm group',async()=>{
  const member=(id:string,staff:number,edge?:string)=>note(id,staff,'2')
    .replace('<type>quarter</type>','<type>eighth</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>')
    .replace('</note>',(edge?'<notations><tuplet id="'+id+'-bracket" type="'+edge+'"/></notations>':'')+'</note>');
  const xml='<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P"><measure number="1">'+
    attributes.replace('<divisions>1','<divisions>3')+member('a',1,'start')+member('b',2)+member('c',2,'stop')+'<forward><duration>9</duration></forward></measure></part></score-partwise>';
  const editor=await createScoreOwnerEditor(importScoreDocument(xml));
  await editor.apply([{type:'set-layout',layout:{id:'one',name:'Lower',partSelections:[{partId:'P',staves:[{staff:2}]}]}}],0);
  const work={layoutId:'one'},before=editor.snapshot();
  for (const edit of [
    {type:'edit-tuplet',tupletId:'a-bracket',change:{kind:'bracket',visible:false}},
    {type:'scale-rhythm',noteIds:['b'],factor:'half'},
    {type:'edit-tuplet',tupletId:'a-bracket',change:{kind:'dissolve'}},
  ] as ScoreEdit[]) {
    await assert.rejects(editor.apply([edit],1,work),/complete event/);
    assert.deepEqual(editor.snapshot(),before);
  }
});
