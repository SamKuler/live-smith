import assert from 'node:assert/strict';
import test from 'node:test';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { parseScoreEdits } from '../../src/score/commands.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { projectFromLeaf, exportScoreOwnerXml, importPortableScore } from '../../src/score/project.js';
import { inspectScoreStaffTuning } from '../../src/score/staff-tuning-inspect.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { importMidiScore } from '../../src/score/midi.js';
import { clipPlaybackNotes } from '../../src/score/clip-midi-export.js';
import { writeMidi } from 'midi-file';
import { scorePerformanceView } from '../../src/score/performance-groups.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { importScoreFile } from '../../src/score/files.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { child, childElements, parseMusicXml } from '../../src/score/xml.js';
import type { HarmonyFrame } from '../../src/score/harmony-frame.js';

const diagram = (strings: number): HarmonyFrame => ({ strings, frets: 4, firstFret: { value: 5, text: 'V', location: 'left' },
  unplayed: '', notes: [{ string: strings, fret: 5, barre: 'start' }, { string: 2, fret: 5, barre: 'stop' }, { string: strings, fret: 7, fingering: '3' }, { string: 1, fret: 0 }] });
const base = createScoreDocument({ title: 'Frame', parts: [{ id: 'P', name: 'Guitar', clef: 'treble' }], measures: 1, meter: { beats: 4, beatType: 4 } });
const groupXml = '<harmony id="h"><root><root-step>C</root-step></root><kind>major</kind><function>V</function><kind>minor</kind><offset>0</offset><staff>1</staff></harmony>';
const source = importScoreDocument(base.xml.replace('<note ', groupXml + '<note '));
const position = { partId: 'P', measureIndex: 0, offset: '0', staff: 1 };
const read = (xml: string) => inspectScoreDocument(importScoreDocument(xml)).annotations.filter(a => a.kind === 'harmony');
test('symbols and frame-only updates retain sibling groups, physical endpoints, foreign XML and complete MIDI', async () => {
  const owner = await createScoreOwnerEditor(source);
  const originalMidi = await exportScoreMidi(owner.snapshot());
  const change = (value: unknown) => parseScoreEdits([{ type: 'update-annotation', annotationId: 'h', change: Object.assign({ kind: 'harmony', chordIndex: 1 }, value) }]);
  for (const strings of [4, 6, 8, 12]) {
    await owner.apply(change({ frame: diagram(strings), printFrame: false }), owner.snapshot().revision);
    const current = owner.documentView().xml, [mark] = read(current);
    assert.deepEqual(mark!.frame, diagram(strings)); assert.equal(mark!.printFrame, false);
    const native = parseMusicXml(current).getElementById('h')!;
    assert.deepEqual(childElements(native).map(e => e.localName), ['root','kind','function','kind','frame','offset','staff']);
    assert.deepEqual(read(importScoreFile(compressMusicXml(Buffer.from(current)), 'frame.mxl').xml)[0]!.frame, mark!.frame);
  }
  const xml = owner.documentView().xml.replace('<frame unplayed', '<frame width="83" xmlns:v="urn:frame" unplayed').replace('<fingering>3</fingering>', '<fingering color="#AABBCC">3<v:mark/></fingering>');
  const edit = await createScoreOwnerEditor(importScoreDocument(xml));
  const frame = child(parseMusicXml(xml).getElementById('h')!, 'frame')!.toString();
  await edit.apply(parseScoreEdits([{ type:'update-annotation', annotationId:'h', change:{kind:'harmony',chordIndex:0,symbol:'Cm7'} }]), 0);
  assert.equal(child(parseMusicXml(edit.documentView().xml).getElementById('h')!, 'frame')!.toString(), frame);
  const value = diagram(12); value.notes[2]!.fret = 6;
  await edit.apply(change({ frame: value }), 1);
  const snapshot = edit.snapshot(), native = parseMusicXml(edit.documentView().xml).getElementById('h')!;
  assert.equal(child(native,'frame')!.getAttribute('width'), '83'); assert.equal(native.getElementsByTagNameNS('urn:frame','mark').length, 1);
  assert.deepEqual(read(edit.documentView().xml)[0]!.frame, value);
  await assert.rejects(async () => edit.apply(change({ frame: { ...value, notes: value.notes.slice(1) } }), snapshot.revision));
  assert.deepEqual(edit.snapshot(), snapshot);
  await edit.apply(change({frame:null}), snapshot.revision); assert.equal(read(edit.documentView().xml)[0]!.frame, undefined);
  await edit.undo(edit.snapshot().revision); assert.deepEqual(read(edit.documentView().xml)[0]!.frame, value);
  await edit.redo(edit.snapshot().revision); assert.equal(read(edit.documentView().xml)[0]!.frame, undefined);
  assert.deepEqual(await exportScoreMidi(edit.snapshot()), originalMidi);
});
test('repeated occurrences share one physical frame across chord groups, written and concert views', async () => {
  const project = projectFromLeaf(source), occurrence = project.occurrences[0]!, editor = await createScoreOwnerEditor(project);
  await editor.apply([{ type:'place-occurrence', sourceId:occurrence.sourceId,laneId:occurrence.id,at:'4',sourceStart:'0',sourceEnd:'4' }],0);
  const marks = () => inspectScoreDocument(editor.documentView(undefined,'concert')).annotations.filter(a => a.kind === 'harmony');
  const edits = (different: boolean) => parseScoreEdits(marks().map((mark,i) => ({ type:'update-annotation', annotationId:mark.id, change:{kind:'harmony', chordIndex:i, frame:diagram(different && i ? 4 : 8)} })));
  const start = editor.snapshot(); await assert.rejects(editor.apply(edits(true),start.revision,{pitchView:'concert'})); assert.deepEqual(editor.snapshot(), start);
  await editor.apply(edits(false),start.revision,{pitchView:'concert'}); assert.deepEqual(marks().map(m=>m.frame), [diagram(8), diagram(8)]);
  const after = editor.snapshot();
  const restored = importPortableScore(importScoreFile(compressMusicXml(Buffer.from(exportScoreOwnerXml(after, undefined, 'written'))),'project.mxl'));
  assert.equal(restored.version,3); if (restored.version !== 3 || after.version !== 3) assert.fail(); assert.deepEqual(restored.sources,after.sources);
  assert.deepEqual(await exportScoreMidi(after), await exportScoreMidi(start));
});
test('a new symbol accepts a physical frame; unsupported imported diagrams keep their native data during text edits', async () => {
  const editor = await createScoreOwnerEditor(base);
  await editor.apply(parseScoreEdits([{type:'insert-annotation',annotation:{kind:'harmony',position,placement:'above',symbol:'G7',frame:diagram(6)}}]),0);
  const [mark] = read(editor.documentView().xml); assert.deepEqual(mark!.frame, diagram(6));
  const single = importScoreDocument(editor.documentView().xml.replace('<frame-strings>6','<frame-strings>1'));
  const unsupported = await createScoreOwnerEditor(single), before=child(parseMusicXml(single.xml).getElementById(mark!.id)!,'frame')!.toString();
  assert.ok(read(single.xml)[0]!.frameIssue); await unsupported.apply(parseScoreEdits([{type:'update-annotation',annotationId:mark!.id,change:{kind:'harmony',chordIndex:0,symbol:'F'}}]),0);
  assert.equal(child(parseMusicXml(unsupported.documentView().xml).getElementById(mark!.id)!,'frame')!.toString(),before);
});

