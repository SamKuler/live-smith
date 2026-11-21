import assert from 'node:assert/strict';
import test from 'node:test';
import { writeMidi } from 'midi-file';
import { Buffer } from 'node:buffer';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { importMidiScore } from '../../src/score/midi.js';
import { parseMidiPerformance, performanceNotes } from '../../src/score/midi-performance.js';
import { child, childElements, parseMusicXml, serializeMusicXml } from '../../src/score/xml.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { scorePerformanceView } from '../../src/score/performance-groups.js';
import { projectLinkedClip } from '../../src/score/linked-clip-projection.js';
import { clipBacking } from './support/performance.js';
import { contextAt, indexMusicXml } from '../../src/score/index.js';
import Fraction from 'fraction.js';
import { measureDeclarations, completeMeterDuration } from '../../src/score/measure-declarations.js';
import { notationPosition, performancePosition } from '../../src/score/annotation-time.js';
import { clipEndpointResiduals } from '../../src/score/clip-validation.js';

function declarations(xml:string) {
  const index=indexMusicXml(parseMusicXml(xml));
  return index.measures.flatMap(measure=>measure.entries.flatMap(entry=>entry.node.nodeType===1&&(entry.node as import('@xmldom/xmldom').Element).localName==='attributes'
    ? childElements(entry.node).filter(element=>['key','time','staves','clef','staff-details','transpose'].includes(element.localName!)).map(element=>({part:measure.partId,at:measure.start.add(entry.before).toFraction(),name:element.localName,id:element.getAttribute('id'),staff:element.getAttribute('number')})) : []));
}

async function played(xml: string) {
  const midi=parseMidiPerformance(await exportScoreMidi(importScoreDocument(xml)));
  return performanceNotes(midi).map(value=>[value.pitch,value.startTick/midi.ticksPerQuarterNote,value.endTick/midi.ticksPerQuarterNote]);
}

const score = (body: string) => `<score-partwise version="4.0"><part-list><score-part id="P"><part-name>P</part-name></score-part></part-list><part id="P">${body}</part></score-partwise>`;
const attributes = '<attributes><divisions>1</divisions><time><beats>3</beats><beat-type>4</beat-type></time></attributes>';
const note = (id: string, duration: number, extra = '') => `<note id="${id}"><pitch><step>C</step><octave>4</octave></pitch><duration>${duration}</duration>${extra}<voice>1</voice></note>`;
const insert = { type: 'insert-measures' as const, partId: 'P', staff: 1, beforeMeasureIndex: 1, count: 1 };

test('inserts a complete meter after a pickup, preserves identities and commits one reversible batch', async () => {
  const original = importScoreDocument(score(`<measure number="0" implicit="yes">${attributes}${note('pickup',1)}</measure><measure number="1" text="A">${note('next',3)}</measure>`));
  const editor = await createScoreEditor(original), result = await editor.apply([insert], 0);
  assert.equal(result.document.revision, 1); assert.deepEqual(result.selection, []);
  assert.deepEqual(result.cursor, { partId: 'P', measureIndex: 1, offset: '0', voice: '1', staff: 1 });
  assert.deepEqual(inspectScoreDocument(result.document).notes.filter(value => value.kind === 'pitched').map(value => [value.id,value.at,value.duration]), [['pickup','0','1'],['next','4','3']]);
  const measures = childElements(child(parseMusicXml(result.document.xml).documentElement!, 'part')!, 'measure');
  assert.equal(measures[2]!.getAttribute('number'),'1'); assert.equal(measures[2]!.getAttribute('text'),'A'); assert.equal(measures[1]!.getAttribute('implicit'),'no');
  assert.equal((await editor.undo(1)).xml,original.xml); assert.equal((await editor.redo(2)).xml,result.document.xml);
  const state = editor.snapshot(); await assert.rejects(async () => await editor.apply([insert,{...insert,partId:'missing'}],3)); assert.deepEqual(editor.snapshot(),state);
});

test('extends a crossing sustained event through the inserted measures without repeating onset expression', async () => {
  const original = importScoreDocument(score(`<measure number="1">${attributes}${note('head',3,'<tie type="start"/>').replace('</note>','<lyric><text>one</text></lyric></note>')}</measure><measure number="2">${note('tail',3,'<tie type="stop"/>')}</measure>`));
  const editor=await createScoreEditor(original), result=(await editor.apply([insert],0)).document;
  const midi=parseMidiPerformance(await exportScoreMidi(result));
  assert.deepEqual(performanceNotes(midi).map(value=>[value.startTick/midi.ticksPerQuarterNote,value.endTick/midi.ticksPerQuarterNote]),[[0,9]]);
  const index=inspectScoreDocument(result); assert.ok(index.notes.some(value=>value.id==='head')); assert.ok(index.notes.some(value=>value.id==='tail'));
  assert.equal(parseMusicXml(result.xml).getElementsByTagName('lyric').length,1);
});

test('MIDI source notes, residuals and non-note payloads move by the same interval', async () => {
  const bytes=Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[[
    {type:'timeSignature',deltaTime:0,numerator:3,denominator:4,metronome:24,thirtyseconds:8},
    {type:'noteOn',deltaTime:3,channel:0,noteNumber:60,velocity:89},
    {type:'noteOff',deltaTime:480,channel:0,noteNumber:60,velocity:43},
    {type:'controller',deltaTime:957,channel:0,controllerType:64,value:127},
    {type:'programChange',deltaTime:0,channel:0,programNumber:8},
    {type:'sysEx',deltaTime:0,data:[1,2,3]},
    {type:'noteOn',deltaTime:3,channel:0,noteNumber:62,velocity:91},
    {type:'noteOff',deltaTime:480,channel:0,noteNumber:62,velocity:44},
    {type:'endOfTrack',deltaTime:957},
  ]]}));
  const imported=(await importMidiScore(bytes,{title:'Insert',grid:'1/16'})).document, editor=await createScoreEditor(imported);
  const index=inspectScoreDocument(imported), partId=index.parts[0]!.id, later=index.notes.find(value=>value.midiPitch===62)!;
  const result=(await editor.apply([{...insert,partId},{type:'set-duration',noteIds:[later.id],duration:{value:'half',dots:0}}],0)).document;
  if(result.version!==2||result.groups[0]!.kind!=='midi') throw Error('Missing source');
  const group=result.groups[0]!;
  assert.deepEqual(performanceNotes(group.performance).map(value=>[value.startTick,value.endTick,value.velocity,value.releaseVelocity]),[[3,483,89,43],[2883,3843,91,44]]);
  const old=imported.midi!.performance.tracks[0]!.events, moved=group.performance.tracks[0]!.events;
  for(const event of old.filter(value=>value.tick===1440)) assert.deepEqual(moved.find(value=>value.id===event.id),{...event,tick:2880});
  assert.deepEqual(group.endpointResiduals.map(value=>[value.startTicks,value.endTicks]),[['3','3'],['3','3']]);
  assert.deepEqual(await editor.undo(1),{...imported,revision:2});assert.deepEqual(await editor.redo(2),{...result,revision:3});
});

