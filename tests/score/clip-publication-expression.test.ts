import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMidi, writeMidi } from 'midi-file';
import { importClipScore } from '../../src/score/clip-source.js';
import { inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { importMidiScore } from '../../src/score/midi.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { projectScoreNotes, type PerformanceOrigin, type ScorePerformanceNote } from '../../src/score/note-performance.js';
import { projectFromLeaf, scoreOwnerStructure } from '../../src/score/project.js';
import { appendElement, child, childElements, parseMusicXml, serializeMusicXml } from '../../src/score/xml.js';

function values(notes: readonly ScorePerformanceNote[]) {
  return notes.map(n => [n.pitch, n.start.toFraction(), n.end.toFraction(),
    n.velocity, n.releaseVelocity, n.muted, n.probability, n.velocityDeviation]);
}

async function midiEvents(...args: Parameters<typeof exportScoreMidi>) {
  const midi = parseMidi(await exportScoreMidi(...args));
  return midi.tracks.flatMap(track => {
    let tick = 0;
    return track.map(event => {
      tick += event.deltaTime;
      return { event, beat: tick / midi.header.ticksPerBeat! };
    });
  }).sort((a, b) => a.beat - b.beat);
}

function noteEvents(events: Awaited<ReturnType<typeof midiEvents>>) {
  return events.flatMap(({event, beat}) => event.type === 'noteOn' || event.type === 'noteOff'
    ? [[event.type, event.noteNumber, beat, event.velocity]] : []);
}

test('captured mute is a Live note property while native cue and alternate roles still exclude playback', async () => {
  const input = [
    { pitch: 60, startTime: 0, duration: 1, velocity: 84, releaseVelocity: 24, muted: true, probability: 0, velocityDeviation: -7.5 },
    { pitch: 64, startTime: 1, duration: 1, velocity: 92, releaseVelocity: 43, muted: false, probability: 0, velocityDeviation: -3 },
    { pitch: 67, startTime: 2, duration: 1, muted: true, probability: 0.5 },
    { pitch: 69, startTime: 4, duration: 1, muted: true, probability: 0.5 },
  ];
  const { document, partId } = await importClipScore(input, { title: 'Captured', sourceEndBeat: 8 });
  const xml = parseMusicXml(document.xml);
  const cueId = inspectScoreDocument(document).notes.find(n => n.midiPitch === 67)!.id;
  const cue = xml.getElementById(cueId)!;
  cue.insertBefore(xml.createElement('cue'), child(cue, 'pitch')!);
  const second = childElements(child(xml.documentElement!, 'part')!, 'measure')[1]!;
  const attributes = xml.createElement('attributes');
  second.insertBefore(attributes, second.firstChild);
  appendElement(appendElement(attributes, 'staff-details'), 'staff-type', 'alternate');
  const leaf = { ...document, xml: serializeMusicXml(xml) };
  const origins = new Map<string, PerformanceOrigin>();
  const projected = await projectScoreNotes(leaf, { parts: new Set([partId]), origins });
  assert.deepEqual(values(projected.notes), [
    [60, '0', '1', 84, 24, true, 0, -7.5],
    [64, '1', '2', 92, 43, false, 0, -3],
  ]);
  assert.deepEqual(projected.notes.map(row => origins.get(row.id)?.members.length), [1, 1]);
  assert.deepEqual(noteEvents(await midiEvents(leaf)), [['noteOn', 64, 1, 92], ['noteOff', 64, 2, 43]]);
});

test('mixed project crops and repeats captured Live rows and emits audible SMF endpoints and recorded controls', async () => {
  const input = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[
    { type: 'controller', deltaTime: 360, channel: 3, controllerType: 1, value: 31 },
    { type: 'noteOn', deltaTime: 120, channel: 3, noteNumber: 60, velocity: 87 },
    { type: 'noteAftertouch', deltaTime: 300, channel: 3, noteNumber: 60, amount: 32 },
    { type: 'noteOff', deltaTime: 60, channel: 3, noteNumber: 60, velocity: 35 },
    { type: 'endOfTrack', deltaTime: 1080 },
  ]] }));
  const { document: midi } = await importMidiScore(input, { title: 'Recorded', grid: '1/16' });
  const { document: clip } = await importClipScore([
    { pitch: 64, startTime: 0, duration: 2, velocity: 71, releaseVelocity: 40, muted: true, probability: 0, velocityDeviation: -12.25 },
    { pitch: 67, startTime: 2, duration: 1, velocity: 74, releaseVelocity: 42, probability: 0, velocityDeviation: -4 },
  ], { title: 'Captured', grid: '1/16' });
  const source = await createScoreEditor(clip), target = await createScoreEditor(midi);
  const ids = inspectScoreDocument(clip).notes.filter(n => n.kind === 'pitched').map(n => n.id);
  const text = source.prepareClipboard(ids, ids[0]!, 0).text;
  const at = { partId: 'P1', measureIndex: 0, offset: '1', voice: '2', staff: 1 };
  const { document } = await target.pasteClipboard(text, at, undefined, 0);
  const project = projectFromLeaf(document);
  Object.assign(project.occurrences[0]!, { at: '2', sourceStart: '3/2', sourceEnd: '7/2', playLength: '4', repeatFrom: '3/2' });
  const part = scoreOwnerStructure(project).parts[0]!;
  const origins = new Map<string, PerformanceOrigin>();
  const result = await projectScoreNotes(project, { parts: new Set([part.id]), origins });
  const muted = result.notes.filter(n => n.pitch === 64);
  assert.deepEqual(values(muted), [
    [64, '2', '7/2', 71, 40, true, 0, -12.25],
    [64, '4', '11/2', 71, 40, true, 0, -12.25],
  ]);
  assert.equal(new Set(muted.map(n => n.id)).size, 2);
  assert.equal(new Set(muted.map(n => origins.get(n.id)?.visitId)).size, 2);
  assert.deepEqual(muted.map(n => origins.get(n.id)?.complete), [false, false]);
  assert.deepEqual(values(result.notes.filter(n => n.pitch === 67)), [
    [67, '7/2', '4', 74, 42, undefined, 0, -4],
    [67, '11/2', '6', 74, 42, undefined, 0, -4],
  ]);
  assert.deepEqual(values(result.notes.filter(n => n.pitch === 60)), [
    [60, '2', '9/4', 87, 35, undefined, undefined, undefined],
    [60, '4', '17/4', 87, 35, undefined, undefined, undefined],
  ]);
  const events = await midiEvents(project);
  assert.deepEqual(noteEvents(events), [
    ['noteOn', 60, 2, 87], ['noteOff', 60, 2.25, 35], ['noteOn', 67, 3.5, 74], ['noteOff', 67, 4, 42],
    ['noteOn', 60, 4, 87], ['noteOff', 60, 4.25, 35], ['noteOn', 67, 5.5, 74], ['noteOff', 67, 6, 42],
  ]);
  assert.deepEqual(events.flatMap(({event, beat}) => event.type === 'controller' && event.controllerType === 1 ? [[beat, event.value]] : []),
    [[2, 31], [4, 31]]);
  assert.deepEqual(events.flatMap(({event, beat}) => event.type === 'noteAftertouch' ? [[beat, event.noteNumber, event.amount]] : []),
    [[2.125, 60, 32], [4.125, 60, 32]]);
  assert.deepEqual(await exportScoreMidi(midi), input);
});

