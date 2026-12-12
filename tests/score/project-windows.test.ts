import assert from 'node:assert/strict';
import test from 'node:test';
import Fraction from 'fraction.js';
import { parseMidi, writeMidi, type MidiEvent } from 'midi-file';
import { importClipScore } from '../../src/score/clip-source.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { indexMusicXml } from '../../src/score/index.js';
import { measureKey, measureTimeline } from '../../src/score/measure-timeline.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { importMidiScore } from '../../src/score/midi.js';
import { performanceNotes } from '../../src/score/midi-performance.js';
import { appendScoreSource, exportScoreOwnerXml, importPortableScore, projectFromLeaf, scoreOwnerView, type ScoreProjectV3 } from '../../src/score/project.js';
import type { ScoreDocument } from '../../src/score/types.js';
import { midiGroup } from './support/performance.js';
import { routedClipPitchedScore, routedPitchedMidi } from './support/pitched-instrument-input.js';
import { child, childElements, childText, parseMusicXml, serializeMusicXml } from '../../src/score/xml.js';

function smf(events: MidiEvent[]) {
  return Uint8Array.from(writeMidi({ header:{ format:0, ticksPerBeat:480, numTracks:1 }, tracks:[events] }));
}
function decode(bytes: Uint8Array) {
  const midi = parseMidi(bytes), ppq = midi.header.ticksPerBeat!;
  const tracks = midi.tracks.map(track => {
    let tick = 0;
    return track.map(event => ({ ...event, at:(tick += event.deltaTime)/ppq }));
  });
  return { ppq, tracks, end:Math.max(...tracks.map(track=>track.at(-1)!.at)) };
}
const attacks = (bytes: Uint8Array) => decode(bytes).tracks.flat().filter(e=>e.type==='noteOn'||e.type==='noteOff').map(e=>[e.type,e.at,e.velocity]);
function project(document: ScoreDocument, ...occurrences: ScoreProjectV3['occurrences']): ScoreProjectV3 {
  return { format:'score-project', version:3, title:'Takes', revision:0, sources:[{ id:'take', document:document, originalId:'source-file' }],
    occurrences:occurrences.length ? occurrences : [{ id:'crop',sourceId:'take' }] };
}
function written(xml: string) {
  const index = indexMusicXml(parseMusicXml(xml)), clock = measureTimeline(index);
  return [...index.notes.values()].map(({view:n,element}) => ({
    ...n, sharedAt:clock.at(clock.measureMap.get(measureKey(n.partId,n.measureIndex))!,new Fraction(n.at)).toFraction(),
    ties:childElements(element,'tie').map(tie=>tie.getAttribute('type')),
  }));
}
const exact = () => importMidiScore(smf([
  { type:'controller',deltaTime:0,channel:5,controllerType:0,value:1 },
  { type:'controller',deltaTime:0,channel:5,controllerType:32,value:2 },
  { type:'programChange',deltaTime:0,channel:5,programNumber:3 },
  { type:'controller',deltaTime:480,channel:5,controllerType:0,value:4 },
  { type:'pitchBend',deltaTime:480,channel:5,value:200 },
  { type:'noteOn',deltaTime:480,channel:5,noteNumber:60,velocity:83 },
  { type:'noteOff',deltaTime:960,channel:5,noteNumber:60,velocity:27 },
  { type:'controller',deltaTime:480,channel:5,controllerType:10,value:79 },
  { type:'endOfTrack',deltaTime:960 },
]),{ title:'Take',grid:'1/16' });

test('occurrence window slices actual performance and score while the same source retains its full backing and undo', async () => {
  const { document } = await exact();
  const editor = await createScoreOwnerEditor(project(document,{id:'crop',sourceId:'take'}, {id:'full',sourceId:'take',laneId:'crop',at:'9'}));
  const trimmed = await editor.apply([{ type:'set-occurrence-window',occurrenceId:'crop',sourceStart:'8/2',sourceEnd:'16/2' }],0);
  if (trimmed.document.version !== 3) assert.fail();
  assert.deepEqual(trimmed.document.occurrences[0],{ id:'crop',sourceId:'take',sourceStart:'4',sourceEnd:'8' });
  assert.equal(trimmed.document.sources[0]!.originalId,'source-file');
  const visible = written(editor.documentView().xml).filter(n=>n.kind==='pitched');
  assert.deepEqual(visible.map(n=>[n.sharedAt,n.duration]),[['0','1'],['12','1'],['13','1']]);
  assert.deepEqual(visible[0]!.ties,[]);
  const bytes = await exportScoreMidi(trimmed.document);
  assert.equal(decode(bytes).ppq,480);
  assert.deepEqual(attacks(bytes),[['noteOn',0,83],['noteOff',1,27],['noteOn',12,83],['noteOff',14,27]]);
  const track = decode(bytes).tracks.find(t=>t.some(e=>e.type==='noteOn'))!;
  assert.deepEqual(track.filter(e=>e.at < 4).flatMap(e => e.type==='controller' ? [[e.at,e.controllerType,e.value]] :
    e.type==='programChange' ? [[e.at,'program',e.programNumber]] : e.type==='pitchBend' ? [[e.at,'bend',e.value]] : []),
    [[0,0,1],[0,32,2],[0,'program',3],[0,0,4],[0,'bend',200],[2,10,79]]);
  const projectXml = importPortableScore(importScoreDocument(exportScoreOwnerXml(trimmed.document)));
  assert.equal(projectXml.version,3);
  assert.equal(projectXml.occurrences[0]!.sourceStart,'4');
  assert.deepEqual(written(scoreOwnerView(projectXml).xml),written(editor.documentView().xml));
  const moved = await editor.apply([{ type:'move-occurrence',occurrenceId:'crop',at:'2' }],1);
  assert.deepEqual(attacks(await exportScoreMidi(moved.document)),[['noteOn',2,83],['noteOff',3,27],['noteOn',12,83],['noteOff',14,27]]);
  assert.deepEqual(attacks(await exportScoreMidi(await editor.undo(2))),attacks(bytes));
  const rejoined = await editor.apply([{ type:'set-occurrence-window',occurrenceId:'crop',sourceStart:null,sourceEnd:null }],3);
  assert.deepEqual(attacks(await exportScoreMidi(rejoined.document)),[['noteOn',3,83],['noteOff',5,27],['noteOn',12,83],['noteOff',14,27]]);
  assert.deepEqual(editor.leaf('take'),document);
});

