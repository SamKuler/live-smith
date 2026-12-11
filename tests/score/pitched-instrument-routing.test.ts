import assert from 'node:assert/strict';
import test from 'node:test';
import { appendElement, child, childElements, parseMusicXml, serializeMusicXml } from '../../src/score/xml.js';
import { appendOrderedNoteChild } from '../../src/score/score-xml-structure.js';
import { parseScoreClipboard } from '../../src/score/clipboard-validation.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { importScoreFile } from '../../src/score/files.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { importMidiScore } from '../../src/score/midi.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { hasNativeInstrumentRoute } from '../../src/score/native-instrument-route.js';
import { exportScoreOwnerXml, importPortableScore, projectFromLeaf, type ScoreOwnerDocument } from '../../src/score/project.js';
import type { ScoreDocument, ScoreEdit, WrittenPitch } from '../../src/score/types.js';
import { routedClipPitchedScore } from './support/pitched-instrument-input.js';
import { endTrack, event, meta, midiBytes } from '../attachments/support/midi-test-helpers.js';
import { declaration, type ChannelEvent, channelEvents, remapRecordedNote } from './support/recording-routes.js';

function midiRecording(port = 3, nextPort = port, end = 1920) {
  return importMidiScore(midiBytes({tracks:[[
    ...meta(0,0x21,[port]), ...event(0,0xc0,71), ...event(0,0x90,60,83), ...event(480,0x80,60,29),
    ...event(0,0xb0,11,53), ...meta(480,0x21,[nextPort]), ...endTrack(end-960),
  ]]}),{ title:'Capture',grid:'1/16' });
}

function noteEntry(partId: string, offset: string, step: WrittenPitch['step'], duration: 'half'|'eighth' = 'eighth'): Extract<ScoreEdit,{type:'insert-event'}> {
  return { type:'insert-event', position:{partId, staff:1, voice:'2', measureIndex:0, offset}, duration:{value:duration,dots:0},
    content:{kind:'chord',notes:[{kind:'pitched',pitch:{step,octave:4},instrumentId:'Fl'}]} };
}

test('automatic recording routes retain controls for an instrument with no attack', async () => {
  const {document} = await midiRecording();
  for (const which of ['automatic','unused-controls'] as const) {
    const source = declaration(document, {port:3,clChannel:1,
      ...(which === 'automatic' ? {flProgram:72} : {flChannel:2}) });
    const gap = source.xml.getElementById(source.notes.find(note => note.kind === 'rest' && note.at === '1')!.id)!;
    gap.removeChild(child(gap,'rest')!);
    const pitch = appendOrderedNoteChild(gap,'pitch'); appendElement(pitch,'step','E'); appendElement(pitch,'octave','4');
    const reference = appendOrderedNoteChild(gap,'instrument'); reference.setAttribute('id', which === 'automatic' ? 'Fl' : 'Cl');
    if (which === 'automatic') reference.appendChild(source.xml.createProcessingInstruction('live-smith-native-instrument','foreign payload'));
    else {
      const sound = appendElement(gap.parentNode as typeof gap,'sound');
      const patch = appendElement(sound,'midi-instrument'); patch.setAttribute('id','Fl');
      appendElement(patch,'midi-bank','130'); appendElement(patch,'midi-program','75');
      gap.parentNode!.insertBefore(sound,gap);
    }
    const score = {...document,xml:serializeMusicXml(source.xml)};
    assert.equal(hasNativeInstrumentRoute(gap), false);
    const events = await channelEvents(score);
    assert.ok(events.some(value => JSON.stringify(value) === JSON.stringify([1,3,0,'controller',11,53])));
    assert.deepEqual(events.find(event=>event[3]==='noteOn' && event[4]===64)?.slice(0,3),[1,3,0]);
    if (which === 'unused-controls') assert.deepEqual(events.filter(event=>event[2]===1), [
      [0,3,1,'programChange',73], [1,3,1,'controller',0,1], [1,3,1,'controller',32,1], [1,3,1,'programChange',74],
    ]);
  }
});

