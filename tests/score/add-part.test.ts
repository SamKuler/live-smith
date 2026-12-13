import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMidi } from 'midi-file';
import { effectiveScoreDeclaration } from '../../src/score/declaration-index.js';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import type { ScoreInstrumentPresetId } from '../../src/score/instrument-presets.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { child, childElements, childText, localReferenceId, parseMusicXml, xmlAddressOwners } from '../../src/score/xml.js';

import { decodedProgramNotes, enterPresetNote } from './support/preset-notes.js';

const add = (partId: string, presetId: ScoreInstrumentPresetId = 'treble-staff') => ({ type: 'add-part' as const, partId, name: partId, presetId, referencePartId: 'P', referenceStaff: 1 });
const base = () => createScoreDocument({ title: 'Test', parts: [{ id: 'P', name: 'P', presetId: 'treble-staff' }], measures: 2, meter: { beats: 4, beatType: 4 } });
for (const preset of ['treble-staff', 'bass-staff', 'guitar-tab', 'piano'] as const) test(`${preset} part supports writing and atomic history`, async () => {
  const initial = base(), editor = await createScoreEditor(initial);
  const position = { partId: 'N', measureIndex: 0, offset: '0', voice: preset === 'piano' ? '2' : '1', staff: preset === 'piano' ? 2 : 1 };
  const content = preset === 'guitar-tab' ? { kind: 'chord' as const, notes: [{ kind: 'tab' as const, string: 1, fret: 3 }] } : { kind: 'chord' as const, notes: [{ kind: 'pitched' as const, pitch: { step: 'C' as const, octave: 4 } }] };
  const result = await editor.apply([add('N', preset), { type: 'insert-event', position, duration: { value: 'quarter', dots: 0 }, content }, { type: 'reorder-parts', partIds: ['N', 'P'] }], 0);
  const written = inspectScoreDocument(result.document).notes.find(note => note.partId === 'N' && note.kind === 'pitched')!;
  assert.equal(written.staff, position.staff); if (preset === 'guitar-tab') assert.deepEqual(written.tab, { string: 1, fret: 3 });
  assert.ok(result.selection?.includes(written.id)); assert.equal((await editor.undo(1)).xml, initial.xml); assert.equal((await editor.redo(2)).xml, result.document.xml);
});

test('part IDs and grouping reject invalid transactions without history and support Unicode', async () => {
  const editor = await createScoreEditor(base());
  for (const command of [add('P'), add('bad id'), { ...add('Q'), referencePartId: 'missing' }]) await assert.rejects(async () => await editor.apply([command], 0));
  assert.equal(editor.snapshot().revision, 0); assert.equal(editor.canUndo, false);
  const result = await editor.apply([add('声部𐀀')], 0); assert.equal(inspectScoreDocument(importScoreDocument(result.document.xml)).parts[1]!.id, '声部𐀀');
  assert.deepEqual(result.cursor, { partId: '声部𐀀', measureIndex: 0, offset: '0', voice: '1', staff: 1 });
});

test('copies measure spans and exact meter changes without changing original part', async () => {
  const xml = `<score-partwise><part-list><score-part id="P"><part-name>P</part-name></score-part></part-list><part id="P"><measure number="0" implicit="yes"><attributes><divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><forward><duration>1</duration></forward><attributes><time><beats>3</beats><beat-type>4</beat-type></time></attributes><forward><duration>2</duration></forward></measure><measure number="A"><forward><duration>3</duration></forward></measure></part></score-partwise>`;
  const initial = importScoreDocument(xml), result = await (await createScoreEditor(initial)).apply([add('N')], 0), view = inspectScoreDocument(result.document);
  assert.deepEqual(view.parts[1]!.measures.map(measure => [measure.number, measure.duration]), [['0', '3/2'], ['A', '3/2']]);
  const doc = parseMusicXml(result.document.xml), parts = childElements(doc.documentElement!, 'part');
  assert.equal(parts[0]!.toString(), childElements(parseMusicXml(initial.xml).documentElement!, 'part')[0]!.toString());
  const first = childElements(parts[1]!, 'measure')[0]!; assert.equal(first.getAttribute('implicit'), 'yes');
  const tags = childElements(first).map(element => element.localName); assert.deepEqual(tags, ['attributes', 'forward', 'attributes', 'backup', 'note']);
  assert.equal(child(childElements(first, 'forward')[0]!, 'duration')!.textContent, '1');
});

test('rejects conflicting staff-specific meters', async () => {
  const xml = `<score-partwise><part-list><score-part id="P"><part-name>P</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><time number="1"><beats>4</beats><beat-type>4</beat-type></time><time number="2"><beats>3</beats><beat-type>4</beat-type></time><staves>2</staves></attributes><forward><duration>4</duration></forward></measure></part></score-partwise>`;
  const editor = await createScoreEditor(importScoreDocument(xml)); await assert.rejects(async () => await editor.apply([add('N')], 0), /different effective meters/); assert.equal(editor.canUndo, false);
});

