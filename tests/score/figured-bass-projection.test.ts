import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument } from '../../src/score/document.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { indexScoreView } from '../../src/score/index.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { exportScoreExcerptView, exportScoreOwnerXml, importPortableScore, projectFromLeaf } from '../../src/score/project.js';
import { parseMusicXml } from '../../src/score/xml.js';

const layout = { id:'bass', name:'Bass', partSelections:[{partId:'P', staves:[{staff:2,voices:['2']}]}] };
const scope = {layoutId:layout.id};
const source = (...bars:string[]) => importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P">' +
  bars.map((bar,i)=>'<measure number="'+(i+1)+'">'+(i ? '' : '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>')+bar+'</measure>').join('')+'</part></score-partwise>');
const figure = (id:string, digit:number, duration?:number) =>
  '<figured-bass id="'+id+'"><figure><figure-number>'+digit+'</figure-number></figure>'+(duration ? '<duration>'+duration+'</duration>' : '')+'</figured-bass>';
const note = (id:string, staff:number, voice = String(staff), step = 'C') =>
  '<note id="'+id+'"><pitch><step>'+step+'</step><octave>3</octave></pitch><duration>2</duration><voice>'+voice+'</voice><staff>'+staff+'</staff></note>';
const chord = (body:string) => body.replace('<pitch>', '<chord/><pitch>');
const insert = (noteId:string, number:string, duration?:string) => ({type:'insert-annotation' as const, annotation:{
  kind:'figured-bass' as const, noteId, figures:[{number}], ...(duration && {duration}),
}});
const figures = (doc:{xml:string}) => indexScoreView(doc).view.annotations.filter(mark=>mark.kind==='figured-bass');
const figureIds = (doc:{xml:string}) => Array.from(parseMusicXml(doc.xml).getElementsByTagName('figured-bass'), f=>f.getAttribute('id'));

test('staff and voice filters retain only the visible attack’s figures on export, excerpt and writeback', async()=>{
  const original=source(figure('first',4)+note('a',1)+note('b',2),
    figure('off',6)+note('hidden',2,'3')+figure('on',7,1)+figure('end',5)+note('bass',2));
  const editor=await createScoreOwnerEditor({...original,layouts:[layout]});
  const shown=()=>editor.documentView(undefined,undefined,layout.id);
  assert.deepEqual(figureIds(shown()),['on','end']);
  await assert.rejects(editor.apply([{type:'delete-annotation',annotationId:'off'}],0,scope));
  await assert.rejects(editor.apply([insert('hidden','3')],0,scope));
  const updated=await editor.apply([{type:'update-annotation',annotationId:'end',change:{kind:'figured-bass',figures:[{number:'3'}]}}],0,scope);
  assert.equal(updated.annotationSelection,'end');
  assert.deepEqual(figures(editor.leaf()).map(f=>[f.id,f.noteId,f.figures[0]!.number,f.position.staff]),[
    ['first','a','4',1],['off','hidden','6',2],['on','bass','7',2],['end','bass','3',2]]);
  const exported=importPortableScore(importScoreDocument(exportScoreOwnerXml(updated.document,layout.id)));
  assert.ok(exported.version===2);
  const excerpt=exportScoreExcerptView(updated.document,{partIds:['P'],first:1,last:1},scope);
  for (const doc of [shown(),exported,excerpt]) {
    assert.deepEqual(figureIds(doc),['on','end']);
    assert.deepEqual(figures(doc).map(f=>[f.noteId,f.position.staff,f.position.voice,f.position.offset,f.figures[0]!.number]),[
      ['bass',1,'2','2','7'],['bass',1,'2','3','3']]);
  }
  assert.deepEqual(await exportScoreMidi(updated.document),await exportScoreMidi(original));
});

test('a filtered cross-staff chord member cannot write a figure to its hidden native leader', async()=>{
  const original=source(figure('top',6,1)+note('head',1)+chord(note('tone',2,'2','E'))+note('next',2));
  const editor=await createScoreOwnerEditor({...original,layouts:[layout]});
  const shown=editor.documentView(undefined,undefined,layout.id);
  assert.equal(indexScoreView(shown).notes.get('tone')!.view.chord,false);
  assert.deepEqual(figureIds(shown),[]);
  await assert.rejects(editor.apply([insert('tone','7')],0,scope));
  assert.equal(editor.leaf().xml,original.xml);
});

