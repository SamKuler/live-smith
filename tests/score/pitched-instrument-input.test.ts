import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { midiBytes, noteTrack, event, meta } from '../attachments/support/midi-test-helpers.js';
import { importMidiScore } from '../../src/score/midi.js';
import { appendElement, child, childElements, parseMusicXml, serializeMusicXml } from '../../src/score/xml.js';
import { appendOrderedNoteChild } from '../../src/score/score-xml-structure.js';
import { importScoreFile } from '../../src/score/files.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { appendScoreSource, exportScoreOwnerXml, importPortableScore, projectFromLeaf } from '../../src/score/project.js';
import type { ScoreEdit, WrittenPitch } from '../../src/score/types.js';
import { routedPitchedMidi, routedPitchedXml, routedTabXml } from './support/pitched-instrument-input.js';

const pitch = (step: WrittenPitch['step'], instrumentId?: string) => ({ kind: 'pitched' as const, pitch: { step, octave: 5 }, ...(instrumentId ? { instrumentId } : {}) });
function entry(offset: string, options: {
  partId?: string; staff?: number; voice?: string; measureIndex?: number; instrumentId?: string;
  half?: boolean; overwrite?: boolean; insertTime?: boolean;
} = {}): Extract<ScoreEdit, { type: 'insert-event' }> {
  return { type: 'insert-event', position: { partId: options.partId ?? 'P', staff: options.staff ?? 1, voice: options.voice ?? '1', measureIndex: options.measureIndex ?? 0, offset },
    duration: { value: options.half ? 'half' : 'quarter', dots: 0 },
    content: { kind: 'chord', notes: [pitch('D', options.instrumentId)] },
    ...(options.overwrite ? { placement: 'overwrite' } : {}), ...(options.insertTime ? { insertion: {scope: 'voice'} } : {}) };
}

test('ambiguous overwrites and insertions are atomic after a program change, with an independent voice and two same-slot routes', async () => {
  const owner = importScoreDocument(routedPitchedXml), editor = await createScoreOwnerEditor(owner);
  const before = await routedPitchedMidi(editor.snapshot());
  assert.deepEqual(before.notes, [[0,0,60], [0,1,64], [0,1,67], [4,0,69], [4,1,65]]);
  assert.deepEqual(before.controls.filter(event => event[1] === 1), [
    [0,1,'cc0',1], [0,1,'cc32',1], [0,1,'program',73], [1,1,'program',74],
  ]);
  const data = editor.snapshot();
  for (const invalid of [
    entry('0', { overwrite: true }),
    entry('2'), entry('2', { overwrite: true }), entry('2', { insertTime: true }),
    entry('2', { instrumentId: 'Keys' }), entry('2', { instrumentId: 'missing' }),
    { ...entry('2'), content: { kind: 'chord', notes: [{ ...pitch('D'), instrumentId: 2 }] } } as unknown as ScoreEdit,
  ]) {
    await assert.rejects(() => editor.apply([entry('3', { instrumentId: 'Cl' }), invalid], 0), { code: 'invalid-edit' });
    assert.deepEqual(editor.snapshot(), data);
    assert.equal(editor.canUndo, false);
  }
  const next = await editor.apply([
    entry('0', { measureIndex: 1, overwrite: true }),
    { type: 'add-chord-note', noteId: 'fl-chord', input: pitch('E') },
    { type: 'add-chord-note', noteId: 'cl-one', input: pitch('F', 'Fl') },
    { type: 'add-chord-note', noteId: 'cl-one', input: pitch('G') },
    entry('2', { insertTime: true, instrumentId: 'Cl' }),
  ], 0);
  const decoded = await routedPitchedMidi(next.document);
  assert.deepEqual(decoded.controls, before.controls);
  assert.deepEqual(decoded.notes.sort((a,b) => a[0]-b[0] || a[1]-b[1] || a[2]-b[2]), [
    [0,0,60], [0,0,79], [0,1,64], [0,1,67], [0,1,76], [0,1,77], [2,0,74], [4,0,69], [5,1,74],
  ]);
});

