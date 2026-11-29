import assert from 'node:assert/strict';
import test from 'node:test';
import { Buffer } from 'node:buffer';
import { parseMidi } from 'midi-file';
import { projectedPartLanes } from '../../src/app/score/live-target.js';
import { createWindowScoreDocument } from '../../src/app/score/new-score.js';
import { captureScorePassage } from '../../src/score/clipboard-fragment.js';
import { createScoreEditor } from '../../src/score/editor.js';
import type { ScoreEventTransform } from '../../src/score/types.js';
import { indexMusicXml } from '../../src/score/index.js';
import { parseMusicXml } from '../../src/score/xml.js';
import { projectPitchXml } from '../../src/score/layout-pitch.js';
import { deriveTransformAnchorPitch, projectEventTransform } from '../../src/score/event-transform-preview.js';
import { importScoreFile } from '../../src/score/files.js';
import { createScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { validateInstrumentDefinition, type InstrumentDefinition, type InstrumentDefinitions } from '../../src/score/instrument-definition.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { projectScoreNotes } from '../../src/score/note-performance.js';
import { appendScoreSource, exportScoreOwnerXml, scoreOwnerView } from '../../src/score/project.js';

const kit:InstrumentDefinition = {kind:'percussion',name:'Metal',drums:[
  {name:'Plate',key:81,displayStep:'G',displayOctave:5,notehead:'x'},
  {name:'Bell',key:23,displayStep:'G',displayOctave:5,notehead:'diamond'},
]};
const choices = ['kit','trumpet','drop'].map(key => ({instrumentId:'score-instrument_'+key,instrumentRevision:1}));
const specs:InstrumentDefinition[] = [kit,
  {kind:'pitched',clefs:[{clef:'treble'}],name:'Trumpet',transpose:{diatonic:-1,chromatic:-2},midiProgram:56,midiBank:129},
  {kind:'tab',name:'Drop D',tuning:[{step:'E',octave:4},{step:'B',octave:3},{step:'G',octave:3},{step:'D',octave:3},{step:'A',octave:2},{step:'D',octave:2}]}
];
const definitions:InstrumentDefinitions = new Map(choices.map((choice,index) => [choice.instrumentId,{revision:1,definition:specs[index]!}]));
const initial = () => createWindowScoreDocument({title:'Set',meter:{beats:4,beatType:4},measures:1,parts:choices},'en',definitions);
const target = {partId:'P1',measureIndex:0,offset:'0',staff:1,voice:'1'};
const quarter = {value:'quarter' as const,dots:0};

test('materialized drum identities, transposition and string tuning drive SMF and Live Clip notes',async () => {
  const score = initial(), editor = await createScoreEditor(score);
  const drums = inspectScoreDocument(score).parts[0]!.percussion!;
  assert.deepEqual(drums.map(({key,defaultAppearance}) => [key,defaultAppearance]),kit.drums.map(({key,displayStep,displayOctave,notehead}) => [key,{displayStep,displayOctave,notehead}]));
  await editor.apply([
    {type:'insert-event',placement:'overwrite',position:target,duration:quarter,content:{kind:'chord',notes:drums.map(d => ({kind:'unpitched',instrumentId:d.id,...d.defaultAppearance!}))}},
    {type:'insert-event',placement:'overwrite',position:{...target,partId:'P2'},duration:quarter,content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'C',octave:4}}]}},
    {type:'insert-event',placement:'overwrite',position:{...target,partId:'P3'},duration:quarter,content:{kind:'chord',notes:[{kind:'tab',string:6,fret:0}]}},
  ],0);
  const edited = editor.snapshot(), events = parseMidi(await exportScoreMidi(edited)).tracks.flat();
  assert.deepEqual(events.flatMap(e => e.type === 'noteOn' ? [e.noteNumber] : []).sort((a,b)=>a-b),[23,38,58,81]);
  assert.deepEqual(events.flatMap(e => e.type === 'noteOn' && e.channel === 9 ? [e.noteNumber] : []).sort((a,b)=>a-b),[23,81]);
  assert.ok(events.some(e => e.type === 'programChange' && e.programNumber === 56));
  assert.deepEqual(projectedPartLanes((await projectScoreNotes(edited)).notes).flat().map(n => n.pitch).sort((a,b)=>a-b),[23,38,58,81]);
  const notes = inspectScoreDocument(edited).notes.filter(n=>n.kind === 'unpitched');
  const passage = captureScorePassage(edited,notes.map(n=>n.id),notes[0]!.id);
  const empty = createScoreDocument({title:'Passage',parts:[{id:'P1',name:'Empty',presetId: 'treble-staff'}],measures:1,meter:{beats:4,beatType:4}});
  const pasted = (await (await createScoreEditor(empty)).pasteClipboard(passage.text,target,undefined,0)).document;
  const imported = inspectScoreDocument(pasted).parts[0]!.percussion!;
  for (const drum of drums) {
    const copy = imported.find(d=>d.key === drum.key)!;
    assert.notEqual(copy.id,drum.id); assert.deepEqual(copy.defaultAppearance,drum.defaultAppearance);
  }
  assert.deepEqual((await projectScoreNotes(pasted)).notes.map(n=>n.pitch).sort((a,b)=>a-b),[23,81]);
  const project = appendScoreSource(edited,empty), first = project.occurrences[0]!;
  project.occurrences.push({...first,id:'again',at:'8'});
  const parts = inspectScoreDocument(scoreOwnerView(project)).parts.filter(p=>p.percussion);
  assert.equal(parts.length,2); assert.notEqual(parts[0]!.percussion![0]!.id,parts[1]!.percussion![0]!.id);
  project.layouts = [{id:'last-kit',name:'Kit at the reprise',partIds:[parts[1]!.id]}];
  for (const layout of [undefined,'last-kit']) {
    const xml = exportScoreOwnerXml(project,layout);
    const body = importScoreFile(compressMusicXml(Buffer.from(xml)),'Kit.mxl');
    const notation = inspectScoreDocument(body);
    const visible = notation.parts.filter(p=>p.percussion);
    assert.deepEqual(visible.map(p=>p.id),(layout ? parts.slice(1) : parts).map(p=>p.id));
    for (const part of visible) {
      for (const drum of part.percussion!) assert.deepEqual(drum.defaultAppearance,drums.find(d=>d.key===drum.key)!.defaultAppearance);
      for (const n of notation.notes.filter(n=>n.partId===part.id && n.percussion)) assert.ok(part.percussion!.some(d=>d.id===n.percussion!.instrumentId));
    }
  }
});