const localTime = (staff: number, beats: number, offset = '0') => ({
  type: 'set-time-signature' as const, partId: 'P', scope: 'staff' as const, staff, measureIndex: 0, offset, groups: [{ beats, beatType: 8 }],
});
async function midiMeters(score: ReturnType<typeof importScoreDocument>) {
  const midi = parseMidi(await exportScoreMidi(score));
  return midi.tracks.flatMap(track => {
    let tick = 0;
    return track.flatMap(event => {
      tick += event.deltaTime;
      return event.type === 'timeSignature' ? [[tick / midi.header.ticksPerBeat!, event.numerator, event.denominator]] : [];
    });
  });
}

test('adding a part after a first-staff meter change preserves the shared MIDI clock and a separate editable signature', async () => {
  const editor = await createScoreEditor(base());
  const result = await editor.apply([localTime(1,3),add('Q')],0);
  const reopened = importScoreDocument(result.document.xml), view = inspectScoreDocument(reopened);
  assert.deepEqual(view.parts[1]!.measures,view.parts[0]!.measures);
  const times = view.declarations.filter(d=>d.partId==='Q').filter(d=>d.kind==='time-signature');
  assert.deepEqual(times.map(d=>[d.staff,d.value?.groups]),[[null,[{beats:4,beatType:4}]],[1,localTime(1,3).groups]]);
  assert.deepEqual(await midiMeters(reopened),[[0,4,4]]);
  const next = await createScoreEditor(reopened);
  const removed = await next.apply([{type:'delete-declaration',declarationId:times[1]!.id}],0);
  assert.deepEqual(await midiMeters(removed.document),[[0,4,4]]);
  assert.equal(effectiveScoreDeclaration(inspectScoreDocument(removed.document).declarations,'time-signature',
    {...localTime(1,3),partId:'Q'})?.id,times[0]!.id);
});

test('new parts follow the selected staff through a fractional meter change and a shared reset',async()=>{
  const source = referenceScore('<time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves>',{
    music:'<forward><duration>4</duration></forward><attributes><time><beats>4</beats><beat-type>4</beat-type></time></attributes><forward><duration>4</duration></forward>',
  });
  const editor = await createScoreEditor(source);
  const result = await editor.apply([localTime(1,3),localTime(2,5),localTime(2,7,'1/3'),
    add('Upper'),{...add('Lower','piano'),referenceStaff:2}],0);
  const reopened = importScoreDocument(result.document.xml), view = inspectScoreDocument(reopened);
  const groups = (partId:string,staff:number) => ['0','1/3','2'].map(offset=>effectiveScoreDeclaration(view.declarations,
    'time-signature',{partId,staff,measureIndex:0,offset})?.value?.groups);
  assert.deepEqual(groups('Upper',1),[localTime(1,3).groups,localTime(1,3).groups,[{beats:4,beatType:4}]]);
  for (const staff of [1,2]) assert.deepEqual(groups('Lower',staff),[localTime(2,5).groups,localTime(2,7).groups,[{beats:4,beatType:4}]]);
  assert.deepEqual(await midiMeters(reopened),await midiMeters(source));
});

test('a numbered return to the common pulse ends a local override on copied parts',async()=>{
  const source = referenceScore('<time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves>', {
    music:'<forward><duration>4</duration></forward><attributes><time number="2"><beats>4</beats><beat-type>4</beat-type></time></attributes><forward><duration>4</duration></forward>',
  });
  for (const first of [localTime(2,5),{...localTime(2,4),groups:[{beats:4,beatType:4}],symbol:'common' as const}]) {
    const editor=await createScoreEditor(source);
    const { document }=await editor.apply([first,{...add('Q','piano'),referenceStaff:2}],0);
    const view=inspectScoreDocument(importScoreDocument(document.xml));
    for (const staff of [1,2]) {
      const value = (offset:string) => effectiveScoreDeclaration(view.declarations,'time-signature',
        {partId:'Q',staff,measureIndex:0,offset})?.value;
      assert.deepEqual(value('0'),{groups:first.groups,...('symbol' in first && {symbol:first.symbol})});
      assert.deepEqual(value('2'),{groups:[{beats:4,beatType:4}]});
    }
    assert.deepEqual(await midiMeters(document),await midiMeters(source));
  }
});

test('an imported upper meter keeps its original clock after local editing and repeated part inheritance',async()=>{
  const source = referenceScore('<time id="upper" number="1"><beats>6</beats><beat-type>8</beat-type></time>');
  const editor = await createScoreEditor(source);
  const result = await editor.apply([{...localTime(1,5),declarationId:'upper'},add('Q'),{...add('R'),referencePartId:'Q'}],0);
  const reopened = importScoreDocument(result.document.xml);
  assert.deepEqual(await midiMeters(reopened),[[0,6,8]]);
  const view = inspectScoreDocument(reopened);
  for (const part of view.parts) {
    assert.deepEqual(part.measures[0]!.meter,{beats:6,beatType:8});
    assert.deepEqual(view.declarations.filter(d=>d.kind==='time-signature' && d.partId===part.id).map(d=>[d.staff,d.value]),
      [[1,{groups:localTime(1,5).groups}]]);
  }
});