test('one explicit assignment is carried through every split, and retained by undo, redo, MusicXML and MXL', async () => {
  const editor = await createScoreOwnerEditor(importScoreDocument(routedPitchedXml));
  const before = await routedPitchedMidi(editor.snapshot());
  const next = await editor.apply([entry('3', { instrumentId: 'Cl', half: true, staff: 2, voice: '3' })], 0);
  const notes = inspectScoreDocument(editor.documentView()).notes.filter(note => next.selection.includes(note.id));
  assert.deepEqual(notes.map(note => [note.at, note.duration, note.instrumentId]), [['3','1','Cl'], ['4','1','Cl']]);
  const decoded = await routedPitchedMidi(next.document);
  assert.deepEqual(decoded.notes.filter(note => note[2] === 74), [[3,0,74]]);
  assert.deepEqual(decoded.stops.filter(note => note[2] === 74), [[5,0,74]]);
  assert.deepEqual(decoded.notes.filter(note => note[2] !== 74), before.notes);
  assert.deepEqual(decoded.controls, before.controls);
  await editor.undo(1);
  assert.deepEqual(await routedPitchedMidi(editor.snapshot()), before);
  await editor.redo(2);
  const xml = exportScoreOwnerXml(editor.snapshot());
  for (const restored of [importScoreDocument(xml), importScoreFile(compressMusicXml(new TextEncoder().encode(xml)), 'Woodwinds.mxl')])
    assert.deepEqual(await routedPitchedMidi(restored), decoded);
});

test('Project view and explicit source IDs resolve to the same native route, with independent source history', async () => {
  const first = importScoreDocument(routedPitchedXml);
  const original = appendScoreSource(projectFromLeaf(first), first);
  const editor = await createScoreOwnerEditor(original);
  const sourceId = original.sources[0]!.id, otherSourceId = original.sources[1]!.id;
  const visible = inspectScoreDocument(editor.documentView()).parts[0]!;
  const displayId = visible.pitchedInstruments!.find(choice => choice.id.endsWith('-Fl'))!.id;
  assert.notEqual(displayId, 'Fl');
  await editor.apply([entry('2', { partId: visible.id, instrumentId: displayId })], 0);
  await editor.apply([entry('3', { instrumentId: 'Cl' })], 1, { sourceId });
  const inspect = (id: string) => inspectScoreDocument(editor.documentView(id)).notes.filter(note => note.midiPitch === 74);
  assert.deepEqual(inspect(sourceId).map(note => [note.at,note.instrumentId]), [['2','Fl'],['3','Cl']]);
  assert.deepEqual(inspect(otherSourceId), []);
  const projectedGap = inspectScoreDocument(editor.documentView()).notes.find(note => note.id.endsWith('-gap') && note.partId === visible.id)!;
  await editor.apply([{type:'set-pitch',noteId:projectedGap.id,pitch:{step:'E',octave:5},instrumentId:displayId}],2);
  assert.equal(inspectScoreDocument(editor.documentView(sourceId)).notes.find(note => note.id === 'gap')?.instrumentId, 'Fl');
  const reopened = importPortableScore(importScoreFile(compressMusicXml(new TextEncoder().encode(exportScoreOwnerXml(editor.snapshot()))), 'Woodwinds.mxl'));
  const reopenedEditor = await createScoreOwnerEditor(reopened);
  assert.deepEqual(inspectScoreDocument(reopenedEditor.documentView(sourceId)).notes.filter(note => note.midiPitch === 74).map(note=>note.instrumentId), ['Fl','Cl']);
});

test('single and implicit playback remain available while unmapped and percussion IDs are rejected as pitched assignments', async () => {
  const single = await createScoreOwnerEditor(importScoreDocument(routedPitchedXml));
  const piano = await single.apply([entry('2', { partId: 'Q' })], 0);
  assert.deepEqual((await routedPitchedMidi(piano.document)).notes.filter(note => note[2] === 74), [[2,3,74]]);

  const noRoute = routedPitchedXml.replace(/<midi-instrument id="Keys">.*?<\/midi-instrument>/, '');
  const implicit = await createScoreOwnerEditor(importScoreDocument(noRoute));
  await assert.rejects(() => implicit.apply([entry('2', { partId:'Q', instrumentId:'Keys' })], 0), { code: 'invalid-edit' });
  const entered = await implicit.apply([entry('2', { partId: 'Q' })], 0);
  assert.equal(inspectScoreDocument(implicit.documentView()).notes.find(note => entered.selection.includes(note.id))?.instrumentId, undefined);
  assert.equal((await routedPitchedMidi(entered.document)).notes.some(note => note[2] === 74), true);

  const drums = routedPitchedXml.replace('<midi-program>1</midi-program>', '<midi-unpitched>39</midi-unpitched>');
  const drum = await createScoreOwnerEditor(importScoreDocument(drums));
  await assert.rejects(() => drum.apply([entry('0', { partId: 'Q', instrumentId: 'Keys' })], 0), { code: 'invalid-edit' });
  assert.equal(drum.snapshot().revision, 0);
});

