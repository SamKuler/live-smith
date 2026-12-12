import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { serializeUiI18nData } from '../../src/ui/i18n/messages.js';
import { rational } from '../../src/score/rhythm-time.js';
import { compareScoreNotationVersions } from '../../src/score/notation-version-diff.js';
import { formatUiMessage } from '../../src/i18n/ui-message.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument } from '../../src/score/document.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { exportScoreOwnerXml, exportScoreExcerptView, importPortableScore, projectFromLeaf } from '../../src/score/project.js';
import { indexMusicXml } from '../../src/score/index.js';
import { measureTimeline,measureKey } from '../../src/score/measure-timeline.js';
import { projectNotation } from '../../src/score/project-notation.js';
import { childElements, parseMusicXml } from '../../src/score/xml.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { importScoreFile } from '../../src/score/files.js';
import type { ScoreOwnerDocument } from '../../src/score/project.js';

function sixBars(rest=false, parts=['P']) {
  const bars = [...'CDEFGA'].map((step,index)=>'<measure number="'+(index+1)+'">'+
    (index?'':'<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>')+
    '<note id="head'+index+'">'+(rest?'<rest measure="yes"/>':'<pitch><step>'+step+'</step><octave>4</octave></pitch>')+
    '<duration>4</duration><voice>1</voice></note></measure>').join('');
  return importScoreDocument('<score-partwise><part-list>'+parts.map(id=>'<score-part id="'+id+'"><part-name>'+id+'</part-name></score-part>').join('')+
    '</part-list>'+parts.map(id=>'<part id="'+id+'">'+bars.replaceAll('id="head','id="'+id+'head')+'</part>').join('')+'</score-partwise>');
}
const mark=(partId:string, measureIndex:number)=>({type:'set-layout' as const,layout:{id:'full-score',name:'Score',breaks:[{partId,measureIndex,kind:'page' as const}]}});
const insert=(scope:'score'|'part'|'voice',partId='P')=>({type:'insert-event' as const,position:{partId,measureIndex:0,offset:'0',voice:'1',staff:1},
  duration:{value:'whole' as const,dots:0},content:{kind:'rest' as const},insertion:{scope}});
const meter=(beats:number)=>({type:'set-time-signature' as const,partId:'P',scope:'score' as const,measureIndex:0,offset:'0',groups:[{beats,beatType:4}]});
function pages(owner:ScoreOwnerDocument) {
  return Array.from(parseMusicXml(exportScoreOwnerXml(owner),true).getElementsByTagName('measure')).flatMap((m,i)=>
    childElements(m,'print').some(p=>p.getAttribute('new-page')==='yes')?[[i,m.getElementsByTagName('step')[0]?.textContent]]:[]);
}
function reopen(owner:ScoreOwnerDocument,mxl:boolean) {
  const bytes=new TextEncoder().encode(exportScoreOwnerXml(owner));
  return importPortableScore(importScoreFile(mxl?compressMusicXml(bytes):bytes,mxl?'score.mxl':'score.musicxml'));
}
test('opening a whole bar moves the saved page and the printed E together',async()=>{
  const editor=await createScoreOwnerEditor(sixBars());
  await editor.apply([mark('P',2)],0);
  await editor.apply([insert('score')],1);
  assert.deepEqual(pages(editor.snapshot()),[[3,'E']]);
  assert.equal(editor.snapshot().layouts![0]!.breaks![0]!.target.at,'12');
});
test('deleting time retires its left line and preserves its right line and the F page',async()=>{
  const editor=await createScoreOwnerEditor(sixBars()), command=mark('P',0);
  command.layout.breaks.push(...[1,3].map(i=>mark('P',i).layout.breaks[0]!));
  await editor.apply([command],0);
  await editor.apply([{type:'delete-events',noteIds:['Phead0'],insertion:{scope:'score'}}],1);
  assert.deepEqual(pages(editor.snapshot()),[[0,'D'],[2,'F']]);
});
test('meter redivision suspends the page through full XML and MXL and restores it on its native beat',async()=>{
  const editor=await createScoreOwnerEditor(sixBars());
  await editor.apply([mark('P',2)],0);
  await editor.apply([meter(3)],1);
  assert.deepEqual(pages(editor.snapshot()),[]);
  for(const doc of [editor.snapshot(),reopen(editor.snapshot(),false),reopen(editor.snapshot(),true)]){
    assert.equal(doc.layouts![0]!.breaks![0]!.target.at,'8');
    const opened=await createScoreOwnerEditor(doc);
    await opened.apply([meter(4)],doc.revision);
    assert.deepEqual(pages(opened.snapshot()),[[2,'E']]);
  }
});
test('an inserted measure moves a rest split from 3+3 to 4+3',async()=>{
  const editor=await createScoreOwnerEditor(sixBars(true));
  await editor.apply([{type:'set-layout',layout:{id:'full-score',name:'Score',multiMeasureRests:{splitBefore:[{partId:'P',measureIndex:3}]}}}],0);
  const lengths=()=>Array.from(parseMusicXml(exportScoreOwnerXml(editor.snapshot()),true).getElementsByTagName('multiple-rest'),e=>Number(e.textContent));
  assert.deepEqual(lengths(),[3,3]);
  await editor.apply([{type:'insert-measures',partId:'P',staff:1,beforeMeasureIndex:0,count:1}],1);
  assert.deepEqual(lengths(),[4,3]);
});
test('a source page follows its cropped occurrence and survives portable reopening outside the window',async()=>{
  const project=projectFromLeaf(sixBars(),{currentSourceId:'source'}), id=project.occurrences[0]!.id;
  const editor=await createScoreOwnerEditor(project), part=projectNotation(project).displayId(id,'P')!;
  const window=(sourceStart:string,sourceEnd:string)=>({type:'set-occurrence-window' as const,occurrenceId:id,sourceStart,sourceEnd});
  await editor.apply([mark(part,2)],0);
  await editor.apply([window('4','20')],1);
  assert.deepEqual(pages(editor.snapshot()),[[1,'E']]);
  await editor.apply([window('0','4')],2);
  for(const mxl of [false,true]) {
    const doc=reopen(editor.snapshot(),mxl), opened=await createScoreOwnerEditor(doc);
    await opened.apply([window('0','20')],doc.revision);
    assert.deepEqual(pages(opened.snapshot()),[[2,'E']]);
  }
});