test('a hidden upper clock and the printed lower meter survive deletion of the reference part',async()=>{
  const source = referenceScore('<time><beats>4</beats><beat-type>4</beat-type></time>' +
    '<time number="1"><beats>3</beats><beat-type>4</beat-type></time><staves>2</staves>');
  const editor = await createScoreEditor(source);
  await editor.apply([localTime(1,5),{...add('Q'),referenceStaff:2}],0);
  const saved = await editor.apply([{type:'delete-part',partId:'P'}],1);
  const reopened = importScoreDocument(saved.document.xml);
  const view = inspectScoreDocument(reopened);
  assert.deepEqual(view.parts.map(p=>p.measures[0]!.meter),[{beats:3,beatType:4}]);
  assert.deepEqual(effectiveScoreDeclaration(view.declarations,'time-signature',{...localTime(1,5),partId:'Q'})?.value?.groups,
    [{beats:4,beatType:4}]);
  assert.deepEqual(await midiMeters(reopened),[[0,3,4]]);
});

test('a local override cannot conceal an unrelated conflicting native meter during part addition',async()=>{
  const source = referenceScore('<time><beats>4</beats><beat-type>4</beat-type></time>' +
    '<time number="2"><beats>3</beats><beat-type>4</beat-type></time><staves>2</staves>');
  const editor = await createScoreEditor(source);
  await assert.rejects(editor.apply([localTime(1,5),add('Q')],0),/different effective meters/);
  assert.deepEqual(editor.snapshot(),source);
});

test('new XML-owned note is present in independently decoded MIDI', async () => {
  const editor = await createScoreEditor(base());
  const result = await editor.apply([add('N'), { type: 'insert-event', position: { partId: 'N', measureIndex: 0, offset: '1', voice: '1', staff: 1 }, duration: { value: 'quarter', dots: 0 }, content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'D', octave: 4 } }] } }], 0);
  const midi = parseMidi(await exportScoreMidi(result.document));
  const found: { tick: number; pitch: number }[] = [];
  for (const track of midi.tracks) { let tick = 0; for (const event of track) { tick += event.deltaTime; if (event.type === 'noteOn' && event.velocity) found.push({ tick, pitch: event.noteNumber }); } }
  assert.deepEqual(found, [{ tick: midi.header.ticksPerBeat!, pitch: 62 }]);
});

test('identical staff meters retain shared inheritance through later measures', async () => {
  const xml = `<score-partwise><part-list><score-part id="P"><part-name>P</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><time number="1"><beats>4</beats><beat-type>4</beat-type></time><time number="2"><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes><forward><duration>4</duration></forward></measure><measure number="2"><forward><duration>4</duration></forward></measure></part></score-partwise>`;
  const result = await (await createScoreEditor(importScoreDocument(xml))).apply([add('N')], 0);
  assert.deepEqual(inspectScoreDocument(result.document).parts[1]!.measures.map(value => value.meter), [{ beats: 4, beatType: 4 }, { beats: 4, beatType: 4 }]);
});

test('adding after closed groups preserves all members and rejects unclosed boundaries', async () => {
  const xml = `<score-partwise><part-list><part-group type="start" number="1"><group-name>Pair</group-name></part-group><score-part id="P"><part-name>P</part-name></score-part><part-group type="stop" number="1"/></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes><note id="original"><rest/><duration>1</duration></note></measure></part></score-partwise>`;
  const result = await (await createScoreEditor(importScoreDocument(xml))).apply([add('N')], 0);
  const list = child(parseMusicXml(result.document.xml).documentElement!, 'part-list')!;
  assert.deepEqual(childElements(list).map(node => node.localName === 'score-part' ? node.getAttribute('id') : node.getAttribute('type')), ['start', 'P', 'stop', 'N']);
  const unclosed = await createScoreEditor(importScoreDocument(xml.replace('<part-group type="stop" number="1"/>', '')));
  await assert.rejects(async () => await unclosed.apply([add('N')], 0)); assert.equal(unclosed.canUndo, false);
  const collision = await createScoreEditor(importScoreDocument(xml)); await assert.rejects(async () => await collision.apply([add('original')], 0)); assert.equal(collision.canUndo, false);
});

test('new part keeps MIDI source identity and backing while remaining unrouted', async () => {
  const { writeMidi } = await import('midi-file');
  const { importMidiScore } = await import('../../src/score/midi.js');
  const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[
    { type: 'programChange', deltaTime: 0, channel: 1, programNumber: 5 },
    { type: 'noteOn', deltaTime: 0, channel: 1, noteNumber: 60, velocity: 77 },
    { type: 'noteOff', deltaTime: 480, channel: 1, noteNumber: 60, velocity: 31 },
    { type: 'endOfTrack', deltaTime: 0 },
  ]] }));
  const original = (await importMidiScore(bytes, { title: 'source' })).document;
  const originalView = original, referencePartId = inspectScoreDocument(original).parts[0]!.id;
  const result = await (await createScoreEditor(original)).apply([{ ...add('N'), referencePartId }], 0);
  const view = result.document;
  assert.deepEqual(view.groups, originalView.groups); assert.deepEqual(view.bindings, originalView.bindings); assert.deepEqual(view.defaults, originalView.defaults);
});