test('two automatic instruments keep Clip ownership while recording independent attacks and surviving V3/MXL', async () => {
  const {document} = await importClipScore([{pitch:60,startTime:0,duration:1,velocity:83}],{title:'Clip',sourceEndBeat:8,grid:'1/16'});
  const source = declaration(document), initial = {...document,xml:serializeMusicXml(source.xml)};
  const project = projectFromLeaf(initial), sourceId = project.sources[0]!.id;
  const editor = await createScoreOwnerEditor(project);
  const changed = await editor.apply([noteEntry(source.partId,'3','D','half')],0,{sourceId});
  const owner = editor.snapshot();
  assert.equal(owner.version,3);
  const sourceDoc = owner.sources[0]!.document;
  assert.deepEqual(sourceDoc.groups, project.sources[0]!.document.groups);
  assert.deepEqual(sourceDoc.bindings, project.sources[0]!.document.bindings);
  const xml = parseMusicXml(sourceDoc.xml), pitched = inspectScoreDocument(sourceDoc).notes.filter(note=>note.instrumentId==='Fl');
  assert.deepEqual(pitched.map(note=>[note.at,note.duration,hasNativeInstrumentRoute(xml.getElementById(note.id)!)]),[
    ['3','1',true],['4','1',true],
  ]);
  const changedNotes = (await channelEvents(changed.document)).filter(value => value[3] === 'noteOn' || value[3] === 'noteOff');
  assert.deepEqual(changedNotes, [
    [0,0,0,'noteOn',60,83],[1,0,0,'noteOff',60,64],[3,0,1,'noteOn',62,80],[5,0,1,'noteOff',62,64],
  ]);
  await editor.undo(1);
  assert.deepEqual(await exportScoreMidi(editor.snapshot()), await exportScoreMidi(project));
  await editor.redo(2);
  const reopened = importPortableScore(importScoreFile(compressMusicXml(new TextEncoder().encode(exportScoreOwnerXml(editor.snapshot()))),'Clip.mxl'));
  assert.equal(reopened.version,3);
  assert.equal(reopened.sources[0]!.document.xml, sourceDoc.xml);
  assert.deepEqual(await exportScoreMidi(reopened), await exportScoreMidi(changed.document));
});

for (const nextPort of [3,4]) test('rhythm scaling compares the independent route while the recorded port is ' + nextPort, async () => {
  const {document} = await midiRecording(3,nextPort);
  const source = declaration(document,{port:3,clChannel:1}), initial = {...document,xml:serializeMusicXml(source.xml)};
  const editor = await createScoreEditor(initial);
  await editor.apply([noteEntry(source.partId,'1/2','D'),noteEntry(source.partId,'5/2','E')],0);
  const before = editor.snapshot(), notes = inspectScoreDocument(before).notes.filter(note=>note.instrumentId==='Fl');
  const events = (doc: ScoreDocument) => channelEvents(doc).then(values=>values.filter(value=>value[2]===1 && (value[3]==='noteOn' || value[3]==='noteOff')));
  assert.deepEqual(await events(before), [[0.5,3,1,'noteOn',62,80],[1,3,1,'noteOff',62,64],[2.5,3,1,'noteOn',64,80],[3,3,1,'noteOff',64,64]]);
  const scaled = (await editor.apply([{type:'scale-rhythm',noteIds:notes.map(note=>note.id),factor:'half'}],1)).document;
  assert.deepEqual(await events(scaled), [[0.5,3,1,'noteOn',62,80],[0.75,3,1,'noteOff',62,64],[1.5,3,1,'noteOn',64,80],[1.75,3,1,'noteOff',64,64]]);
  assert.deepEqual(scaled.groups, before.groups);
  assert.deepEqual(scaled.bindings, before.bindings);
});

