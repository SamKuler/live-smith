import assert from 'node:assert/strict';
import type { Element as XmlElement } from '@xmldom/xmldom';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { Buffer } from 'node:buffer';
import { writeMidi } from 'midi-file';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { measureExcerptXml } from '../../src/score/measure-excerpt.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { importMidiScore } from '../../src/score/midi.js';
import { refreshClipNotation } from '../../src/score/clip-refresh.js';
import { projectLinkedClip } from '../../src/score/linked-clip-projection.js';
import { projectScoreNotes } from '../../src/score/note-performance.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { parseMidiPerformance, performanceNotes } from '../../src/score/midi-performance.js';
import { scorePerformanceView } from '../../src/score/performance-groups.js';
import { appendScoreSource, exportScoreOwnerXml, importPortableScore, scoreOwnerView, type ScoreOwnerDocument } from '../../src/score/project.js';
import { importScoreFile } from '../../src/score/files.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { deriveScoreClipEditAction } from '../../src/live/score-edit.js';
import { parseMusicXml } from '../../src/score/xml.js';
import { playbackDynamics } from '../../src/score/playback-note.js';

const set = (noteId: string, velocity: number | null) => ({type: 'set-note-velocity' as const, noteId, velocity});
const shell = (music: string) => '<score-partwise><part-list><score-part id="P"><part-name>Keys</part-name></score-part></part-list><part id="P">' + music + '</part></score-partwise>';
const note = (id: string, body = '', extra = '', staff = 1, voice = 1) => '<note id="'+id+'" '+extra+'><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration>'+body+'<voice>'+voice+'</voice><type>quarter</type><staff>'+staff+'</staff></note>';
const bar = (n: number, body: string) => '<measure number="'+n+'">'+body+'</measure>';
const setup = '<attributes><divisions>1</divisions><time><beats>1</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>';
const tied = () => importScoreDocument(shell(bar(1,setup + '<sound dynamics="50"/>'+ note('head','<tie type="start"/>')+'<backup><duration>1</duration></backup>'+note('other','','',2,2))+
  bar(2,note('tail','<tie type="stop"/>','',2))));
const smf = async (owner: ScoreOwnerDocument) => {
  const midi = parseMidiPerformance(await exportScoreMidi(owner));
  return performanceNotes(midi).map(n => [n.channel,n.pitch,n.startTick/midi.ticksPerQuarterNote,n.endTick/midi.ticksPerQuarterNote,n.velocity,n.releaseVelocity]);
};
const xmlValue = (xml: string, id: string) => {
  const raw = parseMusicXml(xml).getElementById(id)!.getAttribute('dynamics');
  return raw === null ? null : playbackDynamics(raw);
};

test('a cross-staff sound sustain accepts one attack at either end and retains the independent unison', async () => {
  const original = tied(), editor = await createScoreOwnerEditor(original);
  const before = await smf(original);
  await editor.apply([set('tail', 111)], 0);
  const after = editor.snapshot();
  assert.deepEqual(editor.documentView().noteVelocities, {head:111,tail:111});
  const excerpt = measureExcerptXml(editor.documentView().xml,{first:1,last:1,partIds:['P']});
  assert.equal(xmlValue(excerpt,'tail'),111);
  assert.equal((await smf(importScoreDocument(excerpt)))[0]![4],111);
  assert.deepEqual(await smf(after), before.map(n => n[3] === 2 ? [...n.slice(0,4),111,n[5]] : n));
  assert.deepEqual((await editor.apply([set('head',111),set('tail',111)],1)).selection,['head','tail']);
  assert.equal(editor.snapshot().revision,1);
  await assert.rejects(editor.apply([set('head',1),set('tail',127)],1));
  assert.deepEqual(editor.snapshot(),after);
  await editor.apply([set('head',null)],1);
  assert.deepEqual(await smf(editor.snapshot()),before);
  assert.deepEqual(await smf(await editor.undo(2)),await smf(after));
  assert.deepEqual(await smf(await editor.redo(3)),before);
});