for (const explicitChannel of [undefined, 2]) {
  test('an independent pitched instrument leaves recorded MIDI and its bindings unchanged, channel ' + (explicitChannel ?? 'automatic'), async () => {
    const raw = midiBytes({ tracks: [
      [...meta(0,0x21,[2]), ...event(0,0xb0,0,0), ...event(0,0xb0,32,3), ...event(0,0xc0,71), ...noteTrack()],
      noteTrack({ channel:3, pitch:70, durationTicks:1920 }),
    ] });
    const { document } = await importMidiScore(raw, { title: 'Recorded MIDI', grid: '1/16' });
    const score = parseMusicXml(document.xml), partId = inspectScoreDocument(document).parts[0]!.id;
    const part = childElements(child(score.documentElement!, 'part-list')!, 'score-part')[0]!;
    for (const id of ['Cl', 'Fl']) {
      const declaration = appendElement(part, 'score-instrument'); declaration.setAttribute('id', id);
      appendElement(declaration, 'instrument-name', id);
    }
    appendElement(part, 'midi-device').setAttribute('port','3');
    const first = appendElement(part, 'midi-instrument'); first.setAttribute('id','Cl');
    appendElement(first,'midi-channel','1'); appendElement(first,'midi-bank','4'); appendElement(first,'midi-program','72');
    const second = appendElement(part, 'midi-instrument'); second.setAttribute('id','Fl');
    if (explicitChannel) appendElement(second,'midi-channel',String(explicitChannel));
    appendElement(second,'midi-bank','130'); appendElement(second,'midi-program','74');
    const anchor = inspectScoreDocument(document).notes.find(note => note.kind === 'pitched' && note.partId === partId)!;
    appendOrderedNoteChild(score.getElementById(anchor.id)!, 'instrument').setAttribute('id', 'Cl');
    const editor = await createScoreEditor({ ...document, xml: serializeMusicXml(score) });
    const before = editor.snapshot(), beforeMidi = await routedPitchedMidi(editor.snapshot());
    const change = await editor.apply([
      entry('2', { partId, instrumentId:'Fl' }),
      { type:'add-chord-note', noteId:anchor.id, input:pitch('E','Fl') },
    ], 0);
    const after = change.document, decoded = await routedPitchedMidi(change.document);
    assert.deepEqual(after.groups, before.groups);
    assert.deepEqual(after.bindings, before.bindings);
    assert.deepEqual(beforeMidi.notesWithPorts, [[0,2,0,60], [0,0,2,70]]);
    assert.deepEqual(decoded.notesWithPorts.filter(note => note[3] !== 74 && note[3] !== 76), beforeMidi.notesWithPorts);
    assert.deepEqual(decoded.notesWithPorts.filter(note => note[3] === 74 || note[3] === 76), [[0,2,1,76], [2,2,1,74]]);
    assert.deepEqual(decoded.controls.filter(event => event[1] === 0), beforeMidi.controls.filter(event => event[1] === 0));
    assert.deepEqual(decoded.controls.filter(event => event[1] === 1), [[0,1,'cc0',1], [0,1,'cc32',1], [0,1,'program',73]]);
  });
}