test('copying within a part keeps the native route and clipboard assignment uses the receiving instrument', async () => {
  const {document} = await importClipScore([{pitch:60,startTime:0,duration:1}],{title:'Clip',sourceEndBeat:4,grid:'1/16'});
  const source = declaration(document), editor = await createScoreEditor({...document,xml:serializeMusicXml(source.xml)});
  const made = await editor.apply([noteEntry(source.partId,'1','D')],0);
  const lead = made.selection[0]!;
  const copied = await editor.apply([{type:'transform-events',mode:'copy',noteIds:[lead],anchorNoteId:lead,
    target:{partId:source.partId,measureIndex:0,offset:'2'}}],1);
  const routes = (await channelEvents(copied.document)).filter(value=>value[3]==='noteOn');
  assert.deepEqual(routes.filter(event=>event[4]===62).map(event=>event.slice(0,3)), [[1,0,1],[2,0,1]]);
  const payload = editor.prepareClipboard([lead],lead,2);
  const destination = declaration(document);
  const part = childElements(child(destination.xml.documentElement!,'part-list')!,'score-part')[0]!;
  for (const element of childElements(part).filter(node=>node.getAttribute('id')==='Fl')) part.removeChild(element);
  const target = await createScoreEditor({...document,xml:serializeMusicXml(destination.xml)});
  const at = {partId:destination.partId,staff:1,voice:'2',measureIndex:0,offset:'2'};
  const lane = parseScoreClipboard(payload.text).lanes[0]!.id;
  const pasted = await target.pasteClipboard(payload.text,at,[{lane,to:{...at,instrumentId:'Cl'}}],0);
  const note = parseMusicXml(pasted.document.xml).getElementById(pasted.selection[0]!)!;
  assert.equal(hasNativeInstrumentRoute(note),false);
  assert.equal(child(note,'instrument')?.getAttribute('id'),'Cl');
  assert.deepEqual((await channelEvents(pasted.document)).find(value=>value[3]==='noteOn' && value[4]===62)?.slice(0,3),[2,0,0]);
});

test('a recorded rest inherits its existing instrument, channel and controller on conversion', async () => {
  const {document} = await midiRecording();
  const source = declaration(document,{port:3,clChannel:1,flProgram:72});
  const gap = source.xml.getElementById(source.notes.find(note=>note.kind==='rest' && note.at==='1')!.id)!;
  appendOrderedNoteChild(gap,'instrument').setAttribute('id','Fl');
  const initial = {...document,xml:serializeMusicXml(source.xml)}, editor = await createScoreEditor(initial);
  const arg = {type:'set-pitch' as const,noteId:gap.getAttribute('id')!,pitch:{step:'E' as const,octave:4}};
  const changed = await editor.apply([arg],0);
  const snapshot = changed.document, before = initial;
  assert.equal(snapshot.bindings.length,before.bindings.length+1);
  assert.ok(before.bindings.every(binding=>snapshot.bindings.some(next=>next.noteId===binding.noteId && next.source.sourceId===binding.source.sourceId)));
  assert.equal(hasNativeInstrumentRoute(parseMusicXml(snapshot.xml).getElementById(arg.noteId)!),false);
  const output = await channelEvents(changed.document);
  assert.ok(output.some(value=>value[0]===1 && value[1]===3 && value[2]===0 && value[3]==='controller' && value[4]===11 && value[5]===53));
  assert.deepEqual(output.find(value=>value[3]==='noteOn' && value[4]===64)?.slice(0,3),[1,3,0]);
  await editor.undo(1); assert.deepEqual(await exportScoreMidi(editor.snapshot()), await exportScoreMidi(initial));
  await editor.redo(2); assert.deepEqual(await exportScoreMidi(editor.snapshot()), await exportScoreMidi(changed.document));
});