test('bulk velocities reuse sounding ties across positive authored and inherited attacks', async t => {
  const prototype = Object.getPrototypeOf(parseMusicXml(tied().xml).documentElement!) as XmlElement;
  const get = prototype.getAttribute;
  let inspections = [0,0];
  t.mock.method(prototype,'getAttribute',function(this: XmlElement, name: string) {
    if (name === 'time-only' && this.localName === 'note') {
      const id = get.call(this,'id');
      if (id === 'head0') inspections[0]!++;
      if (id === 'head1') inspections[1]!++;
    }
    return get.call(this,name);
  });
  let reference: number[] | undefined;
  for (const size of [4,16]) for (const mode of ['explicit','inherited','clear']) {
    const bars = Array.from({length:size},(_,i) => ['start','stop'].map((edge,j) => {
      const tie = '<tie type="'+edge+'"/>', id = (j ? 'tail' : 'head')+i;
      const playing = note(id,tie,mode==='inherited' ? '' : 'dynamics="89"');
      const quiet = i%2 ? '' : '<backup><duration>1</duration></backup>'+note('quiet'+id,tie,'dynamics="0"',2);
      return bar(i*2+j+1,(i===0 && j===0 ? setup : '')+playing+quiet);
    }).join('')).join('');
    const editor = await createScoreOwnerEditor(importScoreDocument(shell(bars)));
    const velocity = mode==='clear' ? null : 115;
    inspections = [0,0];
    const {document} = await editor.apply(Array.from({length:size},(_,i) => set('tail'+i,velocity)),0);
    const work = [...inspections];
    if (!reference) { assert.ok(work.every(n=>n>0)); reference=work; }
    else assert.deepEqual(work,reference);
    const events = await smf(document);
    assert.equal(events.length,size);
    assert.ok(events.every(event=>event[1]===60 && event[4]===(velocity??80)));
  }
});

test('a sounding unison keeps its source when a parallel written sustain is silent', async () => {
  function pair(quiet: 'attribute' | 'direction' | 'neither', other: boolean) {
    const measures = [1,2].map(i => {
      const tie = '<tie type="'+(i === 1 ? 'start' : 'stop')+'"/>';
      const direction = quiet === 'direction' && i === 1
        ? '<direction><direction-type><words>tacet</words></direction-type><staff>2</staff><sound dynamics="0"/></direction>' : '';
      const body = (other ? note('playing'+i,tie)+'<backup><duration>1</duration></backup>' : '') +
        note('quiet'+i,tie,quiet === 'attribute' ? 'dynamics="0"' : '',2);
      return bar(i,(i === 1 ? setup : '')+direction+body);
    });
    return importScoreDocument(shell(measures.join('')));
  }
  for (const silence of ['attribute','direction'] as const) {
    const editor = await createScoreOwnerEditor(pair(silence,true));
    assert.equal(editor.documentView().noteVelocities?.playing2,undefined);
    assert.equal(editor.documentView().noteVelocities?.quiet1,'unavailable');
    const before = await smf(editor.snapshot());
    const {document} = await editor.apply([set('playing2',115)],0);
    assert.deepEqual(await smf(document),before.map(n => [...n.slice(0,4),115,n[5]]));
    const xml = editor.documentView().xml;
    assert.deepEqual(['playing1','playing2','quiet1','quiet2'].map(id=>xmlValue(xml,id)),[115,115,...(silence==='attribute'?[0,0]:[null,null])]);
    await assert.rejects(editor.apply([set('playing1',72),set('quiet1',72)],1));
    assert.deepEqual(editor.snapshot(),document);
    const solo = await createScoreOwnerEditor(pair(silence,false));
    assert.deepEqual(await smf(solo.snapshot()),[]);
    const raised = await solo.apply([set('quiet2',91)],0);
    assert.deepEqual((await smf(raised.document)).map(n=>n.slice(1)),[[60,0,2,91,64]]);
  }
  const double = await createScoreOwnerEditor(pair('neither',true));
  await assert.rejects(double.apply([set('playing2',73)],0));
  assert.equal(double.snapshot().revision,0);
});