test('Clip boundary ownership preserves expressive residuals and complete linked note properties', async () => {
  const notes=[{pitch:60,startTime:3.01,duration:2.03,velocity:91,releaseVelocity:42,probability:0.7,velocityDeviation:2,muted:true},{pitch:62,startTime:2.01,duration:2.01},{pitch:64,startTime:3.98,duration:1.03}];
  const original=(await importClipScore(notes,{title:'Clip',sourceEndBeat:8,grid:'1/16'})).document;
  const partId=inspectScoreDocument(original).parts[0]!.id,editor=await createScoreEditor(original),before=clipBacking(original);
  const after=await editor.apply([{...insert,partId,voice:'5'}],0);
  assert.equal(after.cursor!.voice,'5');
  const backing=clipBacking(after.document);
  assert.deepEqual(backing.sources.map(value=>[value.startTime,value.duration]),[[3.01,6.03],[2.01,2.01],[7.98,1.03]]);
  assert.deepEqual(backing.endpointResiduals,before.endpointResiduals);
  const grouped=scorePerformanceView(after.document),projected=await projectLinkedClip(grouped,grouped.groups[0]!.id,partId);
  assert.equal(projected[0]!.probability,0.7);assert.equal(projected[0]!.releaseVelocity,42);assert.equal(projected[0]!.muted,true);
  assert.deepEqual(clipBacking(await editor.undo(1)),before);assert.deepEqual(clipBacking(await editor.redo(2)),backing);
});

test('staff-specific native meters and declarations resume after a shared inserted interval', async () => {
  const native='<attributes><divisions>1</divisions><key number="1"><fifths>2</fifths></key><key number="2"><fifths>-2</fifths></key><time number="1"><beats>3</beats><beat-type>4</beat-type></time><time number="2"><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>TAB</sign><line>5</line></clef><transpose number="2"><chromatic>-12</chromatic></transpose></attributes>';
  const original=importScoreDocument(score(`<measure number="1">${native}<forward><duration>4</duration></forward></measure><measure number="2"><forward><duration>4</duration></forward></measure>`));
  const after=(await (await createScoreEditor(original)).apply([insert],0)).document,index=indexMusicXml(parseMusicXml(after.xml));
  assert.deepEqual([1,2].map(staff=>completeMeterDuration(measureDeclarations(index.measures,1,true).time(staff))!.toFraction()),['3','3']);
  const restored=measureDeclarations(index.measures,2,true);
  assert.deepEqual([1,2].map(staff=>completeMeterDuration(restored.time(staff))!.toFraction()),['3','4']);
  assert.equal(child(restored.values.get('key:2')!,'fifths')!.textContent,'-2');assert.equal(child(restored.values.get('transpose:2')!,'chromatic')!.textContent,'-12');
});

test('conditional ties only sustain in their actual repeat pass', async () => {
  const source=score(`<measure number="1">${attributes}<barline location="left"><repeat direction="forward"/></barline>${note('head',3,'<tie type="start" time-only="2"/>')}</measure><measure number="2">${note('tail',3,'<tie type="stop" time-only="2"/>')}<barline><repeat direction="backward"/></barline></measure>`);
  const after=(await (await createScoreEditor(importScoreDocument(source))).apply([insert],0)).document;
  assert.deepEqual(await played(after.xml),[[60,0,3],[60,6,9],[60,9,18]]);
});

test('free-meter insertion quantizes one MIDI delta and retains it through later duration changes', async () => {
  const bytes=Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:100},tracks:[[{type:'noteOn',deltaTime:400,channel:0,noteNumber:60,velocity:80},{type:'noteOff',deltaTime:100,channel:0,noteNumber:60,velocity:64},{type:'endOfTrack',deltaTime:300}]]}));
  const original=(await importMidiScore(bytes,{title:'Grid',grid:'1/16'})).document;
  original.xml=original.xml.replace(/(<time\b[^>]*>)[\s\S]*?<\/time>/u,'$1<senza-misura/></time>');
  const partId=inspectScoreDocument(original).parts[0]!.id,n=inspectScoreDocument(original).notes.find(value=>value.kind==='pitched')!,editor=await createScoreEditor(original);
  const after=(await editor.apply([{...insert,partId,durationBeats:'1/3'},{type:'set-duration',noteIds:[n.id],duration:{value:'half',dots:0}}],0)).document;
  if(after.version!==2||after.groups[0]!.kind!=='midi')throw Error();
  assert.deepEqual(performanceNotes(after.groups[0]!.performance).map(value=>[value.startTick,value.endTick]),[[433,633]]);
  assert.deepEqual(after.groups[0]!.endpointResiduals.map(value=>[value.startTicks,value.endTicks]),[['-1/3','-1/3']]);
});

test('borrowing groups follow their original host and make-time remains a separate playback insertion', async () => {
  for(const [timing,expected] of [
    ['steal-time-previous="25"',[[60,0,2.25],[62,2.25,3],[60,6,9]]],
    ['steal-time-following="25"',[[60,0,3],[62,6,6.75],[60,6.75,9]]],
    ['steal-time-previous="25" steal-time-following="25"',[[60,0,3],[62,5.25,6.75],[60,6.75,9]]],
    ['make-time="1"',[[60,0,3],[62,6,7],[60,7,10]]],
  ] as const) {
    const xml=score(`<measure number="1">${attributes}${note('prev',3)}</measure><measure number="2"><note id="grace"><grace ${timing}/><pitch><step>D</step><octave>4</octave></pitch><voice>1</voice><type>eighth</type></note>${note('main',3)}</measure>`);
    const result=(await (await createScoreEditor(importScoreDocument(xml))).apply([insert],0)).document;
    assert.deepEqual(await played(result.xml),expected,timing);
  }
});

test('single-part non-controlling origin remains writable and multipart missing origins fail atomically', async () => {
  const aligned=score(`<measure number="1" non-controlling="yes">${attributes}${note('a',3)}</measure><measure number="2" non-controlling="yes">${note('b',3)}</measure>`);
  assert.doesNotThrow(async ()=>await (await createScoreEditor(importScoreDocument(aligned))).apply([insert],0));
  const async=aligned.replace('</part-list>','<score-part id="Q"><part-name>Q</part-name></score-part></part-list>').replace('</score-partwise>',`<part id="Q"><measure number="1">${attributes}<forward><duration>4</duration></forward></measure><measure number="2"><forward><duration>4</duration></forward></measure></part></score-partwise>`);
  const editor=await createScoreEditor(importScoreDocument(async));await assert.rejects(async ()=>await editor.apply([insert],0),/Part P, measure 1/);assert.equal(editor.canUndo,false);
});

