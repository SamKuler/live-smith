import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { importScoreDocument } from '../../src/score/document.js';
import { projectXmlPlayback, exportScoreMidi } from '../../src/score/midi-export.js';
import { parseMidiPerformance, performanceNotes } from '../../src/score/midi-performance.js';
const fixture = (name: string) => readFile(new URL(`./support/async-measures/${name}.musicxml`, import.meta.url), 'utf8');
for (const [name, expected] of [['aligned', [[0,2],[4,8]]], ['async12', [[0,3],[3,6],[6,9],[9,12]]], ['rejoin', [[0,3],[3,6],[6,9],[9,12],[12,16],[16,20]]]] as const) {
  test(`${name} projects original P2 notes on the shared clock`, async () => {
    const document=importScoreDocument(await fixture(name));
    const notes=await projectXmlPlayback(document,'P2',new Set());
    assert.deepEqual(notes.map(note=>[note.start.valueOf(),note.end.valueOf()]),expected);
  });
}
for (const [name, expected] of [['repeat12', [[0,4],[4,8],[8,12],[12,16],[16,20],[20,24]]], ['repeat6', [[0,4],[4,6],[6,10],[10,14],[14,18]]], ['ending9', [[0,4],[4,8],[8,12],[12,16],[16,20],[20,21]]]] as const) {
  test(`${name} plays one physical path with continuous long notes`, async () => {
    const document=importScoreDocument((await fixture(name)).replace('<beats>3</beats>','<beats>4</beats>'));
    const midi=parseMidiPerformance(await exportScoreMidi(document));
    assert.deepEqual(performanceNotes(midi).filter(note=>note.pitch===60).map(note=>[note.startTick/midi.ticksPerQuarterNote,note.endTick/midi.ticksPerQuarterNote]),expected);
  });
}

test('inserting at P2 beat 3 splits the P1 measure and preserves the original sustained identity', async () => {
  const {createScoreEditor}=await import('../../src/score/editor.js');
  const editor=await createScoreEditor(importScoreDocument(await fixture('async12')));
  const result=await editor.apply([{type:'insert-measures',partId:'P2',staff:1,beforeMeasureIndex:1}],0);
  const played=await projectXmlPlayback(result.document,'P1',new Set());
  assert.deepEqual(played.map(note=>[note.start.valueOf(),note.end.valueOf()]),[[0,7],[7,11],[11,15]]);
  assert.deepEqual(result.cursor,{partId:'P2',measureIndex:1,offset:'0',voice:'1',staff:1});
  assert.equal((await editor.undo(1)).xml,importScoreDocument(await fixture('async12')).xml);
});

test('deleting a compatible asynchronous part retains the survivors physical endpoints', async () => {
  const {createScoreEditor}=await import('../../src/score/editor.js');
  const document=importScoreDocument((await fixture('rejoin')).replace('<beats>3</beats>','<beats>4</beats>'));
  for(const [removed,survivor]of [['P1','P2'],['P2','P1']]) {
    const before=await projectXmlPlayback(document,survivor!,new Set());
    const after=(await (await createScoreEditor(document)).apply([{type:'delete-part',partId:removed!}],0)).document;
    const notes=await projectXmlPlayback(after,survivor!,new Set());
    assert.deepEqual(notes.map(n=>[n.start.toFraction(),n.end.toFraction()]),before.map(n=>[n.start.toFraction(),n.end.toFraction()]));
  }
});

test('whole-event movement materializes a shared gap and shifts each part by one physical delta', async () => {
  const {createScoreEditor}=await import('../../src/score/editor.js');
  const original=importScoreDocument(await fixture('aligned'));
  const result=(await (await createScoreEditor(original)).apply([{type:'transform-events',mode:'move',noteIds:['P1n0','P2n0'],anchorNoteId:'P1n0',target:{partId:'P1',sharedAt:'3'},lanes:[{from:{partId:'P1',voice:'1',staff:1},to:{partId:'P1',voice:'2',staff:1}},{from:{partId:'P2',voice:'1',staff:1},to:{partId:'P2',voice:'2',staff:1}}]}],0)).document;
  for(const [part,expected]of [['P1',[[3,7],[4,8]]],['P2',[[3,5],[4,8]]]] as const) {
    const notes=await projectXmlPlayback(result,part,new Set());
    assert.deepEqual(notes.map(note=>[note.start.valueOf(),note.end.valueOf()]),expected);
  }
});