test('adding retains unrelated foreign part-list content and checks actual group closure', async () => {
  const xml = `<score-partwise xmlns:x="urn:extension"><part-list><part-group type="start" number="1"/><score-part id="P"><part-name>P</part-name></score-part><x:metadata x:id="keep"><x:value>retained</x:value></x:metadata><part-group type="stop" number="1"/></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes><note><rest/><duration>1</duration></note></measure></part></score-partwise>`;
  const original = importScoreDocument(xml), editor = await createScoreEditor(original), result = await editor.apply([add('N')], 0);
  const list = child(parseMusicXml(result.document.xml).documentElement!, 'part-list')!;
  const extension = list.getElementsByTagNameNS('urn:extension', 'metadata')[0]!;
  assert.equal(extension.getAttributeNS('urn:extension', 'id'), 'keep'); assert.equal(extension.textContent, 'retained');
  assert.deepEqual(childElements(list).map(node => node.localName), ['part-group', 'score-part', 'metadata', 'part-group', 'score-part']);
  await assert.rejects(async () => await editor.apply([{ type: 'reorder-parts', partIds: ['N', 'P'] }], 1));
  const unclosed = await createScoreEditor(importScoreDocument(xml.replace('<part-group type="stop" number="1"/>', '')));
  await assert.rejects(async () => await unclosed.apply([add('N')], 0)); assert.equal(unclosed.canUndo, false);
});

test('adding a part preserves decoded repeat, tempo and existing note trajectories across unequal measures', async () => {
  const xml = `<score-partwise><part-list><score-part id="P"><part-name>Lead</part-name><score-instrument id="I1"><instrument-name>Lead</instrument-name></score-instrument><midi-instrument id="I1"><midi-channel>1</midi-channel><midi-program>2</midi-program></midi-instrument></score-part><score-part id="Q"><part-name>Lower</part-name><score-instrument id="I2"><instrument-name>Lower</instrument-name></score-instrument><midi-instrument id="I2"><midi-channel>2</midi-channel><midi-program>3</midi-program></midi-instrument></score-part></part-list>
  <part id="P"><measure number="0" implicit="yes"><attributes><divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><direction><direction-type><words>tempo</words></direction-type><sound tempo="120"/></direction><note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice></note></measure><measure number="1"><barline location="left"><repeat direction="forward"/></barline><direction><direction-type><words>slow</words></direction-type><sound tempo="75"/></direction><note><pitch><step>D</step><octave>4</octave></pitch><duration>8</duration><voice>1</voice></note></measure><measure number="2"><note><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice></note><barline><repeat direction="backward"/></barline></measure></part>
  <part id="Q"><measure number="0" implicit="yes"><attributes><divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note><pitch><step>G</step><octave>3</octave></pitch><duration>1</duration><voice>1</voice></note></measure><measure number="1"><note><pitch><step>A</step><octave>3</octave></pitch><duration>4</duration><voice>1</voice></note></measure><measure number="2"><note><pitch><step>B</step><octave>3</octave></pitch><duration>8</duration><voice>1</voice></note></measure></part></score-partwise>`;
  const source = importScoreDocument(xml), editor = await createScoreEditor(source);
  const blank = (await editor.apply([{ ...add('N'), referencePartId: 'Q' }], 0)).document;
  const written = (await editor.apply([{ type: 'insert-event', position: { partId: 'N', measureIndex: 1, offset: '0', voice: '1', staff: 1 }, duration: { value: 'quarter', dots: 0 }, content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'C', octave: 5 } }] } }], 1)).document;
  async function decode(document: typeof source | typeof blank) {
    const midi = parseMidi(await exportScoreMidi(document)), ppq = midi.header.ticksPerBeat!;
    const oldNotes: { time: number; type: string; channel: number; pitch: number; velocity: number }[] = [], newNotes: typeof oldNotes = [];
    const controls: ({ time: number; type: 'setTempo'; tempo: number } | { time: number; type: 'programChange'; channel: number; program: number } | { time: number; type: 'controller'; channel: number; controller: number; value: number })[] = [];
    for (const track of midi.tracks) { let tick = 0; for (const event of track) {
      tick += event.deltaTime; const time = tick / ppq;
      if (event.type === 'noteOn' || event.type === 'noteOff') {
        const target = event.noteNumber === 72 ? newNotes : oldNotes;
        target.push({ time, type: event.type, channel: event.channel, pitch: event.noteNumber, velocity: event.velocity });
      } else if (event.type === 'setTempo') controls.push({ time, type: event.type, tempo: event.microsecondsPerBeat });
      else if (event.type === 'programChange' && event.channel < 2) controls.push({ time, type: event.type, channel: event.channel, program: event.programNumber });
      else if (event.type === 'controller' && event.channel < 2) controls.push({ time, type: event.type, channel: event.channel, controller: event.controllerType, value: event.value });
    } }
    const tempos = controls.filter(value => value.type === 'setTempo').sort((a, b) => a.time - b.time);
    const secondsAt = (time: number) => {
      let previous = 0, microseconds = 0, tempo = 500000;
      for (const change of tempos) {
        if (change.time > time) break;
        microseconds += (change.time - previous) * tempo;
        previous = change.time; tempo = change.tempo;
      }
      return (microseconds + (time - previous) * tempo) / 1000000;
    };
    // The last tempo at a tick governs playback until the next effective change.
    const effectiveTempos = [...new Map(tempos.map(value => [value.time, value])).values()]
      .filter((value, index, values) => index === 0 || value.tempo !== values[index - 1]!.tempo)
      .map(value => [value.time, value.tempo]);
    const withSeconds = (notes: typeof oldNotes) => notes.map(value => ({ ...value, seconds: secondsAt(value.time) }));
    return { oldNotes: withSeconds(oldNotes), newNotes: withSeconds(newNotes), controls, effectiveTempos };
  }
  const before = await decode(source), afterBlank = await decode(blank), afterWritten = await decode(written);
  assert.deepEqual(afterBlank.oldNotes, before.oldNotes); assert.deepEqual(afterWritten.oldNotes, before.oldNotes);
  assert.deepEqual(afterBlank.controls, before.controls); assert.deepEqual(afterWritten.controls, before.controls);
  assert.deepEqual(before.oldNotes.filter(value => value.pitch === 62 && value.type === 'noteOn').map(value => value.time), [1, 9]);
  for (const result of [before, afterBlank, afterWritten]) assert.deepEqual(result.effectiveTempos, [[0, 500000], [1, 800000]]);
  assert.deepEqual(before.oldNotes.map(value => [value.pitch, value.type, value.seconds]), [
    [60, 'noteOn', 0], [60, 'noteOff', 0.5],
    [62, 'noteOn', 0.5], [62, 'noteOff', 3.7], [64, 'noteOn', 3.7], [64, 'noteOff', 5.3],
    [62, 'noteOn', 6.9], [62, 'noteOff', 10.1], [64, 'noteOn', 10.1], [64, 'noteOff', 11.7],
    [55, 'noteOn', 0], [55, 'noteOff', 0.25],
    [57, 'noteOn', 0.5], [57, 'noteOff', 2.1], [59, 'noteOn', 3.7], [59, 'noteOff', 6.9],
    [57, 'noteOn', 6.9], [57, 'noteOff', 8.5], [59, 'noteOn', 10.1], [59, 'noteOff', 13.3],
  ]);
  assert.deepEqual(afterBlank.newNotes, []); assert.deepEqual(afterWritten.newNotes.filter(value => value.type === 'noteOn').map(value => value.time), [1, 9]);
  assert.deepEqual(afterWritten.newNotes.map(value => [value.type, value.seconds]), [
    ['noteOn', 0.5], ['noteOff', 1.3], ['noteOn', 6.9], ['noteOff', 7.7],
  ]);
});