test('crop gesture routes a displayed tied fragment to the complete raw note and moves absolute endpoints once', async () => {
  const take = await importMidiScore(smf([
    {type:'noteOn',deltaTime:1457,channel:5,noteNumber:60,velocity:83},
    {type:'noteOff',deltaTime:942,channel:5,noteNumber:60,velocity:27},
    {type:'endOfTrack',deltaTime:1441},
  ]), {title:'Human',grid:'1/16'});
  const editor = await createScoreOwnerEditor(project(take.document,{id:'crop',sourceId:'take',sourceStart:'4',sourceEnd:'8'}));
  const visible = written(editor.documentView().xml).find(n=>n.kind==='pitched')!;
  assert.deepEqual([visible.sharedAt,visible.duration],['0','1']);
  assert.deepEqual(attacks(await exportScoreMidi(editor.snapshot())),[['noteOn',0,83],['noteOff',479/480,27]]);
  await editor.apply([{type:'transform-events',mode:'move',noteIds:[visible.id],anchorNoteId:visible.id,target:{partId:visible.partId,sharedAt:'2'}}],0);
  const leaf = editor.leaf('take');
  if (leaf.version !== 2 || leaf.groups[0]?.kind !== 'midi') assert.fail();
  const backing = performanceNotes(leaf.groups[0].performance)[0]!;
  assert.deepEqual([backing.startTick,backing.endTick],[2417,3359]);
  assert.deepEqual(attacks(await exportScoreMidi(editor.snapshot())),[['noteOn',497/480,83],['noteOff',1439/480,27]]);
  assert.deepEqual(attacks(await exportScoreMidi(await editor.undo(1))),[['noteOn',0,83],['noteOff',479/480,27]]);
  assert.equal(decode(await exportScoreMidi(editor.snapshot())).end,4);
});

test('Clip captures retain silent negative pickup and exact trailing time in the leaf and project', async () => {
  const first = await importClipScore([{pitch:60,startTime:0,duration:1}],{title:'Capture',sourceStartBeat:-2,sourceEndBeat:1.5});
  const second = await importClipScore([{pitch:60,startTime:0,duration:1}],{title:'Capture',sourceStartBeat:-2,sourceEndBeat:3});
  assert.deepEqual([first.group.sourceOrigin,first.group.sourceEnd,second.group.sourceEnd],['-4','11/2','7']);
  for (const [capture,end] of [[first,5.5],[second,7]] as const) {
    assert.equal(decode(await exportScoreMidi(capture.document)).end,end);
    assert.equal(decode(await exportScoreMidi(project(capture.document))).end,end);
    const degree = written(scoreOwnerView(project(capture.document)).xml).find(n=>n.kind==='pitched');
    assert.equal(degree?.sharedAt,'4');
  }
  const wrapped = project(first.document,{id:'crop',sourceId:'take',sourceStart:'3',sourceEnd:'11/2'});
  const midi = await exportScoreMidi(wrapped);
  assert.deepEqual(attacks(midi).map(([kind,at])=>[kind,at]),[['noteOn',1],['noteOff',2]]);
  assert.equal(decode(midi).end,2.5);
});

function authored(body: string) {
  return importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Staff</part-name></score-part></part-list><part id="P">'+body+'</part></score-partwise>');
}
const head = (id: string, step: string, duration: number, rest = '') => `<note id="${id}"${rest}><pitch><step>${step}</step><octave>4</octave></pitch><duration>${duration}</duration></note>`;

test('a window crossing a real repeat creates two written visits and points back to the same source', async () => {
  const source = authored(`<measure number="1"><attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>
    <barline location="left"><repeat direction="forward"/></barline>${head('first','C',2)}<barline location="right"><repeat direction="backward"/></barline></measure>
    <measure number="2">${head('second','G',2)}</measure>`);
  const editor = await createScoreOwnerEditor(project(source,{id:'crop',sourceId:'take',sourceStart:'1',sourceEnd:'5'}));
  const visible = written(editor.documentView().xml).filter(note=>note.kind==='pitched');
  assert.deepEqual(visible.map(note=>[note.midiPitch,note.sharedAt,note.duration]),[[60,'0','1'],[60,'1','2'],[67,'3','1']]);
  assert.deepEqual(attacks(await exportScoreMidi(editor.snapshot())),[
    ['noteOn',0,80],['noteOff',1,64],['noteOn',1,80],['noteOff',3,64],['noteOn',3,80],['noteOff',4,64],
  ]);
  assert.notEqual(visible[0]!.id,visible[1]!.id);
  const changed = await editor.apply([{type:'set-pitch',noteId:visible[1]!.id,pitch:{step:'D',octave:4}}],0);
  assert.deepEqual(written(editor.documentView().xml).map(note=>note.midiPitch),[62,62,67]);
  assert.deepEqual(changed.selection,[visible[1]!.id]);
  await assert.rejects(editor.apply([{type:'set-pitch',noteId:'crop-second',pitch:{step:'A',octave:4}}],1), /current full score/);
  const portable = importPortableScore(importScoreDocument(exportScoreOwnerXml(editor.snapshot())));
  assert.equal(portable.version,3);
});

