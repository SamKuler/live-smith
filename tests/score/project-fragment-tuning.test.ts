import assert from 'node:assert/strict';
import test from 'node:test';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { indexScoreView } from '../../src/score/index.js';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { Buffer } from 'node:buffer';
import { writeMidi } from 'midi-file';
import { importScoreDocument } from '../../src/score/document.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { exportScoreOwnerXml, importPortableScore, publishedScoreView, scoreOwnerView } from '../../src/score/project.js';
import { projectNotation } from '../../src/score/project-notation.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { importMidiScore } from '../../src/score/midi.js';
import { parseMidiPerformance, performanceNotes } from '../../src/score/midi-performance.js';
import { projectScoreNotes } from '../../src/score/note-performance.js';
import { scorePerformanceView } from '../../src/score/performance-groups.js';
import { ScoreError, type ScoreEdit } from '../../src/score/types.js';
import { child, directText, parseMusicXml, scoreProjectFields, serializeMusicXml, xmlAddressOwners, xmlReferenceTokens } from '../../src/score/xml.js';
import { fragmentTuningProject } from './support/fragment-tuning.js';

test('a cropped D4 keeps its attack fingering in parentheses and identifies its native note', async () => {
  const {owner, displayId, sourceId, localNoteId} = fragmentTuningProject();
  const editor = await createScoreOwnerEditor(owner);
  const view = editor.documentView();
  assert.deepEqual(view.sourceFingerings, { [displayId]: {sourceId, localNoteId, measureIndex:0, staff:1} });
  const note = indexScoreView(view, true).notes.get(displayId)!;
  assert.deepEqual([note.view.midiPitch, note.view.tab, child(note.element,'notehead')?.getAttribute('parentheses')], [62, {string:2,fret:3}, 'yes']);
  assert.equal(child(parseMusicXml(exportScoreOwnerXml(owner),true).getElementById(displayId)!, 'notehead')?.getAttribute('parentheses'), 'yes');
});

test('a cropped G4 shows third fret on string two while the source keeps its eighth fret', async () => {
  const {owner, displayId, sourceId, localNoteId} = fragmentTuningProject();
  const source = owner.sources[0]!.document;
  source.xml = source.xml.replace('<step>D</step>','<step>G</step>').replace('<fret>3</fret>','<fret>8</fret>');
  const editor = await createScoreOwnerEditor(owner);
  const view = editor.documentView();
  assert.deepEqual(indexScoreView(view,true).notes.get(displayId)?.view.tab, {string:2,fret:3});
  assert.equal(view.sourceFingerings,undefined);
  assert.deepEqual(indexScoreView(editor.documentView(sourceId),true).notes.get(localNoteId)?.view.tab,{string:2,fret:8});
});

test('entering the displayed reference digits assigns the fragment pitch to the source attack', async () => {
  const {owner, displayId, sourceId, localNoteId} = fragmentTuningProject();
  const editor = await createScoreOwnerEditor(owner);
  const result = await editor.apply([{type:'set-tab',noteId:displayId,string:2,fret:3}],0);
  const source = indexScoreView(scoreOwnerView(result.document,sourceId),true).notes.get(localNoteId)!.view;
  assert.deepEqual([source.midiPitch,source.tab],[67,{string:2,fret:8}]);
  assert.equal(editor.documentView().sourceFingerings,undefined);
});

const tab = (noteId: string, string: number, fret: number): ScoreEdit => ({type:'set-tab',noteId,string,fret});
const chord = (noteId: string, string: number, fret: number): ScoreEdit => ({type:'add-chord-note',noteId,input:{kind:'tab',string,fret}});
const tuning = '<staff-tuning line="5"><tuning-step>B</tuning-step><tuning-octave>3</tuning-octave></staff-tuning>';
const pitchTab = (xml:string) => indexScoreView({xml},true).view.notes.filter(n => n.kind === 'pitched').map(n => [n.midiPitch,n.tab]);

test('an explicit zero fret and a different string are evaluated at the visible beat', async () => {
  const {owner, displayId, sourceId} = fragmentTuningProject(), editor = await createScoreOwnerEditor(owner);
  await editor.apply([tab(displayId,2,0)],0);
  assert.deepEqual(pitchTab(editor.documentView(sourceId).xml), [[64,{string:2,fret:5}]]);
  assert.deepEqual(pitchTab(editor.documentView().xml), [[64,{string:2,fret:0}]]);
  const unchanged = await editor.apply([tab(displayId,2,0)],1);
  assert.equal(unchanged.document.revision,1);
  await editor.apply([tab(displayId,3,2)],1);
  assert.deepEqual(pitchTab(editor.documentView(sourceId).xml), [[62,{string:3,fret:7}]]);
  assert.deepEqual(pitchTab(editor.documentView().xml), [[62,{string:3,fret:2}]]);
});

test('unavailable tunings, negative and fractional source frets refuse only dependent fragment edits', async () => {
  for (const kind of ['fragment unknown','attack unknown','negative','fractional']) {
    const {owner, displayId, sourceId, localNoteId} = fragmentTuningProject(), source = owner.sources[0]!.document;
    if (kind === 'fragment unknown') source.xml = source.xml.replace('<capo>5</capo>', '<staff-lines>7</staff-lines><capo>5</capo>');
    if (kind === 'attack unknown') source.xml = source.xml.replace(tuning,'').replace('<capo>5</capo>',tuning+'<capo>5</capo>');
    if (kind === 'negative') source.xml = source.xml.replace('<capo>5</capo>', '<capo>0</capo>').replace(tuning,tuning+'<capo>5</capo>');
    if (kind === 'fractional') source.xml = source.xml.replace(tuning,tuning.replace('<tuning-octave>','<tuning-alter>0.5</tuning-alter><tuning-octave>')).replace('<capo>5</capo>',tuning+'<capo>5</capo>');
    const editor = await createScoreOwnerEditor(owner);
    for (const edit of [tab(displayId,2,0),chord(displayId,2,0)]) {
      await assert.rejects(editor.apply([edit],0), error => {
        assert.ok(error instanceof ScoreError && typeof error.displayMessage === 'object');
        assert.match(error.message, /source 1, Measure 1 · Quarter beat 1, staff 1 \(Guitar\)/);
        return true;
      },kind);
      assert.deepEqual(editor.snapshot(),owner);
      assert.equal(editor.canUndo,false);
    }
    const duration = await editor.apply([{type:'set-duration',noteIds:[displayId],duration:{value:'quarter',dots:0}}],0);
    assert.equal(duration.document.revision,1);
    assert.equal(indexScoreView(editor.documentView(sourceId),true).notes.get(localNoteId)?.view.duration,'1');
    if (kind === 'attack unknown') {
      await editor.undo(1);
      await editor.apply([tab(displayId,3,2)],2);
      assert.deepEqual(pitchTab(editor.documentView(sourceId).xml), [[62,{string:3,fret:7}]]);
    }
  }
});