test('adding a staff keeps the first figure on the original attack and deleting that staff removes its figures', async()=>{
  const editor=await createScoreOwnerEditor(source(figure('top',6)+note('upper',1)+figure('bottom',7)+note('lower',2)));
  await editor.apply([{type:'add-staff',partId:'P',referenceStaff:1,side:'above'}],0);
  assert.deepEqual(figures(editor.leaf()).map(f=>[f.noteId,f.position.staff]),[['upper',2],['lower',3]]);
  await editor.apply([{type:'delete-staff',partId:'P',staff:2}],1);
  assert.deepEqual(figureIds(editor.leaf()),['bottom']);
  assert.deepEqual(figures(editor.leaf()).map(f=>[f.noteId,f.position.staff]),[['lower',2]]);
});

test('a repeated window suppresses the inactive attack’s figures before promoting its chord member', async()=>{
  const original=source('<barline location="left"><repeat direction="forward"/></barline>'+
    figure('once',6,1)+note('head',1).replace('<note ', '<note time-only="2" ')+
    chord(note('tone',1,'1','G'))+figure('always',7)+note('next',2)+
    '<barline location="right"><repeat direction="backward"/></barline>');
  const project=projectFromLeaf(original,{currentSourceId:'piano'});
  Object.assign(project.occurrences[0]!,{sourceStart:'0',sourceEnd:'8'});
  const editor=await createScoreOwnerEditor(project);
  const shown=editor.documentView(), index=indexScoreView(shown);
  assert.equal(figureIds(shown).length,3);
  assert.deepEqual(figures(shown).map(f=>[f.figures[0]!.number,index.notes.get(f.noteId)!.view.at]),[['7','2'],['6','4'],['7','6']]);
  const [promoted,tone]=index.view.notes.filter(n=>n.pitch?.step==='G');
  await assert.rejects(editor.apply([insert(promoted!.id,'4')],0));
  assert.equal(editor.leaf('piano').xml,original.xml);
  const added=await editor.apply([insert(tone!.id,'4')],0);
  assert.equal(added.annotationSelection,figures(editor.documentView()).find(f=>f.at==='5')!.id);
  assert.deepEqual(figures(editor.documentView()).map(f=>f.at),['2','4','5','6']);
});

test('ordered figures inserted in repeated lanes share one native sequence and report the initiating visit', async()=>{
  const original=source(note('head',2)+chord(note('tone',2,'2','E'))+note('next',2));
  const project=projectFromLeaf({...original,layouts:[layout]},{currentSourceId:'piano'});
  Object.assign(project.occurrences[0]!,{sourceStart:'0',sourceEnd:'4',playLength:'8',repeatFrom:'0'});
  const editor=await createScoreOwnerEditor(project);
  const shown=()=>editor.documentView(undefined,undefined,layout.id);
  const [a,b]=indexScoreView(shown()).view.notes.filter(n=>n.pitch?.step==='E');
  const [head,repeat]=indexScoreView(shown()).view.notes.filter(n=>n.pitch?.step==='C' && Number(n.at)%4===0);
  const deletion={type:'delete-note' as const,noteId:repeat!.id};
  await assert.rejects(editor.apply([insert(a!.id,'6'),deletion],0,scope),/different edits/);
  await assert.rejects(editor.apply([deletion,insert(a!.id,'6')],0,scope),/different edits/);
  assert.equal(editor.leaf('piano').xml,original.xml);
  const result=await editor.apply([insert(a!.id,'6','1/2'),insert(repeat!.id,'6','2/4'),
    insert(a!.id,'6','1/2'),insert(b!.id,'6','1/2')],0,scope);
  assert.deepEqual(figures(editor.leaf('piano')).map(f=>[f.noteId,f.at,f.duration]),[['head','0','1/2'],['head','1/2','1/2']]);
  const sequence=figures(shown());
  assert.deepEqual(sequence.map(f=>[f.noteId,f.at]),[[head!.id,'0'],[head!.id,'1/2'],[repeat!.id,'4'],[repeat!.id,'9/2']]);
  assert.equal(result.annotationSelection,sequence[3]!.id);
  await assert.rejects(editor.apply([insert(head!.id,'5','1/4'),insert(b!.id,'3','1/4')],1,scope),/different edits/);
  const changed=await editor.apply([{type:'update-annotation',annotationId:sequence[3]!.id,
    change:{kind:'figured-bass',figures:[{suffix:'sharp'}]}}],1,scope);
  assert.equal(changed.annotationSelection,sequence[3]!.id);
  assert.deepEqual(figures(shown()).map(f=>f.figures[0]!.suffix),[undefined,'sharp',undefined,'sharp']);
  await editor.apply([{type:'delete-annotation',annotationId:sequence[2]!.id}],2,scope);
  assert.deepEqual(figures(shown()).map(f=>f.at),['0','4']);
  assert.deepEqual(await exportScoreMidi(editor.leaf('piano')),await exportScoreMidi(original));
});