function sharedDrumSustains(conditional = false) {
  const definitions = ['snare','rim'].map(id => '<score-instrument id="'+id+'"><instrument-name>'+id+'</instrument-name></score-instrument>').join('') +
    ['snare','rim'].map(id => '<midi-instrument id="'+id+'"><midi-channel>10</midi-channel><midi-unpitched>39</midi-unpitched></midi-instrument>').join('');
  const measures = [1,2].map(i => {
    const expression = (id:string) => !conditional ? 'dynamics="0"' : id==='snare' ? 'dynamics="100"' : 'time-only="2"';
    const drum = (id:string,step:string) => '<note id="'+id+i+'" '+expression(id)+'><unpitched><display-step>'+step+'</display-step><display-octave>4</display-octave></unpitched><duration>1</duration><tie type="'+(i===1?'start':'stop')+'"/><instrument id="'+id+'"/><voice>1</voice><type>quarter</type></note>';
    const repeat = conditional && i===1 ? '<barline location="left"><repeat direction="forward"/></barline><sound time-only="2" dynamics="0"/>' : '';
    const end = conditional && i===2 ? '<barline location="right"><repeat direction="backward"/></barline>' : '';
    return bar(i,(i===1?setup:'')+repeat+drum('snare','C')+'<backup><duration>1</duration></backup>'+drum('rim','D')+end);
  });
  return importScoreDocument(shell(measures.join('')).replace('</part-name>','</part-name>'+definitions));
}

test('a real silence change on the second pass releases the competing route within the same batch', async () => {
  const editor = await createScoreOwnerEditor(sharedDrumSustains(true));
  await assert.rejects(editor.apply([set('rim2',111),set('snare2',null)],0));
  assert.equal(editor.snapshot().revision,0);
  const {document} = await editor.apply([set('snare2',null),set('rim2',111)],0);
  assert.deepEqual((await smf(document)).map(n=>n.slice(1)),[[38,0,2,80,64],[38,2,4,111,64]]);
});

test('reviving one written percussion sustain keeps other quiet unisons silent and rejects a conflicting batch', async () => {
  const editor=await createScoreOwnerEditor(sharedDrumSustains());
  assert.deepEqual(editor.documentView().noteVelocities,{snare1:0,snare2:0,rim1:0,rim2:0});
  await assert.rejects(editor.apply([set('snare2',78),set('rim2',78)],0));
  assert.equal(editor.snapshot().revision,0);
  const {document}=await editor.apply([set('rim2',101)],0);
  assert.deepEqual((await smf(document)).map(n=>n.slice(1)),[[38,0,2,101,64]]);
  assert.equal(editor.documentView().noteVelocities?.snare1,'unavailable');
});

test('native note roles, standard zero, engraving-only ties and ambiguous sound ties retain separate ownership', async () => {
  const visual = importScoreDocument(shell(bar(1,setup+note('start','','dynamics="0"').replace('</note>','<notations><tied type="start"/></notations></note>'))+
    bar(2,note('stop').replace('</note>','<notations><tied type="stop"/></notations></note>'))+
    bar(3,note('cue').replace('<pitch>','<cue/><pitch>'))+bar(4,'<note id="rest"><rest/><duration>1</duration></note>')+
    bar(5,'<attributes><staff-details number="2"><staff-type>alternate</staff-type></staff-details></attributes>'+note('alt','','',2))));
  const editor=await createScoreOwnerEditor(visual);
  assert.equal(editor.documentView().noteVelocities?.start,0);
  for (const id of ['rest','alt','cue']) {
    await assert.rejects(editor.apply([set('start',1),set(id,1)],0));
    assert.equal(editor.snapshot().revision,0);
  }
  const on=await editor.apply([set('start',1)],0);
  assert.ok(on.document.version !== 3);
  assert.deepEqual([xmlValue(on.document.xml,'start'),xmlValue(on.document.xml,'stop')],[1,null]);
  assert.equal((await smf(on.document)).length,(await smf(visual)).length+1);
  const broken=await createScoreOwnerEditor(importScoreDocument(tied().xml.replace('<tie type="stop"/>','')));
  await assert.rejects(broken.apply([set('head',70)],0));
  const ambiguous=await createScoreOwnerEditor(importScoreDocument(readFileSync(new URL('./support/midi-export/pass-ties.musicxml',import.meta.url),'utf8')));
  assert.ok(Object.values(ambiguous.documentView().noteVelocities??{}).includes('unavailable'));
});