test('same digits on an occupied string and an explicitly unplayable pitched chord refuse atomically', async () => {
  const {owner, displayId} = fragmentTuningProject(), editor = await createScoreOwnerEditor(owner);
  await assert.rejects(editor.apply([chord(displayId,2,3)],0), /already occupied/);
  await assert.rejects(editor.apply([{type:'add-chord-note',noteId:displayId,input:{kind:'pitched',pitch:{step:'D',octave:4},string:2}}],0), /edit source 1, Measure 1 · [^,]+, staff 1/);
  assert.deepEqual(editor.snapshot(),owner);
  assert.equal(editor.canUndo,false);
  await editor.apply([chord(displayId,3,4)],0);
  assert.deepEqual(pitchTab(editor.documentView().xml), [[62,{string:2,fret:3}],[64,{string:3,fret:4}]]);
});

test('two occurrences compare the same acoustic assignment for TAB, pitch aliases and chord additions', async () => {
  const {owner, displayId, sourceId, localNoteId} = fragmentTuningProject();
  owner.occurrences.push({id:'complete',sourceId});
  const full = projectNotation(owner).displayId('complete',localNoteId)!;
  const editor = await createScoreOwnerEditor(owner);
  await assert.rejects(editor.apply([tab(displayId,2,3),tab(full,2,3)],0), /same source item/);
  await assert.rejects(editor.apply([chord(displayId,3,4),chord(full,3,4)],0), /same source item/);
  assert.deepEqual(editor.snapshot(),owner);
  assert.equal(editor.canUndo,false);
  const pitch: ScoreEdit = {type:'set-pitch',noteId:full,pitch:{step:'C',octave:4}};
  for (const [revision, pair] of [[0,[pitch,tab(displayId,3,0)]],[2,[tab(displayId,3,0),pitch]]] as const) {
    await editor.apply(pair,revision);
    assert.deepEqual(pitchTab(editor.documentView(sourceId).xml),[[60,{string:3,fret:5}]]);
    await editor.undo(revision+1);
  }
  await editor.apply([chord(displayId,3,4),chord(full,3,9)],4);
  assert.deepEqual(pitchTab(editor.documentView(sourceId).xml),[[62,{string:2,fret:3}],[64,{string:3,fret:9}]]);
});

test('equivalent TAB chord additions on different tied source segments coalesce despite their different native frets', async () => {
  const {owner, displayId, sourceId} = fragmentTuningProject();
  const source = owner.sources[0]!.document;
  source.xml = source.xml.replace('<duration>2</duration>','<duration>2</duration><tie type="start"/>')
    .replace('</measure>', '</measure><measure number="2"><attributes><staff-details><capo>2</capo></staff-details></attributes>' +
      '<note id="tied"><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration><tie type="stop"/><voice>1</voice><type>quarter</type>' +
      '<notations><technical><string>2</string><fret>1</fret></technical></notations></note></measure>');
  owner.occurrences[0]!.sourceEnd = '3';
  owner.sources[0]!.document = {...source};
  const tied = projectNotation(owner).displayId(owner.occurrences[0]!.id,'tied')!;
  const editor = await createScoreOwnerEditor(owner);
  assert.equal(editor.documentView().sourceFingerings?.[tied],undefined);
  await assert.rejects(editor.apply([chord(displayId,3,4),chord(tied,3,4)],0), /same source item/);
  assert.deepEqual(editor.snapshot(),owner);
  await editor.apply([chord(displayId,3,4),chord(tied,3,7)],0);
  assert.deepEqual(pitchTab(editor.documentView(sourceId).xml), [
    [62,{string:2,fret:3}],[64,{string:3,fret:9}],[62,{string:2,fret:1}],[64,{string:3,fret:7}],
  ]);
});


test('visible layout IDs select their own references and published notation reopens independently', async () => {
  const {owner, displayId, sourceId, localNoteId} = fragmentTuningProject();
  owner.occurrences.push({...owner.occurrences[0]!,id:'second'});
  const projection = projectNotation(owner), second = projection.displayId('second',localNoteId)!;
  owner.layouts = [{id:'other',name:'Other guitar',partIds:[projection.displayId('second','P')!]}];
  const editor = await createScoreOwnerEditor(owner), location = {sourceId,localNoteId,measureIndex:0,staff:1};
  const open = (xml:string) => importPortableScore(importScoreDocument(xml));
  for (const mode of ['written','concert'] as const) {
    assert.deepEqual(editor.documentView(undefined,mode).sourceFingerings,{[displayId]:location,[second]:location});
    assert.deepEqual(editor.documentView(undefined,mode,'other').sourceFingerings,{[second]:location});
    assert.equal(editor.documentView(sourceId,mode).sourceFingerings,undefined);
    const full = exportScoreOwnerXml(owner,undefined,mode);
    const restored = open(full);
    assert.deepEqual(restored,owner);
    assert.deepEqual(scoreOwnerView(restored).sourceFingerings,{[displayId]:location,[second]:location});
    const external = parseMusicXml(full,true);
    child(external.getElementById(displayId)!,'notehead')!.removeAttribute('parentheses');
    assert.equal(open(serializeMusicXml(external)).version,1);
    const leaf = open(exportScoreOwnerXml(owner,'other',mode));
    assert.equal(leaf.version,1);
    assert.equal(scoreOwnerView(leaf).sourceFingerings,undefined);
    assert.equal(child(indexScoreView(scoreOwnerView(leaf),true).notes.get(second)!.element,'notehead')?.getAttribute('parentheses'),'yes');
  }
  assert.equal(publishedScoreView(owner).sourceFingerings,undefined);
});

test('the released unversioned cropped TAB export restores its source and regenerates the reference', async () => {
  const old = readFileSync(new URL('./fixtures/portable-fragment-tuning-unversioned.musicxml', import.meta.url),'utf8');
  const {owner,sourceId,localNoteId,displayId} = fragmentTuningProject();
  assert.equal(child(indexScoreView({xml:old},true).notes.get(displayId)!.element,'notehead'),undefined);
  const restored = importPortableScore(importScoreDocument(old));
  assert.deepEqual(restored,owner);
  const editor = await createScoreOwnerEditor(restored);
  assert.deepEqual(editor.documentView().sourceFingerings,{[displayId]:{sourceId,localNoteId,staff:1,measureIndex:0}});
  await editor.apply([tab(displayId,2,0)],0);
  assert.deepEqual(pitchTab(editor.documentView(sourceId).xml),[[64,{string:2,fret:5}]]);
});