test('directions map display and sound offsets independently across either side of the boundary', async () => {
  const source=score(`<measure number="1">${attributes}<direction id="pos"><direction-type><words>later</words></direction-type><offset>1</offset><sound tempo="90"><offset>4</offset></sound></direction>${note('a',3)}</measure><measure number="2"><direction id="neg"><direction-type><words>earlier</words></direction-type><offset>-1</offset><sound tempo="120"><offset>-1</offset></sound></direction>${note('b',3)}</measure>`);
  const after=(await (await createScoreEditor(importScoreDocument(source))).apply([insert],0)).document,index=indexMusicXml(parseMusicXml(after.xml));
  const positions=index.measures.flatMap(measure=>measure.entries.flatMap(entry=>{
    if(entry.node.nodeType!==1)return [];const owner=entry.node as import('@xmldom/xmldom').Element;if(owner.localName!=='direction')return [];
    const base=measure.start.add(entry.before);return [[owner.getAttribute('id'),notationPosition(owner,base,entry.divisions).toFraction(),performancePosition(child(owner,'sound')!,base,entry.divisions,owner).toFraction()]];
  }));
  assert.deepEqual(positions,[['pos','1','7'],['neg','2','2']]);
  const midi=parseMidiPerformance(await exportScoreMidi(after)),tempos=midi.tracks.flatMap(track=>track.events).filter(event=>event.kind==='meta'&&event.metaType===0x51);
  assert.ok(tempos.some(event=>event.tick/midi.ticksPerQuarterNote===7));assert.ok(tempos.some(event=>event.tick/midi.ticksPerQuarterNote===2));
});

test('short parts and missing tails are aligned without moving their existing raw source', async () => {
  const source=score(`<measure number="1">${attributes}${note('a',1)}</measure><measure number="2">${note('b',1)}</measure>`).replace('</part-list>','<score-part id="Q"><part-name>Q</part-name></score-part></part-list>').replace('</score-partwise>',`<part id="Q"><measure number="1">${attributes}<forward><duration>3</duration></forward></measure></part></score-partwise>`);
  const after=(await (await createScoreEditor(importScoreDocument(source))).apply([{...insert,beforeMeasureIndex:2}],0)).document;
  assert.deepEqual(await played(after.xml),[[60,0,1],[60,3,4]]);
  assert.deepEqual(inspectScoreDocument(after).parts.map(part=>part.measures.map(measure=>measure.duration)),[['3','1','3'],['3','1','3']]);
});

test('prefix insertion retains necessary initialization and append extends EOT while preserving source payload order', async () => {
  const bytes=Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[[
    {type:'setTempo',deltaTime:0,microsecondsPerBeat:666667},{type:'timeSignature',deltaTime:0,numerator:3,denominator:4,metronome:24,thirtyseconds:8},
    {type:'programChange',deltaTime:0,channel:0,programNumber:19},{type:'controller',deltaTime:0,channel:0,controllerType:7,value:91},{type:'sysEx',deltaTime:0,data:[1,2,3]},
    {type:'noteOn',deltaTime:0,channel:0,noteNumber:60,velocity:80},{type:'controller',deltaTime:480,channel:0,controllerType:64,value:127},
    {type:'noteOff',deltaTime:0,channel:0,noteNumber:60,velocity:64},{type:'endOfTrack',deltaTime:960},
  ]]}));
  const initial=(await importMidiScore(bytes,{title:'Prefix',grid:'1/16'})).document,partId=inspectScoreDocument(initial).parts[0]!.id,editor=await createScoreEditor(initial);
  const prefixed=(await editor.apply([{...insert,partId,beforeMeasureIndex:0}],0)).document;
  if(prefixed.version!==2||prefixed.groups[0]!.kind!=='midi')throw Error();const track=prefixed.groups[0]!.performance.tracks[0]!,original=initial.midi!.performance.tracks[0]!;
  assert.deepEqual(track.events.filter(event=>original.events.some(old=>old.id===event.id)),original.events.map(event=>({...event,tick:event.tick+1440})));
  assert.equal(track.events.filter(event=>event.tick===0).length,4);
  assert.deepEqual(track.events.filter(event=>event.tick===1920).map(event=>event.kind==='channel'?event.status&0xf0:0),[0xb0,0x80]);
  const appended=(await editor.apply([{...insert,partId,beforeMeasureIndex:2,count:2}],1)).document;
  if(appended.version!==2||appended.groups[0]!.kind!=='midi')throw Error();
  assert.equal(appended.groups[0]!.performance.tracks[0]!.events.at(-1)!.tick,5760);
  const output=parseMidiPerformance(await exportScoreMidi(appended));assert.equal(Math.max(...output.tracks.flatMap(track=>track.events).map(event=>event.tick))/output.ticksPerQuarterNote,12);
  assert.ok(output.tracks.flatMap(track=>track.events).some(event=>event.kind==='sysex'&&event.dataBase64===Buffer.from([1,2,3]).toString('base64')));
});

test('free-meter fractional intervals remap an offset without losing exact divisions', async () => {
  const source=score(`<measure number="1"><attributes><divisions>1</divisions><time><senza-misura/></time></attributes><direction><direction-type><words>later</words></direction-type><offset>4</offset></direction>${note('a',3)}</measure><measure number="2">${note('b',3)}</measure>`);
  const result=(await (await createScoreEditor(importScoreDocument(source))).apply([{...insert,durationBeats:'1/3'}],0)).document;
  const index=indexMusicXml(parseMusicXml(result.xml)),measure=index.measures[0]!,entry=measure.entries.find(value=>value.node.nodeType===1&&(value.node as import('@xmldom/xmldom').Element).localName==='direction')!;
  assert.equal(notationPosition(entry.node as import('@xmldom/xmldom').Element,entry.before,entry.divisions).toFraction(),'13/3');
});

test('prefix XML initialization preserves its effective tempo and conditional controls',async()=>{
  const xml=score(`<measure number="1">${attributes}<direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>90</per-minute></metronome></direction-type><sound tempo="90" damper-pedal="yes"/></direction>${note('a',3)}</measure>`);
  const result=(await (await createScoreEditor(importScoreDocument(xml))).apply([{...insert,beforeMeasureIndex:0}],0)).document,midi=parseMidiPerformance(await exportScoreMidi(result));
  const atZero=midi.tracks.flatMap(track=>track.events).filter(event=>event.tick===0);
  assert.ok(atZero.some(event=>event.kind==='meta'&&event.metaType===0x51&&Buffer.from(event.dataBase64,'base64').readUIntBE(0,3)===666667));
  assert.ok(atZero.some(event=>event.kind==='channel'&&(event.status&0xf0)===0xb0&&event.data[0]===64&&event.data[1]===127));
});