for(const scope of ['score','part','voice'] as const) test(scope+' insertion honors each part clock and one-step history',async()=>{
  const editor=await createScoreOwnerEditor(sixBars(false,['P','Q'])), command=mark('P',2);
  command.layout.breaks.push(...mark('Q',2).layout.breaks);
  await editor.apply([command],0);
  const before=editor.snapshot();
  await assert.rejects(editor.apply([insert(scope),{type:'delete-events',noteIds:['missing']}],1));
  assert.deepEqual(editor.snapshot(),before);
  await editor.apply([insert(scope)],1);
  const after=editor.snapshot();
  assert.deepEqual(after.layouts![0]!.breaks!.map(m=>m.target.at),scope==='score'?['12','12']:scope==='part'?['12','8']:['8','8']);
  assert.deepEqual((await editor.undo(2)).layouts,before.layouts);
  assert.deepEqual((await editor.redo(3)).layouts,after.layouts);
});

test('source edits, inserted measures, clipboard insertion and cut carry both placements and the leaf together',async()=>{
  const native=await createScoreOwnerEditor(sixBars());
  await native.apply([mark('P',2)],0);
  const leaf=native.snapshot(); assert.equal(leaf.version,2);
  const project=projectFromLeaf(leaf,{currentSourceId:'music'});
  project.occurrences.push({id:'encore',sourceId:'music'});
  const editor=await createScoreOwnerEditor(project), projection=projectNotation(project);
  const part=projection.displayId('encore','P')!, layout=editor.layouts[0]!.layout;
  await editor.apply([{type:'set-layout',layout:{...layout,breaks:[...layout.breaks!,...mark(part,2).layout.breaks]}}],1);
  const beats=()=>{
    const current=editor.snapshot();assert.equal(current.version,3);
    return [current.sources[0]!.document.layouts![0]!.breaks![0]!.target.at,...current.layouts![0]!.breaks!.map(m=>m.target.at)];
  };
  const repeated=(value:string)=>[value,value,value];
  await editor.apply([insert('score')],2,{sourceId:'music'});
  assert.deepEqual(beats(),repeated('12'));
  await editor.apply([{type:'insert-measures',partId:'P',staff:1,beforeMeasureIndex:0,count:1}],3,{sourceId:'music'});
  assert.deepEqual(beats(),repeated('16'));
  const work={sourceId:'music'};
  const {text}=editor.prepareClipboard(['Phead0'],'Phead0',4,'music');
  await editor.pasteClipboard(text,{...insert('score').position,insertion:{scope:'score'}},undefined,4,work);
  assert.deepEqual(beats(),repeated('20'));
  await editor.cutClipboard(['Phead0'],'Phead0',5,work,{scope:'score'});
  assert.deepEqual(beats(),repeated('16'));
});

test('only same-collection author targets can be retained and old index-shaped snapshots are rejected',async()=>{
  const leaf=sixBars(), editor=await createScoreOwnerEditor(leaf), layout=mark('P',2).layout;
  await assert.rejects(createScoreOwnerEditor({...leaf,layouts:[layout]} as unknown as ScoreOwnerDocument));
  await editor.apply([{type:'set-layout',layout}],0);
  const saved=editor.layouts[0]!.layout, target=saved.breaks![0]!.target;
  for(const edit of [{...saved,id:'copy'},{...saved,multiMeasureRests:{splitBefore:[{target}]}},{...saved,breaks:[...saved.breaks!,...layout.breaks]}])
    await assert.rejects(editor.apply([{type:'set-layout',layout:edit}],1));
  const current=editor.snapshot();
  for(const invalid of [{...target,at:'16/2'},{...target,zero:{ordinal:2,count:2}},{...target,at:'9/0'}])
    await assert.rejects(createScoreOwnerEditor({...current,layouts:[{...saved,breaks:[{kind:'page',target:invalid}]}]}));
  assert.equal(editor.snapshot().revision,1);
});