function doublingWinds() {
  const source=importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Wind</part-name>
    <score-instrument id="I"><instrument-name>Oboe</instrument-name><instrument-sound>wind.reed.oboe</instrument-sound></score-instrument>
    <midi-instrument id="I"><midi-bank>130</midi-bank><midi-program>69</midi-program></midi-instrument></score-part></part-list><part id="P">
    <measure number="1"><attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>
    <barline location="left"><repeat direction="forward"/></barline>${head('a','C',1)}${head('b','C',1)}</measure>
    <measure number="2">${head('c','C',1)}${head('d','C',1)}<barline location="right"><repeat direction="backward"/></barline></measure>
    </part></score-partwise>`);
  source.layouts=[{id:'solo',name:'Solo',partIds:['P']}];
  return createScoreOwnerEditor(source);
}

const changeToClarinet={type:'set-instrument-change',position:{partId:'P',measureIndex:0,staff:1,offset:'1'},presetId:'clarinet-bb'} as const;
function windAttacks(bytes:Uint8Array) {
  return decode(bytes).tracks.flatMap(track=>{
    let program:number|undefined, msb=0, lsb=0, bank=0;
    return track.flatMap(e=>{
      if (e.type==='controller' && e.controllerType===0) msb=e.value;
      if (e.type==='controller' && e.controllerType===32) lsb=e.value;
      if (e.type==='programChange') { program=e.programNumber; bank=msb*128+lsb; }
      return e.type==='noteOn' ? [[e.at,e.noteNumber,bank,program]] : [];
    });
  });
}

test('a cropped part restores the active instrument and the original transposition on each repeat', async () => {
  const editor=await doublingWinds();
  await editor.apply([changeToClarinet],0);
  const owner=projectFromLeaf(editor.leaf(),{playback:{current:{sourceStart:'2',sourceEnd:'8'}}});
  const expected=[71,71,68,71,71,71].map((program,at)=>[at,60,program===68?129:0,program]);
  const projectCopy=importPortableScore(importScoreDocument(exportScoreOwnerXml(owner)));
  assert.equal(projectCopy.version,3);
  assert.deepEqual(windAttacks(await exportScoreMidi(projectCopy,{layoutId:'solo'})),expected);
  for (const mode of ['written','concert'] as const) {
    const part=importPortableScore(importScoreDocument(exportScoreOwnerXml(owner,'solo',mode)));
    assert.equal(part.version,2);
    const xml=parseMusicXml(part.xml), route=xml.getElementsByTagName('score-instrument')[0]!.getAttribute('id');
    const changes=Array.from(xml.getElementsByTagName('instrument-change'),identity=>{
      const patch=child(identity.parentElement!,'midi-instrument')!;
      assert.equal(identity.getAttribute('id'),route);
      assert.equal(patch.getAttribute('id'),route);
      return [childText(identity,'instrument-sound'),Number(childText(patch,'midi-program'))];
    });
    assert.deepEqual(changes,[['wind.reed.clarinet.bflat',72],['wind.reed.oboe',69],['wind.reed.clarinet.bflat',72]]);
    assert.deepEqual(written(part.xml).map(n=>n.pitch?.step),mode==='written' ? ['D','D','C','D','D','D'] : Array(6).fill('C'));
    assert.deepEqual(windAttacks(await exportScoreMidi(part)),expected);
  }
});

test('a cropped part with an implicit route can change instruments and restore the inherited patch', async () => {
  const staff = authored(`<measure number="1"><attributes><divisions>1</divisions></attributes>
    ${head('a','C',1)}${head('b','C',1)}</measure><measure number="2">${head('c','C',1)}${head('d','C',1)}</measure>`);
  staff.layouts = [{id:'solo',name:'Solo',partIds:['P']}];
  const source = await createScoreOwnerEditor(staff);
  await source.apply([{...changeToClarinet, presetId:'piccolo'}], 0);
  const owner = projectFromLeaf(source.leaf(),{playback:{current:{sourceStart:'2',sourceEnd:'4'}}});
  for (const mode of ['written','concert'] as const) {
    const part = importPortableScore(importScoreDocument(exportScoreOwnerXml(owner,'solo',mode)));
    assert.equal(part.version,2);
    const first = written(part.xml)[0]!;
    const editor = await createScoreOwnerEditor(part);
    const position = {partId:first.partId,measureIndex:first.measureIndex,staff:1,offset:'0'};
    const edit = {type:'set-instrument-change',position,presetId:'trumpet-bb'} as const;
    await editor.apply([edit],part.revision);
    assert.deepEqual(windAttacks(await exportScoreMidi(editor.leaf())),[[0,60,0,56],[1,60,0,56]]);
    await editor.apply([{...edit,presetId:'tenor-saxophone'}],part.revision+1);
    assert.deepEqual(windAttacks(await exportScoreMidi(editor.leaf())),[[0,60,0,66],[1,60,0,66]]);
    await editor.apply([{...edit,presetId:null}],part.revision+2);
    assert.deepEqual(windAttacks(await exportScoreMidi(editor.leaf())),[[0,60,0,72],[1,60,0,72]]);
    assert.deepEqual(written(editor.leaf().xml).map(n=>n.pitch),written(part.xml).map(n=>n.pitch));
    const later = {...edit,position:{...position,offset:'1'}};
    await editor.apply([later],part.revision+3);
    assert.deepEqual(windAttacks(await exportScoreMidi(editor.leaf())),[[0,60,0,72],[1,60,0,56]]);
    await editor.apply([{...later,presetId:null}],part.revision+4);
    assert.deepEqual(windAttacks(await exportScoreMidi(editor.leaf())),[[0,60,0,72],[1,60,0,72]]);
    const xml = parseMusicXml(part.xml), identity = xml.getElementsByTagName('instrument-change')[0]!;
    for (const node of Array.from(identity.childNodes)) if (node.nodeType === 7) identity.removeChild(node);
    const external = await createScoreOwnerEditor(importScoreDocument(serializeMusicXml(xml)));
    await assert.rejects(external.apply([edit],0),/conflicting instrument/);
  }
});

test('a change at the start of a shifted excerpt remains editable independently of the omitted change', async () => {
  const editor=await doublingWinds();
  const horn={type:'set-instrument-change',position:{partId:'P',measureIndex:1,staff:1,offset:'0'},presetId:'horn-f'} as const;
  await editor.apply([changeToClarinet,horn],0);
  const owner=projectFromLeaf(editor.leaf(),{placement:{at:0,shift:2},playback:{current:{sourceStart:'2',sourceEnd:'4'}}});
  const part=importPortableScore(importScoreDocument(exportScoreOwnerXml(owner,'solo','written')));
  assert.equal(part.version,2);
  const opened=await createScoreOwnerEditor(part), first=written(part.xml)[0]!;
  const position={...horn.position,partId:first.partId,measureIndex:first.measureIndex};
  assert.deepEqual(windAttacks(await exportScoreMidi(part)),[[2,60,0,60],[3,60,0,60]]);
  await opened.apply([{...horn,position,presetId:'cello'}],part.revision);
  assert.deepEqual(windAttacks(await exportScoreMidi(opened.leaf())),[[2,60,0,42],[3,60,0,42]]);
  await opened.apply([{...horn,position,presetId:null}],part.revision+1);
  assert.deepEqual(written(opened.leaf().xml).map(n=>n.pitch?.step),['C','C']);
  assert.deepEqual(windAttacks(await exportScoreMidi(opened.leaf())),[[2,60,129,68],[3,60,129,68]]);
});

test('a partial Staff tie and rest use exact boundary cuts and a cropped TAB note retains string and fret', async () => {
  const staff = authored(`<measure number="1"><attributes><divisions>4</divisions><clef><sign>F</sign><line>4</line></clef></attributes>
    ${head('hidden','E',4)}<forward><duration>8</duration></forward>
    ${head('first','C',8).replace('</note>','<tie type="start"/><notations><tied type="start"/></notations></note>')}
    ${head('second','C',4).replace('</note>','<tie type="stop"/><notations><tied type="stop"/></notations></note>')}
    <note id="rest"><rest/><duration>8</duration></note></measure>`);
  const editor = await createScoreOwnerEditor(project(staff,{id:'crop',sourceId:'take',at:'2',sourceStart:'4',sourceEnd:'15/2'}));
  const visible = written(editor.documentView().xml);
  assert.deepEqual(visible.map(note=>[note.kind,note.sharedAt,note.duration,note.ties]),[['pitched','2','1',['start']],['pitched','3','1',['stop']],['rest','4','3/2',[]]]);
  const displayXml = parseMusicXml(editor.documentView().xml);
  assert.equal(displayXml.getElementsByTagName('clef').length,1);
  const exactStaff = (await import('../../src/ui/client/score/binding.js')).prepareScoreEngraving(editor.documentView().xml);
  assert.equal(exactStaff.index.notes.length,3);
  await assert.rejects(editor.apply([{type:'set-pitch',noteId:'crop-hidden',pitch:{step:'F',octave:4}}],0),/current full score/);

  const guitar = authored(`<measure number="1"><attributes><divisions>1</divisions><clef><sign>TAB</sign><line>5</line></clef>
    <staff-details><staff-lines>6</staff-lines></staff-details></attributes><forward><duration>3</duration></forward>
    ${head('guitar','A',2).replace('<octave>4','<octave>2').replace('</note>','<notations><technical><string>6</string><fret>5</fret></technical></notations></note>')}
    <forward><duration>3</duration></forward></measure>`);
  const cropped = project(guitar,{id:'crop',sourceId:'take',sourceStart:'4',sourceEnd:'8'});
  const tab = written(scoreOwnerView(cropped).xml)[0]!;
  assert.deepEqual([tab.sharedAt,tab.duration,tab.tab],['0','1',{string:6,fret:5}]);
});

test('make-time grace separates a main note written at zero from the actual window clock, including a grace-only selection', async () => {
  const source = authored(`<measure number="1"><attributes><divisions>2</divisions></attributes>
    <note id="grace"><grace make-time="1"/><pitch><step>B</step><octave>3</octave></pitch><type>eighth</type></note>${head('main','C',8)}</measure>`);
  const full = project(source);
  assert.equal(decode(await exportScoreMidi(full)).end,4.5);
  const lower = project(source,{id:'crop',sourceId:'take',sourceStart:'1/2',sourceEnd:'3/2'});
  assert.deepEqual(written(scoreOwnerView(lower).xml).map(n=>[n.midiPitch,n.grace,n.sharedAt,n.duration]),[[60,false,'0','1']]);
  assert.deepEqual(attacks(await exportScoreMidi(lower)),[['noteOn',0,80],['noteOff',1,64]]);
  const onlyGrace = project(source,{id:'crop',sourceId:'take',sourceStart:'1/4',sourceEnd:'1/2'});
  assert.deepEqual(written(scoreOwnerView(onlyGrace).xml).map(n=>[n.midiPitch,n.grace,n.sharedAt,n.duration]),[[59,true,'0','0']]);
  assert.deepEqual(attacks(await exportScoreMidi(onlyGrace)),[['noteOn',0,80],['noteOff',.25,64]]);
});

test('a window uses the executed Fine return and preserves its full source through portable XML', async () => {
  const source = authored(`<measure number="1"><attributes><divisions>1</divisions></attributes>${head('first','C',2)}<sound fine="yes"/></measure>
    <measure number="2">${head('second','D',2)}<sound dacapo="yes"/></measure>`);
  const owner = project(source,{id:'crop',sourceId:'take',sourceStart:'5',sourceEnd:'7'});
  assert.deepEqual(written(scoreOwnerView(owner).xml).map(n=>[n.midiPitch,n.sharedAt,n.duration]),[[60,'0','1']]);
  assert.deepEqual(attacks(await exportScoreMidi(owner)),[['noteOn',0,80],['noteOff',1,64]]);
  assert.equal(decode(await exportScoreMidi(owner)).end,2);
  const restored = importPortableScore(importScoreDocument(exportScoreOwnerXml(owner)));
  assert.equal(restored.version,3);
  assert.deepEqual(written(scoreOwnerView(restored,'take').xml).map(n=>n.midiPitch),[60,62]);
});

test('raw attacks and releases outside quantized notation still render and route from their audible slices', async () => {
  for (const {attack,tail,start,end,display} of [
    {attack:450,tail:930,start:'3/4',end:'1',display:['3/16','1/16']},
    {attack:480,tail:990,start:'2',end:'9/4',display:['0','1/16']},
  ]) {
    const take = await importMidiScore(smf([
      {type:'noteOn',deltaTime:attack,channel:0,noteNumber:60,velocity:83},
      {type:'noteOff',deltaTime:tail-attack,channel:0,noteNumber:60,velocity:47},
      {type:'endOfTrack',deltaTime:1920-tail},
    ]),{title:'Residual',grid:'1/16'});
    const editor = await createScoreOwnerEditor(project(take.document,{id:'crop',sourceId:'take',sourceStart:start,sourceEnd:end}));
    const visible = written(editor.documentView().xml).find(note=>note.kind==='pitched')!;
    assert.deepEqual([visible.sharedAt,visible.duration],display);
    await editor.apply([{type:'set-pitch',noteId:visible.id,pitch:{step:'D',octave:4}}],0);
    const midi = decode(await exportScoreMidi(editor.snapshot()));
    assert.equal(midi.tracks.flat().find(event=>event.type==='noteOn')?.noteNumber,62);
    assert.equal(midi.end,.25);
  }
});

test('portable cropped notation keeps source-authored entry dynamics, program, pedal and condition per unfolded visit', async () => {
  const source = authored(`<measure number="1"><attributes><divisions>1</divisions></attributes>
    <sound dynamics="30" damper-pedal="yes"><midi-instrument id="I"><midi-program>42</midi-program></midi-instrument></sound>
    <forward><duration>4</duration></forward></measure><measure number="2">${head('note','C',4)}</measure>`);
  const book = importScoreDocument(source.xml.replace('</part-name>','</part-name><score-instrument id="I"><instrument-name>Flute</instrument-name></score-instrument><midi-instrument id="I"><midi-channel>1</midi-channel><midi-program>3</midi-program></midi-instrument>'));
  const owner=project(book,{id:'crop',sourceId:'take',sourceStart:'4',sourceEnd:'8'});
  const body=importScoreDocument(scoreOwnerView(owner).xml);
  for (const bytes of [await exportScoreMidi(owner),await exportScoreMidi(body)]) {
    const events=decode(bytes).tracks.flat(), program=events.flatMap(e=>e.type==='programChange'&&e.at===0?[e.programNumber]:[]).at(-1);
    assert.equal(program,41);
    assert.deepEqual(events.flatMap(e=>e.type==='controller'&&e.controllerType===64?[[e.at,e.value]]:[]),[[0,127],[4,0]]);
    assert.deepEqual(attacks(bytes),[['noteOn',0,27],['noteOff',4,64]]);
  }
  for (const pass of [1,2]) {
    const repeat=authored(`<measure number="1"><attributes><divisions>1</divisions></attributes>
      <barline location="left"><repeat direction="forward"/></barline><sound time-only="${pass}" dynamics="30"/>${head('loop','C',4)}
      <barline location="right"><repeat direction="backward"/></barline></measure>`);
    const repeated=project(repeat,{id:'crop',sourceId:'take',sourceStart:'0',sourceEnd:'8'});
    const unfolded=importScoreDocument(scoreOwnerView(repeated).xml);
    assert.deepEqual(attacks(await exportScoreMidi(unfolded)),attacks(await exportScoreMidi(repeated)));
    assert.equal(scoreOwnerView(repeated,'take').xml,repeat.xml);
  }
});

test('a pure UI-authored annotation at a crop entry follows its effective written position across the cut', async () => {
  const capture=await importClipScore([{pitch:60,startTime:0,duration:1}],{title:'Pickup',sourceStartBeat:-.5,sourceEndBeat:4.25});
  const editor=await createScoreOwnerEditor(project(capture.document,{id:'crop',sourceId:'take',sourceStart:'7/2',sourceEnd:'33/4'}));
  const partId=written(editor.documentView().xml)[0]!.partId;
  await editor.apply([{type:'insert-annotation',annotation:{kind:'words',text:'piano',placement:'above',position:{partId,measureIndex:0,offset:'0',staff:1,voice:'1'}}}],0);
  const annotations=indexMusicXml(parseMusicXml(editor.documentView().xml)).view.annotations;
  const words=annotations.find(annotation=>annotation.kind==='words');
  assert.ok(words && words.text==='piano');
  assert.equal(words.position.offset,'0');
});

test('numeric Fine changes the actual terminal length of a revisited source event and leaves written duration and later source intact', async () => {
  const source=authored(`<measure number="1"><attributes><divisions>2</divisions></attributes>${head('first','C',4)}<sound fine="6"/></measure>
    <measure number="2">${head('second','D',4)}<sound dacapo="yes"/></measure>`);
  assert.deepEqual(attacks(await exportScoreMidi(project(source))),[
    ['noteOn',0,80],['noteOff',2,64],['noteOn',2,80],['noteOff',4,64],['noteOn',4,80],['noteOff',7,64],
  ]);
  const bounded=project(source,{id:'crop',sourceId:'take',sourceStart:'6',sourceEnd:'7'});
  assert.deepEqual(written(scoreOwnerView(bounded).xml).map(n=>[n.midiPitch,n.sharedAt,n.duration]),[[60,'0','2/3']]);
  assert.deepEqual(attacks(await exportScoreMidi(bounded)),[['noteOn',0,80],['noteOff',1,64]]);
  assert.deepEqual(written(scoreOwnerView(bounded,'take').xml).map(n=>n.duration),['2','2']);
});

test('unrestorable window entry keeps an editable source and gives a source-beat-specific MIDI diagnosis', async () => {
  const patch=await importMidiScore(smf([
    {type:'programChange',deltaTime:0,channel:0,programNumber:2},
    {type:'noteOn',deltaTime:0,channel:0,noteNumber:60,velocity:80},
    {type:'programChange',deltaTime:480,channel:0,programNumber:41},
    {type:'noteOff',deltaTime:960,channel:0,noteNumber:60,velocity:64},
    {type:'endOfTrack',deltaTime:480},
  ]),{title:'Program',grid:'1/16'});
  const open=project(patch.document,{id:'crop',sourceId:'take',sourceStart:'2',sourceEnd:'5/2'});
  const editor=await createScoreOwnerEditor(open);
  assert.equal(written(editor.documentView().xml).filter(n=>n.kind==='pitched').length,1);
  assert.equal(written(editor.documentView('take').xml).filter(n=>n.kind==='pitched').length,1);
  await assert.rejects(exportScoreMidi(open), /Source take, beat 2.*earlier patch/);
});

test('cropped navigation restores its source and retains externally changed navigation in the visible score',()=>{
  const note=(id:string)=>`<note id="${id}"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice></note>`;
  const source=importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes>'+note('before')+'<direction><direction-type><segno id="sign"/></direction-type><sound segno="A"/></direction>'+note('a')+note('b')+note('after')+'</measure></part></score-partwise>');
  const owner=project(source,{id:'crop',sourceId:'take',sourceStart:'1',sourceEnd:'3'});
  const portable=exportScoreOwnerXml(owner);
  const original=importPortableScore(importScoreDocument(portable));
  assert.ok(original.version===3);
  const write=(action:'remove'|'conflict'|'visible')=>{
    const xml=parseMusicXml(portable,true),leaf=xml.getElementsByTagName('segno')[0]!, marker=leaf.previousSibling!;
    assert.equal(marker.nodeType,7);
    if(action==='conflict') marker.parentNode!.replaceChild(xml.createProcessingInstruction('live-smith-written-navigation','["segno","Changed"]'),marker);
    else marker.parentNode!.removeChild(marker);
    if(action==='visible') leaf.setAttribute('color','#156789');
    return importPortableScore(importScoreDocument(serializeMusicXml(xml)));
  };
  const restored=write('remove');
  assert.equal(restored.version,2);
  assert.equal(parseMusicXml(restored.xml).getElementsByTagName('segno').length,1);
  assert.equal(write('conflict').version,2);
  const external=write('visible');assert.ok(external.version===2);
  assert.equal(parseMusicXml(external.xml).getElementsByTagName('segno')[0]!.getAttribute('color'),'#156789');
});

test('named project parts follow lanes across a cropped repeat and retain captured Clip timing and the hidden project tail', async () => {
  const take = await exact(), clip = await importClipScore([{pitch:72,startTime:0.0375,duration:0.4625,velocity:89,releaseVelocity:32}],{title:'Clip',sourceStartBeat:0,sourceEndBeat:2});
  const owner = project(take.document,
    {id:'loop',laneId:'lead-lane',sourceId:'take',at:'2',sourceStart:'4',sourceEnd:'6',playLength:'4',repeatFrom:'4'},
    {id:'second',laneId:'second-lane',sourceId:'clip',at:'3'},
    {id:'tail',sourceId:'take',at:'10'});
  owner.sources.push({id:'clip',document:clip.document});
  owner.layouts=[{id:'lead',name:'Lead',partIds:['lead.lane-P1']},{id:'pair',name:'Pair',partIds:['lead.lane-P1','second.lane-P1']}];
  owner.timing={tempo:[{id:'tempo',at:'0',bpm:120}],meter:[{id:'meter',at:'0',groups:[{beats:4,beatType:4}]}]};
  owner.sections=[{id:'ending',at:'12',text:'Ending'}];
  const initial=JSON.stringify(owner);
  const result=decode(await exportScoreMidi(owner,{layoutId:'pair'})), notes=result.tracks.flat().filter(e=>e.type==='noteOn' || e.type==='noteOff').sort((a,b)=>a.at-b.at);
  assert.deepEqual(notes.map(e=>[e.type,e.at,e.velocity]),[['noteOn',2,83],['noteOff',3,27],['noteOn',3.0375,89],['noteOff',3.5,32],['noteOn',4,83],['noteOff',5,27]]);
  const lead=decode(await exportScoreMidi(owner,{layoutId:'lead'}));
  assert.deepEqual(lead.tracks.flat().filter(e=>e.type==='noteOn').map(e=>[e.at,e.noteNumber,e.channel]),[[2,60,5],[4,60,5]]);
  assert.deepEqual(lead.tracks.flat().filter(e=>e.type==='programChange' && e.programNumber===3).map(e=>e.at),[2,4]);
  assert.deepEqual(lead.tracks.flat().filter(e=>e.type==='marker').map(e=>[e.at,e.text]),[[12,'Ending']]);
  assert.equal(lead.end,18);assert.equal(result.end,18);assert.equal(JSON.stringify(owner),initial);
});

test('cropping resolves metadata associations on the retained track and reports conflicts only for delivered events', async () => {
  const {document} = await importMidiScore(smf([
    {type:'portPrefix',deltaTime:0,port:5}, {type:'channelPrefix',deltaTime:0,channel:3},
    {type:'lyrics',deltaTime:0,text:'Before'}, {type:'noteOn',deltaTime:0,channel:7,noteNumber:67,velocity:72},
    {type:'text',deltaTime:12,text:'Shared before'}, {type:'noteOff',deltaTime:88,channel:7,noteNumber:67,velocity:41},
    {type:'channelPrefix',deltaTime:10,channel:3}, {type:'lyrics',deltaTime:480,text:'Soprano'},
    {type:'noteOn',deltaTime:30,channel:3,noteNumber:60,velocity:82}, {type:'text',deltaTime:10,text:'Shared after'},
    {type:'noteOff',deltaTime:270,channel:3,noteNumber:60,velocity:27}, {type:'endOfTrack',deltaTime:80},
  ]),{title:'Voices'});
  const part=midiGroup(document).parts.find(p=>p.channel===4)!.partId;
  const owner=project(document);
  owner.layouts=[{id:'solo',name:'Solo',partIds:['crop-'+part]}];
  const metadata = (bytes:Uint8Array) => decode(bytes).tracks.flatMap(track => {
    let prefix:number|null=null, port=0;
    return track.flatMap(e=>{
      if (e.type==='channelPrefix') prefix=e.channel;
      else if ('channel' in e) prefix=null;
      if (e.type==='portPrefix') port=e.port;
      return e.type==='lyrics'||e.type==='text' ? [[e.text,Math.round(e.at*480),prefix,port]] : [];
    });
  });
  assert.deepEqual(metadata(await exportScoreMidi(owner)),[['Before',0,3,5],['Shared before',12,null,5],['Soprano',590,3,5],['Shared after',630,null,5]]);
  await assert.rejects(exportScoreMidi(owner,{layoutId:'solo'}),/tick 12:.*channel prefix/u);
  Object.assign(owner.occurrences[0]!,{sourceStart:'1',sourceEnd:'2'});
  for (const options of [{},{layoutId:'solo'}]) {
    const bytes=await exportScoreMidi(owner,options);
    assert.deepEqual(metadata(bytes),[['Soprano',110,3,5],['Shared after',150,null,5]]);
    assert.deepEqual(decode(bytes).tracks.flat().flatMap(e=>e.type==='noteOn'?[[e.noteNumber,e.channel,e.velocity]]:[]),[[60,3,82]]);
  }
});

test('a hidden recorded grace donor retains its native release residual after borrowing', async () => {
  const {document}=await importMidiScore(smf([
    {type:'noteOn',deltaTime:0,channel:0,noteNumber:64,velocity:80},{type:'noteOn',deltaTime:0,channel:1,noteNumber:60,velocity:82},
    {type:'noteOff',deltaTime:1431,channel:1,noteNumber:60,velocity:25},{type:'noteOn',deltaTime:9,channel:1,noteNumber:67,velocity:80},
    {type:'noteOff',deltaTime:480,channel:1,noteNumber:67,velocity:29},{type:'noteOff',deltaTime:0,channel:0,noteNumber:64,velocity:33},
    {type:'endOfTrack',deltaTime:0},
  ]),{title:'Duet',grid:'1/16'});
  const score=document, xml=parseMusicXml(score.xml), notes=[...indexMusicXml(xml).notes.values()];
  const donor=notes.find(n=>n.view.midiPitch===60)!, following=notes.find(n=>n.view.midiPitch===67)!;
  donor.element.setAttribute('release',new Fraction(donor.divisions).mul(4).toFraction());
  const {appendElement}=await import('../../src/score/xml.js');
  const graceNote=xml.createElement('note');graceNote.setAttribute('id','g');
  appendElement(graceNote,'grace').setAttribute('steal-time-previous','25');
  const pitch=appendElement(graceNote,'pitch');appendElement(pitch,'step','D');appendElement(pitch,'octave','4');
  appendElement(graceNote,'voice','1');appendElement(graceNote,'type','eighth');
  following.element.parentNode!.insertBefore(graceNote,following.element);
  score.xml=serializeMusicXml(xml);score.layouts=[{id:'solo',name:'Solo',partIds:[midiGroup(document).parts.find(p=>p.channel===1)!.partId]}];
  const full=decode(await exportScoreMidi(score)), solo=decode(await exportScoreMidi(score,{layoutId:'solo'}));
  assert.equal(full.end*480,2991);
  assert.equal(full.tracks.flat().find(e=>e.type==='noteOff' && e.noteNumber===60)!.at*480,2991);
  assert.equal(solo.end*480,2991);
  assert.deepEqual(solo.tracks.flat().flatMap(e=>e.type==='noteOn'?[e.noteNumber]:[]),[64]);
});

for (const controlsFirst of [true,false]) test('a window needs a definite attack patch across simultaneous tracks, controls first '+controlsFirst,async () => {
  const notes: MidiEvent[] = [{type:'noteOn',channel:4,noteNumber:60,velocity:80,deltaTime:480},
    {type:'noteOff',channel:4,noteNumber:60,velocity:25,deltaTime:960},{type:'endOfTrack',deltaTime:0}];
  for (const programNumber of [55,0]) {
    const control: MidiEvent[] = [{type:'programChange',channel:4,deltaTime:480,programNumber},{type:'endOfTrack',deltaTime:0}];
    const tracks = controlsFirst ? [control,notes] : [notes,control];
    const bytes = Uint8Array.from(writeMidi({header:{format:1,ticksPerBeat:480,numTracks:2},tracks}));
    const {document} = await importMidiScore(bytes,{title:'Shared device',grid:'1/16'});
    const window = project(document,{id:'crop',sourceId:'take',sourceStart:'3/2',sourceEnd:'5/2'});
    if (programNumber) await assert.rejects(() => exportScoreMidi(window),/program change while notes still sound/);
    else assert.deepEqual(attacks(await exportScoreMidi(window)),[['noteOn',0,80],['noteOff',1,25]]);
  }
});

for (const bankFirst of [true,false]) test('a later Program can resolve simultaneous bank selection on independent tracks, bank first '+bankFirst,async () => {
  for (const resolve of [true,false]) {
    const bank: MidiEvent[] = [{type:'controller',channel:4,controllerType:32,value:12,deltaTime:480},{type:'endOfTrack',deltaTime:0}];
    const notes: MidiEvent[] = [{type:'programChange',programNumber:38,channel:4,deltaTime:480},
      ...(resolve ? [{type:'programChange' as const,programNumber:38,channel:4,deltaTime:240}] : []),
      {type:'noteOn',channel:4,noteNumber:60,velocity:80,deltaTime:resolve?240:480},
      {type:'noteOff',channel:4,noteNumber:60,velocity:25,deltaTime:960},{type:'endOfTrack',deltaTime:0}];
    const tracks = bankFirst ? [bank,notes] : [notes,bank];
    const {document} = await importMidiScore(Uint8Array.from(writeMidi({header:{format:1,ticksPerBeat:480,numTracks:2},tracks})),
      {title:'Shared bank selection',grid:'1/16'});
    const window = project(document,{id:'crop',sourceId:'take',sourceStart:'5/2',sourceEnd:'7/2'});
    if (!resolve) await assert.rejects(() => exportScoreMidi(window),/share channel state/);
    else {
      const output = decode(await exportScoreMidi(window)).tracks.flat();
      assert.deepEqual(output.flatMap(e=>e.type==='controller' ? [[e.controllerType,e.value]] : e.type==='programChange' ? [[e.programNumber]] : []),[[32,12],[38]]);
    }
  }
});

for (const controlFirst of [true,false]) test('simultaneous Programs confirm the bank written before the final Program, controls first '+controlFirst,async () => {
  const pc: MidiEvent = {type:'programChange',channel:4,programNumber:38,deltaTime:0};
  const bank: MidiEvent = {type:'controller',channel:4,controllerType:32,value:12,deltaTime:480};
  const end: MidiEvent = {type:'endOfTrack',deltaTime:0};
  for (const deltaTime of [0,480]) {
    const notes: MidiEvent[] = [bank,pc,{type:'noteOn',channel:4,noteNumber:60,velocity:80,deltaTime},
      {type:'noteOff',channel:4,noteNumber:60,velocity:25,deltaTime:960},end];
    const controls: MidiEvent[] = [{...pc,deltaTime:480},end];
    const {document} = await importMidiScore(Uint8Array.from(writeMidi({header:{format:1,ticksPerBeat:480,numTracks:2},
      tracks:controlFirst ? [controls,notes] : [notes,controls]})),{title:'Confirmed bank',grid:'1/16'});
    const window = project(document,{id:'window',sourceId:'take',sourceStart:deltaTime?'5/2':'3/2',sourceEnd:deltaTime?'7/2':'5/2'});
    const output = decode(await exportScoreMidi(window)).tracks.flat();
    assert.deepEqual(output.flatMap(e=>e.type==='controller' ? [[e.controllerType,e.value]] : e.type==='programChange' ? [[e.programNumber]] : []),[[32,12],[38]]);
    assert.deepEqual(output.filter(e=>e.type==='noteOn'||e.type==='noteOff').map(e=>[e.at,e.velocity]),[[0,80],[1,25]]);
  }
});

for (const repeat of ['placement', 'barline']) test('a '+repeat+' repeat restores the active bank when the pending bank already matches', async () => {
  const on: MidiEvent = {type:'noteOn',channel:5,noteNumber:60,velocity:80,deltaTime:0};
  const off: MidiEvent = {type:'noteOff',channel:5,noteNumber:60,velocity:30,deltaTime:480};
  const bank: MidiEvent = {type:'controller',channel:5,controllerType:0,value:3,deltaTime:0};
  const {document} = await importMidiScore(smf([
    on,off,bank,{type:'programChange',channel:5,programNumber:0,deltaTime:0},{...bank,value:0},on,off,
    {type:'endOfTrack',deltaTime:960},
  ]),{title:'Program zero in another bank',grid:'1/16'});
  const owner = repeat==='placement' ? project(document,{id:'first',sourceId:'take'},{id:'second',sourceId:'take',laneId:'first',at:'4'})
    : {...document,xml:document.xml.replace('</measure>', '<barline location="right"><repeat direction="backward"/></barline></measure>')};
  const played = decode(await exportScoreMidi(owner)).tracks.flat();
  let pending = 0, active = 0;
  const patches = [];
  for (const event of played) {
    if (event.type==='controller' && event.controllerType===0) pending = event.value;
    if (event.type==='programChange') active = pending;
    if (event.type==='noteOn') patches.push([event.at,active,pending]);
  }
  assert.deepEqual(patches,[[0,0,0],[1,3,0],[4,0,0],[5,3,0]]);
});

for (const reverse of [false,true]) test('a barline return restores one shared patch and volume across tracks, reversed '+reverse, async () => {
  const banks: MidiEvent[] = [
    {type:'controller',channel:0,controllerType:0,value:1,deltaTime:1},
    {type:'controller',channel:0,controllerType:7,value:40,deltaTime:0},
    {type:'controller',channel:0,controllerType:0,value:2,deltaTime:23},
    {type:'endOfTrack',deltaTime:8},
  ];
  const melody: MidiEvent[] = [
    {type:'programChange',channel:0,programNumber:38,deltaTime:2},
    {type:'noteOn',channel:0,noteNumber:67,velocity:90,deltaTime:14},
    {type:'noteOff',channel:0,noteNumber:67,velocity:30,deltaTime:4},
    {type:'programChange',channel:0,programNumber:38,deltaTime:6},
    {type:'controller',channel:0,controllerType:7,value:80,deltaTime:0},
    {type:'noteOn',channel:0,noteNumber:67,velocity:82,deltaTime:2},
    {type:'noteOff',channel:0,noteNumber:67,velocity:28,deltaTime:4},
    {type:'endOfTrack',deltaTime:0},
  ];
  const {document} = await importMidiScore(Uint8Array.from(writeMidi({header:{format:1,ticksPerBeat:4,numTracks:2},
    tracks:reverse ? [melody,banks] : [banks,melody]})),{title:'Shared receiver',grid:'1/16'});
  const score = {...document,xml:document.xml.replace('<measure number="2">',
    '<measure number="2"><barline location="left"><repeat direction="forward"/></barline>')
    .replace('</measure></part>','<barline location="right"><repeat direction="backward"/></barline></measure></part>')};
  const {tracks} = decode(await exportScoreMidi(score));
  const attacks = tracks.find(track => track.some(e => e.type==='noteOn'))!;
  const entry = attacks.filter(e=>e.at===8);
  const attack = entry.findIndex(e=>e.type==='noteOn');
  assert.deepEqual(entry.slice(0,attack).flatMap(e=>e.type==='controller' && e.controllerType===7 ? [e.value] : []),[40]);
  assert.deepEqual(entry.flatMap<(string|number)[]>(e=>e.type==='controller' && e.controllerType===0 ? [[e.type,e.controllerType,e.value]]
    : e.type==='programChange' ? [[e.type,e.programNumber]] : e.type==='noteOn' ? [[e.type,e.noteNumber]] : []),
    [['controller',0,1],['programChange',38],['noteOn',67]]);
});

for (const reverse of [false,true]) test('a cropped shared receiver needs one final value per controller, reversed '+reverse, async () => {
  for (const resolve of [false,true]) {
    const volume: MidiEvent = {type:'controller',channel:0,controllerType:7,value:100,deltaTime:1};
    const controls: MidiEvent[] = [volume,{type:'endOfTrack',deltaTime:15}];
    const melody: MidiEvent[] = [
      {...volume,value:40},...(resolve ? [{...volume,value:73}] : []),
      {type:'noteOn',channel:0,noteNumber:67,velocity:90,deltaTime:resolve ? 6 : 7},
      {type:'noteOff',channel:0,noteNumber:67,velocity:30,deltaTime:4},{type:'endOfTrack',deltaTime:4},
    ];
    const {document} = await importMidiScore(Uint8Array.from(writeMidi({header:{format:1,ticksPerBeat:4,numTracks:2},
      tracks:reverse ? [melody,controls] : [controls,melody]})),{title:'Volume',grid:'1/16'});
    const crop = project(document,{id:'crop',sourceId:'take',sourceStart:'3/2',sourceEnd:'4'});
    if (!resolve) await assert.rejects(exportScoreMidi(crop),/share channel state/);
    else assert.deepEqual(decode(await exportScoreMidi(crop)).tracks.flat().flatMap(e=>e.type==='controller' ? [[e.at,e.controllerType,e.value]] : []),[[0,7,73]]);
  }
});

test('cropping skips empty receiving tracks and retains the end of a silent last placement',async () => {
  const take = (channel:number,offset:number):MidiEvent[] => [
    {type:'noteOn',channel,noteNumber:61,velocity:85,deltaTime:offset},
    {type:'noteOff',channel,noteNumber:61,velocity:32,deltaTime:480},
    {type:'endOfTrack',deltaTime:1440-offset},
  ];
  const {document} = await importMidiScore(Uint8Array.from(writeMidi({header:{format:1,ticksPerBeat:480,numTracks:2},
    tracks:[take(1,0),take(2,960)]})),{title:'Two tracks',grid:'1/16'});
  const first = {id:'first',sourceId:'take',sourceStart:'0',sourceEnd:'1'};
  const crop = decode(await exportScoreMidi(project(document,first)));
  assert.equal(crop.tracks.filter(track=>track.every(e=>e.type==='endOfTrack')).length,0);
  assert.equal(crop.end,1);
  const withSilence = await exportScoreMidi(project(document,first,
    {id:'tail',laneId:'first',sourceId:'take',at:'4',sourceStart:'3',sourceEnd:'4'}));
  assert.deepEqual(attacks(withSilence),[['noteOn',0,85],['noteOff',1,32]]);
  assert.equal(decode(withSilence).end,5);
});

test('a bad recorded attack restricts only a reassignment to its own project receiver', async () => {
  const winds = await routedClipPitchedScore();
  winds.xml = winds.xml.replace('<midi-instrument id="Cl">','<midi-instrument id="Cl"><midi-channel>1</midi-channel>')
    .replace('<midi-instrument id="Fl">','<midi-instrument id="Fl"><midi-channel>2</midi-channel>');
  const head = inspectScoreDocument(winds).notes.find(note=>note.kind==='pitched')!;
  const lane = {partId:head.partId,voice:head.voice,staff:head.staff};
  for (const channel of [1,5]) {
    const {document} = await importMidiScore(smf([
      {type:'programChange',channel,programNumber:73,deltaTime:0},
      {type:'noteOn',channel,noteNumber:65,velocity:80,deltaTime:0},
      {type:'noteOff',channel,noteNumber:65,velocity:34,deltaTime:480},
      {type:'endOfTrack',deltaTime:1440},
    ]),{title:'Offset',grid:'1/16'});
    const invalid = {...document,xml:document.xml.replace('<note id=', '<note attack="-1" id=')};
    const owner = appendScoreSource(project(winds),invalid);
    await assert.rejects(exportScoreMidi(owner),/invalid endpoint/);
    const editor = await createScoreOwnerEditor(owner), before = editor.snapshot();
    const result = editor.apply([{type:'transform-events',mode:'copy',noteIds:[head.id],anchorNoteId:head.id,
      target:{partId:head.partId,measureIndex:0,offset:'2'},lanes:[{from:lane,to:{...lane,instrumentId:'Fl'}}]}],
      owner.revision,{sourceId:'take'});
    if (channel===1) {
      await assert.rejects(result,/invalid endpoint/);
      assert.deepEqual(editor.snapshot(),before);
      assert.equal(editor.canUndo,false);
    } else {
      const {document:changed} = await result;
      await assert.rejects(exportScoreMidi(changed),/invalid endpoint/);
      assert.deepEqual((await routedPitchedMidi(editor.leaf('take'))).notes,[[0,0,60],[2,1,60]]);
      assert.deepEqual(await editor.undo(changed.revision),{...before,revision:changed.revision+1});
    }
  }
});


for (const mode of ['barline','placement','pending bank']) test('simultaneous attacks on separate tracks share a deterministic '+mode+' entry',async () => {
  const channel = 0, placed = mode==='placement';
  const bank: MidiEvent = {type:'controller',channel,controllerType:0,value:1,deltaTime:2};
  const volume: MidiEvent = {type:'controller',channel,controllerType:7,value:40,deltaTime:0};
  const program: MidiEvent = {type:'programChange',channel,programNumber:38,deltaTime:0};
  const end: MidiEvent = {type:'endOfTrack',deltaTime:0};
  const controls: MidiEvent[] = [
    bank,program,volume,...(mode==='pending bank' ? [{...bank,value:3,deltaTime:0}] : []),
    {...bank,value:2,deltaTime:24},{...program,programNumber:41},{...volume,value:80},{...end,deltaTime:6},
  ];
  const melody = (noteNumber:number): MidiEvent[] => [
    {type:'noteOn',channel,noteNumber,velocity:90,deltaTime:placed ? 0 : 16},
    {type:'noteOff',channel,noteNumber,velocity:30,deltaTime:4},
    {type:'noteOn',channel,noteNumber,velocity:82,deltaTime:placed ? 24 : 8},
    {type:'noteOff',channel,noteNumber,velocity:28,deltaTime:4},end,
  ];
  const {document} = await importMidiScore(Uint8Array.from(writeMidi({header:{format:1,ticksPerBeat:4,numTracks:3},
    tracks:[controls,melody(67),melody(65)]})),{title:'Shared entry',grid:'1/16'});
  const score = placed ? project(document,{id:'intro',sourceId:'take'},{id:'again',sourceId:'take',laneId:'intro',at:'8'})
    : {...document,xml:document.xml.replaceAll('<measure number="2">','<measure number="2"><barline location="left"><repeat direction="forward"/></barline>')
      .replaceAll('</measure></part>','<barline location="right"><repeat direction="backward"/></barline></measure></part>')};
  if (mode==='pending bank') {
    await assert.rejects(exportScoreMidi(score),/cannot restore MIDI state/);
    return;
  }
  const {tracks} = decode(await exportScoreMidi(score));
  for (const order of [tracks,[...tracks].reverse()]) {
    let bank = 0, selected = 0, program = 0, volume = 100;
    const entries = order.flat().sort((a,b)=>a.at-b.at).flatMap(event=>{
      if (event.type==='controller' && event.controllerType===0) bank = event.value;
      if (event.type==='controller' && event.controllerType===7) volume = event.value;
      if (event.type==='programChange') { selected = bank; program = event.programNumber; }
      return event.type==='noteOn' && event.at===8 ? [[event.noteNumber,selected,program,volume]] : [];
    });
    const patch = placed ? [0,0,100] : [1,38,40];
    assert.deepEqual(entries.sort(),[[65,...patch],[67,...patch]]);
  }
});