test('two voices retain independent TAB and ordinary authored parentheses remain ordinary', async () => {
  const {owner,sourceId,localNoteId} = fragmentTuningProject();
  const source = owner.sources[0]!.document;
  const note = source.xml.match(/<note id="held">[\s\S]*?<\/note>/u)![0];
  const decorated = note.replace('<notations>', '<notehead color="#d12345" parentheses="yes">diamond<v:paint id="palette"/></notehead><notations>');
  const high = note.replace('id="held"', 'id="high"').replace('<step>D</step>', '<step>G</step>')
    .replace('<voice>1</voice>', '<voice>2</voice>').replace('<fret>3</fret>', '<fret>008<!--authored--></fret>');
  const original = source.xml.replace(note,decorated+'<backup><duration>2</duration></backup>'+high);
  owner.sources[0]!.document = {...source,xml:original};
  owner.occurrences.push({id:'whole',sourceId});
  const projection = projectNotation(owner), crop = owner.occurrences[0]!.id;
  const lowId = projection.displayId(crop,localNoteId)!, highId = projection.displayId(crop,'high')!;
  const editor = await createScoreOwnerEditor(owner), full = editor.documentView();
  const byId = indexScoreView(full,true).notes;
  assert.deepEqual(Object.keys(full.sourceFingerings!),[lowId]);
  const whole = byId.get(projection.displayId('whole',localNoteId)!)!;
  const head = child(whole.element,'notehead')!;
  assert.equal(head.getAttribute('parentheses'),'yes');
  assert.equal(head.getAttribute('color'),'#d12345');
  assert.equal(head.getElementsByTagNameNS('urn:vendor','paint').length,1);
  assert.deepEqual([byId.get(highId)?.view.tab,byId.get(highId)?.view.voice],[{string:2,fret:3},'2']);
  assert.equal(editor.documentView(sourceId).xml,original);
  await editor.apply([tab(lowId,2,0)],0);
  assert.deepEqual(pitchTab(editor.documentView(sourceId).xml),[[64,{string:2,fret:5}],[67,{string:2,fret:8}]]);
  assert.deepEqual(indexScoreView(editor.documentView(),true).notes.get(highId)?.view.tab,{string:2,fret:3});
});

async function recordedGuitar(kind: 'SMF' | 'Clip') {
  const {owner,sourceId,localNoteId} = fragmentTuningProject();
  const imported = kind === 'Clip' ? (await importClipScore([
    {pitch:62,startTime:0.02,duration:1.95,velocity:87,releaseVelocity:49,probability:0.8},
    {pitch:71,startTime:2.01,duration:0.97,velocity:75,releaseVelocity:38},
  ], {title:'Guitar',sourceEndBeat:3,grid:'1/16'})).document : (await importMidiScore(Uint8Array.from(writeMidi({
    header:{format:0,numTracks:1,ticksPerBeat:100}, tracks:[[
      {type:'noteOn',deltaTime:2,channel:0,noteNumber:62,velocity:87},
      {type:'noteOff',deltaTime:195,channel:0,noteNumber:62,velocity:49},
      {type:'noteOn',deltaTime:4,channel:0,noteNumber:71,velocity:75},
      {type:'noteOff',deltaTime:97,channel:0,noteNumber:71,velocity:38},
      {type:'endOfTrack',deltaTime:2},
    ]],
  })),{title:'Guitar',grid:'1/16'})).document;
  const backing = scorePerformanceView(imported);
  const heads = indexScoreView(backing,true).view.notes.filter(n=>n.kind==='pitched');
  const held = heads.find(n=>n.midiPitch === 62)!, unselected = heads.find(n=>n.midiPitch === 71)!;
  backing.xml = owner.sources[0]!.document.xml.replace('<fret>3</fret>','<fret>8</fret>').replaceAll('id="P"',`id="${held.partId}"`)
    .replace('id="'+localNoteId+'"',`id="${held.id}"`).replace('</measure>',
      `<forward><duration>1</duration></forward><note id="${unselected.id}"><pitch><step>B</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note></measure>`);
  owner.sources[0]!.document = backing;
  owner.occurrences.push({id:'whole',sourceId,at:'2'});
  const displayId = projectNotation(owner).displayId(owner.occurrences[0]!.id,held.id)!;
  return {owner,sourceId,backing,held,displayId};
}

for (const kind of ['SMF','Clip'] as const) test(`${kind} cropped TAB edits preserve backing identity, residual timing, and unselected notes through undo and redo`, async () => {
  const {owner,sourceId,backing,held,displayId} = await recordedGuitar(kind);
  const editor = await createScoreOwnerEditor(owner);
  const before = await projectScoreNotes(owner), original = editor.snapshot();
  assert.deepEqual(before.notes.map(n=>n.pitch),[62,62,71]);
  const edited = (await editor.apply([tab(displayId,2,3)],0)).document;
  assert.ok(edited.version === 3);
  assert.deepEqual(edited.sources[0]!.document.bindings,backing.bindings);
  assert.deepEqual(edited.sources[0]!.document.groups[0]!.endpointResiduals,backing.groups[0]!.endpointResiduals);
  assert.deepEqual((await projectScoreNotes(edited)).notes,before.notes.map(n=>({...n,pitch:n.pitch===62?67:n.pitch})));
  const smf = async (project: typeof owner) => performanceNotes(parseMidiPerformance(await exportScoreMidi(project)));
  assert.deepEqual(await smf(edited),(await smf(owner)).map(n=>({...n,pitch:n.pitch===62?67:n.pitch})));
  const recovered = await editor.undo(1);
  assert.deepEqual(recovered,{...original,revision:2});
  const redone = await editor.redo(2);
  assert.deepEqual(redone,{...edited,revision:3});
  assert.deepEqual((await projectScoreNotes(redone)).notes,(await projectScoreNotes(edited)).notes);
  const shorter = (await editor.apply([{type:'set-duration',noteIds:[displayId],duration:{value:'quarter',dots:1}}],3)).document;
  assert.equal(indexScoreView(scoreOwnerView(shorter,sourceId),true).notes.get(held.id)?.view.duration,'3/2');
  const afterDuration = await projectScoreNotes(shorter), beforeDuration = await projectScoreNotes(redone);
  assert.deepEqual(afterDuration.notes.map(n=>({...n,end:n.pitch===67?undefined:n.end})),
    beforeDuration.notes.map(n=>({...n,end:n.pitch===67?undefined:n.end})));
  assert.deepEqual(await editor.undo(4),{...redone,revision:5});
});