for(const kind of ['clip','midi'] as const)test(`${kind} asynchronous insertion preserves raw reads, endpoint residuals and complete history`,async()=>{
  const {backedScore}=await import('./support/async-measures/performance.js');
  const {createScoreEditor}=await import('../../src/score/editor.js');
  const document=backedScore(await fixture('async12'),kind),before=JSON.parse(JSON.stringify(document));
  await projectXmlPlayback(document,'P1',new Set(document.bindings.map(binding=>binding.noteId)));
  assert.deepEqual(document,before);
  const editor=await createScoreEditor(document),after=(await editor.apply([{type:'insert-measures',partId:'P2',beforeMeasureIndex:1,staff:1}],0)).document;
  const source=after.groups[0]!;
  const endpoints=source.kind==='clip'?source.sources.map(note=>[note.pitch,note.startTime,Number((note.startTime+note.duration).toFixed(8))]):performanceNotes(source.performance).map(note=>[note.pitch,note.startTick/100,note.endTick/100]);
  assert.deepEqual(endpoints,[[60,.01,7.02],[60,7.01,11.02],[60,11.01,15.02],[62,.01,3.02],[62,6.01,9.02],[62,9.01,12.02],[62,12.01,15.02]]);
  if(source.kind==='midi')assert.deepEqual(source.performance.tracks.flatMap(track=>track.events.filter(event=>event.kind==='channel'&&(event.status&0xf0)===0xb0).map(event=>event.tick)),[600,600]);
  assert.deepEqual((await editor.undo(1)).xml,document.xml);assert.deepEqual((await editor.redo(2) as typeof after).groups,after.groups);
  const edited=(await editor.apply([{type:'set-duration',noteIds:['P2n1'],duration:{value:'quarter',dots:0}}],3)).document;
  const changed=edited.groups[0]!;
  const end=changed.kind==='clip'?changed.sources.find(note=>note.pitch===62&&note.startTime===6.01)!:performanceNotes(changed.performance).find(note=>note.pitch===62&&note.startTick===601)!;
  assert.ok('duration' in end?Math.abs(end.duration-1.01)<1e-12:end.endTick===702);
});

test('shared-gap preview describes the exact target and writer preserves unselected source raw',async()=>{
  const {backedScore}=await import('./support/async-measures/performance.js');
  const {createScoreEditor}=await import('../../src/score/editor.js');
  const {indexMusicXml}=await import('../../src/score/index.js');const {parseMusicXml}=await import('../../src/score/xml.js');
  const {projectEventTransform}=await import('../../src/score/event-transform-preview.js');
  const document=backedScore(await fixture('aligned'),'clip');
  const command={type:'transform-events' as const,mode:'move' as const,noteIds:['P2n1'],anchorNoteId:'P2n1',target:{partId:'P2',sharedAt:'3'},lanes:[{from:{partId:'P2',voice:'1',staff:1},to:{partId:'P2',voice:'2',staff:1}}]};
  const preview=projectEventTransform(indexMusicXml(parseMusicXml(document.xml)),command);
  assert.deepEqual(preview.anchor.position,{kind:'shared',partId:'P2',staff:1,voice:'2',sharedAt:'3',gap:{start:'2',end:'4'}});
  const result=(await (await createScoreEditor(document)).apply([command],0)).document;
  if(result.groups[0]!.kind!=='clip'||document.groups[0]!.kind!=='clip')throw Error();
  assert.deepEqual(result.groups[0]!.sources.slice(0,-1),document.groups[0]!.sources.slice(0,-1));
  assert.equal(result.groups[0]!.sources.at(-1)!.startTime,3.01);
});

test('a jump truncates outgoing sound ties and starts a fresh tied occurrence',async()=>{
  let xml=await fixture('repeat6');
  for(const id of ['P1n0','P1n1'])xml=xml.replace(new RegExp(`(<note id="${id}"[^]*?<duration>4</duration>)`),'$1<tie type="start"/>');
  for(const id of ['P1n1','P1n2'])xml=xml.replace(new RegExp(`(<note id="${id}"[^]*?<duration>4</duration>)`),'$1<tie type="stop"/>');
  const result=await projectXmlPlayback(importScoreDocument(xml),'P1',new Set());
  assert.deepEqual(result.map(note=>[note.start.valueOf(),note.end.valueOf()]),[[0,6],[6,18]]);
});