test('staff-specific additive beat grouping must match before creating a shared meter', async () => {
  const xml = `<score-partwise><part-list><score-part id="P"><part-name>P</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><time number="1"><beats>2+2</beats><beat-type>4</beat-type></time><time number="2"><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes><forward><duration>4</duration></forward></measure></part></score-partwise>`;
  const editor = await createScoreEditor(importScoreDocument(xml));
  await assert.rejects(async () => await editor.apply([add('N')], 0), /different effective meters/); assert.equal(editor.canUndo, false);
});

function referenceScore(attributes: string, options: { concert?: boolean; music?: string } = {}) {
  return importScoreDocument(`<score-partwise xmlns:x="urn:test">${options.concert ? '<defaults><concert-score/></defaults>' : ''}
    <part-list><score-part id="P"><part-name>Reference</part-name></score-part></part-list>
    <part id="P"><measure number="0" implicit="yes"><attributes><divisions>2</divisions>${attributes}</attributes>
    ${options.music ?? '<forward><duration>8</duration></forward>'}</measure></part></score-partwise>`);
}
const addHorn = (partId: string, referenceStaff: number) => ({ type: 'add-part', partId, presetId: 'horn-f', referencePartId: 'P', referenceStaff } as const);
function initialAttributes(xml: string, partId: string) {
  const part = childElements(parseMusicXml(xml).documentElement!, 'part').find(element => element.getAttribute('id') === partId)!;
  return child(child(part, 'measure')!, 'attributes')!;
}

test('inherits the initial key of the explicitly referenced staff', async () => {
  const source = referenceScore('<key number="1"><fifths>-3</fifths></key><key number="2"><fifths>2</fifths></key>' +
    '<time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves>', {
    music: '<forward><duration>1</duration></forward><attributes><time><beats>3</beats><beat-type>4</beat-type></time></attributes><forward><duration>2</duration></forward>',
  });
  const editor = await createScoreEditor(source);
  const first = await editor.apply([addHorn('Up', 1)], 0);
  const second = await editor.apply([addHorn('Down', 2)], 1);
  assert.deepEqual(second.cursor, { partId: 'Down', measureIndex: 0, offset: '0', staff: 1, voice: '1' });
  for (const [id, fifths] of [['Up', '-2'], ['Down', '3']] as const) {
    const attributes = initialAttributes(second.document.xml, id), measure = attributes.parentNode!;
    const key = child(attributes, 'key')!;
    assert.equal(key.getAttribute('number'), null);
    assert.equal(childText(key, 'fifths'), fifths);
    assert.deepEqual(childElements(measure, 'attributes').map(a => childText(child(a, 'time')!, 'beats')), ['4', '3']);
    assert.equal(childText(child(measure, 'forward')!, 'duration'), '1');
    assert.equal(childText(child(measure, 'note')!, 'duration'), '3');
    assert.equal(attributes.parentElement!.getAttribute('implicit'), 'yes');
  }
  assert.equal(initialAttributes(second.document.xml, 'P').parentNode!.toString(), initialAttributes(source.xml, 'P').parentNode!.toString());
  assert.equal((await editor.undo(2)).xml, first.document.xml);
  assert.equal((await editor.redo(3)).xml, second.document.xml);
});