test('short-part padding changes local residuals while insertion alone moves the raw Clip clock',async()=>{
  const initial=(await importClipScore([{pitch:64,startTime:4.05,duration:1}],{title:'Short',sourceEndBeat:8,grid:'1/16'})).document,partId=inspectScoreDocument(initial).parts[0]!.id;
  const extended=(await (await createScoreEditor(initial)).apply([{type:'add-part',partId:'Q',name:'Q',clef:'treble',referencePartId:partId}],0)).document;
  if(extended.version!==2||extended.groups[0]!.kind!=='clip')throw Error();
  const dom=parseMusicXml(extended.xml),first=childElements(childElements(dom.documentElement!,'part').find(part=>part.getAttribute('id')===partId)!,'measure')[0]!;
  for(const element of childElements(first,'note'))child(element,'duration')!.textContent=String(Number(child(child(first,'attributes')!,'divisions')!.textContent));
  extended.xml=serializeMusicXml(dom);const group=extended.groups[0]!;
  group.endpointResiduals=clipEndpointResiduals({...group,partId:'',bindings:extended.bindings.map(value=>({noteId:value.noteId,sourceIds:[value.source.sourceId]}))},indexMusicXml(dom));
  const editor=await createScoreEditor(extended),id=inspectScoreDocument(extended).notes.find(value=>value.kind==='pitched')!.id;
  const result=(await editor.apply([{...insert,partId},{type:'set-duration',noteIds:[id],duration:{value:'half',dots:0}}],1)).document;
  assert.equal(clipBacking(result).sources[0]!.startTime,8.05);assert.equal(clipBacking(result).sources[0]!.duration,2);
  assert.deepEqual(clipBacking(result).endpointResiduals.map(value=>[value.startBeats,value.endBeats]),[['1/20','1/20']]);
});

test('source-bound unison sustains retain distinct occurrences and closed bindings',async()=>{
  const initial=(await importClipScore([{pitch:60,startTime:0,duration:8},{pitch:60,startTime:0,duration:8}],{title:'Unison',sourceEndBeat:8,grid:'1/16'})).document;
  initial.xml=initial.xml.replace(/<voice>2<\/voice>/gu,'<voice>1</voice>');
  const partId=inspectScoreDocument(initial).parts[0]!.id,before=clipBacking(initial),result=(await (await createScoreEditor(initial)).apply([{...insert,partId}],0)).document,after=clipBacking(result);
  assert.deepEqual(after.sources,before.sources.map(source=>({...source,duration:12})));
  for(const source of after.sources)assert.equal(after.bindings.filter(binding=>binding.sourceIds.includes(source.id)).length,3);
});

test('inserted measures retain repeat membership and leave an appended interval outside the ending',async()=>{
  const xml=score(`<measure number="1">${attributes}<barline location="left"><repeat direction="forward"/></barline>${note('a',3)}</measure><measure number="2"><barline location="left"><ending number="1" type="start"/></barline>${note('b',3)}<barline><ending number="1" type="stop"/><repeat direction="backward"/></barline></measure><measure number="3"><barline location="left"><ending number="2" type="start"/></barline>${note('c',3)}<barline><ending number="2" type="stop"/></barline></measure>`);
  const original=importScoreDocument(xml),editor=await createScoreEditor(original),after=(await editor.apply([insert],0)).document;
  assert.deepEqual(await played(after.xml),[[60,0,3],[60,6,9],[60,9,12],[60,15,18]]);
  const appended=(await editor.apply([{...insert,beforeMeasureIndex:4}],1)).document;
  assert.deepEqual(await played(appended.xml),await played(after.xml));
});

test('sequential rational Clip insertions consume persistent exact residuals before converting doubles',async()=>{
  const original=(await importClipScore([{pitch:60,startTime:0,duration:1}],{title:'Thirds',sourceEndBeat:4,grid:'1/16'})).document;
  original.xml=original.xml.replace(/(<time\b[^>]*>)[\s\S]*?<\/time>/u,'$1<senza-misura/></time>');
  const partId=inspectScoreDocument(original).parts[0]!.id,command={...insert,partId,beforeMeasureIndex:0,durationBeats:'1/3'},editor=await createScoreEditor(original);
  const result=(await editor.apply([command,command,command],0)).document;
  assert.equal(clipBacking(result).sources[0]!.startTime,1);assert.equal(clipBacking(result).sources[0]!.duration,1);
});

test('visual-only ties retain endpoint identities without creating an extra played note',async()=>{
  const xml=score(`<measure number="1">${attributes}${note('a',3).replace('</note>','<notations><tied type="start"/></notations></note>')}</measure><measure number="2">${note('b',3).replace('</note>','<notations><tied type="stop"/></notations></note>')}</measure>`);
  assert.deepEqual(await played(xml),[[60,0,3],[60,3,6]]);
  const result=(await (await createScoreEditor(importScoreDocument(xml))).apply([insert],0)).document;
  assert.deepEqual(await played(result.xml),[[60,0,3],[60,6,9]]);
  assert.deepEqual(inspectScoreDocument(result).notes.filter(value=>value.kind==='pitched').map(value=>value.id),['a','b']);
});

test('missing zero-length tail measures preserve the existing shared clock before insertion',async ()=>{
  const xml=score(`<measure number="1">${attributes}${note('a',3)}</measure><measure number="2"><attributes><time><senza-misura/></time></attributes></measure>`)
    .replace('</part-list>','<score-part id="Q"><part-name>Q</part-name></score-part></part-list>').replace('</score-partwise>',`<part id="Q"><measure number="1">${attributes}<forward><duration>3</duration></forward></measure></part></score-partwise>`);
  const result=(await (await createScoreEditor(importScoreDocument(xml))).apply([{...insert,beforeMeasureIndex:2,durationBeats:'1'}],0)).document;
  assert.deepEqual(inspectScoreDocument(result).parts.map(part=>part.measures.map(measure=>measure.duration)),[['3','0','1'],['3','0','1']]);
});

