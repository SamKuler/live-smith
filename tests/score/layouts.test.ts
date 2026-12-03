import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import type { Element } from '@xmldom/xmldom';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { firstPrintPageFields } from '../../src/score/layout-xml.js';
import { importScoreFile } from '../../src/score/files.js';
import { measureExcerptXml } from '../../src/score/measure-excerpt.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { projectNotation } from '../../src/score/project-notation.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { exportScoreOwnerXml, importPortableScore, projectFromLeaf, scoreLayoutView, scoreOwnerView } from '../../src/score/project.js';
import type { ScoreLayout } from '../../src/score/types.js';
import { appendElement, child, childElements, parseMusicXml, scoreProjectFields, serializeMusicXml } from '../../src/score/xml.js';

const leaf = () => createScoreDocument({title:'Duo', parts:[{id:'A',name:'Violin',presetId: 'treble-staff'},{id:'B',name:'Cello',presetId: 'bass-staff'}], measures:3, meter:{beats:4,beatType:4}});
const parts = (xml:string) => inspectScoreDocument({xml}).parts.map(part=>part.id);
const violin:ScoreLayout = {id:'violin',name:'Violin',partIds:['A'],breaks:[{partId:'A',measureIndex:1,kind:'page'}]};
const savedViolin={...violin,breaks:[{kind:'page',target:{kind:'native',partId:'A',at:'4'}}]};
const full:ScoreLayout = {id:'full-score',name:'Conductor',page:{paper:'letter',orientation:'landscape',margins:{top:5,right:10,bottom:15,left:20},staffSize:8,systemDistance:13}};
const set = (layout:ScoreLayout) => ({type:'set-layout' as const,layout});

test('part layouts share canonical music, follow reorder and prune deleted references in history', async () => {
  const editor = await createScoreOwnerEditor(leaf());
  const cello = {id:'cello',name:'Cello',partIds:['B']};
  await editor.apply([set(full),set(violin),set(cello)],0);
  const note = inspectScoreDocument(scoreLayoutView(editor.snapshot(),'violin')).notes[0]!;
  assert.ok(inspectScoreDocument(scoreLayoutView(editor.snapshot())).notes.some(n=>n.id===note.id));
  const edits = await editor.apply([{type:'set-part-name',partId:'A',name:'Fiddle'},{type:'reorder-parts',partIds:['B','A']}],1);
  assert.deepEqual(parts(scoreLayoutView(edits.document).xml),['B','A']);
  assert.equal(inspectScoreDocument(scoreLayoutView(edits.document,'violin')).parts[0]!.name,'Fiddle');
  await editor.apply([{type:'delete-part',partId:'A'}],2);
  assert.deepEqual(editor.snapshot().layouts,[full,cello]);
  await editor.undo(3);
  assert.deepEqual(editor.snapshot().layouts,[full,savedViolin,cello]);
  await editor.apply([{type:'remove-layout',layoutId:'full-score'}],4);
  assert.equal(scoreLayoutView(editor.snapshot()).layout.page,undefined);
  await assert.rejects(editor.apply([set({...violin,partIds:[]})],5));
  await assert.rejects(editor.apply([set({...full,partIds:['A']})],5));
  await assert.rejects(editor.apply([set({...violin,breaks:[{partId:'B',measureIndex:1,kind:'page'}]})],5));
});

test('portable part XML includes selected music and standard breaks; full exports preserve custom imported paper and print', async()=>{
  const xml=leaf().xml.replace('<part-list>','<defaults><page-layout><page-width>1703</page-width></page-layout></defaults><part-list>').replace('<attributes>','<print page-number="ii"/><attributes>');
  const editor=await createScoreOwnerEditor(importScoreDocument(xml));
  await editor.apply([set(violin)],0);
  const owner=editor.snapshot(), part=exportScoreOwnerXml(owner,'violin'), whole=exportScoreOwnerXml(owner);
  assert.deepEqual(parts(part),['A']);
  const standard=parseMusicXml(part);
  assert.equal(standard.getElementsByTagName('page-width')[0]!.textContent,'1703');
  assert.equal(standard.getElementsByTagName('print')[0]!.getAttribute('page-number'),'ii');
  assert.equal(standard.getElementsByTagName('print')[1]!.getAttribute('new-page'),'yes');
  assert.deepEqual(importPortableScore(importScoreDocument(whole)).layouts,[savedViolin]);
  assert.deepEqual(importPortableScore(importScoreDocument(part)).layouts,[savedViolin]);
  const doc=parseMusicXml(whole);
  doc.getElementsByTagName('miscellaneous-field')[0]!.textContent='{broken';
  const recovered=importPortableScore(importScoreDocument(serializeMusicXml(doc)));
  assert.deepEqual(parts(scoreOwnerView(recovered).xml),['A','B']);
  assert.equal(recovered.layouts,undefined);
});

test('project promotion remaps layouts to lane parts and exports exactly one recoverable full project',async()=>{
  const editor=await createScoreOwnerEditor(leaf());
  await editor.apply([set(full),set(violin)],0);
  await editor.append(leaf(),1,async()=>{});
  const project=editor.snapshot(); assert.ok(project.version===3);
  const one=scoreLayoutView(project,'violin'), id=parts(one.xml)[0]!;
  assert.equal(parts(one.xml).length,1);
  assert.notEqual(id,'A');
  assert.deepEqual(parts(scoreOwnerView(project,project.sources[0]!.id).xml),['A','B']);
  const portable=exportScoreOwnerXml(project), scoped=exportScoreOwnerXml(project,'violin');
  assert.equal(scoreProjectFields(parseMusicXml(portable).documentElement!).length,1);
  assert.equal(scoreProjectFields(parseMusicXml(scoped).documentElement!).length,0);
  assert.deepEqual(parts(scoped),[id]);
  const imported=importPortableScore(importScoreDocument(portable));
  assert.equal(imported.version,3);
  assert.deepEqual(imported.layouts,project.layouts);
  await editor.apply([{type:'remove-occurrence',occurrenceId:project.occurrences[0]!.id}],2);
  assert.deepEqual(editor.snapshot().layouts,[full]);
  await editor.undo(3);
  assert.deepEqual(editor.snapshot().layouts,project.layouts);
});