function measuredParts(parts:Record<string,number[]>) {
  const time='<attributes><divisions>1</divisions><time><senza-misura/></time></attributes>';
  const list=Object.keys(parts).map(id=>'<score-part id="'+id+'"><part-name>'+id+'</part-name></score-part>').join('');
  const body=Object.entries(parts).map(([id,durations])=>'<part id="'+id+'">'+durations.map((d,i)=>'<measure number="'+(i+1)+'">'+
    (i?'':time)+(d?'<forward><duration>'+d+'</duration></forward>':'')+'</measure>').join('')+'</part>').join('');
  return importScoreDocument('<score-partwise><part-list>'+list+'</part-list>'+body+'</score-partwise>');
}
test('project-meter cuts separate source waits and lane space; a surviving lane keeps its page after prepending and removal',async()=>{
  const source=measuredParts({P:[2],Q:[4,4]});
  const project=projectFromLeaf(source,{currentSourceId:'music'}), lane=project.occurrences[0]!.id;
  project.occurrences.push({id:'second',sourceId:'music',laneId:lane,at:'12'});
  const editor=await createScoreOwnerEditor(project);
  await editor.apply([{type:'set-project-meter',at:'0',groups:[{beats:2,beatType:4}]}],0);
  const partId=projectNotation(project).displayId(lane,'P')!, rows=[2,5].map(measureIndex=>({partId,measureIndex}));
  await editor.apply([{type:'set-layout',layout:{id:'full-score',name:'Layout',breaks:rows.map(r=>({...r,kind:'page' as const})),multiMeasureRests:{splitBefore:rows}}}],1);
  const read=()=>editor.layouts[0]!;
  assert.deepEqual(read().layout.multiMeasureRests!.splitBefore.map(r=>r.target),[
    {kind:'visit-space',partId:'P',occurrenceId:lane,role:'async',at:'4'},{kind:'lane-space',partId:'P',laneId:lane,at:'10'}]);
  await editor.apply([{type:'move-occurrence',occurrenceId:lane,at:'2'}],2);
  assert.deepEqual(read().positions.breaks.map(p=>p.measureIndex),[3,5]);
  await editor.append(measuredParts({P:[4]}),3,async()=>{}, {},{placement:{at:0,shift:4}});
  assert.deepEqual(read().layout.breaks!.map(r=>r.target.at),['4','14']);
  const printedBeats=()=>{
    const clock=measureTimeline(indexMusicXml(parseMusicXml(exportScoreOwnerXml(editor.snapshot()),true)));
    return [...clock.measureMap.values()].filter(m=>childElements(m.element,'print').some(p=>p.getAttribute('new-page')==='yes')).map(m=>clock.start(m).toFraction());
  };
  assert.deepEqual(printedBeats(),['10','14']);
  await editor.apply([{type:'remove-occurrence',occurrenceId:lane}],4);
  assert.deepEqual(read().layout.breaks!.map(r=>r.target.kind),['lane-space']);
  assert.deepEqual(printedBeats(),['14']);
});
test('source playback windows retain trailing and fully silent measures at their own playback beats',async()=>{
  for (const [start,end,measureIndex,role,at] of [['0','8',1,'trailing','4'],['8','12',0,'silent','8']] as const) {
    const project=projectFromLeaf(measuredParts({P:[4]}),{currentSourceId:'music',playback:{current:{sourceStart:start,sourceEnd:end}}}), id=project.occurrences[0]!.id;
    const part=projectNotation(project).displayId(id,'P')!,editor=await createScoreOwnerEditor(project);
    await editor.apply([mark(part,measureIndex)],0);
    const target={kind:'visit-space',role,occurrenceId:id,partId:'P',at};
    assert.deepEqual(editor.layouts[0]!.layout.breaks![0]!.target,target);
    await editor.apply([{type:'move-occurrence',occurrenceId:id,at:'4'}],1);
    assert.deepEqual(editor.layouts[0]!.layout.breaks![0]!.target,target);
    assert.ok(editor.layouts[0]!.positions.breaks[0]!.measureIndex!>measureIndex);
  }
});
test('dormant page breaks at the same playback beat identify the kind of silence in both languages', async () => {
  const project = projectFromLeaf(measuredParts({P:[4]}), {currentSourceId:'music', playback:{current:{sourceStart:'0',sourceEnd:'12'}}});
  const occurrenceId = project.occurrences[0]!.id, partId = projectNotation(project).displayId(occurrenceId,'P')!;
  const editor = await createScoreOwnerEditor(project);
  const window = (sourceStart:string, sourceEnd:string) => ({type:'set-occurrence-window' as const, occurrenceId, sourceStart, sourceEnd});
  await editor.apply([projectMeter(4)],0);
  await editor.apply([mark(partId,2)],1);
  await editor.apply([window('8','12')],2);
  const layout = editor.layouts[0]!.layout;
  await editor.apply([{type:'set-layout',layout:{...layout,breaks:[...layout.breaks!,{partId,measureIndex:0,kind:'page'}]}}],3);
  await editor.apply([window('0','4')],4);
  const positions = editor.layouts[0]!.positions.breaks;
  assert.deepEqual(positions.map(row => row.measureIndex), [undefined, undefined]);

  const script = readFileSync(new URL('../../src/ui/client/i18n.script.html', import.meta.url), 'utf8')
    .replace('__UI_I18N__', () => serializeUiI18nData());
  const dom = new JSDOM(`<script>${script}</script>`, {runScripts:'dangerously'});
  try {
    const i18n = (dom.window as unknown as {LiveSmithI18n:{configure(locale:string):void;format(value:unknown):string}}).LiveSmithI18n;
    i18n.configure('en');
    assert.deepEqual(positions.map(row => i18n.format(row.positionLabel)), [
      'Outside the current range · Placement 1 · beat 8 · trailing silence',
      'Outside the current range · Placement 1 · beat 8 · silent playback window',
    ]);
    i18n.configure('zh-CN');
    assert.deepEqual(positions.map(row => i18n.format(row.positionLabel)), [
      '超出当前范围 · 放置项 1 · 第 8 拍 · 尾部静音',
      '超出当前范围 · 放置项 1 · 第 8 拍 · 全静音播放区间',
    ]);
  } finally { dom.window.close(); }
});
test('playback silence labels show outer visits without inventing a written repeat pass', async () => {
  for (const [start,end,length,index,role] of [['0','8','16',3,'trailing'],['8','12','8',1,'silent']] as const) {
    const project=projectFromLeaf(measuredParts({P:[4]}),{currentSourceId:'music',playback:{current:{sourceStart:start,sourceEnd:end,playLength:length,repeatFrom:start}}});
    const id=project.occurrences[0]!.id,part=projectNotation(project).displayId(id,'P')!;
    const editor=await createScoreOwnerEditor(project);
    await editor.apply([projectMeter(4)],0);
    await editor.apply([mark(part,index)],1);
    const read=editor.layouts[0]!,target=read.layout.breaks![0]!.target;
    assert.equal(target.kind,'visit-space');
    assert.equal('role' in target && target.role,role);
    assert.equal('visit' in target && target.visit,1);
    const text=formatUiMessage(read.positions.breaks[0]!.positionLabel);
    assert.match(text,/visit 2/u); assert.doesNotMatch(text,/pass/u);
    assert.match(text,role==='trailing'?/trailing silence/u:/silent playback window/u);
  }
});
test('separate notated repeat passes merge on the folded left line and separate after cropping to the second pass',async()=>{
  const source=sixBars(true);
  source.xml=source.xml.replace('<note id="Phead0"','<barline location="left"><repeat direction="forward"/></barline><note id="Phead0"')
    .replace(/(<note id="Phead1".*?<\/note>)/u,'$1<barline location="right"><repeat direction="backward"/></barline>');
  const project=projectFromLeaf(source,{currentSourceId:'music'}), id=project.occurrences[0]!.id, partId=projectNotation(project).displayId(id,'P')!;
  const editor=await createScoreOwnerEditor(project), window=(sourceStart:string|null,sourceEnd:string|null)=>({type:'set-occurrence-window' as const,occurrenceId:id,sourceStart,sourceEnd});
  await editor.apply([window('0','32')],0);
  const splitBefore=[1,3].map(measureIndex=>({partId,measureIndex})), base={kind:'occurrence',occurrenceId:id,partId:'P',at:'4'};
  await editor.apply([{type:'set-layout',layout:{id:'full-score',name:'Score',multiMeasureRests:{splitBefore},
    breaks:splitBefore.map((row,i)=>({...row,kind:i?'page' as const:'system' as const}))}}],1);
  const read=()=>editor.layouts[0]!;
  assert.deepEqual(read().layout.breaks!.map(row=>row.target),[base,{...base,writtenPass:1}]);
  assert.match(formatUiMessage(read().positions.breaks[1]!.positionLabel),/pass 2/u);
  await editor.apply([window(null,null)],2);
  assert.deepEqual(read().positions.breaks.map(p=>p.measureIndex),[1,1]);
  assert.deepEqual(pages(editor.snapshot()),[[1,undefined]]);
  const stored=read().layout;
  await editor.apply([{type:'set-layout',layout:{...stored,breaks:[stored.breaks![0]!]}}],3);
  await editor.apply([window('8','16')],4);
  assert.deepEqual(read().positions.splitBefore.map(p=>p.measureIndex),[undefined,1]);
  assert.equal(read().positions.breaks[0]?.measureIndex,undefined);
});
test('outer clip visits retain their number when an earlier visit omits the same source beat',async()=>{
  const project=projectFromLeaf(sixBars(),{currentSourceId:'music',playback:{current:{sourceStart:'4',sourceEnd:'8',playLength:'12',repeatFrom:'0'}}});
  const id=project.occurrences[0]!.id,part=projectNotation(project).displayId(id,'P')!,editor=await createScoreOwnerEditor(project);
  await editor.apply([mark(part,1)],0);
  assert.deepEqual(editor.layouts[0]!.layout.breaks![0]!.target,{kind:'occurrence',occurrenceId:id,partId:'P',visit:1,at:'0'});
});