test('identical project windows preserve the selected visible Clip lane', async () => {
  const { document } = await importClipScore([
    { pitch: 60, startTime: 0, duration: 2, velocity: 91, muted: true, probability: 0, velocityDeviation: -5 },
  ], { title: 'Captured', sourceEndBeat: 4 });
  const project = projectFromLeaf(document), first = project.occurrences[0]!;
  Object.assign(first, { sourceStart: '1', sourceEnd: '2' });
  project.occurrences.push({ ...first, id: 'second-lane', at: '3' });
  const [firstPart, secondPart] = scoreOwnerStructure(project).parts;
  const all = await projectScoreNotes(project);
  for (const partId of [firstPart!.id, secondPart!.id]) {
    const selected = await projectScoreNotes(project, { parts: new Set([partId]) });
    const expected = all.notes.filter(row => row.partId === partId);
    assert.equal(expected.length, 1);
    assert.deepEqual(selected.notes, expected);
  }
});

test('a wholly muted capture keeps independent SMF pedal and instrument events on its destination', async () => {
  const { document, partId } = await importClipScore([
    { pitch: 60, startTime: 0, duration: 1, velocity: 84, releaseVelocity: 24 },
  ], { title: 'Captured', sourceEndBeat: 4 });
  const xml = parseMusicXml(document.xml);
  const declaration = child(child(xml.documentElement!, 'part-list')!, 'score-part')!;
  const instrument = appendElement(declaration, 'score-instrument');
  instrument.setAttribute('id', 'Tone');
  appendElement(instrument, 'instrument-name', 'Tone');
  appendElement(declaration, 'midi-instrument').setAttribute('id', 'Tone');
  const measure = child(child(xml.documentElement!, 'part')!, 'measure')!;
  const notes = childElements(measure, 'note');
  const down = xml.createElement('sound'), change = xml.createElement('sound'), up = appendElement(measure, 'sound');
  measure.insertBefore(down, notes[0]!);
  measure.insertBefore(change, notes[1]!);
  const patch = appendElement(change, 'midi-instrument');
  patch.setAttribute('id', 'Tone');
  appendElement(patch, 'midi-program', '42');
  down.setAttribute('damper-pedal', 'yes');
  down.setAttribute('soft-pedal', 'yes');
  up.setAttribute('damper-pedal', 'no');
  up.setAttribute('soft-pedal', 'no');
  const leaf = { ...document, xml: serializeMusicXml(xml) };
  const controls = (events: Awaited<ReturnType<typeof midiEvents>>) => events.flatMap(({event, beat}) =>
    event.type === 'controller' && [64, 67].includes(event.controllerType) ? [[beat, event.channel, event.controllerType, event.value]] :
      event.type === 'programChange' && event.programNumber === 41 ? [[beat, event.channel, 'program', event.programNumber]] : []);
  for (const routing of ['native', 'part'] as const) {
    const score = structuredClone(leaf), group = score.groups[0]!;
    assert.ok(group.kind === 'clip');
    if (routing === 'part') group.routing = 'part';
    const before = await midiEvents(score);
    assert.deepEqual(noteEvents(before), [['noteOn', 60, 0, 84], ['noteOff', 60, 1, 24]]);
    assert.deepEqual(controls(before), [[0, 0, 64, 127], [0, 0, 67, 127], [1, 0, 'program', 41], [4, 0, 64, 0], [4, 0, 67, 0]]);
    group.sources[0]!.muted = true;
    score.layouts = [{ id: 'solo', name: 'Solo', partIds: [partId] }];
    for (const file of [await midiEvents(score), await midiEvents(score, { layoutId: 'solo' })]) {
      assert.deepEqual(noteEvents(file), []);
      assert.deepEqual(controls(file), controls(before), routing);
    }
  }
});

