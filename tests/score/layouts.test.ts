import assert from 'node:assert/strict';
import test from 'node:test';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { exportScoreOwnerXml, importPortableScore, scoreLayoutView, scoreOwnerView } from '../../src/score/project.js';
import type { ScoreLayout } from '../../src/score/types.js';
import { parseMusicXml, scoreProjectFields, serializeMusicXml } from '../../src/score/xml.js';

const leaf = () => createScoreDocument({title:'Duo', parts:[{id:'A',name:'Violin',clef:'treble'},{id:'B',name:'Cello',clef:'bass'}], measures:3, meter:{beats:4,beatType:4}});
const parts = (xml:string) => inspectScoreDocument({xml}).parts.map(part=>part.id);
const violin:ScoreLayout = {id:'violin',name:'Violin',partIds:['A'],breaks:[{partId:'A',measureIndex:1,kind:'page'}]};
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
  assert.deepEqual(editor.snapshot().layouts,[full,violin,cello]);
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
  assert.deepEqual(importPortableScore(importScoreDocument(whole)).layouts,[violin]);
  assert.deepEqual(importPortableScore(importScoreDocument(part)).layouts,[violin]);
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