test('a crop of a sustained note cannot append figures at a hidden earlier onset', async()=>{
  const original=source(note('head',2)+note('next',2));
  const project=projectFromLeaf(original,{currentSourceId:'piano'});
  Object.assign(project.occurrences[0]!,{sourceStart:'1',sourceEnd:'4'});
  const editor=await createScoreOwnerEditor(project);
  const [tail,next]=indexScoreView(editor.documentView()).view.notes;
  await assert.rejects(editor.apply([insert(tail!.id,'6')],0));
  assert.equal(editor.leaf('piano').xml,original.xml);
  const added=await editor.apply([insert(next!.id,'7')],0);
  assert.equal(added.annotationSelection,figures(editor.documentView())[0]!.id);
  assert.equal(figures(editor.leaf('piano'))[0]!.noteId,'next');
});

test('an excerpt retains a complete figured-bass extension without pairing across voices or rows', ()=>{
  const column=(id:string,type:string,first='')=>'<figured-bass id="'+id+'">'+first+'<figure><figure-number>6</figure-number><extend type="'+type+'"/></figure></figured-bass>';
  const line=source(column('from','start')+note('a',2)+note('b',2),column('to','stop')+note('c',2)+note('d',2),note('e',2)+note('f',2));
  const range={partIds:['P'],first:0,last:0};
  assert.throws(()=>exportScoreExcerptView(line,range,{}),/Include bars 1–2/);
  assert.deepEqual(figureIds(exportScoreExcerptView(line,{...range,last:1},{})),['from','to']);
  const independent=source(column('one','start')+note('a',2)+note('b',2),
    column('otherVoice','stop')+note('c',2,'3')+column('otherRow','stop','<figure><figure-number>5</figure-number></figure>')+note('d',2));
  assert.deepEqual(figureIds(exportScoreExcerptView(independent,range,{})),['one']);
});

test('voice redistribution keeps the figured attack and refuses to split a decorated rest as padding', async()=>{
  const original=source(note('high',2,'1','G')+'<backup><duration>2</duration></backup>'+figure('six',6)+note('bass',2));
  const editor=await createScoreOwnerEditor(original);
  await editor.apply([{type:'merge-voices',noteIds:['high','bass']}],0);
  assert.equal(figures(editor.leaf())[0]!.noteId,'bass');
  await editor.apply([{type:'split-voices',noteIds:['high']}],1);
  assert.deepEqual(figures(editor.leaf()).map(f=>[f.noteId,f.position.voice]),[['bass','2']]);

  const rest=source(figure('restFigure',5)+'<note id="rest"><rest/><duration>4</duration><voice>2</voice><staff>2</staff></note>');
  const swap=await createScoreOwnerEditor(rest);
  const point={partId:'P',measureIndex:0};
  await assert.rejects(swap.apply([{type:'swap-voices',voices:['1','2'],
    range:{start:{...point,offset:'1'},end:{...point,offset:'2'},staves:[{partId:'P',staff:2}]}}],0),/rest with attached/);
  assert.equal(swap.leaf().xml,rest.xml);
});

