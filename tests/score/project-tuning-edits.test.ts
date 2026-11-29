import assert from 'node:assert/strict';
import test from 'node:test';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { indexScoreView } from '../../src/score/index.js';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { appendScoreSource, projectFromLeaf } from '../../src/score/project.js';
import { annotatedScore } from './support/musicxml.js';
import { projectNotation } from '../../src/score/project-notation.js';
import { fragmentTuningProject } from './support/fragment-tuning.js';

function guitar(cropStart = 1) {
  const { owner, sourceId, localNoteId } = fragmentTuningProject();
  const crop = owner.occurrences[0]!;
  if (cropStart !== 1) {
    const source = owner.sources[0]!.document;
    owner.sources[0]!.document = { ...source, xml: source.xml.replace('<divisions>1</divisions>', '<divisions>1</divisions><time id="time"><beats>4</beats><beat-type>4</beat-type></time>')
      .replace('<duration>2</duration>', '<duration>4</duration>').replace('<type>half</type>', '<type>whole</type>')
      .replace('<backup><duration>1', '<backup><duration>2') };
    Object.assign(crop, { sourceStart: String(cropStart), sourceEnd: '4' });
  }
  owner.occurrences.push({ id: 'whole', sourceId });
  const projection = projectNotation(owner);
  const part = (occurrence: string) => projection.displayId(occurrence, 'P')!;
  const note = (occurrence: string) => projection.displayId(occurrence, localNoteId)!;
  return { owner, sourceId, crop: note(crop.id), whole: note('whole'), cropPart: part(crop.id), wholePart: part('whole') };
}

const position = (partId: string, offset = '0', measureIndex = 0) => ({ partId, offset, measureIndex, staff: 1 });
const capo = (partId: string, value: number | null, offset = '0', measureIndex = 0) =>
  ({ type: 'set-staff-tuning' as const, position: position(partId, offset, measureIndex), capo: value });
const tab = (noteId: string, string: number, fret: number) => ({type: 'set-tab' as const, noteId, string, fret});
const meter = (partId: string, beats: number) => ({ type: 'set-time-signature' as const, scope: 'part' as const, partId, measureIndex: 0, offset: '0', groups: [{ beats, beatType: 4 }] });

test('crop and whole TAB aliases use the capo written earlier in their project revision', async () => {
  const { owner, sourceId, crop, whole, cropPart } = guitar(), editor = await createScoreOwnerEditor(owner);
  const result = await editor.apply([capo(cropPart, 2), tab(crop, 2, 0), tab(whole, 2, 2)], 0);
  assert.deepEqual(result.selection, [crop, whole]);
  assert.deepEqual(indexScoreView(editor.documentView(sourceId), true).view.notes.map(n => [n.midiPitch, n.tab]), [[61, {string: 2, fret: 2}]]);
  assert.deepEqual(await editor.undo(1), { ...owner, revision: 2 });
  assert.deepEqual(await editor.redo(2), { ...result.document, revision: 3 });
});

test('the crop selection follows the actual continuation cut by the preceding source meter edit', async () => {
  const { owner, crop, cropPart, wholePart } = guitar(2), editor = await createScoreOwnerEditor(owner);
  const result = await editor.apply([meter(wholePart, 2), {type: 'set-cue', noteId: crop, enabled: true}], 0);
  const continuation = indexScoreView(editor.documentView(), true).view.notes.find(n => n.partId === cropPart)!;
  assert.ok(continuation.cue);
  assert.deepEqual(result.selection, [continuation.id]);
});

const bFlat = {step: 'B' as const, alter: -1, octave: 3};
const chordTab = (noteId: string, fret: number) => ({type: 'add-chord-note' as const, noteId, input: {kind: 'tab' as const, string: 3, fret}});
const chordPitch = (noteId: string, pitch = bFlat) => ({type: 'add-chord-note' as const, noteId, input: {kind: 'pitched' as const, string: 3, pitch}});

test('mixed chord aliases and explicit written input use the new fragment tuning in either order', async () => {
  for (const order of ['tab-first', 'pitch-first', 'pitched-crop']) {
    const { owner, sourceId, crop, whole, cropPart } = guitar(), editor = await createScoreOwnerEditor(owner);
    const edits = order === 'tab-first' ? [chordTab(crop, 1), chordPitch(whole)] :
      order === 'pitch-first' ? [chordPitch(whole), chordTab(crop, 1)] : [chordPitch(crop)];
    const result = await editor.apply([capo(cropPart, 2), ...edits], 0);
    const notes = indexScoreView(editor.documentView(sourceId), true).view.notes;
    assert.equal(notes.length, 2);
    assert.deepEqual([notes[1]!.pitch, notes[1]!.midiPitch, notes[1]!.tab], [bFlat, 58, {string: 3, fret: 3}]);
    const display = indexScoreView(editor.documentView(), true).notes;
    assert.deepEqual(result.selection?.map(id => [display.get(id)!.view.partId, display.get(id)!.view.pitch]),
      edits.map(e => [display.get(e.noteId)!.view.partId, bFlat]));
  }
});

test('chord aliases spanning retuning reuse the created member and preserve its explicit spelling', async () => {
  for (const tabFirst of [true, false]) {
    const {owner, sourceId, crop, whole, cropPart} = guitar(), editor = await createScoreOwnerEditor(owner);
    // Before retuning crop string 3 starts at C4. Afterward it starts at A3.
    const db = {step:'D' as const, alter:-1, octave:4};
    const spelled = {type:'add-chord-note' as const, noteId:whole, input:{kind:'pitched' as const, string:3, pitch:tabFirst ? db : bFlat}};
    const result = await editor.apply(tabFirst ? [chordTab(crop, 1), capo(cropPart, 2), spelled]
      : [spelled, capo(cropPart, 2), chordTab(crop, 1)], 0);
    const notes = indexScoreView(editor.documentView(sourceId), true).view.notes;
    assert.equal(notes.length, 2);
    assert.deepEqual([notes[1]!.pitch, notes[1]!.midiPitch, notes[1]!.tab], [spelled.input.pitch, tabFirst ? 61 : 58, {string:3, fret:tabFirst ? 6 : 3}]);
    const selected = indexScoreView(editor.documentView(), true).notes;
    assert.deepEqual(result.selection!.map(id => [selected.get(id)?.view.partId, selected.get(id)?.view.midiPitch]),
      (tabFirst ? [crop, whole] : [whole, crop]).map(id => [selected.get(id)!.view.partId, notes[1]!.midiPitch]));
  }
});