test('TAB authoring spells fretted and open keys around the lowest staff octave in MusicXML and MIDI',async () => {
  const def:InstrumentDefinition={kind:'tab',name:'Contrabass TAB',tuning:[{step:'G',octave:2},{step:'D',octave:2},{step:'C',octave:0,alter:-1},{step:'C',octave:0,alter:-2}]};
  validateInstrumentDefinition(def);
  const ref = {instrumentId:'score-instrument_low',instrumentRevision:1};
  const score=createWindowScoreDocument({title:'Lowest octave',measures:1,meter:{beats:4,beatType:4},parts:[ref]},'en',new Map([[ref.instrumentId,{revision:1,definition:def}]]));
  const editor=await createScoreEditor(score);
  const hit=await editor.apply([{type:'insert-event',placement:'overwrite',position:target,duration:quarter,
    content:{kind:'chord',notes:[{kind:'tab',string:3,fret:0}]}}],0);
  const id=hit.selection[0]!;
  await editor.apply([{type:'add-chord-note',noteId:id,input:{kind:'tab',string:4,fret:0}}],1);
  const first=inspectScoreDocument(editor.snapshot()).notes.filter(n=>n.kind==='pitched');
  assert.deepEqual(first.map(n=>[n.pitch,n.midiPitch]),[[{step:'C',octave:0,alter:-1},11],[{step:'C',octave:0,alter:-2},10]]);
  const openEvents=parseMidi(await exportScoreMidi(editor.snapshot())).tracks.flat();
  assert.deepEqual(openEvents.flatMap(e=>e.type==='noteOn' ? [e.noteNumber] : []).sort((a,b)=>a-b),[10,11]);
  await editor.apply([{type:'set-tab',noteId:id,string:3,fret:1},{type:'set-tab',noteId:first[1]!.id,string:4,fret:1}],2);
  const events=parseMidi(await exportScoreMidi(editor.snapshot())).tracks.flat();
  assert.deepEqual(events.flatMap(e=>e.type==='noteOn' ? [e.noteNumber] : []).sort((a,b)=>a-b),[11,12]);
});