test('rest conversions preserve native note identity and marks while validating their destination route', async () => {
  const initial = importScoreDocument(routedTabXml.replace('id="gap"><rest/>', 'id="gap" color="#345678"><rest/>'));
  const editor = await createScoreEditor(initial), before = editor.snapshot();
  const pitched: ScoreEdit = { type:'set-pitch', noteId:'gap', pitch:{step:'D',octave:5}, instrumentId:'Fl' };
  const tab: ScoreEdit = { type:'set-tab', noteId:'lower-gap', string:1, fret:3, instrumentId:'Cl' };
  for (const edits of [
    [{ type:'set-pitch', noteId:'gap', pitch:{step:'D',octave:5} }],
    [{ type:'set-tab', noteId:'lower-gap', string:1, fret:3 }],
    [pitched, { ...tab, instrumentId:'Keys' }],
    [pitched, { ...pitched, noteId:'fl-chord' }],
  ] as readonly (readonly ScoreEdit[])[]) {
    await assert.rejects(() => editor.apply(edits,0), { code:'invalid-edit' });
    assert.deepEqual(editor.snapshot(), before);
    assert.equal(editor.canUndo, false);
  }
  const changed = await editor.apply([pitched,tab],0);
  const seen = inspectScoreDocument(changed.document).notes;
  assert.deepEqual(seen.filter(note => note.id === 'gap' || note.id === 'lower-gap').map(note =>
    [note.id, note.at, note.duration, note.midiPitch, note.instrumentId, note.tab]), [
    ['gap','1','3',74,'Fl',undefined], ['lower-gap','0','4',67,'Cl',{string:1,fret:3}],
  ]);
  assert.equal(parseMusicXml(changed.document.xml).getElementById('gap')!.getAttribute('color'), '#345678');
  const midi = await routedPitchedMidi(changed.document);
  assert.deepEqual(midi.notes.filter(note => note[2] === 74), [[1,1,74]]);
  assert.ok(midi.notes.some(note => note[0] === 0 && note[1] === 0 && note[2] === 67));
  const repitched = await editor.apply([{type:'set-pitch',noteId:'gap',pitch:{step:'E',octave:5}}],1);
  assert.equal(inspectScoreDocument(repitched.document).notes.find(note => note.id === 'gap')?.instrumentId, 'Fl');
  await editor.undo(2);
  assert.equal(editor.snapshot().xml, changed.document.xml);
  await editor.undo(3);
  assert.equal(editor.snapshot().xml, before.xml);
});

test('linked TAB staves resolve instrument choices per occurrence, reject conflicting aliases and leave hidden voices intact', async () => {
  const leaf = importScoreDocument(routedTabXml), project = projectFromLeaf(leaf, { currentSourceId:'duo' });
  project.occurrences.push({id:'second', sourceId:'duo'});
  const editor = await createScoreOwnerEditor(project);
  const parts = inspectScoreDocument(editor.documentView()).parts.filter(part => part.name === 'Woodwinds');
  const layout = {id:'tablature', name:'Guitar', partIds:parts.map(part => part.id),
    partSelections:parts.map(part => ({partId:part.id, staves:[{staff:2, voices:['3']}]}))};
  await editor.apply([{type:'set-layout', layout}], 0);
  const scope = {layoutId:layout.id}, before = editor.snapshot();
  const shown = inspectScoreDocument(editor.documentView(undefined, undefined, scope.layoutId));
  const input = (visit:number, instrument:number): Extract<ScoreEdit, {type:'set-tab'}> => {
    const part = shown.parts[visit]!, rest = shown.notes.find(note => note.partId === part.id && note.at === '0')!;
    return {type:'set-tab', noteId:rest.id, string:1, fret:3, instrumentId:part.pitchedInstruments![instrument]!.id};
  };
  await assert.rejects(editor.apply([input(0, 0), input(1, 1)], 1, scope), {code:'invalid-edit'});
  await assert.rejects(editor.apply([{...input(0, 0), instrumentId:shown.parts[1]!.pitchedInstruments![0]!.id}], 1, scope), {code:'invalid-edit'});
  assert.deepEqual(editor.snapshot(), before);
  await editor.apply([input(0, 1), input(1, 1)], 1, scope);
  const source = inspectScoreDocument(editor.leaf('duo'));
  assert.deepEqual(source.notes.filter(note => note.staff === 1), inspectScoreDocument(leaf).notes.filter(note => note.staff === 1));
  assert.deepEqual(source.notes.filter(note => note.staff === 2 && note.kind === 'pitched').map(note => [note.id, note.voice, note.instrumentId, note.midiPitch]),
    [['lower-gap','3','Fl',67]]);
  const visible = inspectScoreDocument(editor.documentView(undefined, undefined, scope.layoutId));
  assert.deepEqual(visible.notes.filter(note => note.kind === 'pitched').map(note => [note.staff, note.instrumentId]),
    visible.parts.map(part => [1,part.pitchedInstruments![1]!.id]));
});