test('newly split attacks and continuations use the new capo and select both initiating windows', async () => {
  for (const start of [2, 3]) for (const tuneFirst of [false, true]) {
    const {owner, crop, whole, sourceId, cropPart, wholePart} = guitar(start), editor = await createScoreOwnerEditor(owner);
    const setup = [meter(wholePart, 2), capo(wholePart, 2, '2')];
    if (tuneFirst) setup.reverse();
    const result = await editor.apply([...setup, tab(crop, 2, 0), tab(whole, 2, 2)], 0);
    const notes = indexScoreView(editor.documentView(sourceId), true).view.notes;
    assert.deepEqual(notes.map(n => [n.midiPitch, n.tab]), [[61, {string:2, fret:2}], [61, {string:2, fret:0}]]);
    const visible = indexScoreView(editor.documentView(), true).view.notes;
    assert.deepEqual(result.selection, [visible.find(n => n.partId === cropPart)!.id, visible.find(n => n.partId === wholePart)!.id]);
  }
});

const tuneString = (partId: string, string: number, pitch: import('../../src/score/types.js').WrittenPitch | null, offset = '0') =>
  ({type:'set-staff-tuning' as const, position:position(partId,offset), strings:[{string, pitch}]});

test('field claims compare authored tuning, normalize order and permit independent strings and capo', async () => {
  const {owner, cropPart, wholePart, sourceId} = guitar(), editor = await createScoreOwnerEditor(owner);
  const e = {step:'E' as const, octave:4}, a = {step:'A' as const, octave:2};
  const first = {type:'set-staff-tuning' as const,position:position(cropPart),strings:[{string:1,pitch:e},{string:5,pitch:a}]};
  const second = { ...first, position:position(wholePart,'1'), strings:[{string:5,pitch:a},{string:1,pitch:{...e,alter:0}}], capo:2 };
  await editor.apply([first, second, tuneString(cropPart, 4, {step:'D',octave:3})], 0);
  const tuning = editor.staffTuningAt(position('P','1'), {sourceId});
  assert.deepEqual(tuning.strings.map(s => s.effectiveOpen), [66,61,57,52,47,null]);
  assert.equal(tuning.capo.value, 2);
  const before = editor.snapshot();
  for (const edits of [
    [capo(cropPart,null),capo(wholePart,0,'1')],
    [first,tuneString(wholePart,1,{step:'F',alter:-1,octave:4},'1')],
    [first,tuneString(wholePart,1,null,'1')],
  ]) {
    await assert.rejects(editor.apply(edits,1), /same source item/);
    assert.deepEqual(editor.snapshot(),before);
  }
});

test('interleaved sources with the same part ID keep independent claims and roll back together', async () => {
  const {owner,sourceId,crop,whole,cropPart} = guitar();
  owner.sources.push({...owner.sources[0]!, id:'other'});
  owner.occurrences.push({id:'other-crop',sourceId:'other',sourceStart:'1',sourceEnd:'2'});
  const other = projectNotation(owner).displayId('other-crop','P')!, editor = await createScoreOwnerEditor(owner);
  await assert.rejects(editor.apply([capo(other,1),capo(cropPart,2),tab(crop,2,0),tab(whole,2,5)],0), /same source item/);
  assert.deepEqual(editor.snapshot(),owner);
  assert.equal(editor.canUndo,false);
  const result = await editor.apply([capo(cropPart,2),chordTab(crop,1),capo(other,1),chordPitch(whole)],0);
  assert.equal(result.document.revision,1);
  assert.deepEqual(indexScoreView(editor.documentView(sourceId),true).view.notes.map(n => n.midiPitch), [62,58]);
  assert.deepEqual(indexScoreView(editor.documentView('other'),true).view.notes.map(n => n.midiPitch), [62]);
  assert.equal(editor.staffTuningAt(position(other)).capo.value,1);
  assert.deepEqual(await editor.undo(1),{...owner,revision:2});
  assert.deepEqual(await editor.redo(2),{...result.document,revision:3});
});

test('an unknown string becomes playable earlier in the same batch and clearing it invalidates later input', async () => {
  const {owner,sourceId,whole,wholePart} = guitar(), editor = await createScoreOwnerEditor(owner);
  const d = {step:'D' as const,octave:3};
  const digit = tab(whole,4,12);
  await assert.rejects(editor.apply([digit],0), /tuning/);
  const done = await editor.apply([tuneString(wholePart,4,d),digit],0);
  assert.deepEqual(indexScoreView(editor.documentView(sourceId),true).view.notes[0]!.tab,{string:4,fret:12});
  const cleared = await createScoreOwnerEditor(done.document);
  await cleared.apply([tuneString(wholePart,4,null)],1);
  assert.notEqual(indexScoreView(cleared.documentView(sourceId),true).view.notes[0]!.tab?.string,4);
  await assert.rejects(editor.apply([tuneString(wholePart,4,null),digit],1));
  assert.deepEqual(editor.snapshot(),done.document);
});

test('same-pitch conflicting chord spellings and wrong post-retune TAB aliases leave no history', async () => {
  const {owner,crop,whole,cropPart} = guitar();
  owner.occurrences.push({id:'third',sourceId:owner.sources[0]!.id});
  const third=projectNotation(owner).displayId('third','held')!, editor=await createScoreOwnerEditor(owner);
  const other = {type:'add-chord-note' as const,noteId:third,input:{kind:'pitched' as const,string:3,pitch:{step:'A' as const,alter:1,octave:3}}};
  await assert.rejects(editor.apply([capo(cropPart,2),chordTab(crop,1),chordPitch(whole),other],0),/same source item/);
  await assert.rejects(editor.apply([chordTab(crop,1),capo(cropPart,2),chordPitch(whole)],0),/same source item/);
  assert.deepEqual(editor.snapshot(),owner);
  assert.equal(editor.canUndo,false);
});

test('retuning after a rebar keeps the original beat, distinguishes barline sides and clears the meter selection', async () => {
  const {owner,sourceId,first:wholePart,second:another} = twoBars();
  const editor = await createScoreOwnerEditor(owner);
  await assert.rejects(editor.apply([capo(wholePart,1,'4'),meter(wholePart,3),capo(another,2,'0',1)],0),/same source item/);
  assert.deepEqual(editor.snapshot(),owner);
  const sides = await createScoreOwnerEditor(owner);
  await sides.apply([capo(wholePart,1,'4'),capo(another,2,'0',1)],0);
  assert.deepEqual(sides.staffTuningAt(position('P','4'),{sourceId}).capo,{value:1,declaredHere:true});
  assert.deepEqual(sides.staffTuningAt(position('P','0',1),{sourceId}).capo,{value:2,declaredHere:true});
  const {document, ...feedback} = await editor.apply([meter(wholePart,3),capo(wholePart,2,'1',1),capo(another,2,'1',1)],0);
  assert.equal(document.revision,1);
  assert.deepEqual(feedback,{selection:[]});
  assert.deepEqual(editor.staffTuningAt(position('P','2',1),{sourceId}).capo,{value:2,declaredHere:true});
  assert.equal(editor.staffTuningAt(position('P','1',1),{sourceId}).capo.declaredHere,false);
});