test('prefix insertion carries the resolved TAB tuning across partial native staff-detail patches',async ()=>{
  const strings=[['E',2],['A',2],['D',3],['G',3],['B',3],['E',4]].map(([step,octave],i)=>`<staff-tuning line="${i+1}"><tuning-step>${step}</tuning-step><tuning-octave>${octave}</tuning-octave></staff-tuning>`).join('');
  const xml=score(`<measure number="1">${attributes.replace('</attributes>',`<clef><sign>TAB</sign><line>5</line></clef><staff-details><staff-lines>6</staff-lines>${strings}</staff-details></attributes>`)}<attributes><staff-details><staff-tuning line="1"><tuning-step>F</tuning-step><tuning-octave>2</tuning-octave></staff-tuning></staff-details></attributes><forward><duration>3</duration></forward></measure>`);
  const initial=importScoreDocument(xml),before=indexMusicXml(parseMusicXml(initial.xml)),after=(await (await createScoreEditor(initial)).apply([{...insert,beforeMeasureIndex:0}],0)).document,index=indexMusicXml(parseMusicXml(after.xml));
  assert.deepEqual(contextAt(index.measures[0]!,new Fraction(0),1).tuning,contextAt(before.measures[0]!,new Fraction(0),1).tuning);
});

test('a multi-note grace group retains the shared previous donor and rhythmic weights',async()=>{
  const grace=(id:string,step:string,timing:string)=>`<note id="${id}"><grace ${timing}/><pitch><step>${step}</step><octave>4</octave></pitch><voice>1</voice><type>eighth</type></note>`;
  const xml=score(`<measure number="1">${attributes}${note('prev',3)}</measure><measure number="2">${grace('g1','D','steal-time-previous="25"')}${grace('g2','E','')}${note('main',3).replace('<step>C</step>','<step>F</step>')}</measure>`);
  assert.deepEqual(await played(xml),[[60,0,2.25],[62,2.25,2.625],[64,2.625,3],[65,3,6]]);
  const result=(await (await createScoreEditor(importScoreDocument(xml))).apply([insert],0)).document;
  assert.deepEqual(await played(result.xml),[[60,0,2.25],[62,2.25,2.625],[64,2.625,3],[65,6,9]]);
});

test('distributed previous and following declarations keep the complete grace group with its main note',async()=>{
  const xml=score(`<measure number="1">${attributes}${note('prev',3)}</measure><measure number="2"><note id="g1"><grace steal-time-previous="25"/><pitch><step>D</step><octave>4</octave></pitch><voice>1</voice><type>eighth</type></note><note id="g2"><grace steal-time-following="25"/><pitch><step>E</step><octave>4</octave></pitch><voice>1</voice><type>eighth</type></note>${note('main',3).replace('<step>C</step>','<step>F</step>')}</measure>`);
  assert.deepEqual(await played(xml),[[60,0,2.25],[62,2.25,3],[64,3,3.75],[65,3.75,6]]);
  const result=(await (await createScoreEditor(importScoreDocument(xml))).apply([insert],0)).document;
  assert.deepEqual(await played(result.xml),[[60,0,3],[62,5.25,6],[64,6,6.75],[65,6.75,9]]);
});

test('a grace chord and unequal segment weights move with a timing declaration on the final member',async()=>{
  const grace=(id:string,step:string,timing:string,type:string,chord=false)=>`<note id="${id}"><grace ${timing}/>${chord?'<chord/>':''}<pitch><step>${step}</step><octave>4</octave></pitch><voice>1</voice><type>${type}</type></note>`;
  const xml=score(`<measure number="1">${attributes}${note('prev',3)}</measure><measure number="2">${grace('g1','D','','quarter')}${grace('g2','F','','quarter',true)}${grace('g3','E','steal-time-previous="25"','eighth')}${note('main',3).replace('<step>C</step>','<step>G</step>')}</measure>`);
  assert.deepEqual(await played(xml),[[60,0,2.25],[62,2.25,2.75],[65,2.25,2.75],[64,2.75,3],[67,3,6]]);
  const result=(await (await createScoreEditor(importScoreDocument(xml))).apply([insert],0)).document;
  assert.deepEqual(await played(result.xml),[[60,0,2.25],[62,2.25,2.75],[65,2.25,2.75],[64,2.75,3],[67,6,9]]);
});

test('mutually exclusive grace members retain their pass-specific borrowing amounts',async()=>{
  const xml=score(`<measure number="1">${attributes}<barline location="left"><repeat direction="forward"/></barline>${note('prev',3)}</measure><measure number="2"><note id="g1" time-only="1"><grace steal-time-previous="25"/><pitch><step>D</step><octave>4</octave></pitch><voice>1</voice><type>eighth</type></note><note id="g2" time-only="2"><grace steal-time-previous="50"/><pitch><step>E</step><octave>4</octave></pitch><voice>1</voice><type>eighth</type></note>${note('main',3).replace('<step>C</step>','<step>F</step>')}<barline><repeat direction="backward"/></barline></measure>`);
  assert.deepEqual(await played(xml),[[60,0,2.25],[62,2.25,3],[65,3,6],[60,6,7.5],[64,7.5,9],[65,9,12]]);
  const result=(await (await createScoreEditor(importScoreDocument(xml))).apply([insert],0)).document;
  assert.deepEqual(await played(result.xml),[[60,0,2.25],[62,2.25,3],[65,6,9],[60,9,10.5],[64,10.5,12],[65,15,18]]);
});

test('a shared grace member partitions by actual pass and retains its authored annotation identity through undo',async()=>{
  const xml=score(`<measure number="1">${attributes}<barline location="left"><repeat direction="forward"/></barline>${note('prev',3)}</measure><measure number="2"><note id="g1" time-only="1"><grace steal-time-previous="25"/><pitch><step>D</step><octave>4</octave></pitch><voice>1</voice><type>eighth</type></note><note id="shared" dynamics="70" end-dynamics="55" attack="0.1" release="0.05"><grace/><pitch><step>E</step><octave>4</octave></pitch><voice>1</voice><type>eighth</type><notations><slur id="visual-start" type="start" number="1"/></notations><lyric id="verse"><text>eh</text></lyric></note><note id="g3" time-only="2"><grace steal-time-following="25"/><pitch><step>F</step><octave>4</octave></pitch><voice>1</voice><type>eighth</type></note>${note('main',3).replace('<step>C</step>','<step>G</step>').replace('</note>','<notations><slur id="visual-stop" type="stop" number="1"/></notations></note>')}<barline><repeat direction="backward"/></barline></measure>`);
  const original=importScoreDocument(xml),editor=await createScoreEditor(original);
  assert.deepEqual(await played(xml),[[60,0,2.25],[62,2.25,2.625],[64,2.725,3.05],[67,3,6],[60,6,9],[64,9.1,9.425],[65,9.375,9.75],[67,9.75,12]]);
  const result=(await editor.apply([insert],0)).document;
  assert.deepEqual(await played(result.xml),[[60,0,2.25],[62,2.25,2.625],[64,2.725,3.05],[67,6,9],[60,9,12],[64,15.1,15.425],[65,15.375,15.75],[67,15.75,18]]);
  const dom=parseMusicXml(result.xml),index=indexMusicXml(dom),members=[...index.notes.values()].filter(value=>value.view.midiPitch===64);
  assert.equal(members.length,2);assert.equal(index.notes.get('shared')!.view.measureIndex,2);
  assert.deepEqual(members.map(value=>value.element.getAttribute('time-only')),['1','2']);
  assert.equal(dom.getElementById('visual-start')!.parentNode!.parentNode,index.notes.get('shared')!.element);
  assert.equal(dom.getElementById('verse')!.parentNode,index.notes.get('shared')!.element);
  const copied=members.find(value=>value.view.id!=='shared')!;assert.equal(child(copied.element,'lyric'),undefined);assert.equal(child(copied.element,'notations'),undefined);
  const midi=parseMidiPerformance(await exportScoreMidi(result));assert.deepEqual(performanceNotes(midi).filter(value=>value.pitch===64).map(value=>[value.velocity,value.releaseVelocity]),[[63,50],[63,50]]);
  assert.deepEqual(await editor.undo(1),{...original,revision:2});assert.deepEqual(await editor.redo(2),{...result,revision:3});
});