for (const kind of ['SMF','Clip'] as const) test(`${kind} project retuning keeps expression and creates one recorded note across chord aliases`, async () => {
  const {owner, sourceId, backing, held, displayId} = await recordedGuitar(kind);
  const projection = projectNotation(owner), crop = owner.occurrences[0]!.id;
  const position = {partId:projection.displayId(crop,held.partId)!,measureIndex:0,offset:'0',staff:1};
  const whole = projection.displayId('whole',held.id)!;
  const tune = {type:'set-staff-tuning' as const,position,capo:2};
  const editor = await createScoreOwnerEditor(owner);
  const tuned = (await editor.apply([tune],0)).document;
  assert.ok(tuned.version === 3);
  assert.deepEqual(tuned.sources[0]!.document.groups,backing.groups);
  assert.deepEqual(tuned.sources[0]!.document.bindings,backing.bindings);
  assert.deepEqual(await editor.undo(1),{...owner,revision:2});
  const before = (await projectScoreNotes(owner)).notes;
  const spelled = {type:'add-chord-note' as const,noteId:whole,input:{kind:'pitched' as const,string:3,pitch:{step:'B' as const,alter:-1,octave:3}}};
  const mixed = await editor.apply([tune,tab(displayId,2,0),tab(whole,2,2),chord(displayId,3,1),spelled],2);
  assert.ok(mixed.document.version === 3);
  const notes = (await projectScoreNotes(mixed.document)).notes;
  assert.deepEqual(notes.filter(n=>n.pitch!==58),before.map(n=>({...n,pitch:n.pitch===62?61:n.pitch})));
  assert.equal(notes.filter(n=>n.pitch===58).length,2);
  const leaf = mixed.document.sources[0]!.document;
  const written = indexScoreView(editor.documentView(sourceId),true).view.notes;
  const added = written.filter(n=>n.midiPitch===58);
  assert.equal(added.length,1);
  assert.deepEqual(added[0]!.pitch,spelled.input.pitch);
  assert.deepEqual(leaf.bindings.filter(b=>b.noteId!==added[0]!.id),backing.bindings);
  assert.equal(leaf.bindings.filter(b=>b.noteId===added[0]!.id).length,1);
  assert.equal(leaf.groups[0]!.id,backing.groups[0]!.id);
  assert.deepEqual(importPortableScore(importScoreDocument(exportScoreOwnerXml(mixed.document))),{...mixed.document,revision:0});
  assert.deepEqual(await editor.undo(3),{...owner,revision:4});
  assert.deepEqual(await editor.redo(4),{...mixed.document,revision:5});
});

test('a cropped source location retains the native measure and staff even when the visible layout starts at zero', async () => {
  const {owner,sourceId,localNoteId} = fragmentTuningProject();
  const source = owner.sources[0]!.document;
  const xml = source.xml.replace('<measure number="1">','<measure number="pickup"><note id="pickup"><rest/><duration>1</duration></note></measure><measure number="A">')
    .replace('<divisions>1</divisions>','<divisions>1</divisions><staves>2</staves>')
    .replace('<clef>', '<clef number="2">').replaceAll('<staff-details>', '<staff-details number="2">')
    .replace('<type>half</type>', '<type>half</type><staff>2</staff>');
  owner.sources[0]!.document = {...source,xml};
  Object.assign(owner.occurrences[0]!,{sourceStart:'2',sourceEnd:'3'});
  const editor = await createScoreOwnerEditor(owner);
  const view = editor.documentView(), note = indexScoreView(view,true).view.notes.find(n=>n.kind==='pitched')!;
  assert.deepEqual([note.measureIndex,note.staff],[0,2]);
  assert.deepEqual(view.sourceFingerings,{[note.id]:{sourceId,localNoteId,measureIndex:1,staff:2}});
  await assert.rejects(editor.apply([tab(note.id,1,0)],0), /edit source 1, Measure A · Quarter beat 1, staff 2 \(Guitar\)/);
});


test('project barlines split the same held note into independent fret contexts and return the selected fragments', async () => {
  const {owner,sourceId,localNoteId} = fragmentTuningProject();
  owner.occurrences = [{id:'line',sourceId}];
  const editor = await createScoreOwnerEditor(owner);
  await editor.apply([{type:'set-project-meter',at:'0',groups:[{beats:1,beatType:4}]}],0);
  const view = editor.documentView();
  const [attack,tail] = indexScoreView(view,true).view.notes.filter(n=>n.kind==='pitched');
  assert.deepEqual(view.sourceFingerings,{[tail!.id]:{sourceId,localNoteId,measureIndex:0,staff:1}});
  await assert.rejects(editor.apply([tab(attack!.id,2,3),tab(tail!.id,2,3)],1),/same source item/);
  const result = await editor.apply([tab(attack!.id,2,8),tab(tail!.id,2,3)],1);
  assert.deepEqual(new Set(result.selection),new Set([attack!.id,tail!.id]));
  assert.deepEqual(pitchTab(editor.documentView(sourceId).xml),[[67,{string:2,fret:8}]]);
  assert.deepEqual(pitchTab(editor.documentView().xml),[[67,{string:2,fret:8}],[67,{string:2,fret:3}]]);
});

test('duration-only edits keep the attack fingering and spelling through a capo patch and unrelated staff changes', async () => {
  for (const scenario of ['known','unknown attack','another staff']) {
    const {owner,sourceId,localNoteId} = fragmentTuningProject(), source = owner.sources[0]!.document;
    let xml = source.xml.replace('<fret>3</fret>','<fret color="#c12345">003<!--engraving--><v:ink/></fret>');
    if (scenario === 'known') xml = xml.replace('<attributes><staff-details><capo>5</capo>', '<attributes><divisions>1</divisions><staff-details><staff-lines>6</staff-lines><capo>5</capo>');
    if (scenario === 'unknown attack') xml = xml.replace(tuning,'').replace('<capo>5</capo>',tuning+'<capo>5</capo>');
    if (scenario === 'another staff') xml = xml.replace('<divisions>1</divisions>','<divisions>1</divisions><staves>2</staves>')
      .replace('<staff-details><capo>5</capo></staff-details>', '<staff-details number="2"><capo>5</capo></staff-details><transpose number="2"><chromatic>-2</chromatic></transpose>');
    owner.sources[0]!.document = {...source,xml};
    const editor = await createScoreOwnerEditor(owner);
    const id = indexScoreView(editor.documentView(),true).view.notes.find(n=>n.kind==='pitched')!.id;
    await editor.apply([{type:'set-duration',noteIds:[id],duration:{value:'quarter',dots:1}}],0);
    const view = indexScoreView(editor.documentView(sourceId),true), sourceNote = view.notes.get(localNoteId)!;
    assert.deepEqual(view.view.notes.filter(n=>n.kind==='pitched').map(n=>[n.id,n.duration,n.midiPitch,n.tab]),[[localNoteId,'3/2',62,{string:2,fret:3}]]);
    const fret = sourceNote.element.getElementsByTagName('fret')[0]!;
    assert.equal(fret.getAttribute('color'),'#c12345');
    assert.deepEqual(Array.from(fret.childNodes,n=>[n.nodeName,n.nodeValue]),[['#text','003'],['#comment','engraving'],['v:ink',null]]);
    assert.deepEqual(await editor.undo(1),{...owner,revision:2});
  }
});