test('instrument transposition, changed capo and part-layout XML retain author-specified fret coordinates', async () => {
  const tuning = '<staff-details><staff-lines>4</staff-lines><staff-tuning line="4"><tuning-step>A</tuning-step><tuning-octave>4</tuning-octave></staff-tuning><capo>2</capo></staff-details>';
  const leaf = importScoreDocument(source.xml.replace('</attributes>',tuning+'<transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes>'));
  const editor = await createScoreOwnerEditor(leaf);
  await editor.apply([{type:'set-layout',layout:{id:'guitar',name:'Guitar',partIds:['P']}}],0);
  await editor.apply([{type:'update-annotation',annotationId:'h',change:{kind:'harmony',chordIndex:0,frame:diagram(4)}}],1);
  const printed = (view: 'concert' | 'written') => read(exportScoreOwnerXml(editor.snapshot(),'guitar',view))[0]!;
  assert.notEqual(printed('concert').chords[0]!.symbol,printed('written').chords[0]!.symbol);
  const before = inspectScoreStaffTuning(editor.snapshot(), position,{layoutId:'guitar'});
  assert.equal(before.strings[0]!.effectiveOpen,71);
  await editor.apply([{type:'set-staff-tuning',position,capo:4}],2);
  assert.equal(inspectScoreStaffTuning(editor.snapshot(),position,{layoutId:'guitar'}).strings[0]!.effectiveOpen,73);
  for (const view of ['written','concert'] as const) assert.deepEqual(printed(view).frame,diagram(4));
});