test('cropped and repeated visits share the native owner across sources, written/concert views and portable bodies',async()=>{
  const source=tied(), project=appendScoreSource(source,source);
  const first=project.occurrences[0]!;
  project.occurrences.push({...first,id:'cropped',at:'3',sourceStart:'1',sourceEnd:'2'});
  const editor=await createScoreOwnerEditor(project), display=inspectScoreDocument(editor.documentView());
  const ids=display.parts.map(part=>display.notes.find(n=>n.partId===part.id && n.id.endsWith('tail'))?.id ??
    display.notes.find(n=>n.partId===part.id && n.kind==='pitched')!.id);
  assert.equal(ids.length,3);
  await assert.rejects(editor.apply([set(ids[0]!,104),set(ids[2]!,105)],0));
  assert.deepEqual(editor.snapshot(),project);
  const applied=await editor.apply(ids.map(id=>set(id,104)),0,{pitchView:'concert'});
  assert.deepEqual(applied.selection,ids);
  const view=editor.documentView(undefined,'written');
  for(const id of ids) assert.equal(view.noteVelocities?.[id],104);
  for(const source of (applied.document.version===3?applied.document.sources:[])) {
    assert.deepEqual(['head','tail','other'].map(id=>xmlValue(source.document.xml,id)),[104,104,null]);
  }
  const notes=await smf(applied.document);
  assert.ok(notes.some(n=>n[4]===45));assert.equal(notes.filter(n=>n[4]===104).length,3);
  const exported=exportScoreOwnerXml(applied.document);
  for(const bytes of [Buffer.from(exported),compressMusicXml(Buffer.from(exported))]) {
    const owner=importPortableScore(importScoreFile(bytes,bytes[0]===80?'file.mxl':'file.musicxml'));
    assert.equal(owner.version,3);
    assert.deepEqual(await smf(owner),notes);
  }
  const separate=importScoreDocument(scoreOwnerView(applied.document).xml);
  assert.deepEqual(ids.map(id=>xmlValue(separate.xml,id)),[104,104,104]);
});

test('bound MIDI attacks preserve channel, endpoints, controllers and source recording through an override and clear',async()=>{
  const bytes=Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[[
    {type:'controller',channel:2,controllerType:1,value:37,deltaTime:0},{type:'noteOn',channel:2,noteNumber:60,velocity:74,deltaTime:30},
    {type:'noteOff',channel:2,noteNumber:60,velocity:35,deltaTime:450},{type:'endOfTrack',deltaTime:0}]]}));
  const imported=await importMidiScore(bytes,{title:'Synth'}), editor=await createScoreOwnerEditor(imported.document);
  const id=inspectScoreDocument(imported.document).notes.find(n=>n.kind==='pitched')!.id;
  const before=await smf(imported.document), backing=scorePerformanceView(imported.document).groups;
  for (const [revision, velocity] of [[0,127],[1,null]] as const) {
    const {document}=await editor.apply([set(id,velocity)],revision);assert.ok(document.version===2);
    assert.deepEqual(document.groups,backing);
    assert.deepEqual(await smf(document),before.map(n=>[...n.slice(0,4),velocity??74,n[5]]));
    const midi=parseMidiPerformance(await exportScoreMidi(document));
    assert.deepEqual(midi.tracks.flatMap(t=>t.events.flatMap(e=>e.kind==='channel'&&e.status===0xb2?[e.data]:[])),[[1,37]]);
  }
});