test('a duration crossing a real transposition change writes a new pitched segment and validates its string', async () => {
  for (const capo of [0,5]) {
    const {owner,sourceId} = fragmentTuningProject(), source = owner.sources[0]!.document;
    owner.sources[0]!.document = {...source,xml:source.xml.replace('<capo>5</capo></staff-details>',`<capo>${capo}</capo></staff-details><transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose>`)};
    const editor = await createScoreOwnerEditor(owner), baseline = editor.snapshot();
    const id = indexScoreView(editor.documentView(),true).view.notes.find(n=>n.kind==='pitched')!.id;
    const edit: ScoreEdit = {type:'set-duration',noteIds:[id],duration:{value:'quarter',dots:1}};
    if (capo) {
      await assert.rejects(editor.apply([edit],0), /sustained pitch needs a playable string/);
      assert.deepEqual(editor.snapshot(),baseline);
      assert.equal(editor.canUndo,false);
    } else {
      await editor.apply([edit],0);
      const notes = indexScoreView(editor.documentView(sourceId),true).view.notes.filter(n=>n.kind==='pitched');
      assert.deepEqual(notes.map(n=>[n.duration,n.pitch?.step,n.midiPitch,n.tab]),[['1','D',62,{string:2,fret:3}],['1/2','E',62,{string:2,fret:3}]]);
    }
  }
});

test('a mapped fret equal to inconsistent authored digits still writes the explicitly requested sounding pitch', async () => {
  const {owner,sourceId,displayId} = fragmentTuningProject(), source = owner.sources[0]!.document;
  owner.sources[0]!.document = {...source,xml:source.xml.replace('<fret>3</fret>','<fret>8</fret>')};
  const editor = await createScoreOwnerEditor(owner);
  assert.deepEqual(pitchTab(editor.documentView().xml),[[62,{string:2,fret:8}]]);
  const result = await editor.apply([tab(displayId,2,3)],0);
  assert.equal(result.document.revision,1);
  assert.deepEqual(pitchTab(editor.documentView(sourceId).xml),[[67,{string:2,fret:8}]]);
  assert.equal(editor.documentView().sourceFingerings,undefined);
  assert.deepEqual(await editor.undo(1),{...owner,revision:2});
});

test('decimal tunings preserve mathematically integral frets in both fragment and native coordinates', async () => {
  const {owner,sourceId,displayId} = fragmentTuningProject(), source = owner.sources[0]!.document;
  const xml = source.xml.replace('<tuning-step>B</tuning-step>','<tuning-step>B</tuning-step><tuning-alter>0.1</tuning-alter>')
    .replace('<divisions>1</divisions>','<divisions>1</divisions><transpose><chromatic>0.1</chromatic></transpose>')
    .replace('<step>D</step>','<step>F</step>').replace('<capo>5</capo>','<capo>4</capo>').replace('<fret>3</fret>','<fret>6</fret>');
  owner.sources[0]!.document = {...source,xml};
  const editor = await createScoreOwnerEditor(owner);
  assert.deepEqual(pitchTab(editor.documentView().xml),[[65.1,{string:2,fret:2}]]);
  assert.equal(editor.documentView().sourceFingerings,undefined);
  await editor.apply([tab(displayId,2,3)],0);
  assert.deepEqual(pitchTab(editor.documentView(sourceId).xml),[[66.1,{string:2,fret:7}]]);
  assert.deepEqual(pitchTab(editor.documentView().xml),[[66.1,{string:2,fret:3}]]);
});

test('reselecting an authored position with an unknown native string keeps its original source and history', async () => {
  const {owner,sourceId,localNoteId} = fragmentTuningProject(), source = owner.sources[0]!.document;
  owner.sources[0]!.document = {...source,xml:source.xml.replace(tuning,'')};
  const editor = await createScoreOwnerEditor(owner);
  const unchanged = await editor.apply([tab(localNoteId,2,3)],0,{sourceId});
  assert.deepEqual(unchanged.document,owner);
  assert.equal(editor.canUndo,false);
});

test('aliased set-tab requests reconcile every tied native segment in either order and reselect without history', async () => {
  for (const reverse of [false,true]) for (const unknownAttack of [false,true]) {
    const {owner,displayId,sourceId,localNoteId} = fragmentTuningProject(), source = owner.sources[0]!.document;
    const xml = source.xml.replace('<step>D</step>','<step>G</step>').replace('<fret>3</fret>','<fret>8</fret>')
      .replace('<duration>2</duration>','<duration>2</duration><tie type="start"/>')
      .replace('</measure>','</measure><measure number="2"><attributes><staff-details><capo>2</capo></staff-details></attributes>' +
        '<note id="tied"><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration><tie type="stop"/><voice>1</voice><type>quarter</type>' +
        '<notations><technical><string>3</string><fret>10</fret></technical></notations></note></measure>');
    owner.sources[0]!.document = {...source,xml:unknownAttack ? xml.replace(tuning,'').replace('<capo>2</capo>',tuning+'<capo>2</capo>') : xml};
    owner.occurrences[0]!.sourceEnd = '3';
    if (unknownAttack) owner.occurrences[0]!.sourceStart = '0';
    const projection = projectNotation(owner), occurrence = owner.occurrences[0]!.id;
    const tail = projection.displayId(occurrence,'tied')!;
    const attackEdit = unknownAttack ? tab(projection.displayId(occurrence,localNoteId)!,2,8) : tab(displayId,2,3);
    const editor = await createScoreOwnerEditor(owner), batch = [attackEdit,tab(tail,2,6)];
    if (unknownAttack) {
      await assert.rejects(editor.apply([attackEdit],0),/tuning/);
      assert.equal(editor.canUndo,false);
    }
    if (reverse) batch.reverse();
    const response = await editor.apply(batch,0), changed = response.document;
    assert.equal(changed.revision,1);
    assert.deepEqual(response.selection, batch.map(command => 'noteId' in command && command.noteId));
    assert.deepEqual(pitchTab(editor.documentView(sourceId).xml),[[67,{string:2,fret:8}],[67,{string:2,fret:6}]]);
    assert.deepEqual((await editor.apply(batch,1)).document,changed);
    assert.deepEqual(await editor.undo(1),{...owner,revision:2});
    assert.equal(editor.canUndo,false);
  }
});