test('a later tuning clears selection after a chord creation and after a rhythmic cursor', async () => {
  const {owner,crop,wholePart} = guitar();
  for (const edit of [chordTab(crop,1), {type:'set-duration' as const,noteIds:[crop],duration:{value:'half' as const,dots:0}}]) {
    const local=await createScoreOwnerEditor(owner);
    const {document, ...feedback}=await local.apply([edit,capo(wholePart,2,'1')],0);
    assert.equal(document.revision,1);
    assert.deepEqual(feedback,{selection:[]});
  }
});

test('a later pitch alias keeps the current playable string after the previous fingering was displaced', async () => {
  const { owner,sourceId,whole,wholePart } = guitar();
  owner.occurrences.push({id:'other',sourceId});
  const other = projectNotation(owner).displayId('other','held')!, editor = await createScoreOwnerEditor(owner);
  const pitch = {step:'D' as const,octave:4};
  await editor.apply([tab(whole,2,3),tuneString(wholePart,2,{step:'F',octave:4}),{type:'set-pitch',noteId:other,pitch}],0);
  const held=indexScoreView(editor.documentView(sourceId),true).notes.get('held')!.view;
  assert.deepEqual([held.midiPitch,held.tab],[62,{string:3,fret:7}]);
});

test('an explicitly repeated chord on the same display gets ordinary duplicate-note validation after a shared alias', async () => {
  const {owner, crop, whole, cropPart} = guitar(), editor = await createScoreOwnerEditor(owner);
  await assert.rejects(editor.apply([capo(cropPart,2),chordTab(crop,1),chordPitch(whole),chordTab(crop,1)],0),
    /already occupied|already contains/);
  assert.deepEqual(editor.snapshot(),owner);
});

test('multiple meter cuts follow only the addressed voice through coincident unisons', async () => {
  const {owner,sourceId,crop,cropPart,wholePart} = guitar(3);
  const source = owner.sources[0]!.document;
  owner.sources[0]!.document = {...source, xml:source.xml.replace('<backup>', '<note id="companion"><chord/><pitch><step>G</step><octave>3</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type></note><backup>').replace('</measure>',
    '<forward><duration>1</duration></forward><note id="unison"><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration><voice>2</voice><type>quarter</type></note></measure>')};
  const editor = await createScoreOwnerEditor(owner);
  const result = await editor.apply([meter(wholePart,2),meter(wholePart,1),{type:'set-cue',noteId:crop,enabled:true}],0);
  const sourceNotes = indexScoreView(editor.documentView(sourceId),true).view.notes;
  assert.equal(sourceNotes.filter(n=>n.voice==='1' && n.cue).length,4);
  assert.equal(Boolean(sourceNotes.find(n=>n.id==='unison')!.cue),false);
  const visible=indexScoreView(editor.documentView(),true).view.notes;
  assert.deepEqual(result.selection,[visible.find(n=>n.partId===cropPart && n.voice==='1')!.id]);
  const retired = await editor.apply([{type:'delete-note',noteId:result.selection![0]!}],1);
  assert.deepEqual(retired.selection,[]);
  assert.deepEqual(indexScoreView(editor.documentView(sourceId),true).view.notes.filter(n=>n.midiPitch===62).map(n=>n.id),['unison']);
});

function twoBars() {
  const {owner,sourceId,wholePart} = guitar(2);
  const source = owner.sources[0]!.document;
  owner.sources[0]!.document = {...source, xml:source.xml.replace('</part>', '<measure number="2"><forward><duration>4</duration></forward></measure></part>')};
  owner.occurrences.push({id:'again',sourceId});
  return {owner,sourceId,first:wholePart,second:projectNotation(owner).displayId('again','P')!};
}

test('rebar checks previously written boundary sides even when it ends the transaction', async () => {
  const {owner,sourceId,first,second} = twoBars();
  const left = capo(first,1,'4'), right = capo(second,2,'0',1);
  const rejected = await createScoreOwnerEditor(owner);
  await assert.rejects(rejected.apply([left,right,meter(first,3)],0),/same source item/);
  assert.deepEqual(rejected.snapshot(),owner);
  assert.equal(rejected.canUndo,false);
  const same = await createScoreOwnerEditor(owner);
  await same.apply([left,{...right,capo:1},meter(first,3)],0);
  assert.deepEqual(same.staffTuningAt(position('P','1',1),{sourceId}).capo,{value:1,declaredHere:true});
  const disjoint = await createScoreOwnerEditor(owner);
  const string = {...tuneString(second,5,{step:'A',octave:2}),position:right.position};
  await disjoint.apply([left,string,meter(first,3)],0);
  const at = disjoint.staffTuningAt(position('P','1',1),{sourceId});
  assert.equal(at.capo.value,1);
  assert.equal(at.strings[4]!.effectiveOpen,46);
  const apart = await createScoreOwnerEditor(owner);
  await apart.apply([left,right,meter(first,2)],0);
  assert.equal(apart.staffTuningAt(position('P','2',1),{sourceId}).capo.value,1);
  assert.equal(apart.staffTuningAt(position('P','0',2),{sourceId}).capo.value,2);
});

test('pitch and string aliases still compose across independent marking and note edits', async () => {
  const source = importScoreDocument(annotatedScore), project = appendScoreSource(source,source);
  project.occurrences[1]!.sourceId = project.sources[0]!.id;
  const editor = await createScoreOwnerEditor(project), score = inspectScoreDocument(editor.documentView());
  const [a,b] = score.parts.map(p => score.notes.find(n => n.partId===p.id && n.tab?.string===2)!);
  const other = score.notes.find(n=>n.id!==a!.id && n.partId===a!.partId && n.kind==='pitched')!;
  const later = score.notes.find(n=>n.partId===a!.partId && n.at==='1/3')!;
  await editor.apply([{type:'set-pitch',noteId:a!.id,pitch:{step:'F',octave:3}},
    {type:'set-cue',noteId:other.id,enabled:true},
    {type:'set-pitch',noteId:later.id,pitch:{step:'G',octave:4}},tab(later.id,2,8),
    tab(b!.id,4,3)],0);
  const notes = indexScoreView(editor.documentView(),true).notes;
  assert.deepEqual(notes.get(a!.id)!.view.tab,{string:4,fret:3});
  assert.equal(notes.get(b!.id)!.view.midiPitch,53);
  assert.equal(notes.get(other.id)!.view.cue,true);
  assert.deepEqual(notes.get(later.id)!.view.tab,{string:2,fret:8});
});