test('zero-time source bars at one beat keep separate slots from the following sounding bar through a physical insertion',async()=>{
  const source=measuredParts({P:[4,0,0,4]});
  const editor=await createScoreOwnerEditor(source), refs=[1,2,3].map(measureIndex=>({partId:'P',measureIndex}));
  await editor.apply([{type:'set-layout',layout:{id:'player',name:'Player',multiMeasureRests:{splitBefore:refs}}}],0);
  const positions=()=>editor.layouts[0]!.layout.multiMeasureRests!.splitBefore.map(row=>row.target);
  const first={kind:'native',partId:'P',at:'4'};
  assert.deepEqual(positions(),[{...first,zero:{ordinal:0,count:2}},{...first,zero:{ordinal:1,count:2}},first]);
  await editor.apply([{type:'insert-measures',partId:'P',staff:1,beforeMeasureIndex:0,count:1,durationBeats:'4'}],1);
  assert.deepEqual(positions().map(t=>[t.at,t.zero?.ordinal]),[['8',0],['8',1],['8',undefined]]);
  assert.deepEqual(editor.layouts[0]!.positions.splitBefore.map(r=>r.measureIndex),[2,3,4]);
  const edited=editor.snapshot(); assert.equal(edited.version,2);
  const project=projectFromLeaf(edited,{currentSourceId:'music'}), opened=await createScoreOwnerEditor(reopen(project,true));
  assert.deepEqual(opened.layouts[0]!.positions.splitBefore.map(r=>r.measureIndex),[2,3,4]);
});
test('part and excerpt files encode the retained page and explicit rest split on their own local clocks',async()=>{
  const project=projectFromLeaf(sixBars(true),{currentSourceId:'music'}), id=project.occurrences[0]!.id;
  const partId=projectNotation(project).displayId(id,'P')!,editor=await createScoreOwnerEditor(project);
  await editor.apply([{type:'set-layout',layout:{id:'book',name:'Book',partIds:[partId],breaks:[{partId,measureIndex:3,kind:'page'}],
    multiMeasureRests:{splitBefore:[{partId,measureIndex:3},{partId,measureIndex:4}]}}}],0);
  for(const [xml,at] of [[exportScoreOwnerXml(editor.snapshot(),'book'),12],
    [exportScoreExcerptView(editor.snapshot(),{first:1,last:4,partIds:[partId]},{layoutId:'book'}).xml,8]] as const) {
    const opened=await createScoreOwnerEditor(importPortableScore(importScoreDocument(xml))), layout=opened.layouts[0]!.layout;
    assert.deepEqual(layout.breaks?.map(m=>m.target),[{kind:'native',partId,at:String(at)}]);
    assert.deepEqual(layout.multiMeasureRests?.splitBefore.map(m=>m.target.at),[String(at),String(at+4)]);
    const body=parseMusicXml(exportScoreOwnerXml(opened.snapshot(),layout.id),true), clock=measureTimeline(indexMusicXml(body));
    const page=opened.layouts[0]!.positions.breaks[0]!;
    assert.equal(clock.start(clock.measureMap.get(measureKey(page.partId,page.measureIndex!))!).toFraction(),String(at));
  }
});