test('each source fingering copy owns its authored XML nodes and local references through rendering, editing and reopening', async () => {
  const {owner,sourceId,displayId,localNoteId} = fragmentTuningProject(), source = owner.sources[0]!.document;
  const xml = source.xml.replace('<notations>', '<notehead color="#d12345" parentheses="no" id="diamond">diamond<v:paint id="palette" v:refs="#ink #held #legend"/></notehead><notations>')
    .replace('<string>2</string>', '<string id="twine">002<!--digits--><v:style>rope</v:style></string>')
    .replace('<fret>3</fret>', '<fret id="fret2">003<!--inside--><?paint yes?><v:paint xml:id="ink" href="#palette">ochre</v:paint></fret>')
    .replace('<staff-lines>6','<v:key xml:id="legend"/><staff-lines>6');
  owner.sources[0]!.document = {...source,xml};
  owner.occurrences.push({...owner.occurrences[0]!,id:'again'}, {id:'whole',sourceId});
  const projection = projectNotation(owner), second = projection.displayId('again',localNoteId)!, whole = projection.displayId('whole',localNoteId)!;
  const editor = await createScoreOwnerEditor(owner);
  function inspect(xml:string, marked: string[] = [displayId,second]) {
    const index = indexScoreView({xml},true);
    const doc = index.notes.get(whole)!.element.ownerDocument!;
    const owners = xmlAddressOwners(Array.from(doc.getElementsByTagName('*')));
    assert.ok([...owners.values()].every(Boolean));
    for (const id of [whole,...marked]) {
      const note = index.notes.get(id)!.element, head = child(note,'notehead')!;
      const fret = note.getElementsByTagName('fret')[0]!, string = note.getElementsByTagName('string')[0]!;
      assert.deepEqual([directText(head),head.getAttribute('color'),head.getAttribute('parentheses')],['diamond','#d12345',id===whole?'no':'yes']);
      assert.equal(directText(string),'002');
      assert.equal(string.getElementsByTagNameNS('urn:vendor','style')[0]?.textContent,'rope');
      assert.deepEqual(Array.from(fret.childNodes,n=>n.nodeName),['#text','#comment','paint','v:paint']);
      const palette = head.getElementsByTagNameNS('urn:vendor','paint')[0]!, ink = fret.getElementsByTagNameNS('urn:vendor','paint')[0]!;
      assert.ok(owners.get(xmlReferenceTokens(ink,ink.getAttributeNode('href')!)[0]!.id) === palette);
      const links = xmlReferenceTokens(palette,palette.getAttributeNode('v:refs')!).map(link=>owners.get(link.id));
      const part = Array.from(doc.getElementsByTagName('part')).find(part=>part.contains(note))!;
      const legend = part.getElementsByTagNameNS('urn:vendor','key')[0]!;
      assert.ok(links[0] === ink, id + ' local ink');
      assert.ok(links[1] === note, id + ' local note');
      assert.ok(links[2] === legend, id + ' retained tuning key: ' + palette.getAttribute('v:refs') + ' / ' + legend?.getAttribute('xml:id'));
    }
  }
  for (const mode of ['written','concert'] as const) {
    inspect(editor.documentView(undefined,mode).xml);
    const exported = exportScoreOwnerXml(owner,undefined,mode); inspect(exported);
    assert.deepEqual(importPortableScore(importScoreDocument(exported)),owner);
  }
  await editor.apply([tab(displayId,2,0)],0);
  const native = indexScoreView(editor.documentView(sourceId),true).notes.get(localNoteId)!.element;
  const expected = parseMusicXml(xml,true).getElementById(localNoteId)!;
  const fret = native.getElementsByTagName('fret')[0]!, originalFret = expected.getElementsByTagName('fret')[0]!;
  originalFret.firstChild!.nodeValue = '5';
  assert.ok(fret.isEqualNode(originalFret));
  assert.ok(native.getElementsByTagName('string')[0]!.isEqualNode(expected.getElementsByTagName('string')[0]!));
  assert.deepEqual(await editor.undo(1),{...owner,revision:2});
  await editor.apply([{type:'set-project-meter',at:'0',groups:[{beats:1,beatType:8}]}],2);
  const rebarred = editor.documentView(), marked = Object.keys(rebarred.sourceFingerings!);
  assert.equal(marked.length,6);
  inspect(rebarred.xml,marked);
});

test('a fractional alteration plus transpose remains exact in written and concert TAB and distinguishes a truly fractional fret', async () => {
  for (const alter of ['0.1','0.10000000001']) {
    const {owner,sourceId,displayId} = fragmentTuningProject(), source = owner.sources[0]!.document;
    const xml = source.xml.replace('<step>D</step>',`<step>D</step><alter>${alter}</alter>`)
      .replace('<divisions>1</divisions>','<divisions>1</divisions><transpose><diatonic>0</diatonic><chromatic>0.2</chromatic></transpose>')
      .replace('<tuning-step>B</tuning-step>','<tuning-step>B</tuning-step><tuning-alter>0.3</tuning-alter>').replace('<capo>5</capo>','<capo>1</capo>');
    owner.sources[0]!.document = {...source,xml};
    for (const mode of ['written','concert'] as const) {
      const editor = await createScoreOwnerEditor(owner), view = editor.documentView(undefined,mode);
      const exact = alter === '0.1', sounding = exact ? 62.3 : 62.30000000001;
      assert.deepEqual(pitchTab(view.xml),[[sounding,{string:2,fret:exact?2:3}]]);
      assert.equal(Boolean(view.sourceFingerings?.[displayId]),!exact);
      assert.deepEqual(pitchTab(editor.documentView(sourceId).xml),[[sounding,{string:2,fret:3}]]);
      if (exact) {
        const result = await editor.apply([tab(displayId,2,2)],0,{pitchView:mode});
        assert.equal(result.document.revision,0);
        await editor.apply([{type:'set-pitch',noteId:displayId,pitch:{step:'E',octave:4,alter:mode==='concert'?0.3:0.1}}],0,{pitchView:mode});
        assert.deepEqual(pitchTab(editor.documentView(sourceId).xml),[[64.3,{string:2,fret:5}]]);
      } else {
        await assert.rejects(editor.apply([{type:'add-chord-note',noteId:displayId,input:{kind:'pitched',pitch:{step:'D',octave:4,alter:mode==='concert'?0.30000000001:0.10000000001},string:2}}],0,{pitchView:mode}),/edit source 1/);
        assert.equal(editor.canUndo,false);
      }
    }
  }
});

test('full and named layout notes can reselect their authored unknown string while new values and inconsistent aliases refuse', async () => {
  const {owner,sourceId,localNoteId} = fragmentTuningProject(), source = owner.sources[0]!.document;
  owner.sources[0]!.document = {...source,xml:source.xml.replace(tuning,'')};
  owner.occurrences = [{id:'whole',sourceId},{id:'other',sourceId}];
  const projection = projectNotation(owner), other = projection.displayId('other',localNoteId)!;
  owner.layouts = [{id:'part',name:'Guitar',partIds:[projection.displayId('whole','P')!]}];
  for (const layout of [undefined,'part']) {
    const editor = await createScoreOwnerEditor(owner), view = editor.documentView(undefined,'written',layout);
    const id = indexScoreView(view,true).view.notes[0]!.id;
    const unchanged = await editor.apply([tab(id,2,3)],0);
    assert.deepEqual(unchanged.document,owner);
    for (const edits of [[tab(id,2,4)], [tab(id,2,3),tab(other,3,1)]]) await assert.rejects(editor.apply(edits,0));
    assert.equal(editor.canUndo,false);
    assert.deepEqual(editor.snapshot(),owner);
  }
});

