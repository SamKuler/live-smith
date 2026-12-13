import assert from 'node:assert/strict';
import test from 'node:test';
import { parseScoreOwnerEdits } from '../../src/score/commands.js';
import { effectiveScoreDeclaration } from '../../src/score/declaration-index.js';

import { indexScoreView } from '../../src/score/index.js';
import { layoutXml, projectScoreLayout } from '../../src/score/layout-xml.js';
import { layoutPartMeasures, printScoreLayout, snapshotLayouts } from '../../src/score/layouts.js';
import { layoutDisplayStaff, layoutNativeStaff, layoutNoteSelected, layoutPartChoices, validateLayoutPartSelection } from '../../src/score/layout-selection.js';
import type { ScoreLayout, ScoreLayoutPartSelection } from '../../src/score/types.js';
import { childElements, childText, localReferenceId, parseMusicXml, xmlAddressOwners } from '../../src/score/xml.js';

test('set-layout accepts a native staff and named voice of a visible part', () => {
  const edit = {type:'set-layout',layout:{id:'left',name:'Left',partIds:['P1'],
    partSelections:[{partId:'P1',staves:[{staff:2,voices:['Bass']}]}]}};
  assert.deepEqual(parseScoreOwnerEdits([edit]),[edit]);
});

const score=(...bars:string[])=>'<score-partwise><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1">'+
  bars.map((bar,i)=>'<measure number="'+(i+1)+'">'+bar+'</measure>').join('')+'</part></score-partwise>';
const attributes=(s:string)=>'<attributes>'+s+'</attributes>';
const note=(id:string,staff:number,voice:string,duration:number,extra='',chord=false)=>
  '<note id="'+id+'">'+(chord?'<chord/>':'')+'<pitch><step>C</step><octave>4</octave></pitch><duration>'+duration+'</duration><voice>'+
  voice+'</voice><staff>'+staff+'</staff>'+extra+'</note>';
const layout=(...staves:ScoreLayoutPartSelection['staves']):ScoreLayout=>({id:'named',name:'Part',partSelections:[{partId:'P1',staves}]});
const read=(xml:string)=>indexScoreView({xml},true);
const byId=(xml:string,id:string)=>parseMusicXml(xml,true).getElementById(id);

test('native choices include silent and changing staves and retain explicit future voice labels',()=>{
  const xml=score(attributes('<staves>2</staves>')+note('upper',1,'A',1),
    attributes('<staves>4</staves>')+note('late',4,'Late',1)+note('four',4,'A',1));
  assert.deepEqual(layoutPartChoices(xml),[{partId:'P1',staves:[{staff:1,voices:['A']},{staff:2,voices:[]},{staff:3,voices:[]},{staff:4,voices:['A','Late']}]}]);
  const raw=layout({staff:4,voices:['Late','Absent']},{staff:2});
  const accept=(candidate:unknown)=>snapshotLayouts([candidate],layoutPartMeasures(parseMusicXml(xml,true).documentElement!),()=>undefined,undefined,
    selection=>validateLayoutPartSelection(xml,selection))[0]!;
  for (const duplicate of [layout({staff:2},{staff:2,voices:['A']}),{...raw,partSelections:[...raw.partSelections!,...layout({staff:1}).partSelections!]}])
    assert.throws(()=>parseScoreOwnerEdits([{type:'set-layout',layout:duplicate}]));
  const canonical=accept(raw);
  assert.deepEqual(canonical.partSelections![0]!.staves,[{staff:2},{staff:4,voices:['Absent','Late']}]);
  assert.deepEqual([1,2,3].map(staff=>layoutNativeStaff(canonical,'P1',staff)),[2,4,undefined]);
  assert.deepEqual([1,2,3,4].map(staff=>layoutDisplayStaff(canonical,'P1',staff)),[undefined,1,undefined,2]);
  assert.deepEqual(['Late','Absent','A'].map(voice=>layoutNoteSelected(canonical,'P1',4,voice)),[true,true,false]);
  assert.deepEqual(read(layoutXml(xml,printScoreLayout({layout:canonical,positions:{breaks:[],splitBefore:[]}}))).view.notes.map(n=>[n.id,n.at,n.staff]),[['late','1',2]]);
  assert.deepEqual(read(layoutXml(xml,layout({staff:4,voices:['Absent']}))).measures.map(m=>[m.span.toFraction(),m.contexts.at(-1)!.staffCount]),[['1',1],['2',1]]);
  for (const invalid of [layout({staff:5}),layout({staff:2},{staff:2,voices:['A']}),
    {...raw,partIds:['P2']},{...raw,id:'full-score'},layout({staff:2,voices:[]}),layout({staff:2,voices:['A','A']}),
    {...raw,partSelections:[...raw.partSelections!,...layout({staff:1}).partSelections!]},layout(),{...raw,partSelections:[]}]) {
    assert.throws(()=>accept(invalid));
  }
});