test('a chord entered on a project-meter continuation selects only that visible member', async () => {
  const {owner,sourceId,wholePart} = guitar(2);
  owner.occurrences = owner.occurrences.filter(o=>o.id==='whole');
  owner.timing = {meter:[{id:'bars',at:'0',groups:[{beats:2,beatType:4}]}]};
  const editor = await createScoreOwnerEditor(owner);
  const clicked = inspectScoreDocument(editor.documentView()).notes.find(n=>n.measureIndex===1 && n.kind==='pitched')!;
  const result = await editor.apply([capo(wholePart,2,'0',1),chordTab(clicked.id,1)],0);
  const added = inspectScoreDocument(editor.documentView()).notes.filter(n=>n.midiPitch===58);
  assert.equal(inspectScoreDocument(editor.documentView(sourceId)).notes.filter(n=>n.midiPitch===58).length,1);
  assert.deepEqual(added.map(n=>n.measureIndex),[0,1]);
  assert.deepEqual(result.selection,[added[1]!.id]);
});

test('after a source meter split each chord alias selects the new member under its own beat', async () => {
  const {owner,crop,cropPart,whole,wholePart} = guitar(2), editor = await createScoreOwnerEditor(owner);
  const result = await editor.apply([meter(wholePart,2),capo(cropPart,2),chordTab(crop,1),chordPitch(whole)],0);
  const heads = inspectScoreDocument(editor.documentView()).notes.filter(n=>n.midiPitch===58);
  assert.deepEqual(result.selection,[heads.find(n=>n.partId===cropPart)!.id,heads.find(n=>n.partId===wholePart && n.measureIndex===0)!.id]);
});

for (const kind of ['words','note'] as const) test(`equivalent ${kind} entry before and after a source meter edit creates one source item`, async () => {
  const {owner,sourceId,first,second} = twoBars(), editor=await createScoreOwnerEditor(owner);
  const entry = (partId:string) => {
    const pos = {...position(partId,'1',1),voice:'1'};
    return kind==='words' ? {type:'insert-annotation' as const,annotation:{kind:'words' as const,text:'dolce',placement:'above' as const,position:pos}} :
      {type:'insert-event' as const, position:pos, duration:{value:'quarter' as const,dots:0},content:{kind:'chord' as const,notes:[{kind:'tab' as const,string:3,fret:7}]}};
  };
  await editor.apply([entry(first),meter(first,3),entry(second)],0);
  const source=inspectScoreDocument(editor.documentView(sourceId));
  if (kind==='words') {
    assert.deepEqual(source.annotations.filter(a=>a.kind==='words').map(a=>[a.position.measureIndex,a.position.offset]),[[1,'2']]);
  } else {
    const added=source.notes.filter(n=>n.at==='5' && n.kind==='pitched');
    assert.deepEqual(added.map(n=>[n.measureIndex,n.tab]),[[1,{string:3,fret:7}]]);
  }
});

test('a tuning claim follows its actual measure side each time the source is rebarred', async () => {
  const {owner,sourceId,first,second} = twoBars();
  const atSides = (editor: Awaited<ReturnType<typeof createScoreOwnerEditor>>) =>
    [position('P','4'),position('P','0',1)].map(p=>editor.staffTuningAt(p,{sourceId}).capo);
  for (const prefix of [
    [meter(first,3),capo(first,1,'4'),meter(first,4)],
    [capo(first,1,'4'),meter(first,3),meter(first,4)],
  ]) {
    const before = await createScoreOwnerEditor(owner);
    await before.apply(prefix,0);
    assert.deepEqual(atSides(before),[{value:5,declaredHere:false},{value:1,declaredHere:true}]);
    const competing = await createScoreOwnerEditor(owner);
    await assert.rejects(competing.apply([...prefix,capo(second,2,'0',1)],0),/same source item/);
    assert.deepEqual(competing.snapshot(),owner);
    assert.equal(competing.canUndo,false);
    const independent = await createScoreOwnerEditor(owner);
    await independent.apply([...prefix,capo(second,2,'4')],0);
    assert.deepEqual(atSides(independent),[{value:2,declaredHere:true},{value:1,declaredHere:true}]);
    const merged = await createScoreOwnerEditor(owner);
    await assert.rejects(merged.apply([...prefix,capo(second,2,'4'),meter(first,3)],0),/same source item/);
    assert.deepEqual(merged.snapshot(),owner);
  }
});

test('all ordered pitches in one visit can use another visit’s explicit string within the same setup', async () => {
  const source = importScoreDocument(annotatedScore), owner = appendScoreSource(source,source);
  owner.occurrences[1]!.sourceId = owner.sources[0]!.id;
  const sample = await createScoreOwnerEditor(owner), score = inspectScoreDocument(sample.documentView());
  const [a,b] = score.parts.map(p => score.notes.find(n => n.partId===p.id && n.tab?.string===2)!.id);
  const pitch = (step:'C'|'F'|'G') => ({type:'set-pitch' as const,noteId:a!,pitch:{step,octave:3}});
  for (const local of [[pitch('F'),pitch('F')],[pitch('G'),pitch('F')],[pitch('F'),tab(a!,4,3)]]) {
    const editor = await createScoreOwnerEditor(owner);
    const result = await editor.apply([...local,tab(b!,4,3)],0);
    assert.deepEqual(result.selection,[a,b]);
    const notes = indexScoreView(editor.documentView(),true).notes;
    for (const id of [a!,b!]) assert.deepEqual([notes.get(id)!.view.midiPitch,notes.get(id)!.view.tab],[53,{string:4,fret:3}]);
  }
  await assert.rejects(sample.apply([pitch('C'),pitch('F'),tab(b!,4,3)],0),/another string/);
  await assert.rejects(sample.apply([pitch('F'),tab(a!,4,3)],0),/another string/);
  await assert.rejects(sample.apply([pitch('G'),pitch('F'),tab(b!,4,2)],0),/same source item/);
  assert.deepEqual(sample.snapshot(),owner);
});