for (const path of ['paste','mapped paste','copy','move'] as const) test(path + ' resolves the actual destination before saving', async () => {
  const initial = await routedClipPitchedScore(true);
  const editor = await createScoreEditor(initial), partId = inspectScoreDocument(initial).parts[0]!.id;
  const entered = await editor.apply([noteEntry(partId,'1','D')],0), noteId = entered.selection[0]!;
  const original = entered.document;
  const lane = {partId,voice:'2',staff:1}, landing = {partId,measureIndex:0,offset:'2'};
  const fragment = editor.prepareClipboard([noteId],noteId,1).text;
  const laneId = parseScoreClipboard(fragment).lanes[0]!.id;
  const move = {type:'transform-events' as const,mode:'move' as const,noteIds:[noteId],anchorNoteId:noteId,target:landing,
    lanes:[{from:lane,to:{...lane,instrumentId:'outside'}}]};
  await assert.rejects(() => editor.apply([move],1), {code:'invalid-edit'});
  assert.deepEqual(editor.snapshot(), entered.document);
  const mapped = path === 'mapped paste' ? [{lane:laneId,to:{...lane,instrumentId:'Fl'}}] : undefined;
  const changed = path === 'paste' || path === 'mapped paste'
    ? await editor.pasteClipboard(fragment,{...lane,...landing},mapped,1)
    : await editor.apply([{...move,mode:path,lanes:[{from:lane,to:{...lane,instrumentId:'Ob'}}]}],1);
  const next = changed.document, xml = parseMusicXml(next.xml);
  const newNote = inspectScoreDocument(next).notes.find(note=>note.at==='2' && note.midiPitch===62)!;
  assert.equal(hasNativeInstrumentRoute(xml.getElementById(newNote.id)!),true);
  assert.equal(path === 'paste' ? newNote.instrumentId?.startsWith('ls-instrument-') : newNote.instrumentId,
    path === 'paste' ? true : path === 'mapped paste' ? 'Fl' : 'Ob');
  assert.deepEqual(next.groups,original.groups);
  assert.deepEqual(next.bindings,original.bindings);
  const notes = (await channelEvents(changed.document)).filter(value=>value[3]==='noteOn');
  assert.deepEqual(notes.map(value=>[value[0],value[1],value[2],value[4]]), [
    [0,0,0,60], ...(path === 'move' ? [] : [[1,0,1,62]]), [2,0,path === 'move' || path === 'mapped paste' ? 1 : 2,62],
  ]);
  await editor.undo(2); assert.deepEqual(await exportScoreMidi(editor.snapshot()),await exportScoreMidi(entered.document));
  await editor.redo(3);
  const reopened = importPortableScore(importScoreFile(compressMusicXml(new TextEncoder().encode(exportScoreOwnerXml(editor.snapshot()))),'Routed Clip.mxl'));
  assert.deepEqual(await exportScoreMidi(reopened),await exportScoreMidi(changed.document));
});

test('mapping a pasted recorded source to an independent instrument preserves its playback backing', async () => {
  const original = (await importClipScore([{pitch:64,startTime:0,duration:1,velocity:97,releaseVelocity:27}],{title:'Source Clip',sourceEndBeat:4,grid:'1/16'})).document;
  const reader = await createScoreEditor(original), selected = inspectScoreDocument(original).notes.find(note=>note.kind==='pitched')!;
  const text = reader.prepareClipboard([selected.id],selected.id,0).text, lane = parseScoreClipboard(text).lanes[0]!.id;
  const initial = await routedClipPitchedScore(false), destination = await createScoreEditor(initial);
  const partId = inspectScoreDocument(initial).parts[0]!.id, where = {partId,voice:'2',staff:1,measureIndex:0,offset:'2'};
  const result = (await destination.pasteClipboard(text,where,[{lane,to:{...where,instrumentId:'Fl'}}],0)).document;
  const before = initial, after = result;
  assert.deepEqual(after.groups[0],before.groups[0]);
  assert.ok(after.bindings.some(binding=>binding.source.groupId===before.groups[0]!.id && binding.noteId===before.bindings[0]!.noteId));
  assert.equal(after.groups[1]?.routing,'part');
  assert.deepEqual((await channelEvents(result)).filter(value=>value[4]===64 && (value[3]==='noteOn'||value[3]==='noteOff')),[
    [2,0,1,'noteOn',64,97],[3,0,1,'noteOff',64,27],
  ]);
});

function autoChannelMidiRecording() {
  return importMidiScore(midiBytes({tracks:[[
    ...meta(0,0x21,[3]), ...event(0,0x90,60,83), ...event(480,0x80,60,29), ...event(0,0xb0,11,53), ...endTrack(1440),
  ]]}),{title:'Recorded winds',grid:'1/16'});
}