test('choosing an instrument on an assigned rest retains the original MusicXML reference data', async () => {
  const xml = routedPitchedXml.replace('id="gap"><rest/><duration>3</duration>',
    'id="gap"><rest/><duration>3</duration><instrument id="Cl" xmlns:x="urn:score" x:color="blue"><?engraving preserve?></instrument>');
  const editor = await createScoreEditor(importScoreDocument(xml));
  const {document} = await editor.apply([{type:'set-pitch', noteId:'gap', pitch:{step:'E',octave:5}, instrumentId:'Fl'}], 0);
  const note = parseMusicXml(document.xml).getElementById('gap')!, reference = child(note,'instrument')!;
  assert.equal(reference.getAttribute('id'), 'Fl');
  assert.equal(reference.getAttributeNS('urn:score','color'), 'blue');
  assert.equal(reference.firstChild?.nodeValue,'preserve');
  assert.deepEqual((await routedPitchedMidi(document)).notes.filter(note => note[0] === 1), [[1,1,76]]);
});

test('a later percussion assignment cannot change an earlier chord or accept a pitched note after the switch', async () => {
  const xml = routedPitchedXml.replace('<midi-program>75</midi-program>', '<midi-unpitched>39</midi-unpitched>');
  const editor = await createScoreEditor(importScoreDocument(xml));
  const added = await editor.apply([{type:'add-chord-note', noteId:'fl-chord', input:pitch('B')}], 0);
  assert.equal(inspectScoreDocument(added.document).notes.find(note => note.id === added.selection[0])?.instrumentId, 'Fl');
  assert.deepEqual((await routedPitchedMidi(added.document)).notes.filter(note => note[2] === 83), [[0,1,83]]);
  await assert.rejects(editor.apply([entry('1', {instrumentId:'Fl'})], 1), {code:'invalid-edit'});
  const after = await editor.apply([entry('1')], 1);
  assert.deepEqual((await routedPitchedMidi(after.document)).notes.filter(note => note[0] === 1), [[1,0,74]]);
});

const kick = '<score-instrument id="Kick"><instrument-name>Kick</instrument-name></score-instrument>' +
  '<midi-instrument id="Kick"><midi-channel>10</midi-channel><midi-unpitched>37</midi-unpitched></midi-instrument>';
const kit = '<score-partwise><part-list><score-part id="Kit"><part-name>Kit</part-name>' + kick +
  '</score-part></part-list><part id="Kit"><measure number="1"><attributes><divisions>1</divisions></attributes>' +
  '<note id="hit"><unpitched><display-step>C</display-step><display-octave>4</display-octave></unpitched>' +
  '<duration>1</duration><instrument id="Kick"/><voice>1</voice><type>quarter</type></note><forward><duration>3</duration></forward>' +
  '</measure></part></score-partwise>';

test('transform and paste restrict overrides to compatible instruments and find the sole compatible target', async () => {
  const score = importScoreDocument(routedPitchedXml.replace('<midi-instrument id="Keys">', kick + '<midi-instrument id="Keys">'));
  const editor = await createScoreEditor(score), target = {partId:'Q', staff:1, voice:'1', measureIndex:0, offset:'0'};
  const melody = editor.prepareClipboard(['other-voice'],'other-voice',0).text;
  const drum = await createScoreEditor(importScoreDocument(kit)), rhythm = drum.prepareClipboard(['hit'],'hit',0).text;
  for (const [text, invalid] of [[melody,'Kick'],[rhythm,'Keys']] as const) {
    const lane = editor.inspectClipboard(text,target,undefined,0).anchorLane;
    const mapping = [{lane,to:{...target, instrumentId:invalid}}];
    assert.throws(() => editor.inspectClipboard(text, target, mapping, 0), {code:'invalid-edit'});
    await assert.rejects(editor.pasteClipboard(text,target,mapping,0), {code:'invalid-edit'});
  }
  const move = (instrumentId?:string): ScoreEdit => ({type:'transform-events', mode:'copy',
    noteIds:['other-voice'], anchorNoteId:'other-voice', target:{partId:'Q',measureIndex:0,offset:'0'},
    lanes:[{from:{partId:'P',staff:1,voice:'2'},to:{partId:'Q',staff:1,voice:'1',...(instrumentId && {instrumentId})}}]});
  await assert.rejects(editor.apply([move('Kick')], 0), {code:'invalid-edit'});
  assert.deepEqual(editor.snapshot(), score);
  const copy = await editor.apply([move()], 0);
  const copied = inspectScoreDocument(copy.document).notes.find(note => note.id === copy.selection![0]);
  assert.equal(copied?.instrumentId, 'Keys');
  assert.deepEqual((await routedPitchedMidi(copy.document)).notes.filter(note => note[1] === 3), [[0,3,67]]);
});