test('diagram authoring preserves imported SMF events and captured Clip note expression', async () => {
  const smf = Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[[
    {type:'controller',channel:2,controllerType:64,value:127,deltaTime:0},
    {type:'noteOn',channel:2,noteNumber:62,velocity:91,deltaTime:7},
    {type:'noteOff',channel:2,noteNumber:62,velocity:38,deltaTime:460},
    {type:'controller',channel:2,controllerType:64,value:0,deltaTime:8}, {type:'endOfTrack',deltaTime:5},
  ]]}));
  const midi = (await importMidiScore(smf,{title:'Physical frets'})).document;
  const clip = (await importClipScore([{pitch:59,startTime:.125,duration:1.375,velocity:74,muted:false,
    probability:.8,velocityDeviation:5,releaseVelocity:43}],{title:'Capture',sourceEndBeat:4})).document;
  for (const source of [midi,clip]) {
    const editor = await createScoreEditor(source), partId = inspectScoreDocument(source).parts[0]!.id;
    const before = await exportScoreMidi(source);
    await editor.apply(parseScoreEdits([{type:'insert-annotation',annotation:{kind:'harmony',position:{...position,partId},placement:'above',symbol:'G',frame:diagram(6)}}]),0);
    const saved = editor.snapshot();
    assert.deepEqual(await exportScoreMidi(saved),before);
    const {xml:_priorXml,revision:_priorRevision,...prior} = scorePerformanceView(source);
    const {xml:_newXml,revision:_newRevision,...next} = scorePerformanceView(saved);
    assert.deepEqual(next,prior);
    const capture = next.groups.find(group=>group.kind==='clip');
    if (capture && source.clipSource) assert.deepEqual(clipPlaybackNotes(capture),clipPlaybackNotes(source.clipSource));
  }
});

test('frame admission and source writes require a single sounding position per string; imported conflicts remain recoverable', async () => {
  const editor = await createScoreOwnerEditor(source), valid = diagram(4);
  const update = (notes: HarmonyFrame['notes']) => ({ type:'update-annotation' as const, annotationId:'h',
    change:{kind:'harmony' as const,chordIndex:0,frame:{ ...valid, notes }} });
  const start = editor.snapshot();
  for (const notes of [
    [{string:1,fret:0},{string:1,fret:6}],
    [{string:1,fret:6},{string:1,fret:5}],
    [{string:3,fret:0},...valid.notes.slice(0,2)],
    [...valid.notes.slice(0,2),{string:4,fret:0}],
  ]) {
    const edit = update(notes);
    assert.throws(() => parseScoreEdits([edit]));
    await assert.rejects(editor.apply([{type:'update-annotation',annotationId:'h',change:{kind:'harmony',chordIndex:0,symbol:'Dm'}},edit],start.revision));
    assert.deepEqual(editor.snapshot(), start);
  }
  await editor.apply(parseScoreEdits([update([...valid.notes,{string:3,fret:5}])]),start.revision);
  const imported = importScoreDocument(editor.documentView().xml.replace('</frame>', '<frame-note><string>1</string><fret>7</fret></frame-note></frame>'));
  const retained = (xml:string) => child(parseMusicXml(xml).getElementById('h')!, 'frame')!.toString();
  assert.equal(read(imported.xml)[0]!.frame,undefined);
  assert.equal(read(imported.xml)[0]!.frameIssue?.noteCount,6);
  const repair = await createScoreOwnerEditor(imported);
  await repair.apply([{type:'update-annotation',annotationId:'h',change:{kind:'harmony',chordIndex:0,symbol:'Dm'}}],0);
  assert.equal(retained(repair.documentView().xml),retained(imported.xml));
  await repair.apply(parseScoreEdits([update(valid.notes)]),1);
  assert.deepEqual(read(repair.documentView().xml)[0]!.frame,valid);
});