test('short chord members retain attacks, compensation, local and system direction positions across a divisions change',()=>{
  const xml=score(attributes('<divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves>')+
    note('leader',1,'A',2)+
    '<direction id="mix"><direction-type><words id="hidden">upper</words><rehearsal id="all">R</rehearsal></direction-type><voice>A</voice><staff>1</staff><sound tempo="91" dynamics="42"/></direction>'+
    attributes('<divisions>3</divisions>')+note('short',2,'B',1,'',true)+note('long',2,'B',2,'',true)+
    '<direction id="lower"><direction-type><words id="local">more</words></direction-type><voice>B</voice><staff>2</staff></direction>'+
    note('later',2,'B',3)+'<backup><duration>3</duration></backup>'+note('other',2,'C',3),
    note('next',2,'B',3),attributes('<time><senza-misura/></time>'));
  const original=read(xml), output=layoutXml(xml,layout({staff:2,voices:['B']})), result=read(output);
  for (const id of ['short','long','later','next']) {
    const n=result.notes.get(id)!.view, source=original.notes.get(id)!.view;
    assert.deepEqual([n.at,n.duration,n.staff,n.voice],[source.at,source.duration,1,'B']);
  }
  assert.equal(result.notes.get('long')!.view.chord,false);
  assert.equal(result.notes.get('short')!.chordLeaderId,'long');
  assert.deepEqual(result.measures.map(m=>m.span.toFraction()),original.measures.map(m=>m.span.toFraction()));
  assert.deepEqual([...result.notes.keys()].sort(),['later','long','next','short']);
  assert.equal(byId(output,'hidden'),null);
  assert.equal(byId(output,'all')!.textContent,'R');
  const mix=result.view.directions.find(d=>d.id==='mix')!;
  assert.deepEqual([mix.at,mix.sound?.at,mix.sound?.tempo,mix.sound?.dynamics,mix.position.staff],['1','1','91',null,null]);
  assert.deepEqual(result.view.directions.filter(d=>d.id==='lower').map(d=>[d.at,d.position.staff,d.position.voice]),[['1',1,'B']]);
  const complementary=read(layoutXml(xml,layout({staff:2,voices:['C']})));
  assert.deepEqual([...complementary.notes.keys()],['other']);
  assert.equal(complementary.view.directions.some(d=>d.id==='lower'),false);
  const view=projectScoreLayout({version:1,format:'musicxml',xml,revision:0,noteVelocities:{leader:55,short:72}},[layout({staff:2,voices:['B']})],'named');
  assert.deepEqual(view.noteVelocities,{short:72});
  assert.equal(original.notes.get('leader')!.view.staff,1);
});