for (const native of ['written', 'concert'] as const) test(`inherits concert D for a horn added to a native ${native} clarinet score`, async () => {
  const interval = '<diatonic>-1</diatonic><chromatic>-2</chromatic>';
  const setup = native === 'written'
    ? '<key><fifths>4</fifths></key><transpose>' + interval + '</transpose>'
    : '<key><fifths>2</fifths></key><for-part><part-transpose>' + interval + '</part-transpose></for-part>';
  const source = referenceScore(setup, { concert: native === 'concert' });
  for (const pitchView of ['written', 'concert'] as const) {
    const editor = await createScoreEditor(source);
    const result = await editor.apply([addHorn('H', 1)], 0, { pitchView });
    const attributes = initialAttributes(result.document.xml, 'H');
    const declaration = native === 'written' ? child(attributes, 'transpose')! : child(child(attributes, 'for-part')!, 'part-transpose')!;
    assert.deepEqual([childText(declaration, 'diatonic'), childText(declaration, 'chromatic')], ['-4', '-7']);
    assert.equal(childText(child(attributes, 'key')!, 'fifths'), native === 'written' ? '3' : '2');
    const step = pitchView === 'concert' ? 'C' : 'G';
    await editor.apply([enterPresetNote('H', { kind: 'pitched', pitch: { step, octave: 4 } })], 1, { pitchView });
    for (const outputView of ['written', 'concert'] as const) {
      const exported = importScoreDocument(editor.documentView(undefined, outputView).xml);
      assert.equal(childText(child(initialAttributes(exported.xml, 'H'), 'key')!, 'fifths'), outputView === 'written' ? '3' : '2');
      assert.deepEqual(await decodedProgramNotes(exported), [[60, 60]]);
    }
  }
});

test('a double bass added in concert pitch keeps its octave after removing a downbeat change from the written part', async () => {
  const editor = await createScoreEditor(referenceScore('<key><fifths>0</fifths></key>', { concert: true }));
  await editor.apply([add('B', 'double-bass')], 0);
  await editor.apply([enterPresetNote('B', { kind: 'pitched', pitch: { step: 'C', octave: 4 } })], 1);
  assert.deepEqual(await decodedProgramNotes(editor.snapshot()), [[43, 48]]);
  const position = { partId: 'B', staff: 1, measureIndex: 0, offset: '0' };
  await editor.apply([{ type: 'set-instrument-change', position, presetId: 'trumpet-bb' }], 2);
  const written = importScoreDocument(editor.documentView(undefined, 'written').xml);
  assert.deepEqual(await decodedProgramNotes(written), [[56, 48]]);
  const reopened = await createScoreEditor(written);
  const cleared = (await reopened.apply([{ type: 'set-instrument-change', position, presetId: null }], 0)).document;
  assert.deepEqual(inspectScoreDocument(cleared).notes.find(note => note.pitch)?.pitch, { step: 'C', octave: 4 });
  assert.deepEqual(await decodedProgramNotes(cleared), [[43, 48]]);
});

test('an omitted initial key stays absent in both views of an added transposing part', async () => {
  const source = referenceScore('', { music: '<forward><duration>2</duration></forward><attributes><key><fifths>2</fifths></key></attributes><forward><duration>6</duration></forward>' });
  const editor = await createScoreEditor(source);
  await editor.apply([addHorn('H', 1)], 0);
  for (const mode of ['written', 'concert'] as const)
    assert.equal(child(initialAttributes(editor.documentView(undefined, mode).xml, 'H'), 'key'), undefined);
});