for (const kind of ['clip','midi'] as const) test('a recorded ' + kind + ' copy uses its effective automatic channel and keeps both sources', async () => {
  const {document} = kind === 'clip'
    ? await importClipScore([{pitch:60,startTime:0,duration:1,velocity:83,releaseVelocity:29}],{title:'Recorded winds',sourceEndBeat:4,grid:'1/16'})
    : await autoChannelMidiRecording();
  const port = kind === 'clip' ? 0 : 3, clChannel = kind === 'clip' ? 0 : 1, flChannel = 1 - clChannel;
  const {xml, notes} = declaration(document,{port,clChannel:clChannel+1});
  const initial = {...document,xml:serializeMusicXml(xml)}, editor = await createScoreEditor(initial);
  const originalBytes = await exportScoreMidi(initial), before = initial;
  const copy = remapRecordedNote(notes.find(note=>note.kind==='pitched')!, 'copy');
  const {document: changed, selection} = await editor.apply([copy],0);
  const after = changed, [oldGroup] = before.groups, [newGroup] = after.groups;
  assert.equal(after.groups.length,1);
  assert.equal(after.bindings.length,2);
  assert.deepEqual(after.bindings.find(binding=>binding.noteId===copy.anchorNoteId),before.bindings[0]);
  const copiedBinding = after.bindings.find(binding=>binding.noteId===selection[0])!;
  assert.equal(copiedBinding.source.groupId,oldGroup!.id);
  assert.notEqual(copiedBinding.source.sourceId,before.bindings[0]!.source.sourceId);
  assert.deepEqual(inspectScoreDocument(changed).notes.filter(note=>note.kind==='pitched').map(note=>[note.at,note.instrumentId]), [['0','Cl'],['2','Fl']]);
  if (oldGroup?.kind === 'clip' && newGroup?.kind === 'clip') {
    assert.deepEqual(newGroup.sources[0],oldGroup.sources[0]);
    const capture = newGroup.sources.find(source=>source.id===copiedBinding.source.sourceId)!;
    assert.deepEqual([capture.startTime,capture.duration,capture.velocity,capture.releaseVelocity],[2,1,83,29]);
  } else {
    assert.equal(oldGroup?.kind,'midi');
    assert.equal(newGroup?.kind,'midi');
    const originalEvents = oldGroup.performance.tracks[0]!.events;
    const finalEvents = newGroup.performance.tracks[0]!.events;
    assert.deepEqual(originalEvents.map(original=>finalEvents.find(event=>event.id===original.id)),originalEvents);
  }
  const expected: ChannelEvent[] = [
    [0,port,clChannel,'programChange',71], [0,port,flChannel,'programChange',73],
    [0,port,clChannel,'noteOn',60,83], [1,port,clChannel,'noteOff',60,29],
    [2,port,flChannel,'noteOn',60,83], [3,port,flChannel,'noteOff',60,29],
  ];
  if (kind === 'midi') expected.splice(4,0,[1,3,0,'controller',11,53]);
  assert.deepEqual(await channelEvents(changed),expected);
  const changedBytes = await exportScoreMidi(changed);
  await editor.undo(1);
  assert.deepEqual(await exportScoreMidi(editor.snapshot()),originalBytes);
  assert.deepEqual(editor.snapshot().bindings,before.bindings);
  await editor.redo(2);
  assert.deepEqual(await exportScoreMidi(editor.snapshot()),changedBytes);
  const reopened = importPortableScore(importScoreFile(compressMusicXml(new TextEncoder().encode(exportScoreOwnerXml(editor.snapshot()))),'Recorded winds.mxl'));
  assert.equal(reopened.version,2);
  assert.deepEqual(reopened.groups,after.groups);
  assert.deepEqual(reopened.bindings,after.bindings);
  assert.deepEqual(await exportScoreMidi(reopened),changedBytes);
});

