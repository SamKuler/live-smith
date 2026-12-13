import { linkedStaffScore } from './support/layout-selection.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createScoreDocument, importScoreDocument } from '../../src/score/document.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { indexScoreView } from '../../src/score/index.js';
import { exportScoreExcerptView, exportScoreOwnerXml, importPortableScore } from '../../src/score/project.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { importScoreFile } from '../../src/score/files.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';

const piano = () => importScoreDocument(readFileSync(new URL('./support/midi-export/piano-grandstaff.musicxml',import.meta.url),'utf8'));
const selection = {partId:'P1',staves:[{staff:2,voices:['2']}]};
const layout = {id:'bass',name:'Bass',partSelections:[selection]};
const scope = {layoutId:'bass'};

test('bass staff entry, copy, paste and review coordinates round trip through a named layout',async()=>{
  const editor = await createScoreOwnerEditor(piano());
  await editor.apply([{type:'set-layout',layout}],0);
  const position = {partId:'P1',measureIndex:0,offset:'0',staff:1,voice:'2'};
  const hidden = indexScoreView(editor.documentView()).view.notes.find(n=>n.staff===1)!;
  await assert.rejects(editor.apply([{type:'set-cue',noteId:hidden.id,enabled:true}],1,scope));
  const entry = {type:'insert-event' as const,placement:'overwrite' as const,position,duration:{value:'quarter' as const,dots:0},
    content:{kind:'chord' as const,notes:[{kind:'pitched' as const,pitch:{step:'D' as const,octave:3}}]}};
  await assert.rejects(editor.apply([{...entry,position:{...position,voice:'1'}}],1,scope));
  const result = await editor.apply([entry],1,scope);
  assert.equal(result.cursor?.staff,1);
  const id = result.selection[0]!;
  assert.equal(indexScoreView(editor.documentView()).notes.get(id)?.view.staff,2);
  const text=editor.prepareClipboard([id],id,2,undefined,scope.layoutId).text;
  const target={...position,offset:'2'};
  const paste=await editor.pasteClipboard(text,target,undefined,2,scope);
  assert.equal(indexScoreView(editor.documentView()).notes.get(paste.selection[0]!)?.view.staff,2);
  assert.equal(editor.staffRoleAt(position,scope).source.position.staff,2);
  const {voice:_voice,...point}=position;
  await editor.apply([{type:'add-review-comment',text:'Bass entry',target:[{kind:'point',position:point}]}],3,scope);
  assert.equal(editor.snapshot().reviewComments?.[0]?.anchors[0]?.last.staff,2);
  assert.equal(editor.documentView(undefined,undefined,'bass').reviewCommentViews?.[0]?.markers[0]?.position.staff,1);
});

test('staff edits migrate or retire explicit rows in order, with reversible history',async()=>{
  const editor=await createScoreOwnerEditor(piano());
  await editor.apply([{type:'set-layout',layout}],0);
  await editor.apply([{type:'add-staff',partId:'P1',referenceStaff:1,side:'above'},{type:'delete-staff',partId:'P1',staff:2}],1);
  assert.deepEqual(editor.snapshot().layouts?.[0]?.partSelections,[selection]);
  await editor.apply([{type:'delete-staff',partId:'P1',staff:2}],2);
  assert.equal(editor.snapshot().layouts?.length??0,0);
  assert.deepEqual((await editor.undo(3)).layouts?.[0]?.partSelections,[selection]);
});

test('full portable score retains the staff selection and its standalone export owns only the projected body',async()=>{
  const editor=await createScoreOwnerEditor(piano());
  await editor.apply([{type:'set-layout',layout}],0);
  const owner=editor.snapshot(), full=importPortableScore(importScoreDocument(exportScoreOwnerXml(owner)));
  assert.deepEqual(full.layouts?.[0]?.partSelections,[selection]);
  const alone=importPortableScore(importScoreDocument(exportScoreOwnerXml(owner,'bass')));
  assert.ok(alone.version===2);
  assert.equal(alone.layouts?.[0]?.partSelections,undefined);
  assert.deepEqual([...new Set(indexScoreView(alone).view.notes.map(n=>n.staff))],[1]);
  assert.deepEqual([...new Set(indexScoreView(alone).view.notes.filter(n=>n.kind!=='rest').map(n=>n.voice))],['2']);
});