test('opening and inherited roles follow their exact preceding native staff; TAB tuning and capo survive renumbering',()=>{
  const xml=score(attributes('<staves>3</staves><clef number="3"><sign>TAB</sign><line>5</line></clef>'+
    '<staff-details number="3"><staff-type>regular</staff-type><staff-lines>1</staff-lines><staff-tuning line="1"><tuning-step>E</tuning-step><tuning-octave>4</tuning-octave></staff-tuning><capo>2</capo></staff-details>')+
    note('a',3,'T',1),
    note('t',3,'T',1)+'<backup><duration>1</duration></backup>'+attributes('<staff-details number="3"><staff-type>alternate</staff-type></staff-details>'));
  for (const candidate of [layout({staff:3}),layout({staff:1},{staff:3})]) {
    assert.throws(()=>validateLayoutPartSelection(xml,candidate.partSelections![0]!),/P1.*staff 3.*measure 2.*beat 0/);
    assert.throws(()=>layoutXml(xml,candidate),/P1.*staff 3.*measure 2.*beat 0/);
  }
  const selected=read(layoutXml(xml,layout({staff:2},{staff:3})));
  assert.deepEqual([...selected.notes.values()].map(n=>[n.view.id,n.view.staff,n.alternate,n.clef,n.tuning]),[
    ['a',2,false,'TAB',[66]],['t',2,true,'TAB',[66]]]);
  const drum=score(attributes('<staves>2</staves><clef number="2"><sign>percussion</sign></clef>')+
    '<note id="kit"><unpitched><display-step>F</display-step><display-octave>4</display-octave></unpitched><duration>1</duration><voice>kit</voice><staff>2</staff></note>');
  const kit=read(layoutXml(drum,layout({staff:2}))).notes.get('kit')!;
  assert.deepEqual([kit.view.kind,kit.view.staff,kit.clef],['unpitched',1,'percussion']);
});

test('cross-staff tie and slur retain only intact boundaries',()=>{
  const head=note('head',2,'A',1,'<tie type="start"/><notations><tied type="start"/><slur id="sl" type="start"/></notations>');
  const mid=note('mid',1,'A',1,'<tie type="stop"/><tie type="start"/><notations><tied type="stop"/><tied type="start"/><slur id="end" type="stop"/></notations>');
  const tail=note('tail',2,'A',1,'<tie type="stop"/><tie type="start"/><notations><tied type="stop"/><tied type="start"/></notations>');
  const last=note('last',2,'A',1,'<tie type="stop"/><notations><tied type="stop"/></notations>');
  const result=read(layoutXml(score(attributes('<staves>2</staves>')+head+mid+tail+last),layout({staff:2})));
  assert.deepEqual([...result.notes.values()].map(({element})=>[element.getAttribute('id'),childElements(element,'tie').map(t=>t.getAttribute('type'))]),[
    ['head',[]],['tail',['start']],['last',['stop']]]);
  assert.equal(result.view.annotations.some(a=>a.id==='sl'),false);
});

test('layout selection keeps authored split times and compresses newly silent measures',()=>{
  const xml=score(...Array.from({length:4},(_,i)=>(i===0?attributes('<time number="1" id="time"><beats>2</beats><beat-type>4</beat-type></time><staves>2</staves>'):'')+note('a'+i,1,'A',2)));
  const result=layoutXml(xml,{...layout({staff:2}),multiMeasureRests:{splitBefore:[]}});
  assert.equal(childText(byId(result,'time')!,'beats'),'2');
  assert.equal(read(result).view.notes.length,0);
  const common=layoutXml(xml.replace('<time number="1"','<time'),{...layout({staff:2}),multiMeasureRests:{splitBefore:[]}});
  assert.equal(parseMusicXml(common,true).getElementsByTagName('multiple-rest')[0]?.textContent,'4');
});

test('an imported upper staff can supply the clock while the lower staff owns the displayed meter',()=>{
  const meters='<time number="1" id="upper"><beats>3</beats><beat-type>4</beat-type></time><time number="2" id="lower"><beats>2</beats><beat-type>4</beat-type></time>';
  const xml=score(attributes(meters+'<staves>2</staves>')+note('a',2,'1',2),'',note('b',2,'1',3));
  const output=read(layoutXml(xml,layout({staff:2})));
  assert.deepEqual(output.view.declarations.map(d=>[d.id,d.staff]),[['lower',1]]);
  assert.deepEqual(output.view.parts,read(xml).view.parts);
  assert.equal(output.notes.get('b')!.view.at,'5');
});