test('physical pass conditions reach offset controls while retaining terminal controls after scoreEnd',async()=>{
  const {parseMidi}=await import('midi-file');
  const xml=(await fixture('repeat6')).replace('<beats>3</beats>','<beats>4</beats>').replace('<part id="P2"><measure number="start">','<part id="P2"><measure number="start"><sound tempo="90" time-only="2"><offset>7</offset></sound>');
  const midi=parseMidi(await exportScoreMidi(importScoreDocument(xml))),ppq=midi.header.ticksPerBeat!;
  const tempos=midi.tracks.flatMap(track=>{let tick=0;return track.flatMap(event=>{tick+=event.deltaTime;return event.type==='setTempo'&&event.microsecondsPerBeat===666667?[tick/ppq]:[];});});
  assert.deepEqual(tempos,[13]);
  const aligned=(await fixture('aligned')).replace('</measure></part><part id="P2">','<sound tempo="90"><offset>1</offset></sound></measure></part><part id="P2">');
  const tail=parseMidi(await exportScoreMidi(importScoreDocument(aligned)));let tick=0;
  assert.ok(tail.tracks[0]!.some(event=>{tick+=event.deltaTime;return event.type==='setTempo'&&event.microsecondsPerBeat===666667&&tick/(tail.header.ticksPerBeat!)===9;}));
});

test('notes projection consumes arbitrary native meter while the SMF exporter checks its conductor',async()=>{
  const xml=(await fixture('async12')).replace('<beat-type>4</beat-type>','<beat-type>3</beat-type>');
  assert.equal((await projectXmlPlayback(importScoreDocument(xml),'P1',new Set())).length,3);
  await assert.rejects(exportScoreMidi(importScoreDocument(xml)),/meter/);
});

test('jumping inside an active note restores destination dynamics and applies onset offsets once',async()=>{
  let xml=await fixture('async12');
  xml=xml.replace('<measure number="P2-2" non-controlling="yes">','<measure number="P2-2" non-controlling="yes"><barline location="left"><repeat direction="forward"/></barline>');
  xml=xml.replace('<duration>3</duration><voice>1</voice><type>half</type><dot/></note></measure></part></score-partwise>','<duration>3</duration><voice>1</voice><type>half</type><dot/></note><barline location="right"><repeat direction="backward"/></barline></measure></part></score-partwise>');
  xml=xml.replace('<measure number="P1-1" non-controlling="yes">','<measure number="P1-1" non-controlling="yes"><sound dynamics="100"><offset>1</offset></sound>').replace('<note id="P1n1">','<note id="P1n1" attack="1">');
  const notes=await projectXmlPlayback(importScoreDocument(xml),'P1',new Set());
  assert.deepEqual(notes.map(note=>[note.start.valueOf(),note.end.valueOf(),note.velocity]),[[0,4,80],[5,8,80],[8,12,90],[12,14,90],[14,18,90]]);
});

test('duration extension keeps its shared onset when an earlier part gap becomes concrete',async()=>{
  const {backedScore}=await import('./support/async-measures/performance.js');const {createScoreEditor}=await import('../../src/score/editor.js');
  const document=backedScore(await fixture('aligned'),'clip');
  const result=(await (await createScoreEditor(document)).apply([{type:'set-duration',noteIds:['P2n1'],duration:{value:'breve',dots:0}}],0)).document;
  if(result.groups[0]!.kind!=='clip')throw Error();
  const note=result.groups[0]!.sources.at(-1)!;assert.equal(note.startTime,4.01);assert.equal(note.duration,8.01);
  if(document.groups[0]!.kind!=='clip')throw Error();assert.deepEqual(result.groups[0]!.sources.slice(0,2),document.groups[0]!.sources.slice(0,2));
});