test('a grace at a forward-repeat boundary keeps later-pass playback beside its loop-tail donor',async()=>{
  const xml=score(`<measure number="1">${attributes}${note('prefix',3)}</measure><measure number="2"><barline location="left"><repeat direction="forward"/></barline><note id="grace"><grace steal-time-previous="25"/><pitch><step>D</step><octave>4</octave></pitch><voice>1</voice><type>eighth</type></note>${note('main',3).replace('<step>C</step>','<step>F</step>')}</measure><measure number="3">${note('loop-tail',3).replace('<step>C</step>','<step>G</step>')}<barline><repeat direction="backward" times="2"/></barline></measure>`);
  assert.deepEqual(await played(xml),[[60,0,2.25],[62,2.25,3],[65,3,6],[67,6,8.25],[62,8.25,9],[65,9,12],[67,12,15]]);
  const result=(await (await createScoreEditor(importScoreDocument(xml))).apply([insert],0)).document;
  assert.deepEqual(await played(result.xml),[[60,0,2.25],[62,2.25,3],[65,6,9],[67,9,11.25],[62,11.25,12],[65,12,15],[67,15,18]]);
  const index=indexMusicXml(parseMusicXml(result.xml));assert.equal(index.notes.get('grace')!.view.measureIndex,2);assert.equal(index.notes.get('grace')!.element.getAttribute('time-only'),'2');
});

for(const [times,passes] of [[2,undefined],[3,undefined],[2,'1,2']] as const)test(`a single grace destination restricts inherited ${passes??'all'} passes after a ${times}-pass repeat`,async()=>{
  const xml=score(`<measure number="1">${attributes}<barline location="left"><repeat direction="forward"/></barline>${note('a',3)}</measure><measure number="2">${note('tail',3).replace('<step>C</step>','<step>G</step>')}<barline><repeat direction="backward" times="${times}"/></barline></measure><measure number="3"><note id="grace"${passes?` time-only="${passes}"`:''}><grace steal-time-previous="25"/><pitch><step>D</step><octave>4</octave></pitch><voice>1</voice><type>eighth</type></note>${note('main',3).replace('<step>C</step>','<step>F</step>')}</measure>`);
  const repeated=Array.from({length:times},(_,pass)=>[[60,pass*6,pass*6+3],[67,pass*6+3,pass*6+6-(pass===times-1?0.75:0)]]).flat();
  const original=importScoreDocument(xml),editor=await createScoreEditor(original),end=times*6;
  assert.deepEqual(await played(original.xml),[...repeated,[62,end-0.75,end],[65,end,end+3]]);
  const result=(await editor.apply([{...insert,beforeMeasureIndex:2}],0)).document;
  assert.deepEqual(await played(result.xml),[...repeated,[62,end-0.75,end],[65,end+3,end+6]]);
  const grace=indexMusicXml(parseMusicXml(result.xml)).notes.get('grace')!;
  assert.equal(grace.view.measureIndex,1);assert.equal(grace.element.getAttribute('time-only'),String(times));
  assert.deepEqual(await editor.undo(1),{...original,revision:2});assert.deepEqual(await editor.redo(2),{...result,revision:3});
});

for(const [headPasses,tiePasses,tailPasses,stopPasses,expected] of [
  ['1','1,2',undefined,'1',[[60,0,9],[60,15,18]]],
  ['1',undefined,'1',undefined,[[60,0,9]]],
  ['1','2','1','2',[[60,0,3],[60,6,9]]],
  [undefined,undefined,undefined,undefined,[[60,0,9],[60,9,18]]],
] as const)test(`continuation intersects note ${headPasses??'all'} and sound tie ${tiePasses??'all'} passes`,async()=>{
  const attr=(passes:string|undefined)=>passes===undefined?'':` time-only="${passes}"`;
  const xml=score(`<measure number="1">${attributes}<barline location="left"><repeat direction="forward"/></barline>${note('head',3,`<tie type="start"${attr(tiePasses)}/>`).replace('<note id="head">',`<note id="head"${attr(headPasses)}>` )}</measure><measure number="2">${note('tail',3,`<tie type="stop"${attr(stopPasses)}/>`).replace('<note id="tail">',`<note id="tail"${attr(tailPasses)}>`)}<barline><repeat direction="backward"/></barline></measure>`);
  await played(xml);
  const result=(await (await createScoreEditor(importScoreDocument(xml))).apply([insert],0)).document;
  assert.deepEqual(await played(result.xml),expected);
  if(headPasses==='1'&&tiePasses==='2')assert.deepEqual(inspectScoreDocument(result).notes.filter(value=>value.kind==='pitched').map(value=>value.id),['head','tail']);
});

test('an empty conditional intersection keeps bound source identity while the XML continuation stays silent',async()=>{
  const initial=(await importClipScore([{pitch:60,startTime:0,duration:8}],{title:'Bound passes',sourceEndBeat:8,grid:'1/16'})).document;
  const dom=parseMusicXml(initial.xml),index=indexMusicXml(dom),pitched=[...index.notes.values()].filter(value=>value.view.kind==='pitched');
  for(const source of pitched) {source.element.setAttribute('time-only','1');for(const tie of childElements(source.element,'tie'))tie.setAttribute('time-only','2');}
  initial.xml=serializeMusicXml(dom);
  const result=(await (await createScoreEditor(initial)).apply([{...insert,partId:pitched[0]!.view.partId}],0)).document;
  const source=clipBacking(result).sources[0]!;
  assert.equal(source.id,clipBacking(initial).sources[0]!.id);assert.equal(source.duration,12);
  assert.deepEqual(await played(result.xml),[[60,0,4],[60,8,12]]);
  const midi=parseMidiPerformance(await exportScoreMidi(result));assert.deepEqual(performanceNotes(midi).map(value=>[value.startTick/midi.ticksPerQuarterNote,value.endTick/midi.ticksPerQuarterNote]),[[0,12]]);
});