test('captured attacks project one field and retain mixed legacy fragments, fractional backing and three-way reload semantics', async()=>{
  const input=[{pitch:60,startTime:.125,duration:.875,velocity:77.5,releaseVelocity:34.5,probability:0,muted:false,velocityDeviation:-10},
    {pitch:62,startTime:1,duration:1,velocity:63,muted:true,probability:.8}];
  const {document,clipSource}=await importClipScore(input,{title:'Keys',sourceEndBeat:4});
  const ids=clipSource.bindings.filter(b=>b.sourceIds.includes(clipSource.sources[0]!.id)).map(b=>b.noteId);
  assert.equal(ids.length,2);
  const raw=await projectLinkedClip(document,'legacy-clip','P1'), editor=await createScoreOwnerEditor(document);
  const after=(await editor.apply([set(ids[1]!,99)],0)).document;assert.ok(after.version===2);
  const linked=(score:typeof document)=>projectLinkedClip(score,'legacy-clip','P1');
  const target=await linked(after);
  assert.deepEqual(target,raw.map((n,i)=>i===0?{...n,velocity:99}:n));
  assert.deepEqual(deriveScoreClipEditAction('fixture',0,raw,target).changes,[{type:'update',sourceId:raw[0]!.id,velocity:99}]);
  assert.deepEqual((await projectScoreNotes(after)).notes.map(n=>[n.pitch,n.velocity,n.releaseVelocity]),[[60,99,35]]);
  const changed=target.map((n,i)=>i===0?{...n,velocity:58}:n);
  await assert.rejects(refreshClipNotation(after,'legacy-clip','P1',raw,changed));
  const adopted=await refreshClipNotation(after,'legacy-clip','P1',target,changed);
  assert.deepEqual(await linked(adopted.document),changed);
  assert.deepEqual(ids.map(id=>xmlValue(adopted.document.xml,id)),[null,null]);
  const cleared=(await editor.apply([set(ids[0]!,null)],1)).document;assert.ok(cleared.version===2);
  assert.deepEqual(await linked(cleared),raw);
  const oldXml=parseMusicXml(after.xml);oldXml.getElementById(ids[0]!)!.setAttribute('dynamics','50');
  const legacy={...after,xml:oldXml.toString()};
  assert.deepEqual(await linked(legacy),raw);
  assert.equal((await createScoreOwnerEditor(legacy)).documentView().noteVelocities?.[ids[0]!],'mixed');
});