test('cropping across a changing bass retains in-range onsets, clips their durations and writes back by source identity', async()=>{
  const original=source(figure('six',6,1)+figure('five',5,1)+note('bass',2)+figure('four',4,2)+note('next',2));
  const window=async(start:string,end:string)=>{
    const project=projectFromLeaf(original,{currentSourceId:'piano'});
    Object.assign(project.occurrences[0]!,{sourceStart:start,sourceEnd:end});
    return createScoreOwnerEditor(project);
  };
  const between=await window('1/4','3/4');
  assert.deepEqual(figureIds(between.documentView()),[]);
  const shortened=await window('0','1/2');
  assert.deepEqual(figures(shortened.documentView()).map(f=>[f.at,f.figures[0]!.number,f.duration]),[['0','6','1/2']]);
  const annotationId=figures(shortened.documentView())[0]!.id;
  await assert.rejects(shortened.apply([{type:'delete-annotation',annotationId}],0),/source/);
  await assert.rejects(shortened.apply([{type:'update-annotation',annotationId,change:{kind:'figured-bass',duration:'1/4'}}],0),/source/);
  assert.equal(shortened.leaf('piano').xml,original.xml);
  const editor=await window('1/2','5/2');
  const [leadIn]=figures(editor.documentView()).filter(f=>f.generated);
  assert.deepEqual([leadIn!.at,leadIn!.duration,leadIn!.visible,leadIn!.editableFields],['0','1/2',false,[]]);
  await assert.rejects(editor.apply([{type:'delete-annotation',annotationId:leadIn!.id}],0),/projected symbol/);
  const shown=()=>figures(editor.documentView()).filter(f=>!f.generated);
  assert.deepEqual(shown().map(f=>[f.at,f.figures[0]!.number,f.duration]),[['1/2','5','1'],['3/2','4','1/2']]);
  const id=shown()[0]!.id;
  const result=await editor.apply([{type:'update-annotation',annotationId:id,change:{kind:'figured-bass',figures:[{number:'7'}]}}],0);
  assert.equal(result.annotationSelection,id);
  assert.deepEqual(figures(editor.leaf('piano')).map(f=>[f.id,f.figures[0]!.number,f.duration]),[
    ['six','6','1'],['five','7','1'],['four','4','2']]);
  assert.deepEqual(await exportScoreMidi(editor.leaf('piano')),await exportScoreMidi(original));
});

test('a project meter continuation accepts the column at its own onset and rejects a write to an earlier attack', async()=>{
  for (const hasLeading of [false,true]) {
    const original=source((hasLeading?figure('opening',6,1):'')+note('bass',2)+note('next',2));
    const project=projectFromLeaf(original,{currentSourceId:'piano'});
    const editor=await createScoreOwnerEditor(project);
    await editor.apply([{type:'set-project-meter',at:'0',groups:[{beats:1,beatType:4}]}],0);
    const tail=indexScoreView(editor.documentView()).view.notes.find(n=>n.at==='1')!;
    if (hasLeading) {
      const result=await editor.apply([insert(tail.id,'5')],1);
      const added=figures(editor.documentView()).find(f=>f.id===result.annotationSelection)!;
      assert.deepEqual([added.noteId,added.at],[tail.id,'1']);
      assert.deepEqual(figures(editor.leaf('piano')).map(f=>[f.noteId,f.at]),[['bass','0'],['bass','1']]);
    } else {
      await assert.rejects(editor.apply([insert(tail.id,'5')],1),/source/);
      assert.equal(editor.leaf('piano').xml,original.xml);
    }
  }
});

test('a bass change on an existing tie survives only in windows containing its written onset', async()=>{
  const later=note('later',2).replace('<voice>','<tie type="stop"/><voice>');
  for (const continuation of [later,note('leader',2,'2','G')+chord(later)]) for (const [start,end,expected] of [
    ['0','2',[['0','6','2']]],
    ['2','4',[['1','4','1']]],
    ['1','4',[['2','4','1']]],
    ['0','7/2',[['0','6','3'],['3','4','1/2']]],
  ] as const) {
    const original=source(figure('opening',6,3)+figure('change',4,1)+
      note('first',2).replace('<voice>','<tie type="start"/><voice>')+continuation);
    const project=projectFromLeaf(original,{currentSourceId:'piano'});
    Object.assign(project.occurrences[0]!,{sourceStart:start,sourceEnd:end});
    const editor=await createScoreOwnerEditor(project);
    const retained=figures(editor.documentView()).filter(f=>!f.generated);
    assert.deepEqual(retained.map(f=>[f.at,f.figures[0]!.number,f.duration]),expected);
    const change=retained.find(f=>f.figures[0]!.number==='4');
    if (change) {
      await editor.apply([{type:'update-annotation',annotationId:change.id,change:{kind:'figured-bass',parentheses:true}}],0);
      assert.deepEqual(figures(editor.leaf('piano')).map(f=>[f.noteId,f.duration,!!f.parentheses]),[['first','3',false],['first','1',true]]);
    }
  }
});