test('a bass layout inherits a read-only clock and writes its own meter through the displayed row',async()=>{
  const original=importScoreDocument(piano().xml.replace('<time ','<time number="1" '));
  const editor=await createScoreOwnerEditor(original);
  await editor.apply([{type:'set-layout',layout}],0);
  const shown=()=>indexScoreView(editor.documentView(undefined,undefined,layout.id),true).view;
  const times=()=>shown().declarations.filter(d=>d.kind==='time-signature');
  const native=()=>indexScoreView(editor.leaf()).view.declarations.filter(d=>d.kind==='time-signature');
  const initial=editor.snapshot(), upper=native()[0]!, inherited=times()[0]!;
  assert.deepEqual([inherited.staff,inherited.generated,inherited.value?.groups], [1,true,[{beats:4,beatType:4}]]);
  const position={partId:'P1',measureIndex:0,offset:'0',staff:1};
  const set={type:'set-time-signature' as const,scope:'staff' as const,...position,groups:[{beats:5,beatType:8}]};
  for (const edit of [
    {type:'delete-declaration' as const,declarationId:upper.id},
    {type:'move-declaration' as const,declarationId:upper.id,position},
    {...set,declarationId:upper.id}, {...set,staff:2},
  ]) await assert.rejects(editor.apply([edit],1,scope));
  assert.deepEqual(editor.snapshot(),initial);

  const inserted=await editor.apply([set],1,scope), id=inserted.declarationSelection!;
  assert.deepEqual(native().map(d=>[d.id,d.staff,d.value?.groups]),[[upper.id,1,upper.value?.groups],[id,2,set.groups]]);
  assert.deepEqual(times().map(d=>[d.id,d.staff,d.value?.groups]),[[id,1,set.groups]]);
  await assert.rejects(editor.apply([{type:'delete-declaration',declarationId:upper.id}],2,scope));
  assert.deepEqual(await exportScoreMidi(editor.leaf()),await exportScoreMidi(original));
  const xml=exportScoreOwnerXml(inserted.document,layout.id);
  const excerpt=exportScoreExcerptView(inserted.document,{partIds:['P1'],first:1,last:1},scope);
  for (const score of [importPortableScore(importScoreDocument(xml)),
    importPortableScore(importScoreFile(compressMusicXml(new TextEncoder().encode(xml)),'left.mxl')),excerpt]) {
    assert.ok('xml' in score);
    const view=indexScoreView(score,true).view;
    assert.deepEqual(view.declarations.flatMap(d=>d.kind==='time-signature'?[[d.staff,d.value?.groups]]:[]),[[1,set.groups]]);
    for (const bar of view.parts[0]!.measures) assert.deepEqual(bar.meter,{beats:4,beatType:4});
    assert.ok(view.notes.every(n=>n.staff===1 && n.voice==='2'));
  }
  const moved=await editor.apply([{type:'move-declaration',declarationId:id,position:{...position,measureIndex:1}}],2,scope);
  assert.equal(moved.declarationSelection,id);
  assert.deepEqual(native().map(d=>[d.id,d.staff,d.measureIndex]),[[upper.id,1,0],[id,2,1]]);
  await editor.apply([{type:'delete-declaration',declarationId:id}],3,scope);
  assert.deepEqual(times(),[inherited]);
  assert.deepEqual(native(),[upper]);

  const copy=importPortableScore(importScoreDocument(exportScoreOwnerXml(editor.snapshot(),layout.id)));
  assert.ok(copy.version===2);
  const extracted=await createScoreOwnerEditor(copy);
  const copiedMeter=indexScoreView(extracted.documentView(),true).view.declarations.find(d=>d.kind==='time-signature')!;
  await extracted.apply([{...set,declarationId:copiedMeter.id}],0);
  const view=indexScoreView(extracted.leaf()).view;
  assert.deepEqual(view.parts[0]!.measures,shown().parts[0]!.measures);
  assert.deepEqual(view.declarations.flatMap(d=>d.kind==='time-signature'?[d.value?.groups]:[]),[set.groups]);
});

test('copy and cut keep a logical tie within the selected staves',async()=>{
  const leaf=linkedStaffScore();
  const editor=await createScoreOwnerEditor(leaf);
  await editor.apply([{type:'set-layout',layout}],0);
  assert.throws(()=>editor.prepareClipboard(['attack'],'attack',1,undefined,layout.id),/complete event/);
  await assert.rejects(editor.cutClipboard(['attack'],'attack',1,scope),/complete event/);
  assert.equal(editor.snapshot().revision,1);
  await editor.apply([{type:'set-layout',layout:{...layout,partSelections:[{partId:'P1',staves:[{staff:1},{staff:2}]}]}}],1);
  assert.ok(editor.prepareClipboard(['attack'],'attack',2,undefined,layout.id).text);
  await editor.cutClipboard(['attack'],'attack',2,scope);
  const notes=indexScoreView(editor.documentView()).view.notes;
  assert.ok(notes.every(note=>note.kind==='rest'));
});