test('middle and global-tail insertion inherit declarations and preserve an authored restatement',async ()=>{
  const setup='<attributes><divisions>2</divisions><key id="initial-key"><fifths>2</fifths></key><time id="initial-time"><beats>5</beats><beat-type>8</beat-type></time><clef id="initial-clef"><sign>G</sign><line>2</line></clef></attributes>';
  const xml=score(`<measure number="1">${setup}${note('a',5)}</measure><measure number="2"><attributes><time id="authored-time"><beats>5</beats><beat-type>8</beat-type></time></attributes>${note('b',5)}</measure>`),original=importScoreDocument(xml),editor=await createScoreEditor(original);
  const result=(await editor.apply([insert,{...insert,count:2},{type:'insert-measures',partId:'P',staff:1,count:2}],0)).document;
  assert.deepEqual(declarations(result.xml),declarations(original.xml).map(value=>value.id==='authored-time'?{...value,at:'10'}:value));
  const altered=(await editor.apply([{type:'set-pitch',noteId:'b',pitch:{step:'D',octave:4}}],1)).document;
  assert.equal(inspectScoreDocument(altered).notes.find(value=>value.id==='b')!.midiPitch,62);
  assert.equal(inspectScoreDocument(altered).notes.find(value=>value.id==='b')!.at,'10');
  assert.deepEqual(await editor.undo(2),{...result,revision:3});assert.deepEqual(await editor.undo(3),{...original,revision:4});
});

test('prefix insertion relocates initial declaration identities while authored internal changes keep their musical positions',async()=>{
  const xml=score(`<measure number="1">${attributes.replace('<time>','<time id="initial-time">').replace('</attributes>','<clef id="initial-clef"><sign>G</sign><line>2</line></clef><transpose id="initial-transpose"><chromatic>12</chromatic></transpose></attributes>')}${note('a',1)}<attributes><time id="internal-time"><beats>2</beats><beat-type>4</beat-type></time><clef id="internal-clef"><sign>F</sign><line>4</line></clef></attributes>${note('b',2)}</measure>`);
  const original=importScoreDocument(xml),editor=await createScoreEditor(original),result=(await editor.apply([{...insert,beforeMeasureIndex:0,count:2}],0)).document;
  assert.deepEqual(declarations(result.xml),declarations(original.xml).map(value=>value.at==='0'?value:{...value,at:'7'}));
  assert.deepEqual(await played(result.xml),[[72,6,7],[72,7,9]]);
  assert.deepEqual(await editor.undo(1),{...original,revision:2});assert.deepEqual(await editor.redo(2),{...result,revision:3});
});

test('native staff meters restore only changed scope and reuse authored successor meter changes',async ()=>{
  const native='<attributes><divisions>1</divisions><time id="upper-time" number="1"><beats>3</beats><beat-type>4</beat-type></time><time id="lower-time" number="2"><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>';
  for(const authored of [false,true]) {
    const xml=score(`<measure number="1">${native}<forward><duration>4</duration></forward></measure><measure number="2">${authored?'<attributes><time id="authored-next" number="1"><beats>5</beats><beat-type>4</beat-type></time></attributes>':''}<forward><duration>4</duration></forward></measure>`);
    const result=(await (await createScoreEditor(importScoreDocument(xml))).apply([{...insert,staff:2,count:2}],0)).document,index=indexMusicXml(parseMusicXml(result.xml));
    const generated=declarations(result.xml).filter(value=>value.at!=='0');
    assert.deepEqual(generated.map(value=>[value.at,value.name,value.staff]),[['4','time','1'],['12','time','1']]);
    if (authored) assert.equal(generated[1]!.id,'authored-next');
    else assert.ok(generated[1]!.id && !['upper-time','lower-time'].includes(generated[1]!.id));
    assert.deepEqual([1,2].map(staff=>completeMeterDuration(measureDeclarations(index.measures,3,true).time(staff))!.toFraction()),[authored?'5':'3','4']);
  }
});

test('lower-staff temporary meter changes preserve the primary meter used for MIDI playback',async()=>{
  const native='<attributes><divisions>1</divisions><time number="1"><beats>3</beats><beat-type>4</beat-type></time><time number="2"><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>';
  const original=importScoreDocument(score(`<measure number="1">${native}<forward><duration>4</duration></forward></measure><measure number="2"><forward><duration>4</duration></forward></measure>`));
  const result=(await (await createScoreEditor(original)).apply([insert],0)).document;
  const midi=parseMidiPerformance(await exportScoreMidi(result));
  const meters=midi.tracks.flatMap(track=>track.events).flatMap(event=>event.kind==='meta'&&event.metaType===0x58?[[event.tick/midi.ticksPerQuarterNote,...Buffer.from(event.dataBase64,'base64').subarray(0,2)]]:[]);
  assert.deepEqual(meters,[[0,3,2]]);
  assert.deepEqual(inspectScoreDocument(result).parts[0]!.measures.map(measure=>measure.meter),[{beats:3,beatType:4},{beats:3,beatType:4},{beats:3,beatType:4}]);
});

test('prefix native meter scopes retain required authored resets and move equivalent initial declarations',async ()=>{
  for(const global of [false,true]) {
    const times=global?'<time id="native-global"><beats>4</beats><beat-type>4</beat-type></time><time id="native-lower" number="2"><beats>3</beats><beat-type>4</beat-type></time>':'<time id="native-upper" number="1"><beats>3</beats><beat-type>4</beat-type></time><time id="native-lower" number="2"><beats>4</beats><beat-type>4</beat-type></time>';
    const original=importScoreDocument(score(`<measure number="1"><attributes><divisions>1</divisions>${times}<staves>2</staves><clef id="upper-clef" number="1"><sign>G</sign><line>2</line></clef><clef id="lower-clef" number="2"><sign>F</sign><line>4</line></clef></attributes><forward><duration>4</duration></forward></measure>`));
    const result=(await (await createScoreEditor(original)).apply([{...insert,staff:global?2:1,beforeMeasureIndex:0,count:2}],0)).document,index=indexMusicXml(parseMusicXml(result.xml));
    assert.deepEqual([1,2].map(staff=>completeMeterDuration(measureDeclarations(index.measures,0,true).time(staff))!.toFraction()),['3','3']);
    assert.deepEqual([1,2].map(staff=>completeMeterDuration(measureDeclarations(index.measures,2,true).time(staff))!.toFraction()),global?['4','3']:['3','4']);
    const actual=declarations(result.xml).filter(value=>value.id);
    assert.deepEqual(actual.filter(value=>value.name==='clef').map(value=>value.at),['0','0']);
    assert.equal(actual.find(value=>value.id==='native-lower')!.at,'6');
    assert.equal(actual.find(value=>value.id===(global?'native-global':'native-upper'))!.at,global?'6':'0');
    assert.equal(index.measures[1]!.entries.flatMap(entry=>entry.node.nodeType===1?childElements(entry.node,'time'):[]).length,0);
  }
});