test('rebar compares all authors of each declaration on both sides of a merged boundary', async () => {
  const {owner,sourceId,first,second} = twoBars();
  const merged = position('P','1',1);
  for (const order of [[first,second],[second,first]]) {
    const right = order.map(part => capo(part,2,'0',1));
    const conflict = await createScoreOwnerEditor(owner);
    await assert.rejects(conflict.apply([capo(first,1,'4'),...right,meter(first,3)],0),/same source item/);
    assert.deepEqual(conflict.snapshot(),owner);
    assert.equal(conflict.canUndo,false);
    const equal = await createScoreOwnerEditor(owner);
    await equal.apply([capo(first,2,'4'),...right,meter(first,3)],0);
    assert.deepEqual(equal.staffTuningAt(merged,{sourceId}).capo,{value:2,declaredHere:true});
  }
});

test('single-author fields at a merged boundary follow the actual declarations independently of shared strings', async () => {
  const {owner,sourceId,first,second} = twoBars();
  const a = {step:'A' as const,octave:2};
  const sharp = {step:'E' as const,alter:1,octave:3}, natural = {step:'F' as const,octave:3};
  const left = {...capo(first,1,'4'),strings:[{string:5,pitch:a},{string:4,pitch:sharp}]};
  const shared = tuneString(second,5,a,'4');
  for (const rightValue of [2,null]) for (const rightFirst of [false,true]) {
    const pitch = rightValue === null ? sharp : natural;
    const right = {...capo(first,rightValue,'0',1),strings:[{string:5,pitch:a},{string:4,pitch:rightValue === null ? null : natural}]};
    const before = rightFirst ? [right,left,shared] : [left,shared,right];
    const expected = rightValue ?? 1;
    const editor = await createScoreOwnerEditor(owner);
    const commands = [...before,meter(first,3)];
    await editor.apply(commands,0);
    const actual = editor.staffTuningAt(position('P','1',1),{sourceId});
    assert.deepEqual(actual.capo,{value:expected,declaredHere:true});
    assert.deepEqual(actual.strings[3]!.pitch,pitch);
    assert.deepEqual([actual.strings[3]!.effectiveOpen,actual.strings[4]!.effectiveOpen],[53+expected,45+expected]);
    const alias = await createScoreOwnerEditor(owner);
    await alias.apply([...commands,{...capo(second,expected,'0',1),strings:[{string:4,pitch}]}],0);
    assert.deepEqual(alias.staffTuningAt(position('P','1',1),{sourceId}), actual);
    const other = await createScoreOwnerEditor(owner);
    await assert.rejects(other.apply([...commands,capo(second,3,'0',1)],0),/same source item/);
    assert.deepEqual(other.snapshot(),owner);
  }
});

for (const placement of ['empty','overwrite'] as const) for (const aliasFret of [7,10])
  test(`a retuned ${placement} entry compares the sounding pitches of each visit (fret ${aliasFret})`, async () => {
    const {owner,sourceId,first,second} = twoBars(), editor = await createScoreOwnerEditor(owner);
    const enter = (partId:string,fret:number) => ({type:'insert-event' as const, placement,
      position:{...position(partId,'1',1),voice:'1'}, duration:{value:'quarter' as const,dots:0},
      content:{kind:'chord' as const,notes:[{kind:'tab' as const,string:3,fret}]}});
    const batch = [enter(first,7),capo(first,2,'1',1),enter(second,aliasFret)];
    if (aliasFret === 7) {
      await assert.rejects(editor.apply(batch,0),/same source item/);
      assert.deepEqual(editor.snapshot(),owner);
      assert.equal(editor.canUndo,false);
    } else {
      const result = await editor.apply(batch,0);
      const added = inspectScoreDocument(editor.documentView(sourceId)).notes.filter(n=>n.kind==='pitched' && n.at==='5');
      assert.deepEqual(added.map(n=>[n.midiPitch,n.tab]),[[67,{string:3,fret:10}]]);
      assert.deepEqual(await editor.undo(1),{...owner,revision:2});
      assert.deepEqual(await editor.redo(2),{...result.document,revision:3});
    }
  });

for (const action of ['insert fingering','move fingering','insert grace','insert slur'] as const)
  test(`a cropped note reference follows the source meter split for ${action}`,async () => {
    const {owner,sourceId,cropPart,wholePart} = guitar(2);
    const doc = owner.sources[0]!.document;
    doc.xml = doc.xml.replace('</part>','<measure number="2"><note id="tail"><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type><notations><technical><fingering id="finger">1</fingering></technical></notations></note></measure></part>');
    owner.occurrences[0]!.sourceEnd='5';
    for (const singleBatch of [false,true]) {
      const editor=await createScoreOwnerEditor(owner), setup=[meter(wholePart,2),capo(cropPart,2)];
      if (!singleBatch) await editor.apply(setup,0);
      const view=inspectScoreDocument(editor.documentView());
      const heads=view.notes.filter(n=>n.partId===cropPart && n.kind==='pitched');
      const head=heads[0]!.id, tail=heads.at(-1)!.id;
      const mark={type:'fingering' as const,text:'4'};
      let edit: import('../../src/score/types.js').ScoreEdit;
      if (action==='insert fingering') edit={type:'insert-annotation',annotation:{kind:'note-mark',noteId:head,mark}};
      else if (action==='move fingering') {
        const existing=view.annotations.find(a=>a.kind==='note-mark' && a.noteId===tail)!;
        edit={type:'update-annotation',annotationId:existing.id,change:{kind:'note-mark',noteId:head,mark}};
      } else if (action==='insert grace') edit={type:'insert-annotation',annotation:{kind:'grace',style:'acciaccatura',pitch:{step:'C',octave:4},noteId:head}};
      else edit={type:'insert-annotation',annotation:{kind:'slur',startNoteId:head,endNoteId:tail,placement:'above'}};
      const result=await editor.apply(singleBatch?[...setup,edit]:[edit],singleBatch?0:1);
      const native=inspectScoreDocument(editor.documentView(sourceId));
      const symbol=native.annotations.find(a=>action==='insert grace'?a.kind==='grace':action==='insert slur'?a.kind==='slur':
        a.kind==='note-mark' && a.mark?.type==='fingering' && a.mark.text==='4');
      assert.equal(symbol?.at,'2');
      if (symbol?.kind==='slur') assert.deepEqual(symbol.end,{noteId:'tail'});
      const displayed=inspectScoreDocument(editor.documentView()).annotations.find(a=>a.id===result.annotationSelection);
      assert.equal(displayed?.position.partId,cropPart);
      assert.equal(displayed?.kind,symbol?.kind);
    }
  });