test('an implicit final figure cannot extend into a hidden part of a cropped attack', async()=>{
  const original=source(figure('a',6,1).replace('</figure>','<extend/></figure>')+
    note('bass',2).replace('<duration>2','<duration>4'));
  const project=projectFromLeaf(original,{currentSourceId:'piano'});
  Object.assign(project.occurrences[0]!,{sourceStart:'0',sourceEnd:'1'});
  const editor=await createScoreOwnerEditor(project);
  const [column]=figures(editor.documentView());
  for (const duration of ['4',null])
    await assert.rejects(editor.apply([{type:'update-annotation',annotationId:column!.id,change:{kind:'figured-bass',duration}}],0),/source/);
  assert.equal(editor.leaf('piano').xml,original.xml);
  await editor.apply([{type:'update-annotation',annotationId:column!.id,change:{kind:'figured-bass',duration:'1/2'}}],0);
  assert.equal(figures(editor.leaf('piano'))[0]!.duration,'1/2');
});

test('voice splitting must move the entire bass extension onto the same new voice', async()=>{
  const low=(id:string,step:string,edge:string)=>figure(id+'Fig',6).replace('</figure>','<extend type="'+edge+'"/></figure>')+note(id,2,'1',step);
  const original=source(low('a','C','start')+chord(note('top',2,'1','G')),low('b','D','stop')+chord(note('end',2,'1','A')));
  const editor=await createScoreOwnerEditor(original);
  await assert.rejects(editor.apply([{type:'split-voices',noteIds:['a']}],0),/figured/);
  assert.equal(editor.leaf().xml,original.xml);
  await editor.apply([{type:'split-voices',noteIds:['a','b']}],0);
  assert.deepEqual(figures(editor.leaf()).map(f=>[f.noteId,f.position.voice,f.figures[0]!.extend]),
    [['a','2','start'],['b','2','stop']]);
});

test('internal project barlines preserve figured-bass duration and expose read-only continuations', async()=>{
  for (const [held,extend] of [[4,true],[3,true],[3,false],[undefined,true]] as const) {
    const column=figure('held',6,held);
    const original=source((extend?column.replace('</figure>','<extend/></figure>'):column)+
      (held===3?figure('last',4,1):'')+note('bass',2).replace('<duration>2','<duration>4'));
    const project=projectFromLeaf({...original,layouts:[layout]},{currentSourceId:'piano'});
    const editor=await createScoreOwnerEditor(project);
    await editor.apply([{type:'set-project-meter',at:'0',groups:[{beats:2,beatType:4}]}],0);
    const full=figures(editor.documentView());
    const [head,carry,change]=full;
    assert.deepEqual([head!.at,head!.duration,head!.figures[0]!.number],['0',held?'2':undefined,'6']);
    assert.deepEqual([carry!.at,carry!.duration,carry!.generated,carry!.editableFields],['2',held?String(held-2):undefined,true,[]]);
    assert.equal(carry!.figures[0]!.number,undefined);
    assert.equal(carry!.visible!==false,extend);
    assert.equal(!!carry!.figures[0]!.extend,extend);
    if (held===3) assert.deepEqual([change!.at,change!.duration,change!.figures[0]!.number],['3','1','4']);
    assert.deepEqual(figures(editor.documentView(undefined,'concert',layout.id)),full.map(f=>({...f,position:{...f.position,staff:1}})));
    await assert.rejects(editor.apply([{type:'delete-annotation',annotationId:carry!.id}],1),/projected symbol/);
    assert.equal(editor.leaf('piano').xml,original.xml);
    const opened=importPortableScore(importScoreDocument(exportScoreOwnerXml(editor.snapshot())));
    assert.equal(opened.version,3);
    assert.deepEqual(figures((await createScoreOwnerEditor(opened)).documentView()),full);
    if (change) {
      await editor.apply([{type:'update-annotation',annotationId:change.id,change:{kind:'figured-bass',figures:[{number:'5'}]}}],1,scope);
      assert.deepEqual(figures(editor.leaf('piano')).map(f=>[f.id,f.duration,f.figures[0]!.number]),[['held','3','6'],['last','1','5']]);
    }
  }
});