for (const scope of ['part','voice'] as const) test('deleting '+scope+' time at a layout boundary affects only the selected part clock',async()=>{
  const editor=await createScoreOwnerEditor(sixBars(false,['P','Q']));
  const marks=['P','Q'].flatMap(id=>[0,1].map(i=>mark(id,i).layout.breaks[0]!));
  await editor.apply([{type:'set-layout',layout:{id:'player',name:'Player',breaks:marks}}],0);
  await editor.apply([{type:'delete-events',noteIds:['Phead0'],insertion:{scope}}],1);
  assert.deepEqual(editor.layouts[0]!.layout.breaks!.map(({target:t})=>[t.partId,t.at]),
    scope==='part'?[['P','0'],['Q','0'],['Q','4']]:[['P','0'],['P','4'],['Q','0'],['Q','4']]);
});
test('a physical insertion between two simultaneous zero-time measures keeps the first on its original side',async()=>{
  const editor=await createScoreOwnerEditor(measuredParts({P:[4,0,0,4]})), splitBefore=[1,2].map(measureIndex=>({partId:'P',measureIndex}));
  await editor.apply([{type:'set-layout',layout:{id:'part',name:'Part',multiMeasureRests:{splitBefore}}}],0);
  await editor.apply([{type:'insert-measures',partId:'P',staff:1,beforeMeasureIndex:2,durationBeats:'4'}],1);
  const current=editor.layouts[0]!;
  assert.deepEqual(current.layout.multiMeasureRests!.splitBefore.map(row=>[row.target.at,row.target.zero]),[
    ['4',{ordinal:0,count:1}],['8',{ordinal:0,count:1}]]);
  assert.deepEqual(current.positions.splitBefore.map(row=>row.measureIndex),[1,3]);
});

const zeroRows=[1,2,3,4].map(measureIndex=>({partId:'P',measureIndex}));
const zeroLayout={id:'full-score',name:'Score',multiMeasureRests:{splitBefore:zeroRows},
  breaks:zeroRows.map(r=>({...r,kind:'page' as const})),
  measureSpacing:zeroRows.map((r,i)=>({...r,percent:120+5*i}))};
const atBar=(measureIndex:number)=>({partId:'P',staff:1,voice:'1',measureIndex,offset:'0'});
function zeroBarSource(otherParts:Record<string,number[]>={}) {
  const source=measuredParts({P:[4,0,0,4,4],...otherParts});
  let id=0;
  source.xml=source.xml.replaceAll('<forward><duration>4</duration></forward>',()=>
    `<note id="n${id++}"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice></note>`);
  return source;
}
for (const type of ['insert-time','remove-time','delete-events'] as const)
  test(`${type} retains both zero-time bars while moving the sounding boundaries in source and project layouts`,async()=>{
    const leaf=await createScoreOwnerEditor(zeroBarSource());
    await leaf.apply([{type:'set-layout',layout:zeroLayout}],0);
    const original=leaf.snapshot();assert.equal(original.version,2);
    const arranged=projectFromLeaf(original,{currentSourceId:'music'}), project=await createScoreOwnerEditor(arranged);
    const indices=type==='insert-time'?[1,2,4,5]:[1,2,3];
    for (const editor of [leaf,project]) {
      const command=type==='delete-events' ? {type,noteIds:['n1'],insertion:{scope:'score' as const}}
        : {type,scope:'score' as const,position:atBar(3),durationBeats:'4'};
      const {document}=await editor.apply([command],1,editor===project?{sourceId:'music'}:{});
      const {layout,positions}=editor.layouts[0]!;
      for(const rows of [positions.measureSpacing!,positions.breaks,positions.splitBefore])
        assert.deepEqual(rows.map(r=>r.measureIndex),indices);
      assert.deepEqual(layout.measureSpacing!.map(r=>r.percent),type==='insert-time'?[120,125,130,135]:[120,125,135]);
      assert.deepEqual(layout.measureSpacing!.slice(0,2).map(r=>[r.target.at,r.target.zero]),[
        ['4',{ordinal:0,count:2}],['4',{ordinal:1,count:2}]]);
      if (document.version===3) assert.deepEqual(document.sources[0]!.document.layouts,leaf.snapshot().layouts);
      assert.deepEqual(reopen(document,true).layouts,document.layouts);
    }
    assert.deepEqual((await leaf.undo(2)).layouts,original.layouts);
    assert.deepEqual((await project.undo(2)).layouts,arranged.layouts);
  });

test('materializing another part’s waiting time converts its zero slot into a timed boundary',async()=>{
  const editor=await createScoreOwnerEditor(zeroBarSource({Q:[4,4,0,4,4]}));
  await editor.apply([{type:'set-layout',layout:zeroLayout}],0);
  await editor.apply([{type:'insert-time',scope:'score',position:atBar(1),durationBeats:'4'}],1);
  const {layout,positions}=editor.layouts[0]!;
  assert.deepEqual(layout.measureSpacing!.map(({target})=>[target.at,target.zero]),
    [['8',undefined],['8',{ordinal:0,count:1}],['12',undefined],['16',undefined]]);
  assert.deepEqual(positions.measureSpacing!.map(r=>r.measureIndex),[3,2,4,5]);
});