function writtenParts(xml: string, count: number) {
  const ids = Array.from({ length: count }, (_, i) => 'W' + (i + 1));
  const declarations = ids.map(id => `<score-part id="${id}"><part-name>${id}</part-name></score-part>`);
  const parts = ids.map(id => `<part id="${id}">
    <measure number="1">
      <attributes><divisions>1</divisions></attributes>
      <note id="${id}-note"><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>
    </measure>
  </part>`);
  return xml.replace('</part-list>', declarations.join('') + '</part-list>')
    .replace('</score-partwise>', parts.join('') + '</score-partwise>');
}

test('part exports preserve the end of a hidden independent control on a muted capture', async () => {
  const { document } = await importClipScore([{ pitch: 60, startTime: 0, duration: 1, muted: true }], { title: 'Captured', sourceEndBeat: 4 });
  const xml = writtenParts(document.xml.replace('</measure>', '<sound damper-pedal="no"><offset>192</offset></sound></measure>'), 1);
  const leaf = { ...document, xml, layouts: [{ id: 'lead', name: 'Lead', partIds: ['W1'] }] };
  const full = await midiEvents(leaf);
  assert.deepEqual(full.flatMap(({event, beat}) => event.type === 'controller' && event.controllerType === 64 ? [[beat, event.value]] : []), [[6, 0]]);
  const solo = await midiEvents(leaf, { layoutId: 'lead' });
  assert.deepEqual(noteEvents(solo), [['noteOn', 67, 0, 80], ['noteOff', 67, 1, 64]]);
  assert.ok(solo.every(({event}) => event.type !== 'controller' || event.controllerType !== 64));
  assert.equal(solo.at(-1)?.beat, 6);
});

test('a muted capture without independent controls leaves the melodic channel budget to the written parts', async () => {
  const { document } = await importClipScore([{ pitch: 60, startTime: 0, duration: 1, muted: true }], { title: 'Captured', sourceEndBeat: 4 });
  const events = await midiEvents({ ...document, xml: writtenParts(document.xml, 14) });
  const notes = events.flatMap(({event}) => event.type === 'noteOn' ? [[event.noteNumber, event.channel]] : []);
  const channels = Array.from({ length: 15 }, (_, i) => i).filter(i => i !== 9);
  assert.deepEqual(notes.sort((a, b) => a[1]! - b[1]!),
    channels.map(channel => [67, channel]));
});