for (const alias of [false,true]) test(`a moved chord host selects its new member${alias?' in both retuned aliases':''}`,async () => {
  const {owner,sourceId,first,second}=twoBars();
  for (const singleBatch of [false,true]) {
    const editor=await createScoreOwnerEditor(owner);
    const score=()=>inspectScoreDocument(editor.documentView()).notes;
    const host=(partId:string)=>score().find(n=>n.partId===partId && n.midiPitch===62)!.id;
    const anchorNoteId=host(first), move={type:'transform-events' as const,mode:'move' as const,
      noteIds:[anchorNoteId],anchorNoteId,target:{partId:first,measureIndex:1,offset:'0'}};
    if (!singleBatch) await editor.apply([move],0);
    const chord=(partId:string,fret:number)=>({type:'add-chord-note' as const,noteId:host(partId),input:{kind:'tab' as const,string:2,fret}});
    const edits=[chord(first,0),...(alias?[capo(first,2,'0',1),chord(second,3)]:[])];
    const result=await editor.apply(singleBatch?[move,...edits]:edits,singleBatch?0:1);
    const native=inspectScoreDocument(editor.documentView(sourceId)).notes.filter(n=>n.kind==='pitched');
    assert.deepEqual(native.map(n=>[n.at,n.midiPitch]),[['4',62],['4',64]]);
    const selected=result.selection?.map(id=>score().find(n=>n.id===id)).map(n=>[n!.partId,n!.at,n!.midiPitch]);
    assert.deepEqual(selected,alias?[[first,'4',64],[second,'4',64]]:singleBatch?[[first,'4',62],[first,'4',64]]:[[first,'4',64]]);
  }
});

test('event aliases retain member order, written spelling and each explicitly requested string',async () => {
  const {owner,sourceId,first,second}=twoBars();
  const enter=(partId:string,notes:import('../../src/score/types.js').ScoreNoteInput[])=>({type:'insert-event' as const,
    position:{...position(partId,'1',1),voice:'1'},duration:{value:'quarter' as const,dots:0},content:{kind:'chord' as const,notes}});
  const start=enter(first,[{kind:'tab',string:3,fret:7},{kind:'tab',string:2,fret:2}]);
  const g={kind:'pitched' as const,string:3,pitch:{step:'G' as const,octave:4}};
  const sharp={kind:'pitched' as const,string:2,pitch:{step:'F' as const,alter:1,octave:4}};
  const setup=[start,capo(first,2,'1',1)];
  const editor=await createScoreOwnerEditor(owner);
  await editor.apply([...setup,enter(second,[g,sharp])],0);
  const chord=inspectScoreDocument(editor.documentView(sourceId)).notes.filter(n=>n.kind==='pitched' && n.at==='5');
  assert.deepEqual(chord.map(n=>[n.pitch,n.tab]),[[g.pitch,{string:3,fret:10}],[sharp.pitch,{string:2,fret:5}]]);
  for (const other of [[sharp,g],[g,{...sharp,pitch:{step:'G' as const,alter:-1,octave:4}}],[{kind:'pitched' as const,pitch:g.pitch},sharp]]) {
    const rejected=await createScoreOwnerEditor(owner);
    await assert.rejects(rejected.apply([...setup,enter(second,other)],0),/same source item/);
    assert.deepEqual(rejected.snapshot(),owner);
    assert.equal(rejected.canUndo,false);
  }
});

test('an event alias requesting the displaced string cannot reuse a retuned head on a different string',async () => {
  const {owner,first,second}=twoBars(), editor=await createScoreOwnerEditor(owner);
  const enter=(partId:string)=>({type:'insert-event' as const,position:{...position(partId,'1',1),voice:'1'},
    duration:{value:'quarter' as const,dots:0},content:{kind:'chord' as const,notes:[{kind:'pitched' as const,string:3,pitch:{step:'G' as const,octave:4}}]}});
  const retune={...tuneString(first,3,{step:'A',octave:4}),position:position(first,'1',1)};
  await assert.rejects(editor.apply([enter(first),retune,enter(second)],0),/same source item|playable/);
  assert.deepEqual(editor.snapshot(),owner);
  assert.equal(editor.canUndo,false);
});

test('a meter cut after moving the host keeps the chord alias on its addressed member',async () => {
  const {owner,sourceId,first,second}=twoBars(), editor=await createScoreOwnerEditor(owner);
  const score=inspectScoreDocument(editor.documentView()), host=(partId:string)=>score.notes.find(n=>n.partId===partId && n.midiPitch===62)!.id;
  const a=host(first), b=host(second);
  const chord=(noteId:string,fret:number)=>({type:'add-chord-note' as const,noteId,input:{kind:'tab' as const,string:2,fret}});
  const result=await editor.apply([{type:'transform-events',mode:'move',noteIds:[a],anchorNoteId:a,target:{partId:first,measureIndex:1,offset:'0'}},
    chord(a,0),meter(first,2),capo(first,2,'0',1),chord(b,3)],0);
  const native=inspectScoreDocument(editor.documentView(sourceId)).notes.filter(n=>n.midiPitch===64);
  assert.deepEqual(native.map(n=>[n.at,n.duration,n.tab]),[['4','2',{string:2,fret:3}],['6','2',{string:2,fret:3}]]);
  const visible=inspectScoreDocument(editor.documentView()).notes;
  assert.deepEqual(result.selection,[first,second].map(part=>visible.find(n=>n.partId===part && n.at==='4' && n.midiPitch===64)!.id));
});

test('both slur endpoints follow their own meter continuations on a cropped chord',async () => {
  const {owner,sourceId,cropPart,wholePart}=guitar(2);
  const doc=owner.sources[0]!.document;
  doc.xml=doc.xml.replace('<backup>','<note id="upper"><chord/><pitch><step>A</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type></note><backup>');
  const editor=await createScoreOwnerEditor(owner);
  const [start,end]=inspectScoreDocument(editor.documentView()).notes.filter(n=>n.partId===cropPart && n.kind==='pitched');
  const result=await editor.apply([meter(wholePart,2),capo(cropPart,2),{type:'insert-annotation',
    annotation:{kind:'slur',startNoteId:start!.id,endNoteId:end!.id,placement:'above'}}],0);
  const native=inspectScoreDocument(editor.documentView(sourceId)), slur=native.annotations.find(a=>a.kind==='slur')!;
  assert.ok(slur?.kind==='slur');
  assert.deepEqual(slur.endpoints.map(e=>native.notes.find(n=>n.id===e.noteId)).map(n=>[n!.at,n!.midiPitch]),[['2',62],['2',69]]);
  const selected=inspectScoreDocument(editor.documentView()).annotations.find(a=>a.id===result.annotationSelection);
  assert.equal(selected?.position.partId,cropPart);
});