test('padding after a repeated source section follows its performed length across a source insert',async()=>{
  const leaf=sixBars(true);
  leaf.xml=leaf.xml.replace('<note id="Phead0"','<barline location="left"><repeat direction="forward"/></barline><note id="Phead0"')
    .replace(/(<note id="Phead1".*?<\/note>)/u,'$1<barline location="right"><repeat direction="backward"/></barline>');
  const project=projectFromLeaf(leaf,{currentSourceId:'music',playback:{current:{sourceStart:'0',sourceEnd:'48'}}});
  const id=project.occurrences[0]!.id, partId=projectNotation(project).displayId(id,'P')!, editor=await createScoreOwnerEditor(project);
  await editor.apply([mark(partId,8)],0);
  const layout=()=>editor.layouts[0]!;
  const expected={kind:'visit-space',role:'trailing',occurrenceId:id,partId:'P',at:'32'};
  assert.deepEqual(layout().layout.breaks![0]!.target,expected);
  await editor.apply([{type:'insert-measures',partId:'P',staff:1,count:1,beforeMeasureIndex:1}],1,{sourceId:'music'});
  assert.deepEqual(layout().layout.breaks![0]!.target,{...expected,at:'40'});
  assert.equal(layout().positions.breaks[0]!.measureIndex,10);
});

test('a removed or excluded part has a readable author position and no measure jump on the missing side',async()=>{
  for (const remove of [true,false]) {
    const editor=await createScoreOwnerEditor(sixBars(false,['P','Q']));
    const layout={id:'book',name:'Part',breaks:mark('Q',2).layout.breaks,multiMeasureRests:{splitBefore:[{partId:'Q',measureIndex:2}]}};
    await editor.apply([{type:'set-layout',layout}],0);
    const before=editor.snapshot();
    if (remove) await editor.apply([{type:'delete-part',partId:'Q'}],1);
    else await editor.apply([{type:'set-layout',layout:{...editor.layouts[0]!.layout,partIds:['P']}}],1);
    const diff=await compareScoreNotationVersions(before,editor.snapshot());
    const boundaries=diff.rows.filter(row=>row.category==='layout' && (row.field==='break' || row.field==='rest-split'));
    assert.equal(boundaries.length,2);
    for (const row of boundaries) {
      assert.ok(row.category==='layout' && (row.field==='break' || row.field==='rest-split'));
      assert.ok('measure' in row.before.value && row.before.target.boundary);
      assert.ok('positionLabel' in row.after.value);
      assert.match(formatUiMessage(row.after.value.positionLabel),/Q.*8/u);
      assert.equal(row.after.target.boundary,undefined);
    }
  }
});

function soundTiming(xml:string) {
  const index=indexMusicXml(parseMusicXml(xml,true)), clock=measureTimeline(index);
  const sounds=new Map<string,number[]>();
  for (const {view:n} of index.notes.values()) if(n.pitch && n.kind==='pitched') {
    const bar=clock.measureMap.get(measureKey(n.partId,n.measureIndex))!, start=Number(clock.at(bar,rational(n.at))), end=start+Number(rational(n.duration));
    sounds.set(n.pitch.step,[...(sounds.get(n.pitch.step)??[]),start,end]);
  }
  return {clock,sounds:[...sounds].map(([step,points])=>[step,Math.min(...points),Math.max(...points)])};
}

test('a cropped free-time score keeps its sound, end and zero-measure cuts when rebarred for the project',async()=>{
  const source=measuredParts({P:[4,0,0,4]});
  let pitch=0;
  source.xml=source.xml.replaceAll('<forward><duration>4</duration></forward>',()=>'<note><pitch><step>'+['C','F'][pitch++]+'</step><octave>4</octave></pitch><duration>4</duration></note>');
  const project=projectFromLeaf(source,{currentSourceId:'music',playback:{current:{sourceStart:'2',sourceEnd:'18'}}});
  const editor=await createScoreOwnerEditor(project), part=projectNotation(project).displayId(project.occurrences[0]!.id,'P')!;
  const original=soundTiming(exportScoreOwnerXml(editor.snapshot()));
  assert.deepEqual(original.sounds,[['C',0,2],['F',2,6]]);
  await editor.apply([{type:'set-project-meter',at:'0',groups:[{beats:3,beatType:4}]}],0);
  const current=soundTiming(exportScoreOwnerXml(editor.snapshot()));
  assert.deepEqual(current.sounds,original.sounds);assert.equal(current.clock.scoreEnd.toFraction(),'16');
  assert.deepEqual([...current.clock.measureMap.values()].filter(m=>m.span.equals(0)).map(m=>current.clock.start(m).toFraction()),['2','2']);
  let revision=1;
  for (const {measureIndex} of current.clock.measureMap.values()) {
    await editor.apply([mark(part,measureIndex)],revision++);
    assert.equal(editor.layouts[0]!.positions.breaks[0]!.measureIndex,measureIndex);
    assert.deepEqual(pages(editor.snapshot()).map(p=>p[0]),[measureIndex]);
  }
});