test('muting a large capture preserves every pedal event on a separate written part', async () => {
  const count = 460;
  const { document, group } = await importClipScore(Array.from({ length: count }, (_, i) => ({
    pitch: 60, startTime: i, duration: 1, velocity: 76, muted: i !== 0,
  })), { title: 'Captured', sourceEndBeat: count });
  const measures = Array.from({ length: count / 4 }, (_, index) => {
    const notes = Array.from({ length: 4 }, (_, beat) => `
      <sound damper-pedal="${beat % 2 === 0 ? 'yes' : 'no'}"/>
      <note id="written-${index * 4 + beat}"><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>`);
    return `<measure number="${index + 1}">${index === 0 ? '<attributes><divisions>1</divisions></attributes>' : ''}${notes.join('')}</measure>`;
  });
  const declaration = `<score-part id="W"><part-name>Written</part-name>
    <score-instrument id="Lead"><instrument-name>Lead</instrument-name></score-instrument>
    <midi-instrument id="Lead"><midi-channel>6</midi-channel></midi-instrument></score-part>`;
  const xml = document.xml.replace('</part-list>', declaration + '</part-list>')
    .replace('</score-partwise>', `<part id="W">${measures.join('')}</part></score-partwise>`);
  const score = { ...document, xml };
  const pedal = (events: Awaited<ReturnType<typeof midiEvents>>) => events.flatMap(({event, beat}) =>
    event.type === 'controller' && event.controllerType === 64 ? [[beat, event.channel, event.value]] : []);
  const expectedPedal = Array.from({ length: count }, (_, beat) => [beat, 5, beat % 2 === 0 ? 127 : 0]);
  const audible = await midiEvents(score);
  const writtenNotes = noteEvents(audible).filter(([, pitch]) => pitch === 67);
  assert.equal(writtenNotes.length, count * 2);
  assert.deepEqual(noteEvents(audible).filter(([, pitch]) => pitch === 60), [['noteOn', 60, 0, 76], ['noteOff', 60, 1, 64]]);
  assert.deepEqual(pedal(audible), expectedPedal);

  // Only the capture changes. The separate written part owns the full pedal stream.
  group.sources[0]!.muted = true;
  const silent = await midiEvents(score);
  assert.deepEqual(noteEvents(silent), writtenNotes);
  assert.deepEqual(pedal(silent), expectedPedal);
});

test('muting one native source preserves both control destinations around an occupied channel', async () => {
  const { document, group } = await importClipScore([
    { pitch: 60, startTime: 0, duration: 1, velocity: 83 },
    { pitch: 64, startTime: 1, duration: 1, velocity: 89 },
  ], { title: 'Captured', sourceEndBeat: 4 });
  const second = 'second-clip', firstId = group.sources[0]!.id, secondId = group.sources[1]!.id;
  const score = {
    ...document,
    xml: writtenParts(document.xml.replace('</attributes>', '</attributes><sound damper-pedal="yes"/>')
      .replace('</measure>', '<sound damper-pedal="no"/></measure>'), 1)
      .replace('<part-name>W1</part-name>', '<part-name>W1</part-name><midi-instrument id="Lead"><midi-channel>1</midi-channel></midi-instrument>'),
    groups: [
      { ...group, sources: [group.sources[0]!], endpointResiduals: group.endpointResiduals.filter(n => n.sourceId === firstId) },
      { ...group, id: second, sources: [group.sources[1]!], endpointResiduals: group.endpointResiduals.filter(n => n.sourceId === secondId) },
    ],
    bindings: document.bindings.map(binding => binding.source.sourceId === secondId
      ? { ...binding, source: { ...binding.source, groupId: second } } : binding),
  };
  const pedal = (events: Awaited<ReturnType<typeof midiEvents>>) => events.flatMap(({event, beat}) =>
    event.type === 'controller' && event.controllerType === 64 ? [[beat, event.channel, event.value]] : [])
    .sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!);
  const before = await midiEvents(score);
  assert.deepEqual(pedal(before), [[0, 1, 127], [0, 2, 127], [4, 1, 0], [4, 2, 0]]);
  score.groups[0]!.sources[0]!.muted = true;
  const after = await midiEvents(score);
  assert.deepEqual(after.flatMap(({event}) => event.type === 'noteOn' ? [[event.noteNumber, event.channel]] : []), [[67, 0], [64, 2]]);
  assert.deepEqual(pedal(after), pedal(before));
});