for (const dest of ['2','3']) for (const action of ['chord','alias','fingering'] as const)
  test(`a crop point follows its written continuation after a move to beat ${dest} for ${action}`,async () => {
    const {owner,sourceId,first,second}=twoBars(), crop=owner.occurrences[0]!;
    crop.sourceEnd='8';
    const cropPart=projectNotation(owner).displayId(crop.id,'P')!;
    for (const oneBatch of [false,true]) {
      const editor=await createScoreOwnerEditor(owner), visible=()=>inspectScoreDocument(editor.documentView());
      const host=(part:string)=>visible().notes.find(n=>n.partId===part && n.kind==='pitched')!.id;
      const anchorNoteId=host(first), initialCrop=host(cropPart);
      const move={type:'transform-events' as const,mode:'move' as const,noteIds:[anchorNoteId],anchorNoteId,target:{partId:first,measureIndex:0,offset:dest}};
      if (!oneBatch) await editor.apply([move],0);
      const target=oneBatch?initialCrop:visible().notes.find(n=>n.partId===cropPart && n.kind==='pitched' && n.measureIndex===1)!.id;
      const finger={type:'insert-annotation' as const,annotation:{kind:'note-mark' as const,noteId:target,mark:{type:'fingering' as const,text:'4'}}};
      const chord=(noteId:string,fret:number)=>({type:'add-chord-note' as const,noteId,input:{kind:'tab' as const,string:2,fret}});
      const result=await editor.apply([...(oneBatch?[move]:[]),action==='fingering'?finger:chord(target,0),
        ...(action==='alias'?[capo(first,2,dest),chord(host(second),3)]:[])],oneBatch?0:1);
      const native=inspectScoreDocument(editor.documentView(sourceId));
      if (action==='fingering') {
        assert.equal(native.annotations.find(a=>a.kind==='note-mark')?.at,'4');
        assert.equal(visible().annotations.find(a=>a.id===result.annotationSelection)?.position.partId,cropPart);
      } else {
        assert.deepEqual(native.notes.filter(n=>n.midiPitch===64).map(n=>n.at),[dest,'4']);
        const selected=visible().notes.filter(n=>result.selection?.includes(n.id) && n.midiPitch===64);
        assert.deepEqual(selected.map(n=>[n.partId,n.at]),action==='alias'?[[cropPart,'2'],[second,dest]]:[[cropPart,'2']]);
      }
    }
  });

for (const preparation of ['split','duration','two moves','copy'] as const)
  test(`a retained crop address stays with its written member through ${preparation}`,async () => {
    const {owner,sourceId,first}=twoBars(), crop=owner.occurrences[0]!;
    crop.sourceEnd='8';
    const doc=owner.sources[0]!.document;
    if (preparation==='split' || preparation==='duration') doc.xml=doc.xml.replace('<capo>5','<capo>2');
    if (preparation==='duration') {
      doc.xml=doc.xml.replace('<attributes><staff-details><capo>','<attributes><clef><sign>TAB</sign><line>5</line></clef><staff-details><capo>');
    }
    const editor=await createScoreOwnerEditor(owner), notation=projectNotation(owner);
    const host=notation.displayId('whole','held')!, target=notation.displayId(crop.id,'held')!;
    const move=(at:string,mode:'copy'|'move'='move')=>({type:'transform-events' as const,mode,noteIds:[host],anchorNoteId:host,target:{partId:first,measureIndex:0,offset:at}});
    const edits=preparation==='two moves'?[move('2'),move('3')]:preparation==='copy'?[move('4','copy')]:preparation==='split'?
      [{type:'split-event' as const,noteId:host,offset:'2'}]:[{type:'set-duration' as const,noteIds:[host],duration:{value:'half' as const,dots:1}}];
    await editor.apply([...edits,{type:'insert-annotation',annotation:{kind:'note-mark',noteId:target,mark:{type:'fingering',text:'4'}}}],0);
    const score=inspectScoreDocument(editor.documentView(sourceId)), mark=score.annotations.find(a=>a.kind==='note-mark');
    assert.equal(mark?.at,preparation==='two moves'?'5':preparation==='copy'?'0':'2');
    if (preparation==='copy') assert.deepEqual(score.notes.filter(n=>n.midiPitch===62).map(n=>n.at),['0','4']);
  });

test('moving a chord resolves each marked member independently of a same-voice unison on another staff',async () => {
  const {owner,sourceId,first}=twoBars(), crop=owner.occurrences[0]!;
  crop.sourceEnd='8';
  const doc=owner.sources[0]!.document;
  doc.xml=doc.xml.replace('<clef>','<staves>2</staves><clef>').replace('<backup>',
    '<note id="upper"><chord/><pitch><step>A</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type><staff>1</staff></note>'+
    '<backup><duration>4</duration></backup><note id="unison"><pitch><step>D</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type><staff>2</staff></note><backup>');
  const editor=await createScoreOwnerEditor(owner), view=inspectScoreDocument(editor.documentView());
  const cropPart=view.parts[0]!.id;
  const id=(partId:string,midiPitch:number,staff=1)=>view.notes.find(n=>n.partId===partId && n.midiPitch===midiPitch && n.staff===staff)!.id;
  const targets=[id(first,62),id(first,69)];
  const finger=(noteId:string,text:string)=>({type:'insert-annotation' as const,annotation:{kind:'note-mark' as const,noteId,mark:{type:'fingering' as const,text}}});
  await editor.apply([{type:'transform-events',mode:'move',noteIds:targets,anchorNoteId:targets[0]!,target:{partId:first,measureIndex:0,offset:'2'}},
    finger(id(cropPart,62),'1'),finger(id(cropPart,69),'2'),finger(id(cropPart,62,2),'3')],0);
  const native=inspectScoreDocument(editor.documentView(sourceId));
  const marks=native.annotations.flatMap(a=>{
    if (a.kind!=='note-mark' || a.mark?.type!=='fingering') return [];
    const n=native.notes.find(n=>n.id===a.noteId)!;
    return [[a.mark.text,n.at,n.midiPitch,n.staff]];
  }).sort();
  assert.deepEqual(marks,[['1','4',62,1],['2','4',69,1],['3','0',62,2]]);
});