test('a later written pass requires a surviving visit in folded and expanded views, including an interior beat',async()=>{
  const leaf=sixBars();
  leaf.xml=leaf.xml.replace('<note id="Phead0"','<barline location="left"><repeat direction="forward"/></barline><note id="Phead0"')
    .replace(/(<note id="Phead1".*?<\/note>)/u,'$1<barline location="right"><repeat direction="backward"/></barline>');
  const project=projectFromLeaf(leaf,{currentSourceId:'music'}), id=project.occurrences[0]!.id, part=projectNotation(project).displayId(id,'P')!;
  const editor=await createScoreOwnerEditor(project);
  const window=(sourceStart:string|null,sourceEnd:string|null)=>({type:'set-occurrence-window' as const,occurrenceId:id,sourceStart,sourceEnd});
  await editor.apply([window('0','32')],0);
  await editor.apply([mark(part,3)],1);
  const row=()=>editor.layouts[0]!.positions.breaks[0]!;
  const repeats=indexMusicXml(parseMusicXml(leaf.xml)).annotations.annotations.filter(m=>m.view.kind==='repeat');
  assert.equal(repeats.length,2);
  await editor.apply(repeats.map(m=>({type:'delete-annotation',annotationId:m.view.id})),2,{sourceId:'music'});
  assert.equal(row().measureIndex,undefined);assert.deepEqual(pages(editor.snapshot()),[]);
  await editor.undo(3);
  assert.equal(row().measureIndex,3);
  await editor.apply([window('0','8')],4);assert.equal(row().measureIndex,undefined);
  await editor.apply([window(null,null)],5);assert.equal(row().measureIndex,1);
  await editor.apply([meter(3)],6,{sourceId:'music'});
  assert.equal(row().measureIndex,undefined);assert.match(formatUiMessage(row().positionLabel),/Inside a measure/u);
});

test('a rest split shared by two parts is retained when the excerpt only keeps the other part',async()=>{
  const editor=await createScoreOwnerEditor(sixBars(true,['P','Q']));
  await editor.apply([{type:'set-layout',layout:{id:'book',name:'Book',multiMeasureRests:{splitBefore:[{partId:'Q',measureIndex:3}]}}}],0);
  for (const partIds of [['P'],['Q'],['P','Q']]) {
    const xml=exportScoreExcerptView(editor.snapshot(),{first:0,last:5,partIds},{layoutId:'book'}).xml;
    const root=parseMusicXml(xml,true), opened=await createScoreOwnerEditor(importPortableScore(importScoreDocument(xml)));
    assert.deepEqual(Array.from(root.getElementsByTagName('part'),p=>Array.from(p.getElementsByTagName('multiple-rest'),m=>m.textContent)),partIds.map(()=>['3','3']));
    assert.deepEqual(opened.layouts[0]!.layout.multiMeasureRests!.splitBefore,[{target:{kind:'native',partId:partIds.includes('Q')?'Q':'P',at:'12'}}]);
  }
});

for(const excerpt of [false,true]) test((excerpt?'excerpt':'standalone part')+' adopts external edits to standard print and rest settings',async()=>{
  const editor=await createScoreOwnerEditor(sixBars(true));
  for (const [revision,layout] of [{...mark('P',3).layout,id:'book',partIds:['P']},{id:'book',name:'Book',partIds:['P'],multiMeasureRests:{splitBefore:[{partId:'P',measureIndex:3}]}}].entries()) {
    await editor.apply([{type:'set-layout',layout}],revision);
    const xml=excerpt?exportScoreExcerptView(editor.snapshot(),{first:0,last:5,partIds:['P']},{layoutId:'book'}).xml:exportScoreOwnerXml(editor.snapshot(),'book');
    const root=parseMusicXml(xml,true);
    if (revision===0) {
      const page=Array.from(root.getElementsByTagName('print')).find(p=>p.getAttribute('new-page')==='yes')!;
      page.removeAttribute('new-page');page.setAttribute('new-system','yes');
    } else {
      const marks=Array.from(root.getElementsByTagName('multiple-rest'));assert.equal(marks.length,2);
      marks[0]!.textContent='6';marks[1]!.parentNode!.removeChild(marks[1]!);
    }
    const reopened=importPortableScore(importScoreDocument(root.toString())), published=exportScoreOwnerXml(reopened,excerpt?undefined:'book'), body=parseMusicXml(published,true);
    if (revision===0) {
      assert.deepEqual(Array.from(body.getElementsByTagName('print'),p=>[p.getAttribute('new-page'),p.getAttribute('new-system')]),[[null,'yes']]);
    } else assert.deepEqual(Array.from(body.getElementsByTagName('multiple-rest'),m=>m.textContent),['6']);
  }
});
test('playback padding admits only the outer clip visit',async()=>{
  for(const [start,end,index] of [['0','8',1],['8','12',0]] as const) {
    const project=projectFromLeaf(measuredParts({P:[4]}),{currentSourceId:'music',playback:{current:{sourceStart:start,sourceEnd:end}}});
    const editor=await createScoreOwnerEditor(project), part=projectNotation(project).displayId(project.occurrences[0]!.id,'P')!;
    await editor.apply([mark(part,index)],0);
    const doc=editor.snapshot(), t=editor.layouts[0]!.layout.breaks![0]!.target;
    assert.equal(t.kind,'visit-space');
    await assert.rejects(createScoreOwnerEditor({...doc,layouts:[{id:'book',name:'Book',breaks:[{kind:'page',target:{...t,writtenPass:1}}]}]} as unknown as ScoreOwnerDocument));
  }
});

const projectMeter = (beats:number) => ({type:'set-project-meter' as const, at:'0', groups:[{beats,beatType:4}]});
function markBars(partId:string, indices:number[]) {
  return {type:'set-layout' as const,layout:{id:'full-score',name:'Score',breaks:indices.map(measureIndex=>({partId,measureIndex,kind:'page' as const}))}};
}
function pagePositions(editor:Awaited<ReturnType<typeof createScoreOwnerEditor>>) {
  return editor.layouts[0]!.positions.breaks.map(row=>row.measureIndex ?? formatUiMessage(row.positionLabel).split(' · ')[0]);
}