test('a clock-only change keeps local time visible across empty bars until a shared meter replaces it',()=>{
  const xml=score(attributes('<time number="2"><beats>5</beats><beat-type>8</beat-type></time><staves>2</staves>'),
    attributes('<time number="1"><beats>4</beats><beat-type>4</beat-type></time>'),'','',
    attributes('<time><beats>3</beats><beat-type>4</beat-type></time>'),'','');
  const result=read(layoutXml(xml,{...layout({staff:2}),multiMeasureRests:{splitBefore:[]}}));
  assert.deepEqual(result.measures.map(m=>m.span.toFraction()),['0','4','4','4','3','3','3']);
  assert.deepEqual(result.measures.flatMap(m=>Array.from(m.element.getElementsByTagName('multiple-rest'),r=>[m.measureIndex,r.textContent])),[[5,'2']]);
});

test('a staff selection keeps the shared clock and renumbers only the visible meters, including changes after a rewind',()=>{
  const time=(id:string,beats:number,staff?:number)=>
    `<time id="${id}"${staff?' number="'+staff+'"':''}><beats>${beats}</beats><beat-type>4</beat-type></time>`;
  const xml=score(attributes(time('clock',4)+time('other',3,3)+time('middle',5,2)+'<staves>4</staves>')+
    note('hidden',1,'a',4)+'<backup><duration>4</duration></backup>'+attributes(time('bottom',6,4))+note('bass',4,'b',4),
    attributes(time('change',7,4)), '', note('later',4,'b',4), attributes(time('reset',2)));
  const output=read(layoutXml(xml,layout({staff:4,voices:['b']},{staff:2})));
  const times=output.view.declarations.filter(d=>d.kind==='time-signature');
  assert.deepEqual(times.map(d=>[d.id,d.staff]),[['clock',null],['middle',1],['bottom',2],['change',2],['reset',null]]);
  assert.deepEqual(output.measures.map(m=>m.span.toFraction()),['4','4','4','4','2']);
  assert.deepEqual(output.view.notes.map(n=>[n.id,n.staff,n.at]),[['bass',2,'0'],['later',2,'12']]);
  const shown=(measureIndex:number,staff:number)=>effectiveScoreDeclaration(times,'time-signature',{partId:'P1',measureIndex,staff,offset:'0'})?.id;
  assert.deepEqual([shown(0,2),shown(2,1),shown(2,2),shown(4,2)],['bottom','middle','change','reset']);
});

test('filtered tuplet and beam use the surviving rhythmic members at their original onsets',()=>{
  const member=(id:string,staff:number,beam:string,edge:string)=>note(id,staff,'A',1)
    .replace('<staff>','<type>eighth</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification><staff>')
    .replace('</note>','<beam number="1">'+beam+'</beam>'+(edge?'<notations><tuplet id="'+id+'-bracket" type="'+edge+'"/></notations>':'')+'</note>');
  const xml=score(attributes('<divisions>3</divisions><staves>2</staves>')+
    member('a',1,'begin','start')+member('b',2,'continue','')+member('c',2,'end','stop'));
  const result=read(layoutXml(xml,layout({staff:2})));
  assert.deepEqual([...result.notes.values()].map(n=>[n.view.id,n.view.at,childText(n.element,'beam'),
    Array.from(n.element.getElementsByTagName('tuplet'),el=>[el.getAttribute('id'),el.getAttribute('type')])]),[
    ['b','1/3','begin',[['a-bracket','start']]],['c','2/3','end',[['c-bracket','stop']]]]);
});

test('a mixed layout carries shared staff distances onto each part and preserves local overrides',()=>{
  const link='<link xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="#spacing"/>';
  const xml=score(attributes('<staves>3</staves>')+link+note('a',3,'A',1),'<print><staff-layout number="3"><staff-distance>30</staff-distance></staff-layout></print>'+note('b',3,'A',1))
    .replace('<part-list>','<defaults><staff-layout number="3" xml:id="spacing"><staff-distance>70</staff-distance></staff-layout></defaults><part-list>')
    .replace('</part-list>','<score-part id="P2"><part-name>Organ</part-name></score-part></part-list>')
    .replace('</score-partwise>','<part id="P2"><measure number="1">'+attributes('<staves>3</staves>')+link+note('full',3,'A',1)+'</measure></part></score-partwise>');
  const result=parseMusicXml(layoutXml(xml,layout({staff:1},{staff:3})),true);
  assert.deepEqual(Array.from(result.getElementsByTagName('part'),part=>Array.from(part.getElementsByTagName('staff-layout'),el=>[
    el.getAttribute('number'),childText(el,'staff-distance')])),[[['2','70'],['2','30']],[['3','70']]]);
  const owners=xmlAddressOwners(Array.from(result.getElementsByTagName('*')));
  for (const part of Array.from(result.getElementsByTagName('part'))) {
    const marker=part.getElementsByTagName('link')[0]!, target=owners.get(localReferenceId(marker.getAttributeNode('xlink:href')!)!);
    assert.ok(target && part.contains(target));
    assert.equal(target.getAttribute('number'),part.getAttribute('id')==='P1'?'2':'3');
  }
});