test('a shortened crop point and a fully overwritten member cannot attach a marking to the remaining attack',async () => {
  const {owner,crop,whole,wholePart}=guitar(2);
  const doc=owner.sources[0]!.document;
  doc.xml=doc.xml.replace('<capo>5','<capo>2');
  const finger=(noteId:string)=>({type:'insert-annotation' as const,annotation:{kind:'note-mark' as const,noteId,mark:{type:'fingering' as const,text:'4'}}});
  const replace={type:'insert-event' as const,placement:'overwrite' as const,position:{...position(wholePart),voice:'1'},duration:{value:'whole' as const,dots:0},
    content:{kind:'chord' as const,notes:[{kind:'pitched' as const,pitch:{step:'D' as const,octave:4}}]}};
  const shorten={type:'set-duration' as const,noteIds:[whole],duration:{value:'quarter' as const,dots:0}};
  for (const edits of [[shorten,finger(crop)],[replace,finger(whole)]]) {
    const editor=await createScoreOwnerEditor(owner);
    await assert.rejects(editor.apply(edits,0),/selected note|existing score note/);
    assert.deepEqual(editor.snapshot(),owner);
    assert.equal(editor.canUndo,false);
  }
});

test('a second drag positions the selected point within the continuation generated by the first move',async () => {
  const {owner,sourceId,first}=twoBars(), crop=owner.occurrences[0]!;
  crop.sourceEnd='8';
  const editor=await createScoreOwnerEditor(owner), view=inspectScoreDocument(editor.documentView());
  const cropPart=view.parts[0]!.id, host=(part:string)=>view.notes.find(n=>n.partId===part && n.midiPitch===62)!.id;
  const move=(noteId:string,partId:string,measureIndex:number,offset:string)=>({type:'transform-events' as const,mode:'move' as const,
    noteIds:[noteId],anchorNoteId:noteId,target:{partId,measureIndex,offset}});
  const target=host(cropPart);
  await editor.apply([move(host(first),first,0,'2'),move(target,cropPart,1,'1'),
    {type:'insert-annotation',annotation:{kind:'note-mark',noteId:target,mark:{type:'fingering',text:'4'}}}],0);
  const native=inspectScoreDocument(editor.documentView(sourceId));
  assert.equal(native.notes.find(n=>n.midiPitch===62)?.at,'3');
  assert.equal(native.annotations.find(a=>a.kind==='note-mark')?.at,'5');
});

for (const write of ['entry','move'] as const)
  test(`${write} that consumes another rest retains the cropped point on its surviving tail`,async () => {
    const {owner,sourceId,first}=twoBars(), crop=owner.occurrences[0]!, start=write==='entry'?'6':'7';
    crop.sourceStart=start; crop.sourceEnd='8';
    const doc=owner.sources[0]!.document;
    doc.xml=doc.xml.replace('<measure number="2"><forward><duration>4</duration></forward>','<measure number="2"><note id="silence"><rest/><duration>4</duration><voice>1</voice><type>whole</type></note>');
    const editor=await createScoreOwnerEditor(owner), view=inspectScoreDocument(editor.documentView());
    const cropPart=view.parts[0]!.id, rest=view.notes.find(n=>n.partId===cropPart && n.kind==='rest')!.id;
    const host=view.notes.find(n=>n.partId===first && n.midiPitch===62)!.id;
    const edit=write==='entry'?{type:'insert-event' as const,position:{...position(first,'0',1),voice:'1'},duration:{value:'half' as const,dots:0},
      content:{kind:'chord' as const,notes:[{kind:'tab' as const,string:3,fret:2}]}}:
      {type:'transform-events' as const,mode:'move' as const,noteIds:[host],anchorNoteId:host,target:{partId:first,measureIndex:0,offset:'3'}};
    const result=await editor.apply([edit,{type:'insert-annotation',annotation:{kind:'note-mark',noteId:rest,mark:{type:'fermata',shape:'normal'}}}],0);
    const native=inspectScoreDocument(editor.documentView(sourceId)), mark=native.annotations.find(a=>a.kind==='note-mark');
    assert.equal(mark?.at,start);
    assert.equal(inspectScoreDocument(editor.documentView()).annotations.find(a=>a.id===result.annotationSelection)?.position.partId,cropPart);
    const resize=await createScoreOwnerEditor(owner);
    const resized=await resize.apply([edit,{type:'set-duration',noteIds:[rest],duration:{value:'eighth',dots:0}}],0);
    const selected=inspectScoreDocument(resize.documentView()).notes.filter(n=>n.kind==='rest' && resized.selection?.includes(n.id));
    assert.deepEqual(selected.map(n=>[n.partId,n.at,n.duration]),[[cropPart,'0','1/2']]);
  });

test('a point inside a shortened tuplet member follows its written ratio',async () => {
  const leaf=await createScoreEditor(createScoreDocument({title:'Triplet',parts:[{id:'P',name:'Guitar',presetId: 'treble-staff'}],measures:1,meter:{beats:4,beatType:4}}));
  const start={...position('P'),voice:'1'}, quarter={value:'quarter' as const,dots:0};
  const group=await leaf.apply([{type:'create-tuplet',position:start,actual:3,normal:2,unit:quarter}],0);
  await leaf.apply([{type:'insert-event',position:start,duration:quarter,content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'C',octave:4}}]}}],1);
  const owner=projectFromLeaf(leaf.snapshot()), crop=owner.occurrences[0]!, sourceId=crop.sourceId;
  Object.assign(crop,{sourceStart:'1/2',sourceEnd:'2'});
  owner.occurrences.push({id:'whole',sourceId});
  const editor=await createScoreOwnerEditor(owner), view=inspectScoreDocument(editor.documentView());
  const head=view.notes.find(n=>n.partId===view.parts[0]!.id && n.midiPitch===60)!.id;
  const tupletId=projectNotation(owner).displayId('whole',group.tupletSelection!)!;
  await editor.apply([{type:'edit-tuplet',tupletId,change:{kind:'ratio',actual:5,normal:2}},
    {type:'insert-annotation',annotation:{kind:'note-mark',noteId:head,mark:{type:'fingering',text:'2'}}}],owner.revision);
  const score=inspectScoreDocument(editor.documentView(sourceId)), mark=score.annotations.find(a=>a.kind==='note-mark');
  assert.ok(mark?.kind==='note-mark');
  const marked=score.notes.find(n=>n.id===mark.noteId)!;
  assert.deepEqual([marked.at,marked.duration,marked.midiPitch],['0','2/5',60]);
});