test('a rebarred project covers the start of trailing padding up to its cropped right edge',async()=>{
  const project=projectFromLeaf(measuredParts({P:[4]}),{currentSourceId:'music',playback:{current:{sourceStart:'0',sourceEnd:'12'}}});
  const id=project.occurrences[0]!.id, part=projectNotation(project).displayId(id,'P')!, editor=await createScoreOwnerEditor(project);
  await editor.apply([projectMeter(2)],0);
  await editor.apply([markBars(part,[2,3,5])],1);
  const targets=editor.layouts[0]!.layout.breaks!.map(row=>row.target);
  assert.deepEqual(targets,['4','6','10'].map(at=>({kind:'visit-space',role:'trailing',partId:'P',occurrenceId:id,at})));
  await editor.apply([projectMeter(6)],2);
  assert.deepEqual(pagePositions(editor),['Inside a measure',1,'Inside a measure']);
  assert.deepEqual(pages(editor.snapshot()).map(page=>page[0]),[1]);
  await editor.apply([{type:'set-occurrence-window',occurrenceId:id,sourceStart:'0',sourceEnd:'10'}],3);
  assert.deepEqual(pagePositions(editor),['Inside a measure',1,'Outside the current range']);
});

test('a rebarred project keeps the second placement and its interior on their own source clock',async()=>{
  const project=projectFromLeaf(sixBars(),{currentSourceId:'music',playback:{current:{sourceStart:'0',sourceEnd:'4'}}});
  const lane=project.occurrences[0]!.id;
  project.occurrences.push({id:'B',sourceId:'music',laneId:lane,at:'4',sourceStart:'4',sourceEnd:'8'});
  const part=projectNotation(project).displayId(lane,'P')!, editor=await createScoreOwnerEditor(project);
  await editor.apply([projectMeter(1)],0);
  await editor.apply([markBars(part,[3,4,5,6])],1);
  const targets=editor.layouts[0]!.layout.breaks!.map(row=>row.target);
  assert.deepEqual(targets,[[lane,'3'],['B','4'],['B','5'],['B','6']].map(([occurrenceId,at])=>({kind:'occurrence',partId:'P',occurrenceId,at})));
  await editor.apply([projectMeter(6)],2);
  assert.deepEqual(pagePositions(editor),['Inside a measure','Inside a measure','Inside a measure',1]);
  assert.deepEqual(pages(editor.snapshot()),[[1,'D']]);
  const timing=soundTiming(exportScoreOwnerXml(editor.snapshot()));
  assert.deepEqual(timing.sounds,[['C',0,4],['D',4,8]]);
  assert.equal(timing.clock.scoreEnd.toFraction(),'8');
});

test('a rebarred project keeps excluded beats of the first placement outside the joined bar',async()=>{
  const project=projectFromLeaf(sixBars(),{currentSourceId:'music'}), id=project.occurrences[0]!.id;
  const part=projectNotation(project).displayId(id,'P')!, editor=await createScoreOwnerEditor(project);
  await editor.apply([projectMeter(1)],0);
  await editor.apply([markBars(part,[3,4,5])],1);
  await editor.apply([{type:'set-occurrence-window',occurrenceId:id,sourceStart:'0',sourceEnd:'4'},
    {type:'place-occurrence',sourceId:'music',laneId:id,at:'4',sourceStart:'4',sourceEnd:'8'}],2);
  assert.deepEqual(pagePositions(editor),[3,'Outside the current range','Outside the current range']);
  await editor.apply([projectMeter(6)],3);
  assert.deepEqual(pagePositions(editor),['Inside a measure','Outside the current range','Outside the current range']);
  assert.deepEqual(pages(editor.snapshot()),[]);
});

test('a rebarred project covers a short part and its materialized wait at their source boundary',async()=>{
  const project=projectFromLeaf(measuredParts({P:[2],Q:[4,4]}),{currentSourceId:'music'}), id=project.occurrences[0]!.id;
  const part=projectNotation(project).displayId(id,'P')!, editor=await createScoreOwnerEditor(project);
  await editor.apply([projectMeter(1)],0);
  await editor.apply([markBars(part,[1,2,3,4,6])],1);
  const targets=editor.layouts[0]!.layout.breaks!.map(row=>row.target);
  assert.deepEqual(targets,[{kind:'occurrence',occurrenceId:id,partId:'P',at:'1'},
    ...['2','3','4','6'].map(at=>({kind:'visit-space',occurrenceId:id,partId:'P',role:'async',at}))]);
  await editor.apply([projectMeter(6)],2);
  assert.deepEqual(pagePositions(editor),['Inside a measure','Inside a measure','Inside a measure','Inside a measure',1]);
});

test('a rebarred project keeps interior loop beats with their original outer visit',async()=>{
  const project=projectFromLeaf(sixBars(),{currentSourceId:'music',playback:{current:{sourceStart:'4',sourceEnd:'8',playLength:'12',repeatFrom:'0'}}});
  const id=project.occurrences[0]!.id, part=projectNotation(project).displayId(id,'P')!, editor=await createScoreOwnerEditor(project);
  await editor.apply([projectMeter(1)],0);
  await editor.apply([markBars(part,[0,4,5,6])],1);
  const targets=editor.layouts[0]!.layout.breaks!.map(row=>row.target);
  assert.deepEqual(targets,[{kind:'occurrence',occurrenceId:id,partId:'P',at:'4'},
    ...['0','1','2'].map(at=>({kind:'occurrence',occurrenceId:id,partId:'P',visit:1,at}))]);
  await editor.apply([projectMeter(6)],2);
  assert.deepEqual(pagePositions(editor),[0,'Inside a measure','Inside a measure',1]);
  await editor.apply([{type:'set-occurrence-window',occurrenceId:id,sourceStart:'0',sourceEnd:'8'}],3);
  assert.deepEqual(pagePositions(editor),['Inside a measure',...Array(3).fill('Outside the current range')]);
});