test('numeric Fine keeps the shared stop and the durations of precisely its surviving final notes',async()=>{
  const {importScoreDocument}=await import('../../src/score/document.js');
  const {exportScoreMidi}=await import('../../src/score/midi-export.js');
  const {parseMidiPerformance,performanceNotes}=await import('../../src/score/midi-performance.js');
  const bounds=async(xml:string,pitch:number)=>{
    const midi=parseMidiPerformance(await exportScoreMidi(importScoreDocument(xml)));
    return performanceNotes(midi).filter(n=>n.pitch===pitch).map(n=>[n.startTick/midi.ticksPerQuarterNote,n.endTick/midi.ticksPerQuarterNote]);
  };
  const xml=score(attributes('<staves>2</staves>')+note('lower',2,'B',1).replace('<step>C','<step>D')+'<backup><duration>1</duration></backup>'+
    note('upper',1,'A',1)+'<direction><direction-type><words>Fine</words></direction-type><voice>A</voice><staff>1</staff><sound fine="3"/></direction>',
    note('dc',2,'B',1).replace('<step>C','<step>G')+'<sound dacapo="yes"/>');
  assert.deepEqual(await bounds(layoutXml(xml,layout({staff:2})),62),await bounds(xml,62));
  assert.deepEqual(await bounds(layoutXml(xml,layout({staff:1})),60),await bounds(xml,60));
  const open=score(attributes('<staves>2</staves>')+note('early',2,'B',1).replace('<step>C','<step>D')+note('only-final',1,'A',1)+'<sound fine="3"/>',
    note('return',2,'B',1).replace('<step>C','<step>G')+'<sound dacapo="yes"/>');
  assert.deepEqual(await bounds(layoutXml(open,layout({staff:2})),62),await bounds(open,62));
});

test('a visible slur remains attached to its original endpoints when its continue is filtered',()=>{
  const slur=(id:string,type:string)=>'<notations><slur number="1" id="'+id+'" type="'+type+'"/></notations>';
  const xml=score(attributes('<staves>2</staves>')+note('left',2,'v',1,slur('start','start'))+note('hidden',1,'v',1,slur('middle','continue'))+note('right',2,'v',1,slur('stop','stop')));
  const spans=read(layoutXml(xml,layout({staff:2}))).view.annotations.flatMap(a=>'startEndpointId'in a?[[a.kind,a.startEndpointId,a.continueEndpointIds,a.endEndpointId]]:[]);
  assert.deepEqual(spans,[['slur','start',[],'stop']]);
});

test('an undeclared primary meter and explicit free meter agree on the sounding and empty bars',()=>{
  const xml=score(attributes('<time number="2" id="free"><senza-misura/></time><staves>2</staves>')+note('free-note',2,'v',1),'');
  const output=layoutXml(xml,layout({staff:2}));
  assert.deepEqual(read(output).measures.map(m=>[m.meterGroups,m.span.toFraction()]),[[null,'1'],[null,'0']]);
  assert.equal(byId(output,'free')!.getAttribute('number'),'1');
});