test('preserves a key octave placement when the net transposition is zero', async () => {
  const source = referenceScore('<key number="1" id="authored" color="#331122"><cancel>1</cancel><fifths>2</fifths><mode>major</mode>' +
    '<key-octave number="1" cancel="yes">4</key-octave><key-octave number="1">5</key-octave><x:mark xml:id="authored-mark" id="custom-mark" x:value="keep"/></key>' +
    '<transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose>');
  const editor = await createScoreEditor(source);
  const result = await editor.apply([{ ...addHorn('C', 1), presetId: 'clarinet-bb' }], 0);
  const key = child(initialAttributes(result.document.xml, 'C'), 'key')!;
  assert.equal(childText(key, 'fifths'), '2'); assert.equal(childText(key, 'mode'), 'major');
  assert.equal(key.getAttribute('number'), null); assert.notEqual(key.getAttribute('id'), 'authored');
  assert.equal(key.getAttribute('color'), '#331122'); assert.equal(child(key, 'cancel'), undefined);
  assert.deepEqual(childElements(key, 'key-octave').map(o => [o.getAttribute('number'), o.textContent]), [['1', '5']]);
  const mark = key.getElementsByTagNameNS('urn:test', 'mark')[0]!;
  assert.equal(mark.getAttributeNS('urn:test', 'value'), 'keep');
  assert.equal(mark.getAttribute('id'), null); assert.equal(mark.getAttribute('xml:id'), null);
  assert.equal(child(initialAttributes(result.document.xml, 'P'), 'key')!.toString(), child(initialAttributes(source.xml, 'P'), 'key')!.toString());
});

test('out-of-range initial staff and conflicting staff meters reject the entire preset transaction', async () => {
  const cases = [
    { source: referenceScore('', { music: '<forward><duration>2</duration></forward><attributes><staves>2</staves></attributes><forward><duration>6</duration></forward>' }), staff: 2, message: /reference staff/ },
    { source: referenceScore('<time number="1"><beats>4</beats><beat-type>4</beat-type></time><time number="2"><beats>3</beats><beat-type>4</beat-type></time><staves>2</staves>'), staff: 2, message: /different effective meters/ },
  ];
  for (const { source, staff, message } of cases) {
    const editor = await createScoreEditor(source);
    await assert.rejects(editor.apply([addHorn('H', staff)], 0), message);
    assert.equal(editor.canUndo, false); assert.deepEqual(editor.snapshot(), source);
  }
});

for (const attribute of ['id', 'xml:id']) test(`inherited key references resolve inside the new part after source deletion (${attribute})`, async () => {
  const initial = referenceScore(`<key><fifths>1</fifths><x:glyph ${attribute}="图形"/><x:unused ${attribute}="unused"/>
    <x:position href="#%E5%9B%BE%E5%BD%A2" startid="图形" endid="图形"/></key>`);
  const editor = await createScoreEditor(initial);
  function assertLinks(xml: string, expectedParts: string[]) {
    const root = parseMusicXml(xml).documentElement!, owners = xmlAddressOwners([root, ...Array.from(root.getElementsByTagName('*'))]);
    const parts = childElements(root, 'part');
    assert.deepEqual(parts.map(p => p.getAttribute('id')), expectedParts);
    for (const part of parts) {
      const key = child(child(child(part, 'measure')!, 'attributes')!, 'key')!;
      const glyph = key.getElementsByTagNameNS('urn:test', 'glyph')[0]!, position = key.getElementsByTagNameNS('urn:test', 'position')[0]!;
      const addr = glyph.getAttribute(attribute);
      assert.ok(addr);
      for (const field of ['href', 'startid', 'endid']) {
        const reference = localReferenceId(position.getAttributeNode(field)!);
        assert.equal(reference, addr); assert.equal(owners.get(reference!), glyph);
      }
      assert.equal(key.getElementsByTagNameNS('urn:test', 'unused')[0]!.getAttribute(attribute), part.getAttribute('id') === 'P' ? 'unused' : null);
    }
  }
  const added = await editor.apply([{ ...addHorn('V', 1), presetId: 'violin' }], 0);
  assertLinks(added.document.xml, ['P', 'V']);
  assert.equal(initialAttributes(added.document.xml, 'P').toString(), initialAttributes(initial.xml, 'P').toString());
  const removed = await editor.apply([{ type: 'delete-part', partId: 'P' }], 1);
  assertLinks(removed.document.xml, ['V']);
  assert.equal((await editor.undo(2)).xml, added.document.xml);
  assert.equal((await editor.undo(3)).xml, initial.xml);
});

test('copied meter and transposed key preserve cross-declaration, internal and outward references', async () => {
  const source = referenceScore('<key><fifths>1</fifths><x:key-mark xml:id="key-site" href="#meter-site"/></key>' +
    '<time><beats>4</beats><beat-type>4</beat-type><x:meter-mark id="meter-site"/><x:position startid="key-site" endid="meter-site" href="#outside"/></time>', {
      music: '<x:outside xml:id="outside"/><forward><duration>8</duration></forward>',
    });
  const editor = await createScoreEditor(source);
  const result = await editor.apply([addHorn('H', 1)], 0);
  const root = parseMusicXml(result.document.xml).documentElement!, parts = childElements(root, 'part');
  const owners = xmlAddressOwners([root, ...Array.from(root.getElementsByTagName('*'))]);
  const get = (part: number, name: string) => parts[part]!.getElementsByTagNameNS('urn:test', name)[0]!;
  const target = (part: number, name: string, attr: string) => owners.get(localReferenceId(get(part, name).getAttributeNode(attr)!)!);
  assert.equal(childText(child(initialAttributes(result.document.xml, 'H'), 'key')!, 'fifths'), '2');
  for (const i of [0, 1]) {
    assert.equal(target(i, 'key-mark', 'href') === get(i, 'meter-mark'), true);
    assert.equal(target(i, 'position', 'startid') === get(i, 'key-mark'), true);
    assert.equal(target(i, 'position', 'endid') === get(i, 'meter-mark'), true);
    assert.equal(target(i, 'position', 'href') === get(0, 'outside'), true);
  }
});