test('full XML roundtrip keeps a sibling layout on the original paper and preserves external page edits',async()=>{
  const xml=leaf().xml.replace('<part-list>','<defaults><page-layout><page-width>1703</page-width></page-layout></defaults><part-list>').replace('<attributes>','<print new-system="yes" page-number="ii"/><attributes>');
  const editor=await createScoreOwnerEditor(importScoreDocument(xml));
  const custom={...full,breaks:[{partId:'A',measureIndex:2,kind:'page' as const}]};
  await editor.apply([set(custom),set({id:'cello',name:'Cello',partIds:['B']})],0);
  const portable=exportScoreOwnerXml(editor.snapshot()), external=parseMusicXml(portable);
  const standardWidth=external.getElementsByTagName('page-width')[0]!;
  assert.equal(Number(standardWidth.textContent),279.4/8*40);
  const imported=importPortableScore(importScoreDocument(portable));
  const sibling=parseMusicXml(scoreLayoutView(imported,'cello').xml);
  assert.equal(sibling.getElementsByTagName('page-width')[0]!.textContent,'1703');
  const source=scoreOwnerView(imported);
  assert.equal(parseMusicXml(source.xml).getElementsByTagName('print')[0]!.getAttribute('new-system'),'yes');
  standardWidth.textContent='999';
  const changed=importPortableScore(importScoreDocument(serializeMusicXml(external)));
  assert.equal(parseMusicXml(scoreLayoutView(changed).xml).getElementsByTagName('page-width')[0]!.textContent,'999');
});

test('notes edited through two part views use their full-score IDs and retain their histories',async()=>{
  const score=importScoreDocument(leaf().xml.replaceAll('<rest measure="yes"/>','<pitch><step>C</step><octave>4</octave></pitch>'));
  const editor=await createScoreOwnerEditor(score);
  await editor.apply([set(violin),set({id:'cello',name:'Cello',partIds:['B']})],0);
  const notes=(id?:string)=>inspectScoreDocument(scoreLayoutView(editor.snapshot(),id)).notes;
  const a=notes('violin')[0]!.id, b=notes('cello')[0]!.id;
  await editor.apply([{type:'set-pitch',noteId:a,pitch:{step:'D',octave:4}},{type:'set-pitch',noteId:b,pitch:{step:'F',octave:4}}],1);
  for (const [layout,id,pitch] of [['violin',a,62],['cello',b,65]] as const) {
    assert.equal(notes(layout).find(n=>n.id===id)!.midiPitch,pitch);
    assert.equal(notes().find(n=>n.id===id)!.midiPitch,pitch);
  }
  await editor.undo(2);
  assert.deepEqual([notes('violin')[0]!.midiPitch,notes('cello')[0]!.midiPitch],[60,60]);
});

test('repeated occurrences keep their lane layout after the initial placement is removed',async()=>{
  const editor=await createScoreOwnerEditor(leaf());
  await editor.append(leaf(),0,async()=>{});
  const project=editor.snapshot(); assert.ok(project.version===3);
  const part=parts(scoreOwnerView(project).xml)[0]!, first=project.occurrences[0]!;
  await editor.apply([set({id:'line',name:'First lane',partIds:[part]})],1);
  await editor.apply([{type:'place-occurrence',sourceId:first.sourceId,laneId:first.id,at:'12'}],2);
  await editor.apply([{type:'remove-occurrence',occurrenceId:first.id}],3);
  assert.deepEqual(parts(scoreLayoutView(editor.snapshot(),'line').xml),[part]);
});

test('mixed layout transactions reject atomically before publishing notation, owner metadata or history',async()=>{
  const editor=await createScoreOwnerEditor(leaf()), prior=editor.snapshot();
  await assert.rejects(editor.apply([set(violin),{type:'set-part-name',partId:'A',name:'Solo'}],0));
  await assert.rejects(editor.apply([{type:'add-section',at:'0',text:'Intro'},set(full)],0));
  assert.deepEqual(editor.snapshot(),prior);
  assert.equal(editor.canUndo,false);
  assert.equal(editor.canRedo,false);
});

test('page geometry rejects unrenderable scales atomically and exports legal decimal lengths',async()=>{
  const local=leaf().xml.replace('<attributes>','<print><page-layout><page-margins type="odd"><left-margin>10</left-margin></page-margins></page-layout></print><attributes>');
  const editor=await createScoreOwnerEditor(importScoreDocument(local));
  const page={...full.page!,paper:'a4' as const,orientation:'landscape' as const,staffSize:7};
  await assert.rejects(editor.apply([set({...full,page:{...page,staffSize:6e-305}})],0));
  assert.equal(editor.snapshot().revision,0);
  const valid={...full,page:{...page,margins:{...page.margins,left:5e-324},systemDistance:9e-9}};
  await editor.apply([set(valid)],0);
  const xml=exportScoreOwnerXml(editor.snapshot()), document=parseMusicXml(xml);
  for (const name of ['millimeters','tenths','page-width','page-height','top-margin','right-margin','bottom-margin','left-margin','system-distance']) {
    const value=document.getElementsByTagName(name)[0]!.textContent!;
    assert.match(value,/^\d+(?:\.\d+)?$/u);
  }
  const restored=importPortableScore(importScoreDocument(xml));
  assert.deepEqual(restored.layouts,[valid]);
  const leftMargins=Array.from(document.getElementsByTagName('left-margin'));
  assert.equal(leftMargins.length,2);
  for (const margin of leftMargins) assert.equal(Number(margin.textContent)*page.staffSize/40,valid.page.margins.left);
});

test('coincident breaks share one visible measure and restore the original local page and print data',async()=>{
  const original=leaf().xml.replace('<attributes>','<print><page-layout><page-width>1150</page-width></page-layout><system-layout><system-distance>75</system-distance></system-layout></print><attributes>');
  const editor=await createScoreOwnerEditor(importScoreDocument(original));
  const saved={...full,breaks:[{partId:'B',measureIndex:1,kind:'system' as const},{partId:'A',measureIndex:1,kind:'page' as const}]};
  await editor.apply([set(saved)],0);
  const xml=exportScoreOwnerXml(editor.snapshot()), document=parseMusicXml(xml);
  const prints=Array.from(document.getElementsByTagName('print'));
  assert.equal(prints.filter(p=>p.getAttribute('new-page')==='yes' || p.getAttribute('new-system')==='yes').length,1);
  const secondBar=document.getElementsByTagName('part')[0]!.getElementsByTagName('measure')[1]!;
  assert.equal(secondBar.getElementsByTagName('print')[0]!.getAttribute('new-page'),'yes');
  assert.equal(prints[0]!.getElementsByTagName('page-width')[0]!.textContent,document.getElementsByTagName('page-width')[0]!.textContent);
  const restored=importPortableScore(importScoreDocument(xml));
  assert.deepEqual(restored.layouts,editor.snapshot().layouts);
  const baseline=parseMusicXml(scoreOwnerView(restored).xml);
  assert.equal(baseline.getElementsByTagName('print').length,1);
  assert.equal(baseline.getElementsByTagName('page-width')[0]!.textContent,'1150');
  assert.equal(baseline.getElementsByTagName('system-distance')[0]!.textContent,'75');
});