test('ordinary and cue paste preserve concert spelling between two enharmonic transposing presets', async () => {
  const choices = [{instrumentId:'score-instrument_aug',instrumentRevision:1},{instrumentId:'score-instrument_dim',instrumentRevision:1}];
  const definitions:InstrumentDefinitions = new Map(choices.map((choice,i) => [choice.instrumentId,{revision:1,definition:{
    kind:'pitched',name:i ? 'Diminished fifth' : 'Augmented fourth',clefs:[{clef:'treble'}],transpose:{diatonic:i ? -4 : -3,chromatic:-6},
  }}]));
  const initial = createWindowScoreDocument({title:'Unison',parts:choices,measures:1,meter:{beats:4,beatType:4}},'en',definitions);
  const pitches = [{step:'F',alter:1,octave:4},{step:'G',alter:-1,octave:4}] as const;
  for (const i of [0,1]) {
    const editor = await createScoreEditor(initial);
    const partId = 'P'+(i+1), destination = 'P'+(2-i);
    const source = await editor.apply([{type:'insert-event',placement:'overwrite',position:{...target,partId},duration:quarter,
      content:{kind:'chord',notes:[{kind:'pitched',pitch:pitches[i]!}]}}],0);
    const id = source.selection[0]!, text = captureScorePassage(source.document,[id],id).text;
    const edit:ScoreEventTransform = {type:'transform-events',mode:'copy',noteIds:[id],anchorNoteId:id,target:{partId:destination,measureIndex:0,offset:'0'},
      lanes:[{from:{partId,staff:1,voice:'1'},to:{partId:destination,staff:1,voice:'1'}}]};
    const index = indexMusicXml(parseMusicXml(source.document.xml));
    assert.deepEqual(projectEventTransform(index,edit).anchor.pitch,pitches[1-i]);
    assert.deepEqual(deriveTransformAnchorPitch(index,edit,pitches[1-i]!),{basis:'sounding',diatonic:0,chromatic:0});
    for (const cue of [undefined,{}]) {
      const pasted = await editor.pasteClipboard(text,{...target,partId:destination},undefined,editor.snapshot().revision,{},cue);
      const notes = inspectScoreDocument(pasted.document).notes.filter(n=>n.kind==='pitched' && n.partId===destination);
      assert.deepEqual(notes.map(n=>[n.pitch,n.midiPitch,n.cue]),[[pitches[1-i],60,!!cue]]);
      const concert = inspectScoreDocument({...pasted.document,xml:projectPitchXml(pasted.document.xml,'concert')});
      assert.deepEqual(concert.notes.filter(n=>n.kind==='pitched').map(n=>n.pitch),[{step:'C',octave:4},{step:'C',octave:4}]);
      const attacks = parseMidi(await exportScoreMidi(pasted.document)).tracks.flat().flatMap(e=>e.type==='noteOn' ? [e.noteNumber] : []);
      assert.deepEqual(attacks,cue ? [60] : [60,60]);
      assert.equal((await editor.undo(pasted.document.revision)).xml,source.document.xml);
    }
  }
});


test('per-staff preset clefs carry display octaves through create, add and MXL while instrument transposition owns sounding pitch', async () => {
  const definition: InstrumentDefinition = {kind:'pitched',name:'Two voices',clefs:[{clef:'G3',octaveChange:2},{clef:'F2',octaveChange:-2}],transpose:{diatonic:-1,chromatic:-2}};
  validateInstrumentDefinition(definition);
  const ref = {instrumentId:'score-instrument_clefs',instrumentRevision:1};
  const definitions = new Map([[ref.instrumentId,{revision:1,definition}]]);
  const initial = createWindowScoreDocument({title:'Clefs',measures:1,meter:{beats:4,beatType:4},parts:[ref]},'en',definitions);
  const values = (document: {xml:string},partId:string) => inspectScoreDocument(document).declarations.filter(d=>d.kind==='clef' && d.partId===partId).map(d=>[d.staff,d.value]);
  assert.deepEqual(values(initial,'P1'),[[1,{clef:'G3',octaveChange:2}],[2,{clef:'F2',octaveChange:-2}]]);
  const editor = await createScoreEditor(initial);
  await editor.apply([{type:'add-part',partId:'added',referencePartId:'P1',referenceStaff:1,...ref}],0,{instrumentDefinitions:definitions});
  assert.deepEqual(values(editor.snapshot(),'added'),values(initial,'P1'));
  await editor.apply([{type:'insert-event',placement:'overwrite',position:target,duration:quarter,content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'C',octave:4}}]}}],1);
  const exported = await exportScoreMidi(editor.snapshot());
  assert.deepEqual(parseMidi(exported).tracks.flat().flatMap(e=>e.type==='noteOn'?[e.noteNumber]:[]),[58]);
  const reopened = importScoreFile(compressMusicXml(Buffer.from(editor.snapshot().xml)),'Preset.mxl');
  assert.deepEqual(values(reopened,'P1'),values(initial,'P1'));
  assert.deepEqual(values(reopened,'added'),values(initial,'P1'));
  assert.deepEqual(await exportScoreMidi(reopened),exported);
  for (const value of [{clef:'F2',octaveChange:3},{clef:'G6'},{clef:'G3',octaveChange:0.5}]) assert.throws(()=>validateInstrumentDefinition({...definition,clefs:[value]}));
});