test('a mixed V2 Leaf keeps native, MIDI and Clip recording identities in the same linked target',async()=>{
  const clip=(await importClipScore([{pitch:68,startTime:0,duration:1,velocity:71.5,probability:0.3}],{title:'Strings',sourceEndBeat:4})).document;
  const midi=(await importMidiScore(Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:100},tracks:[[
    {type:'noteOn',channel:0,deltaTime:0,noteNumber:64,velocity:49},{type:'noteOff',channel:0,deltaTime:100,noteNumber:64,velocity:29},
    {type:'endOfTrack',deltaTime:0}]]})),{title:'MIDI'})).document;
  const editor=await createScoreEditor(createScoreDocument({title:'Mixed',parts:[{id:'P',name:'Keys',clef:'treble'}],measures:1,meter:{beats:4,beatType:4}}));
  const pos={partId:'P',measureIndex:0,staff:1,voice:'1'};
  await editor.apply([{type:'insert-event',position:{...pos,offset:'0'},duration:{value:'quarter',dots:0},placement:'overwrite',content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'C',octave:4}}]}}],0);
  for(const [i,leaf] of [clip,midi].entries()) {
    const fragment=await createScoreEditor(leaf), id=inspectScoreDocument(leaf).notes.find(n=>n.kind==='pitched')!.id;
    await editor.pasteClipboard(fragment.prepareClipboard([id],id,0).text,{...pos,offset:String(i+1)},undefined,i+1);
  }
  const before=editor.snapshot();assert.ok(before.version===2);
  const group=before.groups.find(g=>g.kind==='clip')!;
  const raw=await projectLinkedClip(before,group.id,'P');
  const ids=inspectScoreDocument(before).notes.filter(n=>n.kind==='pitched').map(n=>n.id);
  const {document}=await editor.apply(ids.map(id=>set(id,103)),3);assert.ok(document.version===2);
  assert.deepEqual(document.groups,before.groups);
  const after=await projectLinkedClip(document,group.id,'P');
  assert.deepEqual(after,raw.map(n=>({...n,velocity:103})));assert.deepEqual((await smf(document)).map(n=>n[4]),[103,103,103]);
  const cleared=(await editor.apply(ids.map(id=>set(id,null)),4)).document;
  assert.deepEqual(await projectLinkedClip(cleared,group.id,'P'),raw);
  for(const ext of ['musicxml','mxl']) {
    const original=Buffer.from(exportScoreOwnerXml(document)), bytes=ext==='mxl'?compressMusicXml(original):original;
    const reopened=importPortableScore(importScoreFile(bytes,'mixed.'+ext));assert.ok(reopened.version===2);
    assert.deepEqual(reopened.groups,before.groups);assert.deepEqual(await projectLinkedClip(reopened,group.id,'P'),after);
  }
});

test('new score note entry supports inheriting or overriding the default attack',async()=>{
  const editor=await createScoreOwnerEditor(createScoreDocument({title:'Bass',parts:[{id:'P',name:'Bass',clef:'bass'}],measures:1,meter:{beats:4,beatType:4}}));
  const id=inspectScoreDocument(editor.documentView()).notes[0]!.id;
  await editor.apply([{type:'set-pitch',noteId:id,pitch:{step:'C',octave:3}}],0);
  const raw=await smf(editor.snapshot());assert.equal(raw[0]![4],80);
  assert.equal((await smf((await editor.apply([set(id,127)],1)).document))[0]![4],127);
  assert.deepEqual(await smf((await editor.apply([set(id,null)],2)).document),raw);
});

test('bulk attack edits keep anchored review positions with fixed whole-score inspection work',async t=>{
  const proto=Object.getPrototypeOf(parseMusicXml(tied().xml).documentElement!) as XmlElement;
  const get=proto.getAttribute; let enabled=false, inspected=0;
  t.mock.method(proto,'getAttribute',function(this:XmlElement,name:string){
    const value=get.call(this,name);
    if(enabled && this.localName==='note' && name==='id' && value==='n0') inspected++;
    return value;
  });
  let reference:number|undefined;
  for(const size of [8,64])for(const resolution of ['open','resolved'] as const){
    const ids=Array.from({length:size},(_,i)=>'n'+i);
    const editor=await createScoreOwnerEditor(importScoreDocument(shell(ids.map((id,i)=>bar(i+1,(i===0?setup:'')+note(id))).join(''))));
    const added=await editor.apply([{type:'add-review-comment',text:'Attack',target:[{kind:'note',noteId:'n0'}]}],0);
    const commentId=added.createdCommentIds![0]!;
    if(resolution==='resolved')await editor.apply([{type:'update-review-comment',commentId,resolution}],1);
    const before=editor.snapshot(),markers=editor.documentView().reviewCommentViews;
    inspected=0;enabled=true;
    try{await editor.apply(ids.map(id=>set(id,110)),before.revision);}finally{enabled=false;}
    assert.ok(inspected>0);reference??=inspected;assert.equal(inspected,reference);
    assert.deepEqual(editor.snapshot().reviewComments,before.reviewComments);
    assert.deepEqual(editor.documentView().reviewCommentViews,markers);
    const notes=await smf(editor.snapshot());assert.equal(notes.length,size);assert.ok(notes.every(n=>n[4]===110));
  }
});