test('standard breaks in a hidden conductor part follow the shared visible boundary and explicit breaks supersede them',async()=>{
  const source=leaf().xml.replace('<measure number="2">','<measure number="2"><print new-page="yes" page-number="ii"/>');
  const editor=await createScoreOwnerEditor(importScoreDocument(source));
  const parts={id:'cello',name:'Cello',partIds:['B']};
  await editor.apply([set(parts)],0);
  const body=(xml:string)=>parseMusicXml(xml).getElementsByTagName('part')[0]!;
  const subset=body(exportScoreOwnerXml(editor.snapshot(),'cello'));
  assert.equal(subset.getAttribute('id'),'B');
  assert.equal(subset.getElementsByTagName('measure')[1]!.getElementsByTagName('print')[0]!.getAttribute('new-page'),'yes');
  await editor.apply([set({...parts,breaks:[]})],1);
  assert.equal(body(exportScoreOwnerXml(editor.snapshot(),'cello')).getElementsByTagName('print').length,0);
  assert.equal(body(scoreOwnerView(editor.snapshot()).xml).getElementsByTagName('print')[0]!.getAttribute('page-number'),'ii');
});

test('stand-alone lower part retains project tempo playback and rehearsal identities at the written beats', async()=>{
  const source=importScoreDocument(leaf().xml.replace('<attributes>','<direction><direction-type><words>Upper part only</words></direction-type></direction><attributes>'));
  const editor=await createScoreOwnerEditor(source);
  await editor.apply([set({id:'lower',name:'Cello',partIds:['B']})],0);
  await editor.apply([{type:'set-project-tempo',at:'0',bpm:72,ramp:{endAt:'5/2',endBpm:96}},{type:'add-section',at:'4',text:'B'}],1);
  const project=editor.snapshot(); assert.ok(project.version===3);
  const original=project.sources[0]!.document.xml;
  const portable=exportScoreOwnerXml(project);
  const reopened=importPortableScore(importScoreDocument(portable));
  assert.equal(reopened.version,3);
  const { indexScoreView }=await import('../../src/score/document.js');
  const { globalControlsAt }=await import('../../src/score/global-controls.js');
  const summary=(xml:string)=>{
    const index=indexScoreView({xml},true);
    return { marks:index.view.annotations.filter(mark=>mark.kind==='tempo'||mark.kind==='rehearsal'||mark.kind==='words' && mark.text==='accel.').map(mark=>[mark.id,mark.at,'text' in mark ? mark.text : undefined]),
      playback:index.measures.flatMap(bar=>bar.entries.flatMap(entry=>globalControlsAt(bar,entry,false))).map(control=>[control.at.toFraction(),control.event])};
  };
  const complete=summary(portable);
  assert.ok(complete.marks.some(([,beat,text])=>beat==='4' && text==='B'));
  assert.ok(complete.playback.length>2);
  for (const owner of [project,reopened]) {
    const part=exportScoreOwnerXml(owner,'lower');
    assert.deepEqual(summary(part),complete);
    assert.equal(inspectScoreDocument({xml:part}).annotations.some(mark=>mark.kind==='words' && mark.text==='Upper part only'),false);
    assert.equal(parts(part).length,1);
  }
  assert.equal(project.sources[0]!.document.xml,original);
});

test('promotion retains imported standard defaults for full and unconfigured parts alongside an authored page',async()=>{
  const xml=leaf().xml.replace('<part-list>','<defaults><scaling><millimeters>5.5</millimeters><tenths>42</tenths></scaling><page-layout><page-width>1333</page-width></page-layout><music-font font-family="Maestro"/></defaults><part-list>');
  const doc=importScoreDocument(xml),editor=await createScoreOwnerEditor(doc);
  await editor.apply([set({id:'reader',name:'Reader',partIds:['B']}),set({...violin,page:full.page!})],0);
  await editor.apply([{type:'add-section',at:'4',text:'B'}],1);
  const project=editor.snapshot(); assert.ok(project.version===3);
  const portable=exportScoreOwnerXml(project), imported=importPortableScore(importScoreDocument(portable));
  assert.equal(imported.version,3);
  for (const owner of [project,imported]) {
    for (const [id,width,scaling] of [[undefined,'1333','5.5'],['reader','1333','5.5'],['violin','1397','8']] as const) {
      const standard=parseMusicXml(exportScoreOwnerXml(owner,id));
      assert.equal(standard.getElementsByTagName('page-width')[0]?.textContent,width);
      assert.equal(standard.getElementsByTagName('millimeters')[0]?.textContent,scaling);
      assert.equal(standard.getElementsByTagName('music-font')[0]?.getAttribute('font-family'),'Maestro');
    }
  }
  assert.equal(project.sources[0]!.document.xml,doc.xml);
});

test('a mixed printed direction retains its separate tempo and visual beats without hidden instrument controls',async()=>{
  const original=leaf().xml.replace('</note>','</note><direction id="conductor"><direction-type><rehearsal id="cue">C</rehearsal></direction-type><direction-type><words id="bowing">down bow</words></direction-type><offset>-8</offset><sound id="rate" tempo="84" dynamics="54"><offset>-12</offset></sound></direction>');
  const editor=await createScoreOwnerEditor(importScoreDocument(original));
  await editor.apply([set({id:'reader',name:'Reader',partIds:['B']})],0);
  const owner=editor.snapshot(), xml=exportScoreOwnerXml(owner,'reader');
  const index=inspectScoreDocument({xml});
  const cue=index.annotations.find(mark=>mark.id==='cue');
  assert.equal(cue?.at,'2');
  assert.equal(cue?.position.measureIndex,0);
  assert.equal(index.annotations.some(mark=>mark.id==='bowing'),false);
  const doc=parseMusicXml(xml), sound=doc.getElementById('rate')!;
  assert.equal(sound.hasAttribute('dynamics'),false);
  assert.equal(sound.getAttribute('tempo'),'84');
  const {indexScoreView}=await import('../../src/score/document.js');
  const {globalControlsAt}=await import('../../src/score/global-controls.js');
  const tempos=indexScoreView({xml}).measures.flatMap(bar=>bar.entries.flatMap(entry=>globalControlsAt(bar,entry,false)));
  assert.deepEqual(tempos.map(value=>[value.part,value.at.toFraction()]),[['B','1']]);
});

test('a part layout keeps its own equivalent cue and transfers only missing printed and audible marks',async()=>{
  const first='<direction id="upper"><direction-type><rehearsal id="cue1">Intro</rehearsal></direction-type><direction-type><rehearsal id="extra">Solo</rehearsal></direction-type><sound id="upperRate" tempo="80" time-only="2"/></direction>';
  const lower='<direction id="lower"><direction-type><rehearsal id="cue2" font-style="italic">Intro</rehearsal></direction-type><sound id="lowerRate" tempo="80.0" time-only="2"/></direction>';
  const upperLater='<direction><direction-type><rehearsal id="later">Intro</rehearsal></direction-type><offset>8</offset><sound id="otherPass" tempo="80" time-only="1"/></direction>';
  const xml=leaf().xml.replace(/(<part id="([AB])"><measure[^>]*><attributes>.*?<\/attributes>)/gu,(_all,bar,id)=>bar+(id==='A'?first+upperLater:lower));
  const editor=await createScoreOwnerEditor(importScoreDocument(xml));
  await editor.apply([set({id:'reader',name:'Cello',partIds:['B']})],0);
  const part=exportScoreOwnerXml(editor.snapshot(),'reader');
  const cues=inspectScoreDocument({xml:part}).annotations.flatMap(v=>v.kind==='rehearsal'?[[v.id,v.text,v.at]]:[]).sort();
  assert.deepEqual(cues,[['cue2','Intro','0'],['extra','Solo','0'],['later','Intro','2']]);
  const sounds=Array.from(parseMusicXml(part).getElementsByTagName('sound')).map(s=>[s.getAttribute('id'),s.getAttribute('time-only')]).sort();
  assert.deepEqual(sounds,[['lowerRate','2'],['otherPass','1']]);
});