test('atomic part addition rejects an internal link to a key placement removed by transposition', async () => {
  const source = referenceScore('<key><fifths>2</fifths><key-octave number="1" xml:id="placement">5</key-octave>' +
    '<x:position href="#placement"/></key><transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose>');
  const editor = await createScoreEditor(source);
  await assert.rejects(editor.apply([{ ...addHorn('F', 1), presetId: 'flute' }], 0), /unique destination in the copied material/);
  assert.deepEqual(editor.snapshot(), source); assert.equal(editor.canUndo, false);
});

test('a part ID cannot shadow an outward reference to an authored XML identity', async () => {
  const source = referenceScore('<key><fifths>0</fifths><x:position href="#H"/></key>', {
    music: '<x:outside xml:id="H"/><forward><duration>8</duration></forward>',
  });
  const editor = await createScoreEditor(source);
  await assert.rejects(editor.apply([addHorn('H', 1)], 0), /part ID that is not already used/);
  assert.deepEqual(editor.snapshot(), source); assert.equal(editor.canUndo, false);
});

test('reopened parts own the targets of copied vendor reference lists through source deletion and undo', async () => {
  const initial = referenceScore('<key><fifths>1</fifths><x:glyph xml:id="engraving"/><x:position x:refs="#engraving"/></key>');
  const writer = await createScoreEditor(initial);
  const added = await writer.apply([{ ...addHorn('Q', 1), presetId: 'violin' }], 0);
  const saved = importScoreDocument(added.document.xml), editor = await createScoreEditor(saved);
  function check(xml: string, ids: string[]) {
    const root = parseMusicXml(xml).documentElement!, owners = xmlAddressOwners([root, ...Array.from(root.getElementsByTagName('*'))]);
    const parts = childElements(root, 'part');
    assert.deepEqual(parts.map(part => part.getAttribute('id')), ids);
    for (const part of parts) {
      const mark = part.getElementsByTagNameNS('urn:test', 'glyph')[0]!;
      const ref = part.getElementsByTagNameNS('urn:test', 'position')[0]!.getAttributeNS('urn:test', 'refs')!;
      assert.equal(ref, '#' + mark.getAttribute('xml:id'));
      assert.ok(owners.get(ref.slice(1)) === mark);
    }
  }
  check(saved.xml, ['P', 'Q']);
  const removed = await editor.apply([{ type: 'delete-part', partId: 'P' }], 0);
  check(importScoreDocument(removed.document.xml).xml, ['Q']);
  const undone = await editor.undo(1);
  assert.equal(undone.xml, saved.xml); check(undone.xml, ['P', 'Q']);
});

test('repeated inheritance remaps internal list tokens across declarations and retains external tokens', async () => {
  const source = referenceScore('<key><fifths>1</fifths><x:glyph xml:id="图形"/>' +
    '<x:position x:refs="external  #图形 图形  #meter" x:ref="图形" href="#%E5%9B%BE%E5%BD%A2"/></key>' +
    '<time><beats>4</beats><beat-type>4</beat-type><x:pulse id="meter" refs="图形 #meter"/></time>', {
      music: '<x:outside xml:id="external"/><forward><duration>8</duration></forward>',
    });
  const writer = await createScoreEditor(source);
  const added = await writer.apply([addHorn('Q', 1), { ...addHorn('R', 1), referencePartId: 'Q', presetId: 'violin' }], 0);
  const reopened = importScoreDocument(added.document.xml), root = parseMusicXml(reopened.xml).documentElement!;
  const owners = xmlAddressOwners([root, ...Array.from(root.getElementsByTagName('*'))]);
  const parts = childElements(root, 'part');
  assert.deepEqual(parts.map(part => part.getAttribute('id')), ['P', 'Q', 'R']);
  const outside = parts[0]!.getElementsByTagNameNS('urn:test', 'outside')[0]!;
  for (const part of parts) {
    const glyph = part.getElementsByTagNameNS('urn:test', 'glyph')[0]!, pulse = part.getElementsByTagNameNS('urn:test', 'pulse')[0]!;
    const position = part.getElementsByTagNameNS('urn:test', 'position')[0]!;
    const markId = glyph.getAttribute('xml:id'), pulseId = pulse.getAttribute('id');
    assert.ok(markId && pulseId);
    const refs = position.getAttributeNS('urn:test', 'refs')!;
    assert.equal(refs, `external  #${markId} ${markId}  #${pulseId}`);
    assert.equal(position.getAttributeNS('urn:test', 'ref'), markId);
    assert.equal(pulse.getAttribute('refs'), `${markId} #${pulseId}`);
    assert.ok(owners.get(refs.split(' ')[0]!) === outside);
    assert.ok(owners.get(markId) === glyph && owners.get(pulseId) === pulse);
    assert.ok(owners.get(decodeURIComponent(position.getAttribute('href')!.slice(1))) === glyph);
  }
});
