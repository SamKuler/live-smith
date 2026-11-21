import assert from 'node:assert/strict';
import Fraction from 'fraction.js';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { importScoreDocument,inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { parseScoreClipboard } from '../../src/score/clipboard-validation.js';
import { backedScore } from './support/async-measures/performance.js';
import { performanceNotes,parseMidiPerformance } from '../../src/score/midi-performance.js';
import { projectXmlPlayback,exportScoreMidi } from '../../src/score/midi-export.js';
import { projectLinkedClip } from '../../src/score/linked-clip-projection.js';
import { indexMusicXml } from '../../src/score/index.js';
import { parseMusicXml, serializeMusicXml, child, childElements, appendElement } from '../../src/score/xml.js';
import { measureTimeline } from '../../src/score/measure-timeline.js';
import { playbackItinerary } from '../../src/score/playback-itinerary.js';
const fixture=(name:string)=>readFile(new URL(`./support/async-measures/${name}.musicxml`,import.meta.url),'utf8');

test('a complete tuplet ending before a shared gap survives capture, admission and actual paste',async()=>{
  const original=importScoreDocument(await fixture('tuplet-content-end')),editor=await createScoreEditor(original);
  const text=editor.prepareClipboard(['a','b','c'],'a',0).text,fragment=parseScoreClipboard(text);
  assert.deepEqual(fragment.events.map(event=>[event.tuplet!.start,event.tuplet!.end]),[['0','2'],['0','2'],['0','2']]);
  const result=await editor.pasteClipboard(text,{partId:'P1',measureIndex:1,offset:'0',voice:'2',staff:1},undefined,0);
  const notes=inspectScoreDocument(result.document).notes.filter(note=>result.selection.includes(note.id));
  assert.deepEqual(notes.map(note=>[note.at,note.duration]),[['4','2/3'],['14/3','2/3'],['16/3','2/3']]);
  assert.equal((await editor.undo(1)).xml,original.xml);assert.equal((await editor.redo(2)).xml,result.document.xml);
});
for(const kind of ['clip','midi'] as const)for(const operation of ['set-pitch','set-tab','add-chord-note'] as const)test(`${kind} ${operation} default creation uses shared endpoints and retains source origin`,async()=>{
  const original=backedScore(await fixture('default-source'),kind);original.defaults=[{partId:'P2',groupId:'source'}];
  const xml=parseMusicXml(original.xml);
  if(operation==='set-tab') {
    const part=childElements(xml.documentElement!,'part').find(part=>part.getAttribute('id')==='P2')!;
    const attrs=child(childElements(part,'measure')[0]!,'attributes')!,details=appendElement(attrs,'staff-details');appendElement(details,'staff-lines','6');
    for(const [i,[step,octave]]of [['E',2],['A',2],['D',3],['G',3],['B',3],['E',4]].entries()) {
      const tuning=appendElement(details,'staff-tuning');tuning.setAttribute('line',String(i+1));appendElement(tuning,'tuning-step',String(step));appendElement(tuning,'tuning-octave',String(octave));
    }
  }
  if(operation==='add-chord-note') {
    const note=xml.getElementById('P2n4')!,pitch=xml.createElement('pitch');appendElement(pitch,'step','D');appendElement(pitch,'octave','4');note.replaceChild(pitch,child(note,'rest')!);
  }
  original.xml=serializeMusicXml(xml);
  let origin=0;if(original.groups[0]!.kind==='clip'){origin=-8;original.groups[0]!.sourceOrigin='-8';for(const note of original.groups[0]!.sources)note.startTime=new Fraction(note.startTime).add(origin).valueOf();}
  const command=operation==='set-tab'?{type:operation,noteId:'P2n4',string:1,fret:0}:operation==='add-chord-note'?{type:operation,noteId:'P2n4',input:{kind:'pitched' as const,pitch:{step:'E' as const,octave:4}}}:{type:operation,noteId:'P2n4',pitch:{step:'E' as const,octave:4}};
  const editor=await createScoreEditor(original),result=await editor.apply([command],0),after=result.document;
  if(after.version!==2)throw Error();const group=after.groups[0]!;
  assert.deepEqual(group.kind==='clip'?group.sources.filter(note=>note.pitch===64).map(note=>[note.startTime,note.startTime+note.duration]):performanceNotes(group.performance).filter(note=>note.pitch===64).map(note=>[note.startTick/100,note.endTick/100]),[[12+origin,16+origin]]);
  const linked=kind==='clip'?after:{...after,groups:[...after.groups,{id:'linked',kind:'clip' as const,routing:'part' as const,sources:[],sourceOrigin:'0',endpointResiduals:[]}]};
  assert.deepEqual((await projectLinkedClip(linked,kind==='clip'?'source':'linked','P2')).filter(note=>note.pitch===64).map(note=>[note.startTime,note.duration]),[[12+origin,4]]);
  const newId=inspectScoreDocument(after).notes.find(note=>note.midiPitch===64)!.id;
  const resized=(await editor.apply([{type:'set-duration',noteIds:[newId],duration:{value:'half',dots:0}}],1)).document;
  if(resized.version!==2)throw Error();const resizedGroup=resized.groups[0]!;
  assert.deepEqual(resizedGroup.kind==='clip'?resizedGroup.sources.filter(note=>note.pitch===64).map(note=>[note.startTime,note.duration]):performanceNotes(resizedGroup.performance).filter(note=>note.pitch===64).map(note=>[note.startTick/100,(note.endTick-note.startTick)/100]),[[12+origin,2]]);
  const restored=await editor.undo(2);assert.equal(restored.version,2);if(restored.version!==2)throw Error();assert.deepEqual(restored.groups,after.groups);
  assert.deepEqual((await editor.undo(3)).xml,original.xml);const redone=await editor.redo(4);assert.equal(redone.version,2);if(redone.version!==2)throw Error();assert.deepEqual(redone.groups,after.groups);
});
for(const kind of ['clip','midi'] as const)test(`${kind} chord creation inherits an existing source's expressive endpoints`,async()=>{
  const original=backedScore(await fixture('default-source'),kind),group=original.groups[0]!;
  const originId=original.bindings.find(binding=>binding.noteId==='P2n5')!.source.sourceId;
  const source=group.kind==='clip'?group.sources.find(note=>note.id===originId)!:performanceNotes(group.performance).find(note=>note.id===originId)!;
  const result=(await (await createScoreEditor(original)).apply([{type:'add-chord-note',noteId:'P2n5',input:{kind:'pitched',pitch:{step:'E',octave:4}}}],0)).document;
  if(result.version!==2)throw Error();const after=result.groups[0]!;
  const added=after.kind==='clip'?after.sources.find(note=>note.pitch===64)!:performanceNotes(after.performance).find(note=>note.pitch===64)!;
  for(const key of ['startTime','duration','startTick','endTick','velocity','releaseVelocity','probability','muted'] as const)if(key in source)assert.equal((added as unknown as Record<string,unknown>)[key],(source as unknown as Record<string,unknown>)[key]);
  const originalResidual=group.endpointResiduals.find(value=>value.sourceId===originId)!,addedResidual=after.endpointResiduals.find(value=>value.sourceId===added.id)!;
  assert.deepEqual({...addedResidual,sourceId:originId},originalResidual);
});
test('each traversal visits its zero-length controlling owner before the backward repeat',async()=>{
  const document=importScoreDocument(await fixture('zero-repeat')),clock=measureTimeline(indexMusicXml(parseMusicXml(document.xml)));
  const itinerary=playbackItinerary(clock);assert.equal(itinerary.terminal.cursor.toFraction(),'8');assert.equal(itinerary.visits.filter(visit=>visit.from.intervalIndex===1&&visit.to.intervalIndex===1).length,2);
  assert.deepEqual((await projectXmlPlayback(document,'P',new Set())).map(note=>[note.pitch,note.start.toFraction(),note.end.toFraction()]),[[60,'0','3'],[62,'3','4'],[60,'4','7'],[62,'7','8']]);
});

test('controls after a zero-length repeat owner affect only later original events at that beat',async()=>{
  const xml=(await fixture('zero-repeat')).replace('<part-name>P</part-name>','<part-name>P</part-name><score-instrument id="I"><instrument-name>Piano</instrument-name></score-instrument><midi-instrument id="I"><midi-program>1</midi-program></midi-instrument>').replace('</part></score-partwise>','<measure number="3"><sound dynamics="40"><midi-instrument id="I"><midi-program>21</midi-program></midi-instrument></sound></measure><measure number="4"><note id="e"><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice></note></measure></part></score-partwise>');
  const document=importScoreDocument(xml),clock=measureTimeline(indexMusicXml(parseMusicXml(document.xml)));
  const itinerary=playbackItinerary(clock);assert.equal(itinerary.terminal.cursor.toFraction(),'12');assert.equal(itinerary.visits.filter(visit=>visit.from.intervalIndex===2&&visit.to.intervalIndex===2).length,1);
  assert.deepEqual((await projectXmlPlayback(document,'P',new Set())).map(note=>[note.pitch,note.start.toFraction(),note.end.toFraction(),note.velocity]),[[60,'0','3',80],[62,'3','4',80],[60,'4','7',80],[62,'7','8',80],[64,'8','12',36]]);
  const midi=parseMidiPerformance(await exportScoreMidi(document));
  assert.deepEqual(performanceNotes(midi).map(note=>[note.pitch,note.startTick/midi.ticksPerQuarterNote,note.endTick/midi.ticksPerQuarterNote,note.velocity]),[[60,0,3,80],[62,3,4,80],[60,4,7,80],[62,7,8,80],[64,8,12,36]]);
  assert.deepEqual(midi.tracks.flatMap(track=>track.events.filter(event=>event.kind==='channel'&&(event.status&0xf0)===0xc0&&event.data[0]===20).map(event=>event.tick/midi.ticksPerQuarterNote)),[8]);
});

test('clipboard fixed barline relations retain the shared right boundary while content ends stay local',async()=>{
  const xml=parseMusicXml(await fixture('aligned'));
  const first=xml.getElementById('P2n0')!,last=xml.getElementById('P2n1')!;
  appendElement(appendElement(xml.getElementById('P1n0')!.parentNode as import('@xmldom/xmldom').Element,'barline'),'bar-style','regular');
  for(const [note,type]of [[first,'start'],[last,'stop']] as const)appendElement(appendElement(appendElement(note,'notations'),'ornaments'),'wavy-line').setAttribute('type',type);
  appendElement(appendElement(first.parentNode as import('@xmldom/xmldom').Element,'barline'),'wavy-line').setAttribute('type','continue');
  const original=importScoreDocument(serializeMusicXml(xml)),editor=await createScoreEditor(original),text=editor.prepareClipboard(['P2n0','P2n1'],'P2n0',0).text;
  const fragment=parseScoreClipboard(text);assert.equal(fragment.fixedRelations[0]!.fixed[0]!.at,'4');
  const result=await editor.pasteClipboard(text,{partId:'P1',measureIndex:0,offset:'0',voice:'2',staff:1},undefined,0);
  assert.deepEqual(inspectScoreDocument(result.document).notes.filter(note=>result.selection.includes(note.id)).map(note=>[note.at,note.duration]),[['0','2'],['4','4']]);
});

const tempoOwner=(xml:string,owner:'offset'|'next-measure')=>owner==='offset'?xml:xml.replace('<sound tempo="90"><offset>4</offset></sound>','').replace('<note id="P1n1">','<sound tempo="90"/><note id="P1n1">');
for(const owner of ['offset','next-measure'] as const)for(const output of ['notes','SMF'] as const)test(`${output} rejects a shared tempo conflict expressed by ${owner}`,async()=>{
  const document=importScoreDocument(tempoOwner(await fixture('ordinary-boundary-tempo'),owner));
  await assert.rejects(output==='notes'?projectXmlPlayback(document,'P1',new Set()):exportScoreMidi(document),/conflicting simultaneous tempo or meter/);
});
test('equivalent ordinary-boundary tempo declarations produce the same actual SMF',async()=>{
  const xml=(await fixture('ordinary-boundary-tempo')).replace('<sound tempo="120"/>','<sound tempo="90"/>');
  const outputs=[];
  for(const owner of ['offset','next-measure'] as const) {
    const document=importScoreDocument(tempoOwner(xml,owner)),midi=parseMidiPerformance(await exportScoreMidi(document));
    outputs.push({notes:performanceNotes(midi).map(note=>[note.pitch,note.startTick,note.endTick]),tempos:midi.tracks.flatMap(track=>track.events.flatMap(event=>event.kind==='meta'&&event.metaType===0x51?[[event.tick/midi.ticksPerQuarterNote,event.dataBase64]]:[]))});
    assert.equal((await projectXmlPlayback(document,'P1',new Set())).length,2);
  }
  assert.deepEqual(outputs[0],outputs[1]);assert.equal(outputs[0]!.tempos.filter(([at])=>at===4).length,1);
});
for(const owner of ['prior-end','next-start'] as const)test(`SMF meter conflict at ${owner} is independent of notes projection`,async()=>{
  const xml=parseMusicXml(await fixture('aligned')),part=childElements(xml.documentElement!,'part').find(value=>value.getAttribute('id')==='P1')!,measures=childElements(part,'measure');
  const inherited=child(measures[1]!,'attributes')!,oldTime=child(inherited,'time')!;inherited.removeChild(oldTime);
  const attributes=owner==='prior-end'?appendElement(measures[0]!,'attributes'):inherited;
  const time=appendElement(attributes,'time');appendElement(time,'beats','3');appendElement(time,'beat-type','4');
  const document=importScoreDocument(serializeMusicXml(xml));
  assert.deepEqual((await projectXmlPlayback(document,'P1',new Set())).map(note=>[note.start.toFraction(),note.end.toFraction()]),[['0','4'],['4','8']]);
  await assert.rejects(exportScoreMidi(document),/conflicting simultaneous tempo or meter/);
});
test('tempo changes in ordered zero-length groups keep their actual traversal order',async()=>{
  const xml=(await fixture('zero-repeat')).replace('<note id="g">','<sound tempo="90"/><note id="g">').replace('</part></score-partwise>','<measure number="3"><sound tempo="120"/></measure></part></score-partwise>');
  const document=importScoreDocument(xml),midi=parseMidiPerformance(await exportScoreMidi(document));
  assert.deepEqual((await projectXmlPlayback(document,'P',new Set())).map(note=>[note.pitch,note.start.toFraction(),note.end.toFraction()]),[[60,'0','3'],[62,'3','4'],[60,'4','7'],[62,'7','8']]);
  assert.deepEqual(midi.tracks.flatMap(track=>track.events.flatMap(event=>event.kind==='meta'&&event.metaType===0x51?[[event.tick/midi.ticksPerQuarterNote,event.dataBase64]]:[])),[[0,'B6Eg'],[4,'Ciwr'],[4,'B6Eg'],[8,'Ciwr'],[8,'B6Eg']]);
});

test('conflicting tempos in the same zero-length group still share one conflict domain',async()=>{
  const xml=parseMusicXml(await fixture('zero-repeat'),true),root=xml.documentElement!,part=child(root,'part')!,other=part.cloneNode(true) as import('@xmldom/xmldom').Element;
  other.setAttribute('id','Q');for(const note of childElements(other,'measure').flatMap(measure=>childElements(measure,'note')))note.setAttribute('id',`Q-${note.getAttribute('id')}`);root.appendChild(other);
  const declaration=appendElement(child(root,'part-list')!,'score-part');declaration.setAttribute('id','Q');appendElement(declaration,'part-name','Q');
  for(const [body,tempo]of [[part,'90'],[other,'120']] as const) {
    const measure=childElements(body,'measure')[1]!,sound=xml.createElement('sound');sound.setAttribute('tempo',tempo);measure.insertBefore(sound,measure.firstChild);
  }
  const document=importScoreDocument(serializeMusicXml(xml));
  await assert.rejects(projectXmlPlayback(document,'P',new Set()),/conflicting simultaneous tempo or meter/);
  await assert.rejects(exportScoreMidi(document),/conflicting simultaneous tempo or meter/);
});