test('the visible metronome owns the printed beat while a hidden implicit tempo retains its distinct playback beat',async()=>{
  const xml=leaf().xml.replace(/(<part id="([AB])"><measure[^>]*><attributes>.*?<\/attributes>)/gu,(_all,bar,id)=>{
    const rate=id==='A'?'88':'88.0', sounding=id==='A'?'no':'yes';
    return bar+'<direction><direction-type><metronome id="mark'+id+'"><beat-unit>quarter</beat-unit><per-minute>'+rate+'</per-minute></metronome></direction-type><offset sound="'+sounding+'">4</offset></direction>';
  });
  const editor=await createScoreOwnerEditor(importScoreDocument(xml));
  await editor.apply([set({id:'lower',name:'Cello',partIds:['B']})],0);
  const part=exportScoreOwnerXml(editor.snapshot(),'lower');
  const {indexScoreView}=await import('../../src/score/document.js');
  const {globalControlsAt}=await import('../../src/score/global-controls.js');
  const index=indexScoreView({xml:part});
  assert.deepEqual(index.view.annotations.flatMap(mark=>mark.kind==='tempo'?[[mark.id,mark.at]]:[]),[['markB','1']]);
  assert.deepEqual(index.measures.flatMap(bar=>bar.entries.flatMap(entry=>globalControlsAt(bar,entry,false))).map(control=>control.at.toFraction()).sort(),['0','1']);
});

const lowerLayout = {id:'lower',name:'Lower',partIds:['B']};
function independentParts(upper:string[],lower:string[],other?:string[]) {
  const parts = [['A',upper],['B',lower],...(other ? [['C',other] as const] : [])] as const;
  const measures = (bars:readonly string[]) => bars.map((body,i) =>
    '<measure implicit="yes" number="'+(i+1)+'">'+(!i?'<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>':'')+body+'</measure>').join('');
  return importScoreDocument('<score-partwise><part-list>'+parts.map(([id])=>'<score-part id="'+id+'"><part-name>'+id+'</part-name></score-part>').join('')+'</part-list>'+
    parts.map(([id,bars])=>'<part id="'+id+'">'+measures(bars)+'</part>').join('')+'</score-partwise>');
}
const silence = (length:number) => '<forward><duration>'+length+'</duration></forward>';
const lowerNote = (index:number,length=1) => '<note id="lower-'+index+'"><pitch><step>D</step><octave>4</octave></pitch><duration>'+length+'</duration></note>';
async function lowerPerformance(xml:string) {
  const {exportScoreMidi}=await import('../../src/score/midi-export.js');
  const {parseMidiPerformance,performanceNotes}=await import('../../src/score/midi-performance.js');
  const state=parseMidiPerformance(await exportScoreMidi(importPortableScore(importScoreDocument(xml))));
  return performanceNotes(state).filter(n=>n.pitch===62).map(n=>[n.startTick/state.ticksPerQuarterNote,n.endTick/state.ticksPerQuarterNote]);
}

function pageLayout(width:number, type?:'both'|'odd'|'even', payload='') {
  return '<page-layout><page-height>1600</page-height><page-width>'+width+'</page-width>'+
    (type ? '<page-margins type="'+type+'"><left-margin>70</left-margin><right-margin>60</right-margin><top-margin>50</top-margin><bottom-margin>40</bottom-margin></page-margins>' : '')+
    payload+'</page-layout>';
}
const pageAt = (measure: Element) =>
  childElements(measure,'print').map(print=>child(print,'page-layout')).find(page=>page!==undefined);
const bodyBars = (xml:string) => childElements(child(parseMusicXml(xml,true).documentElement!,'part')!,'measure');

test('named part XML and MXL inherit complete page declarations at shared measures',async()=>{
  const first=pageLayout(1100,'odd','<page-margins type="even"><left-margin>90</left-margin><right-margin>65</right-margin><top-margin>50</top-margin><bottom-margin>40</bottom-margin></page-margins>');
  const second=pageLayout(1700,'both','<!--print note--><?engraving native?><v:paper xml:id="page-paper" value="kind:sheet"><![CDATA[cotton]]></v:paper>');
  const third=pageLayout(1300);
  const partsFixture=independentParts([
    '<print>'+first+'</print>'+silence(4),
    '<print id="donor" page-number="ii" new-page="yes" xmlns:v="urn:vendor">'+second+
      '<system-layout><system-distance>44</system-distance></system-layout><staff-layout><staff-distance>60</staff-distance></staff-layout></print>'+silence(4),
    silence(4),'<print>'+third+'</print>'+silence(4),
  ], [lowerNote(0,4),'<print id="local"><system-layout><top-system-distance>28</top-system-distance></system-layout></print>'+lowerNote(1,4),lowerNote(2,4),lowerNote(3,4)]);
  const source=importScoreDocument(partsFixture.xml
    .replace('<score-partwise ','<score-partwise xmlns:kind="urn:paper-kind" ')
    .replace('<part id="B">','<part id="B" xmlns:kind="urn:unrelated-kind">'));
  const editor=await createScoreOwnerEditor(source);
  const overridden={...lowerLayout,id:'page-override',page:full.page!};
  const customBreaks:ScoreLayout={...lowerLayout,id:'custom-breaks',breaks:[]};
  await editor.apply([set(lowerLayout),set(overridden),set(customBreaks),set(full)],0);
  const owner=editor.snapshot();
  const part=exportScoreOwnerXml(owner,lowerLayout.id), fullBefore=scoreOwnerView(owner).xml;
  const xmlBytes=new TextEncoder().encode(part);
  const out=[importScoreFile(xmlBytes,'Lower.musicxml'),importScoreFile(compressMusicXml(xmlBytes),'Lower.mxl')];
  const expectedNotes=inspectScoreDocument({xml: fullBefore}).notes.filter(note=>note.partId==='B');
  for (const opened of out) {
    const portable=importPortableScore(opened), xml=scoreLayoutView(portable,lowerLayout.id).xml;
    const bars=bodyBars(xml), pages=bars.map(pageAt);
    assert.deepEqual(pages.map(page=>page && child(page,'page-width')?.textContent),['1100','1700',undefined,'1300']);
    assert.deepEqual(childElements(pages[0]!,'page-margins').map(margins=>[margins.getAttribute('type'),child(margins,'left-margin')?.textContent]),[['odd','70'],['even','90']]);
    assert.equal(child(pages[1]!,'page-height')?.textContent,'1600');
    assert.equal(child(pages[1]!,'page-margins')?.getAttribute('type'),'both');
    const paper=pages[1]!.getElementsByTagNameNS('urn:vendor','paper')[0]!;
    assert.equal(paper.getAttributeNS('http://www.w3.org/XML/1998/namespace','id'),'page-paper');
    assert.equal(paper.lookupNamespaceURI('kind'),'urn:paper-kind');
    assert.deepEqual(Array.from(pages[1]!.childNodes).filter(node=>node.nodeType===7||node.nodeType===8).map(node=>node.nodeValue),['print note','native']);
    assert.equal(paper.textContent,'cotton');
    const print=pages[1]!.parentNode as Element;
    assert.equal(print.getAttribute('id'),'local');
    assert.equal(print.getAttribute('new-page'),'yes');
    assert.equal(print.getAttribute('page-number'),null);
    assert.equal(child(print,'staff-layout'),undefined);
    const system=child(print,'system-layout')!;
    assert.deepEqual(childElements(system).map(el=>[el.localName,el.textContent]),[['top-system-distance','28']]);
    assert.deepEqual(inspectScoreDocument({xml}).notes,expectedNotes);
    assert.deepEqual(await lowerPerformance(xml),await lowerPerformance(fullBefore));
  }
  const authored=bodyBars(exportScoreOwnerXml(owner,overridden.id)).map(pageAt);
  assert.deepEqual(authored.map(page=>page && child(page,'page-width')?.textContent),['1397','1397',undefined,'1397']);
  assert.deepEqual(childElements(authored[0]!,'page-margins').map(margins=>[margins.getAttribute('type'),child(margins,'left-margin')?.textContent]),[['odd','100'],['even','100']]);
  const noBreak=pageAt(bodyBars(exportScoreOwnerXml(owner,customBreaks.id))[1]!)!;
  assert.equal(child(noBreak,'page-width')?.textContent,'1700');
  assert.equal((noBreak.parentNode as Element).getAttribute('new-page'),null);
  assert.deepEqual(scoreOwnerView(importPortableScore(importScoreDocument(exportScoreOwnerXml(owner)))).xml,source.xml);
  assert.deepEqual(fullBefore,source.xml);
});