test('clipboard preserves simultaneous shared origins and rebases untouched destination sources',async()=>{
  const {backedScore}=await import('./support/async-measures/performance.js');const {createScoreEditor}=await import('../../src/score/editor.js');
  const {parseScoreClipboard}=await import('../../src/score/clipboard-validation.js');
  const document=backedScore(await fixture('aligned'),'clip'),editor=await createScoreEditor(document);
  const text=editor.prepareClipboard(['P1n1','P2n1'],'P1n1',0).text,fragment=parseScoreClipboard(text);
  assert.deepEqual(fragment.events.map(event=>event.segments[0]!.at),['0','0']);
  const initial = await exportScoreMidi(document);
  const paste = (passage:string) => editor.pasteClipboard(passage, {partId:'P1',sharedAt:'0',voice:'2',staff:1},
    parseScoreClipboard(passage).lanes.map((lane,i)=>({lane:lane.id,to:{partId:i===0?'P1':'P2',voice:'2',staff:1}})), 0);
  await assert.rejects(paste(text), /same-pitch note identities/);
  assert.deepEqual(editor.snapshot(), document);
  assert.equal(editor.canUndo, false);
  assert.deepEqual(await exportScoreMidi(editor.snapshot()), initial);

  const source = await createScoreEditor(document);
  await source.apply([{type:'set-pitch',noteId:'P1n1',pitch:{step:'E',octave:4}},
    {type:'set-pitch',noteId:'P2n1',pitch:{step:'F',octave:4}}], 0);
  const result = (await paste(source.prepareClipboard(['P1n1','P2n1'], 'P1n1', 1).text)).document;
  const midi = parseMidiPerformance(await exportScoreMidi(result));
  const pasted = performanceNotes(midi).filter(note => note.pitch === 64 || note.pitch === 65).sort((a,b) => a.pitch-b.pitch);
  assert.deepEqual(pasted.map(n => [n.pitch,n.startTick/midi.ticksPerQuarterNote,n.endTick/midi.ticksPerQuarterNote]),
    [[64,.01,4.02], [65,.01,4.02]]);
  if(result.groups[0]!.kind!=='clip'||document.groups[0]!.kind!=='clip'||result.groups[1]!.kind!=='clip')throw Error();
  assert.deepEqual(result.groups[0]!.sources,document.groups[0]!.sources);
  assert.deepEqual(result.groups[1]!.sources.map(note=>[note.startTime,note.duration]),[[.01,4.01],[.01,4.01]]);
  const first=editor.snapshot();const changed=(await editor.apply([{type:'set-duration',noteIds:['P2n1'],duration:{value:'half',dots:0}}],1)).document;
  if(changed.groups[0]!.kind!=='clip')throw Error();assert.equal(changed.groups[0]!.sources.at(-1)!.startTime,4.01);
  assert.equal((await editor.undo(2)).xml,first.xml);
});

test('numeric insertion preserves the selected position among zero-length controlling measures',()=>{
  const xml='<score-partwise version="4.0"><part-list><score-part id="P"><part-name>P</part-name></score-part></part-list><part id="P"><measure number="A"><attributes><divisions>1</divisions><time><senza-misura/></time></attributes><forward><duration>3</duration></forward></measure><measure number="Z1"/><measure number="Z2"/><measure number="B"><forward><duration>2</duration></forward></measure></part></score-partwise>';
  return import('../../src/score/editor.js').then(async({createScoreEditor})=>{
    const {indexMusicXml}=await import('../../src/score/index.js');const {parseMusicXml}=await import('../../src/score/xml.js');
    const result=await (await createScoreEditor(importScoreDocument(xml))).apply([{type:'insert-measures',partId:'P',staff:1,beforeMeasureIndex:2,durationBeats:'1'}],0);
    assert.equal(result.cursor!.measureIndex,2);
    const measures=indexMusicXml(parseMusicXml(result.document.xml)).measures;
    assert.deepEqual(measures.filter(measure=>['A','Z1','Z2','B'].includes(measure.element.getAttribute('number')!)).map(measure=>[measure.element.getAttribute('number'),measure.start.toFraction()]),[['A','0'],['Z1','3'],['Z2','4'],['B','4']]);
  });
});