test('declarations and direction moves use native rows and preserve unnumbered scope',async()=>{
  const editor=await createScoreOwnerEditor(piano());
  await editor.apply([{type:'set-layout',layout}],0);
  const clef=indexScoreView(editor.documentView(undefined,undefined,layout.id)).view.declarations.find(d=>d.kind==='clef')!;
  assert.equal(clef.staff,1);
  const result=await editor.apply([{type:'set-clef',partId:'P1',measureIndex:0,offset:'0',staff:1,clef:'alto',declarationId:clef.id}],1,scope);
  const full=indexScoreView(editor.documentView()).view;
  assert.deepEqual(full.declarations.filter(d=>d.kind==='clef').map(d=>[d.staff,d.value?.clef]),[[1,'treble'],[2,'alto']]);
  assert.deepEqual(result.selection,[]);
  assert.equal(result.declarationSelection,clef.id);
  await editor.apply([{type:'set-key-signature',partId:'P1',measureIndex:0,offset:'0',staff:null,fifths:-1,mode:'minor'}],2,scope);
  assert.ok(indexScoreView(editor.documentView()).view.declarations.some(d=>d.kind==='key-signature'&&d.staff===null&&d.value?.fifths===-1));
  const position={partId:'P1',measureIndex:0,offset:'0',staff:1,voice:'2'};
  const words=await editor.apply([{type:'insert-annotation',annotation:{kind:'words',position,placement:'below',text:'dolce'}}],3,scope);
  const mark=indexScoreView(editor.documentView()).view.annotations.find(m=>m.id===words.annotationSelection)!;
  assert.equal(mark.kind,'words');if(mark.kind!=='words')assert.fail();
  assert.equal(mark.position.staff,2);
  await editor.apply([{type:'update-direction',directionId:mark.directionId,position:{...position,offset:'1'}}],4,scope);
  assert.deepEqual(indexScoreView(editor.documentView()).view.annotations.find(m=>m.id===mark.id)?.position,{...position,offset:'1',staff:2});
});

test('a dynamic absent native staff and an alternate with its primary filtered both reject before revision acceptance',async()=>{
  const xml='<score-partwise><part-list><score-part id="P1"><part-name>Keys</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><staves>1</staves></attributes><forward><duration>4</duration></forward></measure><measure number="2"><attributes><staves>2</staves></attributes><note id="low"><pitch><step>C</step><octave>3</octave></pitch><duration>1</duration><voice>2</voice><staff>2</staff></note></measure></part></score-partwise>';
  const editor=await createScoreOwnerEditor(importScoreDocument(xml));
  await editor.apply([{type:'set-layout',layout}],0);
  const position={partId:'P1',measureIndex:0,offset:'0',staff:1,voice:'2'};
  await assert.rejects(editor.apply([{type:'insert-event',content:{kind:'rest'},duration:{value:'quarter',dots:0},position}],1,scope),/existing staff/);
  const meter={type:'set-time-signature' as const,scope:'staff' as const,partId:'P1',staff:1,measureIndex:0,offset:'0',groups:[{beats:6,beatType:8}]};
  await assert.rejects(editor.apply([meter],1,scope),/existing.*staff/);
  assert.equal(editor.snapshot().revision,1);
  const start=await editor.apply([{...meter,offset:'4'}],1,scope);
  const change=indexScoreView(editor.leaf()).view.declarations.find(d=>d.id===start.declarationSelection)!;
  assert.deepEqual([change.measureIndex,change.offset,change.staff],[1,'0',2]);
  const alternate=await createScoreOwnerEditor(importScoreDocument(xml.replace('<staves>2</staves>','<staves>2</staves><staff-details number="2"><staff-type>alternate</staff-type></staff-details>')));
  await assert.rejects(alternate.apply([{type:'set-layout',layout}],0),/preceding staff/);
  assert.deepEqual([alternate.snapshot().revision,alternate.canUndo],[0,false]);
});