test('coincident page declarations prefer the first visible block in document order',async()=>{
  const declaration = (width:number) => '<print new-page="yes">'+pageLayout(width)+'</print>';
  const editor=await createScoreOwnerEditor(independentParts(
    [silence(4),declaration(1100)+silence(4)],
    ['<print>'+pageLayout(1000)+'</print>'+lowerNote(0,4),lowerNote(1,4)],
    ['<print>'+pageLayout(1200)+'</print>'+silence(4),declaration(1500)+silence(4)],
  ));
  await editor.apply([set(lowerLayout),set({...lowerLayout,id:'duet',partIds:['C','B']})],0);
  const width=(id:string)=>bodyBars(exportScoreOwnerXml(editor.snapshot(),id)).map(bar=> {
    const page=pageAt(bar); return page && child(page,'page-width')?.textContent;
  });
  assert.deepEqual(width(lowerLayout.id),['1000','1100']);
  const duet=parseMusicXml(exportScoreOwnerXml(editor.snapshot(),'duet'),true).documentElement!;
  assert.deepEqual(childElements(duet,'part').map(part=>[
    part.getAttribute('id'),childElements(part,'measure').map(pageAt).map(page=>page && child(page,'page-width')?.textContent),
  ]),[['B',['1000',undefined]],['C',['1200','1500']]]);
  assert.equal(firstPrintPageFields(childElements(duet,'part')).get('page-width'),'1000');
  await editor.apply([{type:'reorder-parts',partIds:['C','B','A']}],1);
  assert.deepEqual(width(lowerLayout.id),['1000','1500']);
});

test('page declarations follow rational shared starts and preserve coincident zero-duration measures',async()=>{
  const zero='<attributes><time><senza-misura/></time></attributes>';
  const source=independentParts(
    [silence(.5),'<print>'+pageLayout(1700)+'</print>'+zero,'<print new-page="yes">'+pageLayout(1500)+'</print>'+silence(1.5),silence(2)],
    [lowerNote(0,.25),lowerNote(1,.25),zero,lowerNote(2,1.5),lowerNote(3,2)]);
  const document=parseMusicXml(source.xml,true).documentElement!;
  for (const part of childElements(document,'part')) {
    for (const bar of childElements(part,'measure').slice(1, part.getAttribute('id')==='A'?3:4)) bar.setAttribute('non-controlling','yes');
  }
  const editor=await createScoreOwnerEditor(importScoreDocument(serializeMusicXml(document.ownerDocument!)));
  await editor.apply([set(lowerLayout)],0);
  const part=exportScoreOwnerXml(editor.snapshot(),lowerLayout.id);
  const bars=bodyBars(part);
  assert.deepEqual(bars.map(bar=>pageAt(bar)?.getElementsByTagName('page-width')[0]?.textContent),[undefined,undefined,'1700','1500',undefined]);
  assert.deepEqual(bars.map(bar=>childElements(bar,'print').map(print=>print.getAttribute('new-page'))),[[],[],[null],['yes'],[]]);
  assert.deepEqual(await lowerPerformance(part),await lowerPerformance(exportScoreOwnerXml(editor.snapshot())));
});

test('filling a visible zero-length measure preserves its original shared print anchor',async()=>{
  const zero='<attributes><time><senza-misura/></time></attributes>';
  const source=independentParts(
    [silence(.5),'<print new-page="yes">'+pageLayout(1500)+'</print>'+zero,silence(1.5)],
    [lowerNote(0,.5),zero],
  );
  const xml=source.xml.replaceAll(/implicit="yes" number="[23]"/gu,'$& non-controlling="yes"');
  const owner=importScoreDocument(xml);
  const editor=await createScoreOwnerEditor(owner);
  await editor.apply([set(lowerLayout)],0);
  const part=exportScoreOwnerXml(editor.snapshot(),lowerLayout.id);
  const excerpt=measureExcerptXml(owner.xml,{first:0,last:0,partIds:['B']});
  const complete=await lowerPerformance(exportScoreOwnerXml(editor.snapshot()));
  for (const projected of [part,excerpt]) {
    const bars=bodyBars(projected);
    assert.equal(pageAt(bars[1]!)?.getElementsByTagName('page-width')[0]?.textContent,'1500');
    assert.equal(child(bars[1]!,'print')?.getAttribute('new-page'),'yes');
    const notes=inspectScoreDocument({xml:projected}).notes;
    assert.deepEqual(notes.map(note=>[note.id,note.duration]),[['lower-0','1/2']]);
    assert.deepEqual(await lowerPerformance(projected),complete);
  }
});