test('declaration inheritance is resolved after padding a missing free-meter tail',async ()=>{
  const xml=score(`<measure number="1">${attributes}${note('a',3)}</measure>`).replace('</part-list>','<score-part id="Q"><part-name>Q</part-name></score-part></part-list>').replace('</score-partwise>',`<part id="Q"><measure number="1">${attributes}<forward><duration>3</duration></forward></measure><measure number="2"><attributes><time><senza-misura/></time></attributes></measure></part></score-partwise>`);
  const result=(await (await createScoreEditor(importScoreDocument(xml))).apply([{type:'insert-measures',partId:'P',staff:1}],0)).document,index=indexMusicXml(parseMusicXml(result.xml));
  assert.deepEqual(index.view.parts.map(part=>part.measures.map(measure=>measure.duration)),[['3','0','3'],['3','0','3']]);
  for(const part of index.view.parts)assert.equal(completeMeterDuration(measureDeclarations(index.measures.filter(measure=>measure.partId===part.id),2,true).time(1))!.toFraction(),'3');
});

test('omitted boundary appends after the complete score while a numeric boundary remains part-local', async () => {
  const xml = `<score-partwise version="4.0"><part-list><score-part id="P"><part-name>Short</part-name></score-part><score-part id="Q"><part-name>Long</part-name></score-part></part-list><part id="P"><measure number="1">${attributes}${note('short',3)}</measure></part><part id="Q"><measure number="1">${attributes}${note('long1',3)}</measure><measure number="2">${note('long2',3)}</measure></part></score-partwise>`;
  const original = importScoreDocument(xml), command = { type:'insert-measures' as const, partId:'P', staff:1, voice:'2' };
  const appendEditor = await createScoreEditor(original), appended = await appendEditor.apply([command],0);
  assert.equal(appended.cursor!.measureIndex,2); assert.equal(appended.cursor!.voice,'2');
  assert.equal(inspectScoreDocument(appended.document).notes.find(value=>value.id==='long2')!.at,'3');
  assert.equal(completeMeterDuration(measureDeclarations(indexMusicXml(parseMusicXml(appended.document.xml)).measures.filter(value=>value.partId==='P'),2,true).time(1))!.toFraction(),'3');
  assert.equal((await appendEditor.undo(1)).xml,original.xml);
  const middle = await (await createScoreEditor(original)).apply([{...command,beforeMeasureIndex:1}],0);
  assert.equal(middle.cursor!.measureIndex,1); assert.equal(inspectScoreDocument(middle.document).notes.find(value=>value.id==='long2')!.at,'6');
});

async function shortReference(document: import('../../src/score/types.js').ScoreDocument) {
  const sourcePart = inspectScoreDocument(document).parts[0]!.id;
  const extended = (await (await createScoreEditor(document)).apply([{type:'add-part',partId:'Q',name:'Short',clef:'treble',referencePartId:sourcePart}],document.revision)).document;
  const dom = parseMusicXml(extended.xml), part = childElements(dom.documentElement!,'part').find(value=>value.getAttribute('id')==='Q')!;
  const measures = childElements(part,'measure'); assert.ok(measures.length >= 2);
  for (const measure of measures.slice(1)) part.removeChild(measure);
  extended.xml = serializeMusicXml(dom);
  return extended;
}

test('whole-score append from a short part preserves Clip endpoints and attributes while local boundary moves them', async () => {
  const initial = (await importClipScore([{pitch:64,startTime:4.05,duration:1.1,velocity:87,releaseVelocity:44,probability:0.7,velocityDeviation:2,muted:true}],{title:'Clip tail',sourceEndBeat:8,grid:'1/16'})).document;
  const short = await shortReference(initial), before = clipBacking(short), command = {type:'insert-measures' as const,partId:'Q',staff:1,voice:'2'};
  const editor = await createScoreEditor(short), result = await editor.apply([command],short.revision);
  assert.equal(result.cursor!.measureIndex,2); assert.deepEqual(clipBacking(result.document).sources,before.sources);
  assert.deepEqual(await editor.undo(result.document.revision),{...short,revision:result.document.revision+1});
  const local = (await (await createScoreEditor(short)).apply([{...command,beforeMeasureIndex:1}],short.revision)).document;
  assert.deepEqual(clipBacking(local).sources, before.sources.map(source=>({...source,startTime:source.startTime+4})));
});

test('whole-score append from a short part preserves MIDI event identity and extends EOT', async () => {
  const bytes = Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[[
    {type:'programChange',deltaTime:0,channel:0,programNumber:19},{type:'noteOn',deltaTime:1920,channel:0,noteNumber:64,velocity:87},
    {type:'controller',deltaTime:120,channel:0,controllerType:64,value:100},{type:'noteOff',deltaTime:360,channel:0,noteNumber:64,velocity:44},{type:'endOfTrack',deltaTime:1440},
  ]]}));
  const initial = (await importMidiScore(bytes,{title:'MIDI tail',grid:'1/16'})).document, short = await shortReference(initial);
  if (short.version!==2 || short.groups[0]!.kind!=='midi') throw Error('Missing MIDI group');
  const before = short.groups[0]!.performance.tracks[0]!.events, command = {type:'insert-measures' as const,partId:'Q',staff:1,voice:'2'}, editor = await createScoreEditor(short);
  const result = await editor.apply([command],short.revision); if (result.document.version!==2 || result.document.groups[0]!.kind!=='midi') throw Error('Missing MIDI group');
  const after = result.document.groups[0]!.performance.tracks[0]!.events;
  assert.equal(result.cursor!.measureIndex,2);
  assert.deepEqual(after.filter(event=>!(event.kind==='meta' && event.metaType===0x2f)), before.filter(event=>!(event.kind==='meta' && event.metaType===0x2f)));
  assert.equal(after.find(event=>event.kind==='meta' && event.metaType===0x2f)!.tick,5760);
  assert.deepEqual(await editor.undo(result.document.revision),{...short,revision:result.document.revision+1});
  const local = (await (await createScoreEditor(short)).apply([{...command,beforeMeasureIndex:1}],short.revision)).document;
  if (local.version!==2 || local.groups[0]!.kind!=='midi') throw Error('Missing MIDI group');
  const localEvents = local.groups[0]!.performance.tracks[0]!.events;
  for (const event of before.filter(value=>value.tick>=1920 && !(value.kind==='meta'&&value.metaType===0x2f))) assert.deepEqual(localEvents.find(value=>value.id===event.id),{...event,tick:event.tick+1920});
});