test('retiring the active whole-part layout publishes once and returns full-score feedback',async()=>{
  const leaf=createScoreDocument({title:'Duo',parts:[{id:'P1',name:'Keys',presetId:'treble-staff'},{id:'Q',name:'Flute',presetId:'treble-staff'}],measures:2,meter:{beats:4,beatType:4}});
  const editor=await createScoreOwnerEditor(leaf);
  await editor.apply([{type:'set-layout',layout:{id:'only',name:'Only',partIds:['P1']}}],0);
  const accepted:number[]=[];
  const result=await editor.apply([{type:'delete-part',partId:'P1'}],1,{layoutId:'only',revisionAccepted:r=>accepted.push(r)});
  assert.deepEqual(accepted,[2]);assert.equal(result.document.layouts,undefined);
  assert.deepEqual(indexScoreView(editor.documentView()).view.parts.map(p=>p.id),['Q']);
});

test('named written pitch reads and writes the same native concert note when pitchView is omitted',async()=>{
  const score=importScoreDocument(piano().xml.replace('<part-list>','<defaults><concert-score/></defaults><part-list>')
    .replace('</attributes>','<for-part number="2"><part-transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></part-transpose></for-part></attributes>'));
  const editor=await createScoreOwnerEditor(score);
  await editor.apply([{type:'set-layout',layout}],0);
  const view=editor.documentView(undefined,undefined,layout.id), shown=indexScoreView(view).view.notes.find(n=>n.kind==='pitched')!;
  assert.equal(view.pitchView,'written');assert.equal(shown.pitch?.step,'D');
  await editor.apply([{type:'set-pitch',noteId:shown.id,pitch:shown.pitch!}],1,scope);
  assert.equal(indexScoreView(editor.leaf()).notes.get(shown.id)?.view.pitch?.step,'C');
  assert.deepEqual(indexScoreView(editor.documentView(undefined,undefined,layout.id)).notes.get(shown.id)?.view.pitch,shown.pitch);
});

test('lower-staff entry follows the native closing-bar and append positions',async()=>{
  const score=importScoreDocument(piano().xml.replace('<staves>2</staves>','<staves>1</staves>').replace('<measure number="2">','<measure number="2"><attributes><staves>2</staves></attributes>'));
  for(const [measureIndex,offset,expected] of [[0,'4',1],[2,'0',2]] as const) {
    const editor=await createScoreOwnerEditor(score);await editor.apply([{type:'set-layout',layout}],0);
    const result=await editor.apply([{type:'insert-event',placement:'overwrite',position:{partId:'P1',staff:1,voice:'2',measureIndex,offset},
      duration:{value:'quarter',dots:0},content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'D',octave:3}}]}}],1,scope);
    const native=indexScoreView(editor.leaf()).notes.get(result.selection[0]!)!.view;
    assert.deepEqual([native.staff,native.measureIndex,native.pitch?.step],[2,expected,'D']);
  }
});

test('voice-only directions require a visible native owner at the authored beat',async()=>{
  const editor=await createScoreOwnerEditor(piano());
  const openRow={...layout,partSelections:[{partId:'P1',staves:[{staff:2}]}]};
  await editor.apply([{type:'set-layout',layout:openRow}],0);
  const words=(voice:string|null)=>({type:'insert-annotation' as const,annotation:{kind:'words' as const,text:'Phrase',placement:'above' as const,
    position:{partId:'P1',measureIndex:0,offset:'0',staff:null,voice}}});
  await assert.rejects(editor.apply([words('1')],1,scope),/visible staff and voice/);
  assert.equal(editor.snapshot().revision,1);
  const result=await editor.apply([words('2')],1,scope);
  assert.ok(indexScoreView(editor.documentView(undefined,undefined,layout.id)).view.annotations.some(m=>m.id===result.annotationSelection));
  const global=await editor.apply([words(null)],2,scope);
  assert.ok(indexScoreView(editor.documentView(undefined,undefined,layout.id)).view.annotations.some(m=>m.id===global.annotationSelection));
});