test('combined part and staff selection validates references at their surviving anchors',async()=>{
  const {importScoreDocument}=await import('../../src/score/document.js');
  const {createScoreEditor}=await import('../../src/score/editor.js');
  const setup=attributes('<staves>2</staves>');
  const xml=score(setup+note('a',1,'1',1)+note('b',2,'2',1)).replace('</part-list>','<score-part id="Q"><part-name>Second</part-name></score-part></part-list>')
    .replace('</score-partwise>','<part id="Q"><measure number="1">'+setup+'<link xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="#a"/>'+
      note('c',1,'1',1)+note('d',2,'2',1)+'</measure></part></score-partwise>');
  const partial=layout({staff:2});
  const editor=await createScoreEditor(importScoreDocument(xml));
  await assert.rejects(editor.apply([{type:'set-layout',layout:partial}],0),/reference.*a/);
  const chosen={...partial,partSelections:[...partial.partSelections!,{partId:'Q',staves:[{staff:2}]}]};
  const result=await editor.apply([{type:'set-layout',layout:chosen}],0);
  assert.deepEqual([...read(layoutXml(result.document.xml,chosen)).notes.keys()],['b','d']);
  await editor.apply([{type:'set-layout',layout:{...partial,partIds:['P1']}}],1);
});

test('grace beam runs follow the surviving written order at their shared onset',()=>{
  const grace=(id:string,staff:number,beam:string)=>note(id,staff,'v',1,'<beam number="1">'+beam+'</beam>')
    .replace('<pitch>','<grace slash="yes"/><pitch>').replace('<duration>1</duration>','').replace('<staff>','<type>eighth</type><staff>');
  const xml=score(attributes('<staves>2</staves>')+grace('one',1,'begin')+grace('two',2,'continue')+grace('three',2,'end')+note('principal',2,'v',1));
  const result=read(layoutXml(xml,layout({staff:2})));
  assert.deepEqual([...result.notes.values()].map(n=>[n.view.id,n.view.at,n.view.duration,childText(n.element,'beam')]),[
    ['two','0','0','begin'],['three','0','0','end'],['principal','0','1',undefined]]);
  assert.equal(childText(read(layoutXml(xml,layout({staff:1}))).notes.get('one')!.element,'beam'),undefined);
  const crossed=score(attributes('<staves>2</staves>')+note('pre',2,'v',1)+grace('trail',1,'begin'),
    grace('opening',2,'end')+note('after',2,'v',1));
  const surviving=read(layoutXml(crossed,layout({staff:2}))).notes.get('opening')!;
  assert.deepEqual([surviving.view.at,surviving.view.duration,childText(surviving.element,'beam')],['1','0',undefined]);
});

test('a document-wide reference follows a unique surviving staff distance and rejects ambiguous copies',async()=>{
  const {importScoreDocument}=await import('../../src/score/document.js');
  const {createScoreEditor}=await import('../../src/score/editor.js');
  const setup=attributes('<staves>3</staves>');
  const xml=score(setup+note('p',3,'a',1)).replace('<part-list>','<defaults><staff-layout number="3" xml:id="spacing">'+
    '<staff-distance xml:id="distance">79</staff-distance></staff-layout></defaults><credit><link xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="#distance"/>'+
    '<credit-words>Spacing</credit-words></credit><part-list>').replace('</part-list>','<score-part id="Q"><part-name>Organ</part-name></score-part></part-list>')
    .replace('</score-partwise>','<part id="Q"><measure number="1">'+setup+note('q',2,'b',1)+'</measure></part></score-partwise>');
  const settings=layout({staff:1},{staff:3});
  const chosen={...settings,partSelections:[...settings.partSelections!,{partId:'Q',staves:[{staff:1},{staff:2}]}]};
  const editor=await createScoreEditor(importScoreDocument(xml));
  const saved=await editor.apply([{type:'set-layout',layout:chosen}],0);
  const result=parseMusicXml(layoutXml(saved.document.xml,chosen),true);
  const reference=localReferenceId(result.getElementsByTagName('link')[0]!.getAttributeNode('xlink:href')!)!;
  const distance=xmlAddressOwners(Array.from(result.getElementsByTagName('*'))).get(reference)!;
  assert.deepEqual([distance.textContent,distance.parentElement?.getAttribute('number')],['79','2']);
  await assert.rejects(editor.apply([{type:'set-layout',layout:settings}],1),/referenced object spacing/);
});