test('an automatic recorded copy that would share incompatible programs leaves the score and history untouched', async () => {
  const {document} = await autoChannelMidiRecording();
  const {xml, notes} = declaration(document,{port:3,clChannel:1});
  const initial = {...document,xml:serializeMusicXml(xml)}, editor = await createScoreEditor(initial);
  const bytes = await exportScoreMidi(initial);
  const copy = remapRecordedNote(notes.find(note=>note.kind==='pitched')!, 'copy');
  assert.deepEqual(await channelEvents(initial),[
    [0,3,0,'programChange',71], [0,3,0,'noteOn',60,83], [1,3,0,'noteOff',60,29], [1,3,0,'controller',11,53],
  ]);
  await assert.rejects(() => editor.apply([copy],0), /Cl.*Fl.*conflicting shared MIDI channel state.*port 4, channel 1/i);
  assert.deepEqual(editor.snapshot(),initial);
  assert.deepEqual(await exportScoreMidi(editor.snapshot()),bytes);
  assert.equal(editor.canUndo,false);
  assert.equal(editor.canRedo,false);

  // Removing the competing attack in the same revision leaves a valid final route.
  const {document: resolved} = await editor.apply([copy,{type:'delete-note',noteId:copy.anchorNoteId}],0);
  assert.deepEqual(await channelEvents(resolved),[
    [0,3,0,'programChange',73], [1,3,0,'controller',11,53], [2,3,0,'noteOn',60,83], [3,3,0,'noteOff',60,29],
  ]);
  assert.equal(resolved.bindings.length,1);

  const expressible = declaration(document,{port:3,clChannel:1,flChannel:2});
  const explicit = {...document,xml:serializeMusicXml(expressible.xml)}, routed = await createScoreEditor(explicit);
  const {document: changed} = await routed.apply([{...copy,mode:'move'}],0);
  assert.deepEqual(changed.bindings,explicit.bindings);
  assert.deepEqual((await channelEvents(changed)).filter(value=>value[2]===1),[
    [0,3,1,'programChange',73], [2,3,1,'noteOn',60,83], [3,3,1,'noteOff',60,29],
  ]);
});

for (const separate of [false,true]) test('a nested captured unison ' +
  (separate ? 'keeps both releases on an independent channel' : 'rejects the change before saving'), async () => {
  const {document} = await importClipScore([
    {pitch:60,startTime:0,duration:4,velocity:84,releaseVelocity:28},
    {pitch:60,startTime:5,duration:1,velocity:102,releaseVelocity:44},
  ], {title:'Capture',sourceEndBeat:8,grid:'1/16'});
  const {xml, notes} = declaration(document,{flProgram:72,...(separate ? {flChannel:2} : {})});
  const short = notes.find(note => note.kind === 'pitched' && note.at === '5')!;
  appendOrderedNoteChild(xml.getElementById(short.id)!, 'instrument').setAttribute('id', 'Cl');
  const initial = {...document,xml:serializeMusicXml(xml)}, editor = await createScoreEditor(initial);
  const original = await exportScoreMidi(initial), copy = remapRecordedNote(short,'copy');
  copy.target = {...copy.target,offset:'1'};
  copy.lanes![0]!.to.voice = '2';
  const originalNotes: ChannelEvent[] = [
    [0,0,0,'noteOn',60,84], [4,0,0,'noteOff',60,28], [5,0,0,'noteOn',60,102], [6,0,0,'noteOff',60,44],
  ];
  const endpoints = async (owner: ScoreOwnerDocument) => (await channelEvents(owner)).filter(event => event[3] === 'noteOn' || event[3] === 'noteOff');
  assert.deepEqual(await endpoints(initial),originalNotes);
  if (separate) {
    const changed = await editor.apply([copy],0);
    assert.equal(changed.document.bindings.length,3);
    assert.deepEqual(await endpoints(changed.document),[
      originalNotes[0], [1,0,1,'noteOn',60,102], [2,0,1,'noteOff',60,44], ...originalNotes.slice(1),
    ]);
  } else {
    await assert.rejects(() => editor.apply([copy],0), /source note pairing/);
    assert.deepEqual(editor.snapshot(),initial);
    assert.deepEqual(await exportScoreMidi(editor.snapshot()),original);
    assert.equal(editor.canUndo,false);
    assert.equal(editor.canRedo,false);
    const long = notes.find(note => note.kind === 'pitched' && note.at === '0')!;
    const resolved = await editor.apply([copy,{type:'delete-note',noteId:long.id}],0);
    assert.deepEqual(await endpoints(resolved.document),[
      [1,0,0,'noteOn',60,102], [2,0,0,'noteOff',60,44], ...originalNotes.slice(2),
    ]);
  }
});