const printFixture=(name:string)=>readFile(new URL('./support/layout-print/'+name+'.musicxml',import.meta.url),'utf8');

test('page geometry follows the part-list order across native XML, named parts and excerpts',async()=>{
  const xml=await printFixture('score-order');
  const editor=await createScoreOwnerEditor(importScoreDocument(xml));
  const solo={...lowerLayout,partIds:['C']}, duet={id:'duet',name:'Duet',partIds:['B','A']};
  await editor.apply([set(solo),set(duet)],0);
  const owner=editor.snapshot(), standard=exportScoreOwnerXml(owner), first=parseMusicXml(standard,true).documentElement!;
  const read=(root:Element)=>firstPrintPageFields(childElements(root,'part'));
  assert.deepEqual(childElements(first,'part').map(part=>part.getAttribute('id')),['B','A','C']);
  assert.equal(read(first).get('page-width'),'1500');
  assert.equal(read(first).get('left-margin'),undefined);
  const visible=parseMusicXml(exportScoreOwnerXml(owner,duet.id),true).documentElement!;
  assert.deepEqual(childElements(visible,'part').map(part=>part.getAttribute('id')),['B','A']);
  assert.equal(read(visible).get('page-width'),'1500');
  assert.equal(read(visible).get('left-margin'),undefined);

  const named=exportScoreOwnerXml(owner,solo.id), bytes=new TextEncoder().encode(named);
  const opened=[importScoreFile(bytes,'Solo.musicxml'),importScoreFile(compressMusicXml(bytes),'Solo.mxl')];
  const excerpt=measureExcerptXml(standard,{first:1,last:1,partIds:['C']});
  for (const view of [named,...opened.map(file=>scoreLayoutView(importPortableScore(file),solo.id).xml),excerpt]) {
    for (const bar of bodyBars(view)) {
      const page=pageAt(bar)!;
      assert.equal(child(page,'page-width')?.textContent,'1500');
      assert.equal(child(page,'page-height')?.textContent,'1700');
      assert.equal(child(page,'page-margins'),undefined);
    }
    assert.equal(child(child(child(parseMusicXml(view,true).documentElement!,'defaults')!,'page-layout')!,'page-width')?.textContent,'1200');
  }
});

test('a materialized same-beat boundary carries its native break independently of other geometry',async()=>{
  for (const [caseName,widths] of [
    ['noUnrelated',[undefined,undefined]],
    ['withUnrelated',['1500',undefined]],
    ['atPadded',[undefined,'1400']],
  ] as const) {
    const source=importScoreDocument(await printFixture('asynchronous-'+caseName));
    const editor=await createScoreOwnerEditor(source);
    await editor.apply([set(lowerLayout)],0);
    const owner=editor.snapshot();
    const part=exportScoreOwnerXml(owner,lowerLayout.id), bars=bodyBars(part);
    assert.deepEqual(bars.map(bar=>pageAt(bar)?.getElementsByTagName('page-width')[0]?.textContent),widths);
    assert.equal(child(bars[1]!,'print')?.getAttribute('new-page'),'yes');
    assert.deepEqual(inspectScoreDocument({xml:part}).notes.map(note=>[note.id,note.duration]),[['b1','1/2']]);
    assert.deepEqual(await lowerPerformance(part),await lowerPerformance(exportScoreOwnerXml(owner)));
    assert.equal(scoreOwnerView(owner).xml,source.xml);
  }
});

test('distinct native page boundaries cannot claim the same materialized visible measure',async()=>{
  const zero='<attributes><time><senza-misura/></time></attributes>';
  for (const geometry of [true,false]) {
    const mark=(width:number)=>geometry?'<print new-page="yes">'+pageLayout(width)+'</print>':'<print new-page="yes"/>';
    const source=independentParts([silence(.5),mark(1500)+zero,mark(1600)+silence(1.5)],[lowerNote(0,.5),zero]);
    const xml=source.xml.replaceAll(/implicit="yes" number="[23]"/gu,'$& non-controlling="yes"');
    const owner=importScoreDocument(xml), editor=await createScoreOwnerEditor(owner);
    await editor.apply([set(lowerLayout)],0);
    const snapshot=editor.snapshot();
    assert.throws(()=>exportScoreOwnerXml(snapshot,lowerLayout.id),/part A, measure 3.*beat 1\/2.*part A, measure 2/i);
    assert.deepEqual(editor.snapshot(),snapshot);
  }
});

function reopenPrintLayout(xml:string,format:'musicxml'|'mxl') {
  const bytes=new TextEncoder().encode(xml);
  return importPortableScore(importScoreFile(format==='mxl'?compressMusicXml(bytes):bytes,'Layout.'+format));
}

function writtenPages(xml:string) {
  const root=parseMusicXml(xml,true).documentElement!;
  return childElements(root,'part').flatMap(part=>childElements(part,'measure').flatMap((measure,measureIndex)=>
    childElements(measure,'print').flatMap(print=>{
      const layout=child(print,'page-layout'), start=print.getAttribute('new-page');
      return layout || start==='yes' ? [{
        partId:part.getAttribute('id'),measureIndex,start,width:layout && child(layout,'page-width')?.textContent,
        paper:layout?.getElementsByTagNameNS('urn:paper','stock')[0]?.lookupNamespaceURI('stock'),
      }] : [];
    }),
  ));
}

test('portable named layouts keep zero-length and sounding pages attached through repeated XML and MXL exports',async()=>{
  const fixture=await printFixture('portable-anchor-source');
  const xml=fixture.replace('<print new-page="yes">','<print new-page="yes" xmlns:stock="urn:native-stock">')
    .replace('<page-width>1400</page-width>','<page-width>1400</page-width><paper:stock xmlns:paper="urn:paper" code="stock:cover"/>');
  const source=importScoreDocument(xml), editor=await createScoreOwnerEditor(source);
  const native:ScoreLayout={id:'native',name:'Native',partIds:['B','C']};
  const explicit:ScoreLayout={...native,id:'explicit',breaks:[
    {partId:'B',measureIndex:1,kind:'page'},{partId:'C',measureIndex:2,kind:'page'},
  ]};
  await editor.apply([set(explicit),set(native)],0);
  const owner=editor.snapshot(), midi=await exportScoreMidi(owner);
  const ownerBody=scoreOwnerView(owner).xml, whole=exportScoreOwnerXml(owner);
  const expected=[
    {partId:'C',measureIndex:1,start:'yes',width:'1400',paper:'urn:native-stock'},
    {partId:'C',measureIndex:2,start:'yes',width:'1650',paper:undefined},
  ];
  const actualBreaks=expected.map(({partId,measureIndex})=>({partId,measureIndex,kind:'page'}));
  for (const layout of [explicit,native]) {
    const initial=exportScoreOwnerXml(owner,layout.id);
    assert.deepEqual(writtenPages(initial),expected);
    const notes=inspectScoreDocument({xml:initial}).notes, performance=await lowerPerformance(initial);
    for (const format of ['musicxml','mxl'] as const) {
      let portable=initial;
      for (let cycle=0;cycle<2;cycle++) {
        const opened=reopenPrintLayout(portable,format);
        const view=scoreLayoutView(opened,layout.id);
        assert.deepEqual(view.layout.breaks,layout.breaks ? actualBreaks : undefined);
        assert.deepEqual(writtenPages(view.xml),expected);
        portable=exportScoreOwnerXml(opened,layout.id);
        assert.deepEqual(writtenPages(portable),expected);
        assert.deepEqual(inspectScoreDocument({xml:portable}).notes,notes);
        assert.deepEqual(await lowerPerformance(portable),performance);
      }
    }
  }
  const opened=reopenPrintLayout(whole,'mxl');
  assert.deepEqual(opened.layouts,owner.layouts);
  assert.ok(parseMusicXml(scoreOwnerView(opened).xml,true).documentElement!.isEqualNode(parseMusicXml(ownerBody,true).documentElement!));
  assert.equal(ownerBody,source.xml);
  assert.deepEqual(await exportScoreMidi(editor.snapshot()),midi);
  assert.deepEqual(editor.snapshot(),owner);
});