test('numeric part-tail insertion follows its shared right barline and retains the original repeat',async()=>{
  const {createScoreEditor}=await import('../../src/score/editor.js');
  const {indexMusicXml}=await import('../../src/score/index.js');const {measureTimeline}=await import('../../src/score/measure-timeline.js');
  const {parseMusicXml,serializeMusicXml,child,appendElement}=await import('../../src/score/xml.js');
  const xml=parseMusicXml(await fixture('aligned')),note=xml.getElementById('P2n1')!;
  child(note,'duration')!.textContent='2';appendElement(appendElement(note.parentNode as import('@xmldom/xmldom').Element,'barline'),'repeat').setAttribute('direction','backward');
  const document=importScoreDocument(serializeMusicXml(xml));
  const before=await projectXmlPlayback(document,'P1',new Set());
  const result=(await (await createScoreEditor(document)).apply([{type:'insert-measures',partId:'P2',staff:1,beforeMeasureIndex:2}],0)).document;
  const clock=measureTimeline(indexMusicXml(parseMusicXml(result.xml)));
  assert.equal(clock.scoreEnd.toFraction(),'12');
  assert.deepEqual((await projectXmlPlayback(result,'P1',new Set())).map(note=>[note.start.toFraction(),note.end.toFraction()]),before.map(note=>[note.start.toFraction(),note.end.toFraction()]));
  assert.deepEqual(before.map(note=>[note.start.toFraction(),note.end.toFraction()]),[['0','4'],['4','8'],['8','12'],['12','16']]);
});

test('materializing a shared gap retains the original sound-tie pass condition',async()=>{
  const {createScoreEditor}=await import('../../src/score/editor.js');
  let xml=await fixture('aligned');
  xml=xml.replace(/(<note id="P2n0"[^]*?<duration>2<\/duration>)/,'$1<tie type="start" time-only="2"/>').replace(/(<note id="P2n1"[^]*?<duration>4<\/duration>)/,'$1<tie type="stop" time-only="2"/>');
  xml=xml.replace('</measure></part></score-partwise>','<barline><repeat direction="backward"/></barline></measure></part></score-partwise>');
  const result=(await (await createScoreEditor(importScoreDocument(xml))).apply([{type:'insert-measures',partId:'P2',staff:1,beforeMeasureIndex:1}],0)).document;
  assert.deepEqual((await projectXmlPlayback(result,'P2',new Set())).map(note=>[note.start.toFraction(),note.end.toFraction()]),[['0','2'],['8','12'],['12','24']]);
});

test('internal measure splitting retains chord carriers across whitespace and parallel voices',async()=>{
  const {createScoreEditor}=await import('../../src/score/editor.js');const {inspectScoreDocument}=await import('../../src/score/document.js');
  let xml=await fixture('async12');
  const first='<note id="P1n0"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type></note>';
  xml=xml.replace(first,first+'\n<!-- chord anchor -->\n<note id="P1chord"><chord/><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice></note><backup><duration>4</duration></backup><note id="P1voice2"><pitch><step>G</step><octave>3</octave></pitch><duration>4</duration><voice>2</voice></note>');
  const result=(await (await createScoreEditor(importScoreDocument(xml))).apply([{type:'insert-measures',partId:'P2',staff:1,beforeMeasureIndex:1}],0)).document;
  assert.ok(inspectScoreDocument(result).notes.filter(note=>note.partId==='P1'&&note.midiPitch===64).every(note=>note.chord));
  assert.deepEqual((await projectXmlPlayback(result,'P1',new Set())).filter(note=>note.pitch===64||note.pitch===55).map(note=>[note.pitch,note.start.toFraction(),note.end.toFraction()]),[[64,'0','7'],[55,'0','7']]);
});

for(const kind of ['clip','midi'] as const)test(`${kind} deletion preserves a surviving asynchronous short group and its original raw endpoints`,async()=>{
  const {backedScore}=await import('./support/async-measures/performance.js');const {createScoreEditor}=await import('../../src/score/editor.js');
  let xml=(await fixture('rejoin')).replace('<beats>3</beats>','<beats>4</beats>');
  xml=xml.replace(/(<note id="P2n0"[^]*?<duration>)3(<\/duration>)/,'$12$2');
  const document=backedScore(xml,kind),source=document.groups[0]!;
  const before=source.kind==='clip'?source.sources.filter(note=>note.pitch===62):performanceNotes(source.performance).filter(note=>note.pitch===62);
  const after=(await (await createScoreEditor(document)).apply([{type:'delete-part',partId:'P1'}],0)).document;
  const group=after.groups[0]!;
  assert.deepEqual(group.kind==='clip'?group.sources:performanceNotes(group.performance),before);
  const projected=await projectXmlPlayback(importScoreDocument(after.xml),'P2',new Set());
  assert.deepEqual(projected.map(note=>note.start.toFraction()),['0','2','5','8','12','16']);
});