for (const conflict of ['independent','shared-independent','shared-unsupported','program','volume'] as const) test('a recorded destination resolves another part on its physical channel: ' + conflict, async () => {
  const {document} = await importClipScore([{pitch:60,startTime:0,duration:1,velocity:83,releaseVelocity:29}],
    {title:'Woodwinds',sourceEndBeat:4,grid:'1/16'});
  const {xml, notes, partId} = declaration(document,{clChannel:1,flChannel:2});
  const channel = conflict === 'independent' ? 7 : 2;
  const part = appendElement(child(xml.documentElement!, 'part-list')!, 'score-part');
  part.setAttribute('id','Q'); appendElement(part,'part-name','Gallery');
  const voice = appendElement(part,'score-instrument'); voice.setAttribute('id','Q-inst'); appendElement(voice,'instrument-name','Gallery');
  const midi = appendElement(part,'midi-instrument'); midi.setAttribute('id','Q-inst');
  appendElement(midi,'midi-channel',String(channel)); appendElement(midi,'midi-program',['volume','shared-independent','shared-unsupported'].includes(conflict) ? '74' : '12');
  if (conflict === 'independent' || conflict === 'shared-unsupported') appendElement(midi,'elevation','30');
  if (conflict === 'volume') appendElement(midi,'volume','20');
  const body = appendElement(xml.documentElement!,'part'); body.setAttribute('id','Q');
  const measure = appendElement(body,'measure'); measure.setAttribute('number','1');
  const attrs = appendElement(measure,'attributes'); appendElement(attrs,'divisions','1');
  const attack = appendElement(measure,'note'); attack.setAttribute('id','q');
  const pitch = appendElement(attack,'pitch'); appendElement(pitch,'step','G'); appendElement(pitch,'octave','4');
  appendElement(attack,'duration','4'); appendElement(attack,'instrument').setAttribute('id','Q-inst');
  appendElement(attack,'voice','1'); appendElement(attack,'type','whole');
  if (conflict === 'shared-independent') {
    const independent = appendElement(part,'score-instrument');
    independent.setAttribute('id','Q-high'); appendElement(independent,'instrument-name','Balcony');
    const definition = appendElement(part,'midi-instrument'); definition.setAttribute('id','Q-high');
    appendElement(definition,'midi-channel','7'); appendElement(definition,'elevation','30');
    const bar = appendElement(body,'measure'); bar.setAttribute('number','2');
    const high = attack.cloneNode(true) as typeof attack; bar.appendChild(high);
    high.setAttribute('id','q-high'); high.setAttribute('pizzicato','yes'); child(high,'instrument')!.setAttribute('id','Q-high');
  }
  const initial = {...document,xml:serializeMusicXml(xml),layouts:[{id:'winds',name:'Winds',partIds:[partId]}]};
  const editor = await createScoreEditor(initial), copy = remapRecordedNote(notes.find(n => n.kind === 'pitched')!,'copy');
  const before = await exportScoreMidi(initial,{layoutId:'winds'});
  if (conflict === 'independent' || conflict === 'shared-independent') {
    await assert.rejects(() => exportScoreMidi(initial),/spatial elevation/);
    const changed = await editor.apply([copy],0);
    assert.equal(changed.document.revision,1);
    assert.equal(changed.document.bindings.length,2);
    assert.deepEqual(await channelEvents(changed.document,'winds'),[
      [0,0,0,'programChange',71],[0,0,1,'programChange',73],
      [0,0,0,'noteOn',60,83],[1,0,0,'noteOff',60,29],[2,0,1,'noteOn',60,83],[3,0,1,'noteOff',60,29],
    ]);
    await assert.rejects(() => exportScoreMidi(changed.document),/spatial elevation/);
  } else {
    const original = conflict === 'shared-unsupported' ? undefined : await exportScoreMidi(initial);
    await assert.rejects(() => editor.apply([copy],0), conflict === 'shared-unsupported' ? /spatial elevation/ : /conflicting shared MIDI channel state/);
    assert.deepEqual(editor.snapshot(),initial);
    if (original) assert.deepEqual(await exportScoreMidi(editor.snapshot()),original);
    assert.deepEqual(await exportScoreMidi(editor.snapshot(),{layoutId:'winds'}),before);
    assert.equal(editor.canUndo,false);
    assert.equal(editor.canRedo,false);
  }
});