test('mixed TAB and pitched chord aliases retain the explicit spelling regardless of input order', async () => {
  for (const reverse of [false,true]) for (const step of ['E','F'] as const) {
    const {owner,displayId,sourceId,localNoteId} = fragmentTuningProject();
    owner.occurrences.push({id:'whole',sourceId},{id:'third',sourceId});
    const projection = projectNotation(owner), whole = projection.displayId('whole',localNoteId)!, third = projection.displayId('third',localNoteId)!;
    const editor = await createScoreOwnerEditor(owner);
    const pitch = step === 'E' ? {step,octave:4} : {step,octave:4,alter:-1};
    const pitched: ScoreEdit = {type:'add-chord-note',noteId:whole,input:{kind:'pitched',pitch,string:3}};
    const batch = [chord(displayId,3,4),pitched];
    if (reverse) batch.reverse();
    const conflict: ScoreEdit = {...pitched,noteId:third,input:{kind:'pitched',pitch:step==='E'?{step:'F',octave:4,alter:-1}:{step:'E',octave:4},string:3}};
    await assert.rejects(editor.apply([...batch,conflict],0),/same source item/);
    assert.equal(editor.canUndo,false);
    const result = await editor.apply(batch,0);
    assert.equal(result.document.revision,1);
    const added = indexScoreView(editor.documentView(sourceId),true).view.notes.filter(n=>n.chord);
    assert.deepEqual(added.map(n=>[n.pitch,n.midiPitch,n.tab]),[[pitch,64,{string:3,fret:9}]]);
    assert.deepEqual(await editor.undo(1),{...owner,revision:2});
  }
});

test('an unversioned concert export retains its finer authored alteration when its historical body rounded the pitch', () => {
  const old = readFileSync(new URL('./fixtures/portable-fragment-decimal-unversioned.musicxml',import.meta.url),'utf8');
  const field = scoreProjectFields(parseMusicXml(old,true).documentElement!)[0]!.textContent!;
  const payload = JSON.parse(gunzipSync(Buffer.from(field.slice('gzip-base64:'.length),'base64')).toString());
  assert.equal(payload.projectionVersion,undefined);
  assert.deepEqual(pitchTab(old),[[62.3,{string:2,fret:3}]]);
  const reopened = importPortableScore(importScoreDocument(old));
  assert.ok(reopened.version === 3);
  assert.equal(reopened.sources[0]!.document.xml,payload.sources[0].document.xml);
  for (const mode of ['written','concert'] as const) {
    const view = scoreOwnerView(reopened,undefined,mode);
    assert.deepEqual(pitchTab(view.xml),[[62.30000000001,{string:2,fret:3}]]);
    assert.equal(Object.keys(view.sourceFingerings!).length,1);
  }
});

test('a tiny nonintegral fret still projects readable concert MusicXML and exact source pitch', () => {
  const {owner,displayId} = fragmentTuningProject(), source = owner.sources[0]!.document;
  const xml = source.xml.replace('<divisions>1</divisions>','<divisions>1</divisions><transpose><diatonic>1</diatonic><chromatic>2</chromatic></transpose>')
    .replace('<step>D</step>','<step>D</step><alter>0.000000001</alter>');
  owner.sources[0]!.document = {...source,xml};
  const concert = scoreOwnerView(owner,undefined,'concert');
  const note = indexScoreView(concert,true).notes.get(displayId)!.view;
  assert.deepEqual([note.pitch,note.midiPitch,note.tab],[{step:'E',octave:4,alter:0.000000001},64.000000001,{string:2,fret:3}]);
  assert.ok(concert.sourceFingerings?.[displayId]);
  assert.deepEqual(importPortableScore(importScoreDocument(exportScoreOwnerXml(owner,undefined,'concert'))),owner);
});

test('cropped voices and retained declarations bind to the same visible fingering within each visit', async () => {
  const {owner,sourceId} = fragmentTuningProject(), source = owner.sources[0]!.document;
  const original = source.xml.match(/<note id="held">[\s\S]*?<\/note>/u)![0];
  const first = original.replace('<notations>','<notehead id="first-head">diamond<v:reader href="#other-head" v:refs="#first-head  urn:outside"/></notehead><notations>');
  const second = original.replace('id="held"','id="second"').replace('<voice>1','<voice>2').replace('<step>D</step><octave>4','<step>G</step><octave>3')
    .replace('<string>2</string><fret>3','<string>3</string><fret>0')
    .replace('<notations>','<notehead xml:id="other-head">triangle<v:back href="#first-head"/></notehead><notations>');
  const xml = source.xml.replace(original,first+'<backup><duration>2</duration></backup>'+second)
    .replace('<capo>5</capo>','<capo>5</capo><v:key href="#other-head"/><v:external href="other.xml#other-head"/>');
  owner.sources[0]!.document = {...source,xml};
  owner.occurrences.push({...owner.occurrences[0]!,id:'excerpt2'},{id:'whole',sourceId});
  const editor = await createScoreOwnerEditor(owner);
  function inspect(body:string) {
    const doc = parseMusicXml(body,true), owners = xmlAddressOwners(Array.from(doc.getElementsByTagName('*')));
    const ref = (element: import('@xmldom/xmldom').Element, name = 'href') =>
      xmlReferenceTokens(element,element.getAttributeNode(name)!).map(token => owners.get(token.id));
    for (const measure of Array.from(doc.getElementsByTagName('measure'))) {
      const [first,second] = Array.from(measure.getElementsByTagName('notehead'));
      if (!first) continue;
      const reader = first.getElementsByTagNameNS('urn:vendor','reader')[0]!;
      assert.ok(ref(reader)[0] === second);
      assert.ok(ref(second!.getElementsByTagNameNS('urn:vendor','back')[0]!)[0] === first);
      assert.ok(ref(reader,'v:refs')[0] === first);
      assert.equal(xmlReferenceTokens(reader,reader.getAttributeNode('v:refs')!)[1]!.id,'urn:outside');
      assert.ok(ref(measure.getElementsByTagNameNS('urn:vendor','key')[0]!)[0] === second);
      assert.equal(measure.getElementsByTagNameNS('urn:vendor','external')[0]!.getAttribute('href'),'other.xml#other-head');
    }
  }
  inspect(editor.documentView().xml);
  inspect(editor.documentView(sourceId).xml);
  const portable = exportScoreOwnerXml(owner);
  inspect(portable);
  assert.deepEqual(importPortableScore(importScoreDocument(portable)),owner);

  owner.sources[0]!.document = {...source,xml:xml.replace('<measure number="1">','<measure number="1"><barline location="left"><repeat direction="forward"/></barline>')
    .replace('</measure>','<barline location="right"><repeat direction="backward"/></barline></measure>')};
  owner.occurrences = [{id:'repeat',sourceId,sourceStart:'1',sourceEnd:'4'}];
  const repeated = scoreOwnerView(owner);
  assert.equal(Object.keys(repeated.sourceFingerings!).length,2);
  assert.deepEqual(indexScoreView(repeated,true).view.notes.map(n=>n.measureIndex),[0,0,1,1]);
  inspect(repeated.xml);
  inspect(exportScoreOwnerXml(owner));

  owner.sources[0]!.document = {...source,xml};
  owner.occurrences = [{id:'line',sourceId}];
  const whole = await createScoreOwnerEditor(owner);
  await whole.apply([{type:'set-project-meter',at:'0',groups:[{beats:1,beatType:4}]}],0);
  for (const xml of [whole.documentView().xml,exportScoreOwnerXml(whole.snapshot())]) {
    const doc = parseMusicXml(xml,true), owners = xmlAddressOwners(Array.from(doc.getElementsByTagName('*')));
    const [authored, copies] = Array.from(doc.getElementsByTagName('measure'),measure=>Array.from(measure.getElementsByTagName('notehead')));
    const reader = copies![0]!.getElementsByTagNameNS('urn:vendor','reader')[0]!, back = copies![1]!.getElementsByTagNameNS('urn:vendor','back')[0]!;
    const target = (element: import('@xmldom/xmldom').Element, name:string) => owners.get(xmlReferenceTokens(element,element.getAttributeNode(name)!)[0]!.id);
    assert.ok(target(reader,'href') === authored![1]);
    assert.ok(target(back,'href') === authored![0]);
    assert.ok(target(reader,'v:refs') === copies![0]);
    assert.ok(target(doc.getElementsByTagNameNS('urn:vendor','key')[0]!,'href') === authored![1]);
  }
});