test('repeated project source pages and authored references survive portable layout export',async()=>{
  const source=independentParts([silence(4),'<print new-page="yes">'+pageLayout(1400)+'</print>'+silence(4)],
    [lowerNote(0,4),lowerNote(1,4)]);
  const project=projectFromLeaf(source,{currentSourceId:'original'});
  const first=project.occurrences[0]!;
  project.occurrences.push({...first,id:'again',laneId:first.laneId??first.id,at:'8'});
  const partId=projectNotation(project).displayId(first.id,'B')!;
  const layout:ScoreLayout={...lowerLayout,partIds:[partId],breaks:[
    {partId,measureIndex:1,kind:'page'},{partId,measureIndex:3,kind:'page'},
  ]};
  const editor=await createScoreOwnerEditor(project);
  await editor.apply([set(layout)],0);
  const owner=editor.snapshot(), originalMidi=await exportScoreMidi(owner), fullXml=exportScoreOwnerXml(owner);
  const part=exportScoreOwnerXml(owner,layout.id), pages=writtenPages(part), notes=inspectScoreDocument({xml:part}).notes;
  assert.deepEqual(pages.map(({measureIndex,start,width})=>[measureIndex,start,width]),[[1,'yes','1400'],[3,'yes','1400']]);
  assert.deepEqual(notes.map(note=>note.at),['0','4','8','12']);
  for (const format of ['musicxml','mxl'] as const) {
    let portable=part;
    for (let cycle=0;cycle<2;cycle++) {
      const reopened=reopenPrintLayout(portable,format);
      assert.deepEqual(scoreLayoutView(reopened,layout.id).layout,layout);
      assert.deepEqual(writtenPages(scoreLayoutView(reopened,layout.id).xml),pages);
      portable=exportScoreOwnerXml(reopened,layout.id);
      assert.deepEqual(writtenPages(portable),pages);
      assert.deepEqual(inspectScoreDocument({xml:portable}).notes,notes);
    }
    const restored=reopenPrintLayout(fullXml,format);
    assert.ok(restored.version===3);
    assert.deepEqual(restored.layouts,owner.layouts);
    assert.equal(restored.sources[0]!.document.xml,source.xml);
    assert.deepEqual(await exportScoreMidi(restored),originalMidi);
  }
});

test('a hidden page declaration without a visible shared boundary reports its part and beat',async()=>{
  const source=independentParts([silence(.5),'<print new-page="yes">'+pageLayout(1500)+'</print>'+silence(1.5)],[lowerNote(0,2)]);
  const editor=await createScoreOwnerEditor(importScoreDocument(source.xml.replace('implicit="yes" number="2"','non-controlling="yes" implicit="yes" number="2"')));
  await editor.apply([set(lowerLayout)],0);
  const snapshot=editor.snapshot();
  assert.throws(()=>exportScoreOwnerXml(snapshot,lowerLayout.id),/part A.*measure 2.*beat 1\/2/i);
  assert.deepEqual(editor.snapshot(),snapshot);
});

test('standalone part XML retains repeat visits, alternate endings and visible navigation identities',async()=>{
  const forward='<barline location="left"><repeat direction="forward"/></barline>';
  const end=(pass:number,side:string,repeat='')=>'<barline location="'+side+'"><ending number="'+pass+'" type="'+(side==='left'?'start':'stop')+'"/>'+repeat+'</barline>';
  const back='<repeat direction="backward"/>';
  const source=independentParts([forward+silence(4),end(1,'left')+silence(4)+end(1,'right',back),end(2,'left')+silence(4)+end(2,'right')],
    [forward.replace('<repeat','<repeat id="retained"')+lowerNote(0,4),lowerNote(1,4),lowerNote(2,4)]);
  const editor=await createScoreOwnerEditor(source);
  await editor.apply([set(lowerLayout)],0);
  const owner=editor.snapshot(), complete=await lowerPerformance(exportScoreOwnerXml(owner));
  assert.deepEqual(complete,[[0,4],[4,8],[8,12],[12,16]]);
  const part=exportScoreOwnerXml(owner,lowerLayout.id), xml=parseMusicXml(part);
  assert.deepEqual(await lowerPerformance(part),complete);
  assert.equal(xml.getElementsByTagName('repeat').length,2);
  assert.equal(xml.getElementsByTagName('ending').length,4);
  assert.ok(xml.getElementById('retained'));
});
test('a projected part carries hidden D.S. and Fine at their original measure boundaries',async()=>{
  const segno='<direction><direction-type><segno/></direction-type><sound segno="A"/></direction>';
  const fine='<sound fine="yes"/>';
  const ds='<direction><direction-type><words>D.S.</words></direction-type><sound dalsegno="A"/></direction>';
  const source=independentParts([segno+silence(2),silence(2)+fine,silence(2)+ds],
    [segno+lowerNote(0,2),lowerNote(1,2),lowerNote(2,2)]);
  const editor=await createScoreOwnerEditor(source); await editor.apply([set(lowerLayout)],0);
  const part=exportScoreOwnerXml(editor.snapshot(),lowerLayout.id);
  const complete=await lowerPerformance(exportScoreOwnerXml(editor.snapshot()));
  assert.deepEqual(complete,[[0,2],[2,4],[4,6],[6,8],[8,10]]);
  assert.deepEqual(await lowerPerformance(part),complete);
  assert.equal(Array.from(parseMusicXml(part).getElementsByTagName('sound')).filter(s=>s.hasAttribute('segno')).length,1);
});
test('projected implicit measures retain full-score beats and canonical authored edit positions',async()=>{
  const source=independentParts([silence(4),silence(5),silence(3)],[lowerNote(0,3),lowerNote(1,2),lowerNote(2,1)]);
  const editor=await createScoreOwnerEditor(source); await editor.apply([set(lowerLayout)],0);
  const owner=editor.snapshot(), full=await lowerPerformance(exportScoreOwnerXml(owner)), xml=exportScoreOwnerXml(owner,lowerLayout.id);
  assert.deepEqual(full,[[0,3],[4,6],[9,10]]);
  assert.deepEqual(await lowerPerformance(xml),full);
  assert.deepEqual(inspectScoreDocument({xml}).notes.map(n=>[n.id,n.measureIndex,n.duration]),[['lower-0',0,'3'],['lower-1',1,'2'],['lower-2',2,'1']]);
  assert.equal(scoreOwnerView(owner).xml,source.xml);
});
test('a hidden page break supersedes a coincident system break while each print retains its other settings',async()=>{
  const source=independentParts([silence(4),'<print new-page="yes"/>'+silence(4)],[lowerNote(0,4),lowerNote(1,4)],
    [silence(4),'<print new-system="yes" page-number="iv"><measure-numbering>measure</measure-numbering></print>'+silence(4)]);
  const layout={...lowerLayout,partIds:['B','C']};
  const editor=await createScoreOwnerEditor(source); await editor.apply([set(layout)],0);
  const prints=Array.from(parseMusicXml(exportScoreOwnerXml(editor.snapshot(),layout.id)).getElementsByTagName('print'));
  assert.equal(prints.filter(p=>p.getAttribute('new-page')==='yes').length,1);
  assert.equal(prints.filter(p=>p.getAttribute('new-system')==='yes').length,0);
  assert.equal(prints.find(p=>p.getAttribute('page-number')==='iv')?.getElementsByTagName('measure-numbering')[0]?.textContent,'measure');
});