test('move and copy inspect every actually expanded source tie member before writing',async()=>{
  for(const mode of ['copy','move'] as const) {
    const editor=await createScoreOwnerEditor(linkedStaffScore());
    await editor.apply([{type:'set-layout',layout}],0);
    const transform={type:'transform-events' as const,mode,noteIds:['attack'],anchorNoteId:'attack',target:{partId:'P1',measureIndex:0,offset:'2'}};
    await assert.rejects(editor.apply([transform],1,scope),/complete event/);
    assert.deepEqual(indexScoreView(editor.leaf()).view.notes.filter(n=>n.kind==='pitched').map(n=>n.at),['0','1']);
    const full={...layout,partSelections:[{partId:'P1',staves:[{staff:1},{staff:2}]}]};
    await editor.apply([{type:'set-layout',layout:full}],1);
    await editor.apply([transform],2,scope);
    assert.deepEqual(indexScoreView(editor.leaf()).view.notes.filter(n=>n.kind==='pitched').map(n=>n.at),mode==='copy'?['0','1','2','3']:['2','3']);
  }
});

test('pasting a foreign fragment verifies the original chord carriers in the destination layout',async()=>{
  const note=(id:string,step:string,staff:number,chord=false)=>
    `<note id="${id}">${chord?'<chord/>':''}<pitch><step>${step}</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type><staff>${staff}</staff></note>`;
  const score=(partId:string,body:string)=>importScoreDocument(
    `<score-partwise><part-list><score-part id="${partId}"><part-name>Piano</part-name></score-part></part-list><part id="${partId}"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>${body}</measure></part></score-partwise>`);
  const source=score('Donor',note('copied','G',1)+'<forward><duration>3</duration></forward>');
  const donor=await createScoreOwnerEditor(source);
  const {text}=donor.prepareClipboard(['copied'],'copied',0);
  const dest=score('P1',note('head','C',2)+note('tone','E',1,true)+'<forward><duration>3</duration></forward>');
  const editor=await createScoreOwnerEditor(dest);
  await editor.apply([{type:'set-layout',layout:{id:'bass',name:'Bass',partIds:['P1'],partSelections:[
    {partId:'P1',staves:[{staff:2,voices:['1']}]}]}}],0);
  const before=editor.snapshot(),target={partId:'P1',staff:1,voice:'1',measureIndex:0,offset:'0'};
  await assert.rejects(editor.pasteClipboard(text,target,undefined,1,scope),/complete event.*P1, staff 1, voice 1/);
  assert.deepEqual(editor.snapshot(),before);
  const pasted=await editor.pasteClipboard(text,{...target,offset:'2'},undefined,1,scope);
  const written=indexScoreView(editor.leaf());
  assert.deepEqual(pasted.selection.map(id=>written.notes.get(id)!.view).map(n=>[n.staff,n.at,n.midiPitch]),[[2,'2',67]]);
  assert.equal(written.notes.get('tone')!.view.chord,true);
  await editor.pasteClipboard(text,{...target,staff:2},undefined,2);
  const permitted=indexScoreView(editor.leaf()).notes.get('tone')!.view;
  assert.deepEqual([permitted.chord,permitted.staff,permitted.at,permitted.midiPitch],[false,1,'0',64]);
});

test('a whole-part layout preserves explicit score-wide time shifts for insertion, paste and cut',async t=>{
  const parts=['P1','P2'], note=(id:string)=>`<note id="${id}"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>`;
  const leaf=importScoreDocument('<score-partwise><part-list>'+parts.map(id=>`<score-part id="${id}"><part-name>${id}</part-name></score-part>`).join('')+'</part-list>'+
    parts.map(id=>`<part id="${id}"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>${note(id+'a')}${note(id+'b')}<forward><duration>2</duration></forward></measure></part>`).join('')+'</score-partwise>');
  for(const action of ['insert','paste','cut']) await t.test(action,async()=>{
    const editor=await createScoreOwnerEditor(leaf);
    await editor.apply([{type:'set-layout',layout:{id:'part',name:'First part',partIds:['P1']}}],0);
    const work={layoutId:'part'},at={partId:'P1',staff:1,voice:'1',measureIndex:0,offset:'1'},insertion={scope:'score' as const};
    assert.throws(()=>editor.prepareClipboard(['P2a'],'P2a',1,undefined,'part'));
    if(action==='insert')await editor.apply([{type:'insert-time',position:at,durationBeats:'1',...insertion}],1,work);
    else if(action==='cut')await editor.cutClipboard(['P1a'],'P1a',1,work,insertion);
    else {
      const {text}=editor.prepareClipboard(['P1a'],'P1a',1,undefined,'part');
      await editor.pasteClipboard(text,{...at,insertion},undefined,1,work);
    }
    assert.equal(editor.snapshot().revision,2);
    assert.equal(indexScoreView(editor.leaf()).notes.get('P2b')!.view.at,action==='cut'?'0':'2');
  });
});