test('each lane retains the part and its non-measure addresses for every cropped source note', async () => {
  const {owner,sourceId} = fragmentTuningProject(), source = owner.sources[0]!.document;
  const xml = source.xml.replace('<part-list>','<defaults><v:global xml:id="global"/></defaults><part-list>')
    .replace('<part id="P">','<part id="P" xml:id="body" v:ref="#authored"><v:frame><v:legend id="legend" href="#authored"/></v:frame>')
    .replace('<notations>','<notehead id="authored">diamond<v:reader href="#body" v:refs="#legend  #P #global" v:href="remote.xml#legend"/></notehead><notations>')
    .replace('<measure number="1">','<measure number="1"><barline location="left"><repeat direction="forward"/></barline>')
    .replace('</measure>','<barline location="right"><repeat direction="backward"/></barline></measure>');
  owner.sources[0]!.document = {...source,xml};
  owner.sources.push({id:'bass',document:{...source,xml:xml.replace('<part-name>Guitar</part-name>','<part-name>Bass</part-name>')}});
  owner.layoutDefaultsSourceId = sourceId;
  owner.occurrences = [
    {id:'take1',sourceId,laneId:'guitar-staff',sourceStart:'1',sourceEnd:'4'},
    {id:'take2',sourceId,laneId:'guitar-staff',sourceStart:'1',sourceEnd:'2',at:'3'},
    {id:'bass-take',sourceId:'bass',sourceStart:'1',sourceEnd:'2'},
  ];
  const editor = await createScoreOwnerEditor(owner);
  function inspect(body:string, expectedParts:number, expectedHeads:number) {
    const doc = parseMusicXml(body,true), owners = xmlAddressOwners(Array.from(doc.getElementsByTagName('*')));
    const global = doc.getElementsByTagNameNS('urn:vendor','global')[0]!;
    assert.ok(owners.get('global') === global);
    const parts = Array.from(doc.getElementsByTagName('part'));
    assert.equal(parts.length,expectedParts);
    assert.equal(doc.getElementsByTagName('notehead').length,expectedHeads);
    for (const part of parts) {
      const legend = part.getElementsByTagNameNS('urn:vendor','legend')[0]!;
      const declaration = owners.get(part.getAttribute('id')!);
      assert.equal(declaration?.tagName,'score-part');
      const heads = Array.from(part.getElementsByTagName('notehead'));
      for (const head of heads) {
        const reader = head.getElementsByTagNameNS('urn:vendor','reader')[0]!;
        const get = (name:string) => xmlReferenceTokens(reader,reader.getAttributeNode(name)!).map(token=>owners.get(token.id));
        assert.ok(get('href')[0] === part);
        const refs = get('v:refs');
        assert.ok(refs[0] === legend && refs[1] === declaration && refs[2] === global);
        assert.equal(reader.getAttribute('v:href'),'remote.xml#legend');
      }
      for (const [element,attr] of [[part,'v:ref'],[legend,'href']] as const) {
        const target = owners.get(xmlReferenceTokens(element,element.getAttributeNode(attr)!)[0]!.id);
        assert.ok(target === heads[0]);
      }
    }
  }
  inspect(editor.documentView(sourceId).xml,1,1);
  inspect(editor.documentView('bass').xml,1,1);
  inspect(editor.documentView().xml,2,4);
  const saved = editor.snapshot(), exported = exportScoreOwnerXml(saved);
  inspect(exported,2,4);
  assert.deepEqual(importPortableScore(importScoreDocument(exported)),saved);

  owner.occurrences = [{id:'whole',sourceId}];
  const whole = await createScoreOwnerEditor(owner);
  await whole.apply([{type:'set-project-meter',at:'0',groups:[{beats:1,beatType:4}]}],0);
  const rebarred = whole.documentView();
  assert.equal(Object.keys(rebarred.sourceFingerings!).length,2);
  inspect(rebarred.xml,1,4);
});

for (const [step, sounding, attackFret, fragmentFret] of [['E',64.000000001,9,4],['D',62.000000001,7,2]] as const) {
  test(`adding a microtonal ${step} to a sustain preserves its spelling and both fingerings through history`, async () => {
    const {owner, sourceId, displayId} = fragmentTuningProject();
    const source = owner.sources[0]!.document;
    source.xml = source.xml.replace('<tuning-step>G</tuning-step>', '<tuning-step>G</tuning-step><tuning-alter>0.000000001</tuning-alter>');
    const editor = await createScoreOwnerEditor(owner), before = editor.snapshot();
    const edit: ScoreEdit = {type:'add-chord-note',noteId:displayId,input:{kind:'pitched',pitch:{step,octave:4,alter:1e-9},string:3}};
    const {document} = await editor.apply([edit],0);
    assert.equal(document.revision, 1);
    for (const [id, fret] of [[sourceId, attackFret], [undefined, fragmentFret]] as const) {
      const notes = indexScoreView(editor.documentView(id),true).view.notes;
      assert.deepEqual(notes.map(n => [n.midiPitch,n.tab]), [[62,{string:2,fret:3}],[sounding,{string:3,fret}]]);
      assert.deepEqual(notes[1]!.pitch, {step,octave:4,alter:1e-9});
    }
    assert.deepEqual(await editor.undo(1), {...before,revision:2});
    assert.deepEqual(await editor.redo(2), {...document,revision:3});
  });
}

test('a differently tuned free string cannot duplicate an existing chord pitch', async () => {
  const {owner,displayId} = fragmentTuningProject(), editor = await createScoreOwnerEditor(owner);
  await assert.rejects(editor.apply([{type:'add-chord-note',noteId:displayId,input:{kind:'pitched',pitch:{step:'D',octave:4},string:3}}],0), /already contains that sounding pitch/u);
  assert.equal(editor.snapshot().revision,0);
  assert.equal(editor.canUndo,false);
});