test('hidden repeats use matching independent barlines and reject a missing written boundary with its beat',async()=>{
  const f='<barline location="left"><repeat direction="forward"/></barline>', r='<barline><repeat direction="backward"/></barline>';
  async function editorFor(split:boolean) {
    const source=independentParts([f+silence(2)+r,silence(2)],[lowerNote(0,split?2:4),...(split?[lowerNote(1,2)]:[])]);
    const xml=source.xml.replaceAll('implicit="yes" number="2"','non-controlling="yes" implicit="yes" number="2"');
    const editor=await createScoreOwnerEditor(importScoreDocument(xml)); await editor.apply([set(lowerLayout)],0);
    return editor;
  }
  const aligned=await editorFor(true), full=await lowerPerformance(exportScoreOwnerXml(aligned.snapshot()));
  assert.deepEqual(full,[[0,2],[2,4],[4,6]]);
  assert.deepEqual(await lowerPerformance(exportScoreOwnerXml(aligned.snapshot(),lowerLayout.id)),full);
  const unaligned=await editorFor(false), prior=unaligned.snapshot();
  assert.throws(()=>exportScoreOwnerXml(prior,lowerLayout.id), /part A.*measure 1.*beat 2/i);
  assert.deepEqual(unaligned.snapshot(),prior);
  assert.equal(unaligned.canUndo,true);
});

test('a retained part keeps distinct middle barline symbols at their shared beat',async()=>{
  const marker='<barline location="middle" segno="S"><segno/></barline>';
  const source=independentParts([silence(1)+marker+silence(3)],[lowerNote(0,2)+'<barline location="middle"><bar-style>dotted</bar-style></barline>'+silence(2)]);
  const editor=await createScoreOwnerEditor(source); await editor.apply([set(lowerLayout)],0);
  const xml=exportScoreOwnerXml(editor.snapshot(),lowerLayout.id);
  const {indexScoreView}=await import('../../src/score/document.js');
  const bars=indexScoreView({xml}).measures[0]!.entries.flatMap(entry=>entry.node.localName==='barline'?[[entry.before.toFraction(),entry.node.textContent]]:[]);
  assert.deepEqual(bars.sort(),[['1',''],['2','dotted']]);
  assert.deepEqual(await lowerPerformance(xml),await lowerPerformance(exportScoreOwnerXml(editor.snapshot())));
});

test('the order of a hidden Fine and a retained Coda determines the last played measure',async()=>{
  const fine='<sound fine="yes" time-only="1"/>', coda='<sound coda="Z"/>';
  for(const order of [fine+coda,coda+fine]) {
    const source=independentParts([silence(1)+'<sound tocoda="Z" time-only="1"/>',silence(1),order+silence(1)],
      [lowerNote(0),lowerNote(1),coda+lowerNote(2)]);
    const editor=await createScoreOwnerEditor(source); await editor.apply([set(lowerLayout)],0);
    const owner=editor.snapshot(), complete=await lowerPerformance(exportScoreOwnerXml(owner));
    assert.deepEqual(complete,order===fine+coda ? [[0,1],[1,2]] : [[0,1]]);
    assert.deepEqual(await lowerPerformance(exportScoreOwnerXml(owner,lowerLayout.id)),complete);
  }
});

test('part projection preserves navigation order across consecutive zero-time measures',async()=>{
  const {exportScoreMidi}=await import('../../src/score/midi-export.js');
  const {parseMidi}=await import('midi-file');
  async function pedals(xml:string) {
    const midi=parseMidi(await exportScoreMidi(importPortableScore(importScoreDocument(xml))));
    return midi.tracks.flatMap(track=>{
      let tick=0;
      return track.flatMap(event=>{
        tick+=event.deltaTime;
        return event.type==='controller' && event.controllerType===64 ? [[tick/midi.header.ticksPerBeat!,event.value]] : [];
      });
    });
  }
  for (const fineIndex of [1,2,3]) {
    const upper=[silence(1),'','',silence(1)];
    upper[fineIndex]='<sound fine="yes"/>'+upper[fineIndex];
    const xml=parseMusicXml(independentParts(upper,[lowerNote(0),'<sound damper-pedal="yes"/>','','<sound damper-pedal="no"/>'+lowerNote(3)]).xml);
    for (const time of Array.from(xml.getElementsByTagName('time'))) {
      for (const field of childElements(time)) time.removeChild(field);
      appendElement(time,'senza-misura');
    }
    const source=importScoreDocument(serializeMusicXml(xml));
    assert.deepEqual(inspectScoreDocument(source).parts[0]!.measures.map(measure=>measure.duration),['1','0','0','1']);
    const editor=await createScoreOwnerEditor(source); await editor.apply([set(lowerLayout)],0);
    const owner=editor.snapshot(),part=exportScoreOwnerXml(owner,lowerLayout.id);
    const measures=Array.from(parseMusicXml(part).getElementsByTagName('measure'));
    assert.equal(measures.findIndex(measure=>Array.from(measure.getElementsByTagName('sound')).some(sound=>sound.hasAttribute('fine'))),fineIndex);
    const expected=await pedals(exportScoreOwnerXml(owner));
    if (fineIndex===2) assert.deepEqual(expected,[[1,127]]);
    assert.deepEqual(await pedals(part),expected,'Fine measure '+(fineIndex+1));
  }
});