test('automatic Clip allocation keeps the channel reserved by a later program clear during reassignment', async () => {
  const {document} = await importClipScore([{pitch:60,startTime:0,duration:1,velocity:83,releaseVelocity:29}],
    {title:'Winds',sourceEndBeat:4,grid:'1/16'});
  const {xml, notes, partId} = declaration(document);
  const list = child(xml.documentElement!,'part-list')!;
  child(child(child(list,'score-part')!,'midi-instrument')!,'midi-program')!.textContent = '1';
  const part = appendElement(list,'score-part'); part.setAttribute('id','Q'); appendElement(part,'part-name','Gallery');
  const instrument = appendElement(part,'score-instrument'); instrument.setAttribute('id','Gallery'); appendElement(instrument,'instrument-name','Gallery');
  const initial = appendElement(part,'midi-instrument'); initial.setAttribute('id','Gallery');
  appendElement(initial,'midi-channel','1'); appendElement(initial,'midi-program','1');
  const body = appendElement(xml.documentElement!,'part'); body.setAttribute('id','Q');
  const measure = appendElement(body,'measure'); measure.setAttribute('number','1');
  appendElement(appendElement(measure,'attributes'),'divisions','1');
  const playing = appendElement(measure,'note'); playing.setAttribute('id','g');
  const pitch = appendElement(playing,'pitch'); appendElement(pitch,'step','G'); appendElement(pitch,'octave','4');
  appendElement(playing,'duration','1'); appendElement(playing,'instrument').setAttribute('id','Gallery');
  appendElement(playing,'voice','1'); appendElement(playing,'type','quarter');
  const patch = appendElement(appendElement(measure,'sound'),'midi-instrument'); patch.setAttribute('id','Gallery');
  appendElement(patch,'midi-channel','2'); appendElement(patch,'midi-program','1');
  const score = {...document,xml:serializeMusicXml(xml),layouts:[{id:'winds',name:'Winds',partIds:[partId]}]};
  const editor = await createScoreEditor(score), move = remapRecordedNote(notes.find(note => note.kind === 'pitched')!,'move');
  const original = await exportScoreMidi(score);
  const capture = (events: ChannelEvent[]) => events.filter(e => e[4] === 60 && (e[3] === 'noteOn' || e[3] === 'noteOff'));
  assert.deepEqual(capture(await channelEvents(score)),[[0,0,2,'noteOn',60,83],[1,0,2,'noteOff',60,29]]);
  assert.deepEqual(capture(await channelEvents(score,'winds')),[[0,0,0,'noteOn',60,83],[1,0,0,'noteOff',60,29]]);
  const {document:changed} = await editor.apply([move],0);
  const full = await channelEvents(changed);
  assert.deepEqual(capture(full),[[2,0,2,'noteOn',60,83],[3,0,2,'noteOff',60,29]]);
  assert.deepEqual(full.filter(e => e[2]===1 && e[3]==='programChange'),[[1,0,1,'programChange',0]]);
  assert.deepEqual(capture(await channelEvents(changed,'winds')),[[2,0,0,'noteOn',60,83],[3,0,0,'noteOff',60,29]]);
  assert.deepEqual(await exportScoreMidi(await editor.undo(1)),original);
});