test('a filtered paste keeps hidden implicit notes untouched and lets the user choose the existing instrument', async () => {
  const source = await createScoreEditor(importScoreDocument(routedPitchedXml));
  const text = source.prepareClipboard(['other-voice'],'other-voice',0).text;
  const target = importScoreDocument('<score-partwise><part-list><score-part id="D"><part-name>Piano</part-name>' +
    '<score-instrument id="Keys"><instrument-name>Piano</instrument-name></score-instrument>' +
    '<midi-instrument id="Keys"><midi-program>1</midi-program></midi-instrument></score-part></part-list>' +
    '<part id="D"><measure number="1"><attributes><divisions>1</divisions><staves>2</staves></attributes>' +
    '<note id="upper"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><voice>u</voice><type>whole</type><staff>1</staff></note>' +
    '<backup><duration>4</duration></backup><note id="lower"><rest measure="yes"/><duration>4</duration><voice>l</voice><staff>2</staff></note>' +
    '</measure></part></score-partwise>');
  const editor = await createScoreOwnerEditor(target), scope = {layoutId:'lower'};
  await editor.apply([{type:'set-layout',layout:{id:scope.layoutId,name:'Lower',partSelections:[{partId:'D',staves:[{staff:2}]}]}}],0);
  const where = {partId:'D',staff:1,voice:'l',measureIndex:0,offset:'0'};
  const problem = editor.inspectClipboard(text,where,undefined,1,scope);
  assert.equal(problem.lanes[0]!.instrumentRequired, true);
  assert.deepEqual(problem.lanes[0]!.instrumentIds, ['Keys']);
  await assert.rejects(editor.pasteClipboard(text,where,undefined,1,scope), {code:'invalid-edit'});
  const lanes = [{lane:problem.anchorLane,to:{...where,instrumentId:'Keys'}}];
  assert.equal(editor.inspectClipboard(text,where,lanes,1,scope).lanes[0]!.instrumentRequired, false);
  const pasted = await editor.pasteClipboard(text,where,lanes,1,scope);
  const notes = inspectScoreDocument(editor.leaf()).notes.filter(note => note.kind === 'pitched');
  assert.deepEqual(notes.map(note => [note.staff,note.instrumentId]), [[1,undefined],[2,'Keys']]);
  assert.deepEqual((await routedPitchedMidi(pasted.document)).notes, [[0,0,60],[0,0,67]]);
});

test('a mapped clipboard lane offers only routes that stay pitched at all of its attacks', async () => {
  const phrase = importScoreDocument('<score-partwise><part-list><score-part id="M"><part-name>Music</part-name></score-part></part-list>' +
    '<part id="M"><measure number="1"><attributes><divisions>1</divisions></attributes>' +
    ['C','D'].map(step => '<note id="' + step + '"><pitch><step>' + step + '</step><octave>5</octave></pitch><duration>1</duration><voice>1</voice></note>').join('') +
    '</measure></part></score-partwise>');
  const text = (await createScoreEditor(phrase)).prepareClipboard(['C','D'], 'C', 0).text;
  const xml = routedPitchedXml.replace('<midi-program>75</midi-program>', '<midi-unpitched>39</midi-unpitched>');
  const editor = await createScoreEditor(importScoreDocument(xml));
  const target = {partId:'P',measureIndex:0,offset:'0',voice:'3',staff:2};
  const inspection = editor.inspectClipboard(text, target, undefined, 0);
  assert.deepEqual(inspection.lanes[0]!.instrumentIds, ['Cl']);
  const choose = (instrumentId:string) => [{lane:inspection.anchorLane, to:{...target,instrumentId}}];
  await assert.rejects(editor.pasteClipboard(text, target, choose('Fl'), 0), {code:'invalid-edit'});
  const pasted = await editor.pasteClipboard(text, target, choose('Cl'), 0);
  assert.deepEqual((await routedPitchedMidi(pasted.document)).notes.filter(note => note[2] >= 72), [[0,0,72],[1,0,74]]);
});
