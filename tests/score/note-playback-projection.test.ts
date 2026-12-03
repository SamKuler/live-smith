import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMidi, writeMidi, type MidiEvent } from 'midi-file';
import { projectedPartLanes } from '../../src/app/score/live-target.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { projectLinkedClip } from '../../src/score/linked-clip-projection.js';
import { importMidiScore } from '../../src/score/midi.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { projectScoreNotes, type PerformanceOrigin } from '../../src/score/note-performance.js';
import { projectFromLeaf, scoreOwnerStructure } from '../../src/score/project.js';
import type { ScoreDocument } from '../../src/score/types.js';
import { appendElement, parseMusicXml, serializeMusicXml } from '../../src/score/xml.js';

function authored(document: ScoreDocument, ids: readonly string[], values: Record<string, string>) {
  const xml = parseMusicXml(document.xml);
  for (const id of ids) {
    const play = appendElement(xml.getElementById(id)!, 'play');
    for (const [key, text] of Object.entries(values))
      appendElement(play, 'other-play', text).setAttribute('type', 'live-smith-' + key);
  }
  return { ...document, xml: serializeMusicXml(xml) };
}

async function liveRows(document: Parameters<typeof projectScoreNotes>[0]) {
  const origins = new Map<string, PerformanceOrigin>();
  const { notes } = await projectScoreNotes(document, { origins });
  return projectedPartLanes(notes, origins).flat();
}

async function midiEvents(document: Parameters<typeof exportScoreMidi>[0], layoutId?: string) {
  const result = parseMidi(await exportScoreMidi(document, layoutId ? { layoutId } : {}));
  return result.tracks.flatMap(track => {
    let tick = 0;
    return track.map(event => ({ event, beat: (tick += event.deltaTime) / result.header.ticksPerBeat! }));
  }).sort((a, b) => a.beat - b.beat);
}

function endpoints(events: Awaited<ReturnType<typeof midiEvents>>) {
  return events.flatMap(({ event, beat }) => event.type === 'noteOn' || event.type === 'noteOff'
    ? [[beat, event.type, event.noteNumber, event.velocity]] : []);
}

const note = (step: string, tie = '') => `<note><pitch><step>${step}</step><octave>4</octave></pitch><duration>1</duration>${tie ? `<tie type="${tie}"/>` : ''}<voice>1</voice><type>quarter</type>${tie ? `<notations><tied type="${tie}"/></notations>` : ''}</note>`;
const score = (body: string) => importScoreDocument(`<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1">${body}</part></score-partwise>`);

test('native XML resolves the actual tie attack and omits the pair while keeping the independent controls', async () => {
  const original = score(`<measure number="1"><attributes><divisions>1</divisions><time><beats>3</beats><beat-type>4</beat-type></time></attributes><sound damper-pedal="yes"/>${note('C', 'start')}${note('C', 'stop')}<sound damper-pedal="no"/>${note('E')}</measure>`);
  const [attack, release, ordinary] = inspectScoreDocument(original).notes;
  const first = authored(original, [attack!.id], { muted: 'true', probability: '0', 'velocity-deviation': '-12.75' });
  const mixed = authored(authored(first, [release!.id], { muted: 'false', probability: '1' }), [ordinary!.id], { probability: '0' });
  const before = await liveRows(original), after = await liveRows(mixed);
  assert.deepEqual(after.map(n => [n.id, n.originHash, n.startTime, n.duration]), before.map(n => [n.id, n.originHash, n.startTime, n.duration]));
  assert.deepEqual(after.map(n => [n.pitch, n.muted, n.probability, n.velocityDeviation]), [[60, true, 0, -12.75], [64, undefined, 0, undefined]]);
  const events = await midiEvents(mixed);
  assert.deepEqual(endpoints(events), [[2, 'noteOn', 64, 80], [3, 'noteOff', 64, 64]]);
  assert.deepEqual(events.flatMap(({ event, beat }) => event.type === 'controller' && event.controllerType === 64 ? [[beat, event.value]] : []), [[0, 127], [2, 0]]);
});

const midi = async (events: MidiEvent[]) => (await importMidiScore(Uint8Array.from(writeMidi({
  header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[...events, { type: 'endOfTrack', deltaTime: 480 }]],
})), { title: 'Recording', grid: '1/16' })).document;

test('full and selected native SMF streams keep surviving FIFO pairs and independent channel events', async () => {
  const original = await midi([
    { type: 'noteOn', deltaTime: 0, channel: 3, noteNumber: 60, velocity: 81 },
    { type: 'controller', deltaTime: 60, channel: 3, controllerType: 11, value: 41 },
    { type: 'noteOn', deltaTime: 60, channel: 3, noteNumber: 60, velocity: 92 },
    { type: 'noteOn', deltaTime: 0, channel: 5, noteNumber: 67, velocity: 97 },
    { type: 'noteAftertouch', deltaTime: 60, channel: 3, noteNumber: 60, amount: 22 },
    { type: 'channelAftertouch', deltaTime: 60, channel: 3, amount: 40 },
    { type: 'noteOff', deltaTime: 0, channel: 3, noteNumber: 60, velocity: 21 },
    { type: 'noteOff', deltaTime: 120, channel: 3, noteNumber: 60, velocity: 34 },
    { type: 'noteOff', deltaTime: 120, channel: 5, noteNumber: 67, velocity: 54 },
  ]);
  const group = original.groups[0]!;
  assert.ok(group.kind === 'midi');
  const part = group.parts.find(p => p.channel === 4)!;
  original.layouts = [{ id: 'solo', name: 'Solo', partIds: [part.partId] }];
  const first = (await liveRows(original)).find(n => n.pitch === 60 && n.startTime === 0)!;
  const muted = authored(original, first.originMembers!, { muted: 'true', 'velocity-deviation': '13.25' });
  for (const layout of [undefined, 'solo']) {
    const events = await midiEvents(muted, layout);
    assert.deepEqual(endpoints(events).filter(e => e[2] === 60), [[.25, 'noteOn', 60, 92], [.75, 'noteOff', 60, 34]]);
    if (layout) assert.ok(endpoints(events).every(e => e[2] === 60));
    assert.deepEqual(events.flatMap(({ event, beat }) => event.type === 'controller' ? [[beat, event.channel, event.controllerType, event.value]] : []), [[.125, 3, 11, 41]]);
    assert.deepEqual(events.flatMap(({ event, beat }) => event.type === 'noteAftertouch' ? [[beat, event.channel, event.noteNumber, event.amount]] : []), [[.375, 3, 60, 22]]);
    assert.deepEqual(events.flatMap(({ event, beat }) => event.type === 'channelAftertouch' ? [[beat, event.channel, event.amount]] : []), [[.5, 3, 40]]);
  }
  const row = (await liveRows(muted)).find(n => n.id === first.id)!;
  assert.deepEqual([row.originHash, row.releaseVelocity, row.muted, row.velocityDeviation], [first.originHash, 21, true, 13.25]);
  assert.deepEqual(muted.groups, original.groups);
});

test('a captured mute can be explicitly cancelled on native and part routes, including repeated cropped windows and linked rows', async () => {
  const capture = await importClipScore([{ pitch: 60, startTime: 0, duration: 2, velocity: 87, releaseVelocity: 35, muted: true, probability: .41, velocityDeviation: -3 }], { title: 'Capture', sourceEndBeat: 4 });
  const ids = capture.document.bindings.map(x => x.noteId);
  const original = capture.document;
  const changed = authored(original, ids, { muted: 'false', 'velocity-deviation': '-4.75' });
  for (const routing of [undefined, 'part'] as const) {
    const revised = { ...changed, groups: changed.groups.map(group => routing ? { ...group, routing } : group) };
    const rows = await liveRows(revised);
    assert.deepEqual(rows.map(n => [n.pitch, n.muted, n.probability, n.velocityDeviation]), [[60, false, .41, -4.75]]);
    const linked = await projectLinkedClip(revised, capture.group.id, capture.partId);
    assert.deepEqual(linked.map(n => [n.id, n.muted, n.probability, n.velocityDeviation]), [[capture.group.sources[0]!.id, false, .41, -4.75]]);
    assert.deepEqual(endpoints(await midiEvents(revised)), [[0, 'noteOn', 60, 87], [2, 'noteOff', 60, 35]]);
    const project = projectFromLeaf(revised);
    Object.assign(project.occurrences[0]!, { at: '2', sourceStart: '1/2', sourceEnd: '3/2', playLength: '2', repeatFrom: '1/2' });
    assert.deepEqual((await liveRows(project)).map(n => [n.startTime, n.duration, n.muted]), [[2, 1, false], [3, 1, false]]);
    assert.deepEqual(endpoints(await midiEvents(project)), [[2, 'noteOn', 60, 87], [3, 'noteOff', 60, 35], [3, 'noteOn', 60, 87], [4, 'noteOff', 60, 35]]);
  }
  assert.equal(capture.group.sources[0]!.muted, true);
});

test('part-routed SMF drops a muted pair without rebuilding or losing release identity', async () => {
  const original = await midi([
    { type: 'noteOn', deltaTime: 0, channel: 4, noteNumber: 60, velocity: 81 },
    { type: 'noteOff', deltaTime: 480, channel: 4, noteNumber: 60, velocity: 21 },
  ]);
  original.groups = original.groups.map(group => ({ ...group, routing: 'part' }));
  const [before] = await liveRows(original);
  const muted = authored(original, before!.originMembers!, { muted: 'true', probability: '0' });
  const events = await midiEvents(muted);
  assert.deepEqual(endpoints(events), []);
  assert.equal(events.at(-1)?.beat, (await midiEvents(original)).at(-1)?.beat);
  assert.deepEqual((await liveRows(muted)).map(n => [n.originHash, n.id, n.duration, n.releaseVelocity, n.probability, n.muted]),
    [[before!.originHash, before!.id, 1, 21, 0, true]]);
});

test('a muted released recording keeps its Live row across a crop and does not latch sostenuto in SMF', async () => {
  const original = await midi([
    { type: 'noteOn', deltaTime: 0, channel: 3, noteNumber: 60, velocity: 81 },
    { type: 'controller', deltaTime: 240, channel: 3, controllerType: 66, value: 127 },
    { type: 'noteOff', deltaTime: 240, channel: 3, noteNumber: 60, velocity: 21 },
    { type: 'controller', deltaTime: 480, channel: 3, controllerType: 66, value: 0 },
  ]);
  const [source] = await liveRows(original);
  const muted = authored(original, source!.originMembers!, { muted: 'true' });
  const unmutedProject = projectFromLeaf(original), project = projectFromLeaf(muted);
  for (const owner of [unmutedProject, project]) Object.assign(owner.occurrences[0]!, {
    sourceStart: '3/4', sourceEnd: '9/4', playLength: '3', repeatFrom: '3/4',
  });
  await assert.rejects(exportScoreMidi(unmutedProject), /sostenuto pedal is holding/u);
  assert.deepEqual((await liveRows(project)).map(row => [row.startTime, row.duration, row.muted]), [[0, .25, true], [1.5, .25, true]]);
  const events = await midiEvents(project);
  assert.deepEqual(endpoints(events), []);
  assert.deepEqual(events.flatMap(({ event, beat }) => event.type === 'controller' && event.controllerType === 66 ? [[beat, event.value]] : []), [[0, 127], [1.25, 0], [1.5, 127], [2.75, 0]]);
});

test('raw muted endpoints alone do not reserve a destination for full or selected MIDI', async () => {
  const original = await midi([
    { type: 'noteOn', deltaTime: 0, channel: 3, noteNumber: 60, velocity: 81 },
    { type: 'noteOn', deltaTime: 0, channel: 5, noteNumber: 67, velocity: 86 },
    { type: 'noteOff', deltaTime: 480, channel: 3, noteNumber: 60, velocity: 21 },
    { type: 'noteOff', deltaTime: 0, channel: 5, noteNumber: 67, velocity: 22 },
  ]);
  const rawPart = inspectScoreDocument(original).parts[0]!.id;
  const muted = authored(original, (await liveRows(original)).flatMap(row => row.originMembers!), { muted: 'true' });
  const ids = Array.from({ length: 15 }, (_, i) => 'W' + (i + 1));
  const declarations = ids.map(id => `<score-part id="${id}"><part-name>${id}</part-name></score-part>`).join('');
  const parts = ids.map(id => `<part id="${id}"><measure number="1"><attributes><divisions>1</divisions></attributes>${note('E')}</measure></part>`).join('');
  const withWritten = (value: ScoreDocument, xml = parts) => ({
    ...value, xml: value.xml.replace('</part-list>', declarations + '</part-list>').replace('</score-partwise>', xml + '</score-partwise>'),
    layouts: [{ id: 'all', name: 'All', partIds: [rawPart, ...ids] }],
  });
  await assert.rejects(exportScoreMidi(withWritten(original)), /exhausted/u);
  for (const layoutId of [undefined, 'all']) {
    const events = await midiEvents(withWritten(muted), layoutId);
    assert.deepEqual(events.flatMap(({ event }) => event.type === 'noteOn' ? [[event.noteNumber, event.channel]] : [])
      .sort((a, b) => a[1]! - b[1]!), Array.from({ length: 16 }, (_, n) => n).filter(n => n !== 9).map(n => [64, n]));
  }
});

test('muting a raw pair preserves track-wide text after an otherwise unused MIDI channel prefix', async () => {
  const original = await midi([
    { type: 'channelPrefix', deltaTime: 0, channel: 3 },
    { type: 'noteOn', deltaTime: 0, channel: 3, noteNumber: 60, velocity: 81 },
    { type: 'text', deltaTime: 240, text: 'Track-wide' },
    { type: 'noteOff', deltaTime: 240, channel: 3, noteNumber: 60, velocity: 21 },
  ]);
  const [source] = await liveRows(original);
  const muted = authored(original, source!.originMembers!, { muted: 'true' });
  const events = await midiEvents(muted);
  assert.deepEqual(endpoints(events), []);
  assert.deepEqual(events.flatMap(({ event, beat }) => event.type === 'text' ? [[beat, event.text]] : []), [[.5, 'Track-wide']]);
  assert.ok(events.every(({ event }) => event.type !== 'channelPrefix'));
});

test('linked rows preserve effective fields from captured siblings, a recording and written XML', async () => {
  const target = await importClipScore([{ pitch: 60, startTime: 0, duration: 1, probability: .4 }], { title: 'Target', sourceEndBeat: 4 });
  const sibling = await importClipScore([{ pitch: 64, startTime: 0, duration: 1, muted: true, probability: .7 }], { title: 'Sibling' });
  const recorded = await midi([
    { type: 'noteOn', deltaTime: 0, channel: 3, noteNumber: 67, velocity: 81 },
    { type: 'noteOff', deltaTime: 480, channel: 3, noteNumber: 67, velocity: 21 },
  ]);
  const written = score(`<measure number="1"><attributes><divisions>1</divisions></attributes>${note('A')}</measure>`);
  const builder = await createScoreEditor(target.document);
  const inputs = [sibling.document, recorded, written];
  let leaf = target.document;
  for (const [i, input] of inputs.entries()) {
    const source = await createScoreEditor(input);
    const ids = inspectScoreDocument(input).notes.filter(n => n.kind === 'pitched').map(n => n.id);
    const { text } = source.prepareClipboard(ids, ids[0]!, 0);
    ({ document: leaf } = await builder.pasteClipboard(text,
      { partId: target.partId, measureIndex: 0, offset: String(i + 1), voice: '1', staff: 1 }, undefined, i));
  }
  for (const n of inspectScoreDocument(leaf).notes.filter(n => n.kind === 'pitched')) {
    leaf = authored(leaf, [n.id], n.midiPitch === 64
      ? { muted: 'false', 'velocity-deviation': '-5.75' }
      : { muted: 'true', probability: '0', 'velocity-deviation': '4.25' });
  }
  const actual = await projectLinkedClip(leaf, target.group.id, target.partId);
  assert.deepEqual(actual.map(n => [n.pitch, n.startTime, n.muted, n.probability, n.velocityDeviation, n.releaseVelocity]).sort((a, b) => Number(a[0]) - Number(b[0])), [
    [60, 0, true, 0, 4.25, undefined], [64, 1, false, .7, -5.75, undefined],
    [67, 2, true, 0, 4.25, 21], [69, 3, true, 0, 4.25, 64],
  ]);
  assert.equal(actual[0]!.id, target.group.sources[0]!.id);
  assert.deepEqual(endpoints(await midiEvents(leaf)), [[1, 'noteOn', 64, 100], [2, 'noteOff', 64, 64]]);
});

test('a muted captured note can retain a new authored release and play it when unmuted', async () => {
  const target = await importClipScore([{ pitch: 60, startTime: 0, duration: 1, muted: true, releaseVelocity: 21 }], { title: 'Released', sourceEndBeat: 4 });
  const noteId = target.document.bindings[0]!.noteId;
  const editor = await createScoreEditor(target.document);
  const { document } = await editor.apply([{ type: 'set-note-release-velocity', noteId, releaseVelocity: 43 }], 0);
  assert.deepEqual((await liveRows(document)).map(n => [n.muted, n.releaseVelocity]), [[true, 43]]);
  const enabled = authored(document, [noteId], { muted: 'false' });
  assert.deepEqual(endpoints(await midiEvents(enabled)), [[0, 'noteOn', 60, 100], [1, 'noteOff', 60, 43]]);
  assert.equal(target.group.sources[0]!.releaseVelocity, 21);
});

test('only actual playback and independent controls allocate XML channels in leaf and project export', async () => {
  const parts = Array.from({ length: 16 }, (_, index) => 'P' + (index + 1));
  const declarations = parts.map(id => `<score-part id="${id}"><part-name>${id}</part-name></score-part>`).join('');
  const body = parts.map(id => `<part id="${id}"><measure number="1"><attributes><divisions>1</divisions></attributes>${id === 'P16' ? '<sound soft-pedal="yes"/>' : ''}${note('C')}</measure></part>`).join('');
  const original = importScoreDocument(`<score-partwise version="4.0"><part-list>${declarations}</part-list>${body}</score-partwise>`);
  const muted = authored(original, inspectScoreDocument(original).notes.filter(n => n.partId !== 'P1').map(n => n.id), { muted: 'true' });
  const melodic = Array.from({ length: 16 }, (_, i) => i + 1).filter(channel => channel !== 10);
  const withExplicitSilentRoutes = { ...muted, xml: parts.slice(1).reduce((xml, id, i) => xml.replace(
    `<part-name>${id}</part-name>`,
    `<part-name>${id}</part-name><midi-instrument id="${id}-instrument"><midi-channel>${melodic[i]}</midi-channel></midi-instrument>`,
  ), muted.xml) };
  for (const leaf of [muted, withExplicitSilentRoutes]) for (const owner of [leaf, projectFromLeaf(leaf)]) {
    const events = await midiEvents(owner);
    assert.deepEqual(endpoints(events), [[0, 'noteOn', 60, 80], [1, 'noteOff', 60, 64]]);
    assert.equal(events.filter(({event}) => event.type === 'controller' && event.controllerType === 67 && event.value === 127).length, 1);
  }
});

test('part-routed SMF does not initialize silent instruments but keeps their authored program', async () => {
  const original = await midi([
    ...Array.from({ length: 16 }, (_, channel): MidiEvent => ({
      type: 'noteOn', deltaTime: 0, channel, noteNumber: 60, velocity: 80,
    })),
    ...Array.from({ length: 16 }, (_, channel): MidiEvent => ({
      type: 'noteOff', deltaTime: channel === 0 ? 480 : 0, channel, noteNumber: 60, velocity: 36,
    })),
  ]);
  const xml = original.xml.replace('<part-name>MIDI 1 · 16</part-name>', '<part-name>MIDI 1 · 16</part-name><midi-instrument id="Muted-organ"><midi-program>20</midi-program></midi-instrument>');
  assert.notEqual(xml, original.xml);
  const muted = authored({ ...original, xml, groups: original.groups.map(group => ({ ...group, routing: 'part' })) },
    inspectScoreDocument(original).notes.filter(n => n.kind === 'pitched' && n.partId !== 'P1').map(n => n.id), { muted: 'true' });
  const events = await midiEvents(muted);
  assert.deepEqual(endpoints(events), [[0, 'noteOn', 60, 80], [1, 'noteOff', 60, 36]]);
  assert.deepEqual(events.flatMap(({event}) => event.type === 'programChange' ? [event.programNumber] : []).sort((a,b) => a-b), [0, 19]);
});

test('the hidden tail of a tied XML note uses the attack mute in leaf and project part export', async () => {
  const body = `<measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>`;
  const lead = note('C').replace('<duration>1</duration>', '<duration>4</duration>').replace('<type>quarter</type>', '<type>whole</type>');
  const hiddenStart = note('D', 'start').replace('<duration>1</duration>', '<duration>2</duration>').replace('<type>quarter</type>', '<type>half</type>');
  const hiddenStop = note('D', 'stop').replace('<note>', '<note release="2">').replace('<duration>1</duration>', '<duration>2</duration>').replace('<type>quarter</type>', '<type>half</type>');
  const cases = [
    { declaration: '', attributes: body, start: hiddenStart, stop: hiddenStop },
    {
      declaration: '<midi-instrument id="D"><midi-channel>2</midi-channel></midi-instrument>',
      attributes: body, start: hiddenStart.replace('<voice>', '<instrument id="D"/><voice>'), stop: hiddenStop,
    },
    {
      declaration: '', attributes: body.replace('</attributes>', '<staves>2</staves></attributes>'),
      start: hiddenStart.replace('<notations>', '<staff>1</staff><notations>'),
      stop: hiddenStop.replace('<notations>', '<staff>2</staff><notations>'),
    },
  ];
  for (const variant of cases) {
    const original = importScoreDocument(`<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Lead</part-name></score-part><score-part id="P2"><part-name>Hidden</part-name>${variant.declaration}</score-part></part-list><part id="P1">${body}${lead}</measure></part><part id="P2">${variant.attributes}${variant.start}${variant.stop}</measure></part></score-partwise>`);
    const [start, stop] = inspectScoreDocument(original).notes.filter(n => n.partId === 'P2');
    original.layouts = [{ id: 'solo', name: 'Solo', partIds: ['P1'] }];
    for (const [mute, end] of [[true, 4], [false, 6]] as const) {
      const a = authored(original, [start!.id], { muted: String(mute) });
      const edited = authored(a, [stop!.id], { muted: String(!mute) });
      const project = projectFromLeaf(edited);
      const [visible] = scoreOwnerStructure(project).parts;
      project.layouts = [{ id: 'solo', name: 'Solo', partIds: [visible!.id] }];
      for (const value of [edited, project]) {
        assert.equal((await midiEvents(value)).at(-1)?.beat, end);
        assert.equal((await midiEvents(value, 'solo')).at(-1)?.beat, end);
      }
    }
  }
});

test('editing a captured release depends on its own binding rather than neighboring raw MIDI velocity ranges', async () => {
  const source = await importClipScore([
    { pitch: 60, startTime: 0, duration: 1, velocity: 84 },
    ...[0, .25, 171.25].map((velocity, n) => ({ pitch: 64 + n, startTime: 1 + n, duration: 1, velocity, muted: true })),
  ], { title: 'Recorded', sourceEndBeat: 4 });
  assert.deepEqual(endpoints(await midiEvents(source.document)), [[0, 'noteOn', 60, 84], [1, 'noteOff', 60, 64]]);
  const id = inspectScoreDocument(source.document).notes.find(n => n.midiPitch === 60)!.id;
  const editor = await createScoreEditor(source.document);
  const { document } = await editor.apply([{ type: 'set-note-release-velocity', noteId: id, releaseVelocity: 67 }], 0);
  assert.deepEqual(endpoints(await midiEvents(document)), [[0, 'noteOn', 60, 84], [1, 'noteOff', 60, 67]]);
  assert.deepEqual(document.groups, source.document.groups);
});


test('synthetic MIDI port prefixes only accompany tracks with output content', async () => {
  const parts = Array.from({ length: 32 }, (_, index) => 'P' + (index + 1));
  const declarations = parts.map(id => `<score-part id="${id}"><part-name>${id}</part-name></score-part>`).join('');
  const body = parts.map(id => `<part id="${id}"><measure number="1"><attributes><divisions>1</divisions></attributes>${note('C')}</measure></part>`).join('');
  const original = importScoreDocument(`<score-partwise version="4.0"><part-list>${declarations}</part-list>${body}</score-partwise>`);
  const muted = authored(original, inspectScoreDocument(original).notes.filter(n => n.partId !== 'P1').map(n => n.id), { muted: 'true' });
  const plain = parseMidi(await exportScoreMidi(muted));
  assert.equal(plain.tracks.length, 2);
  assert.deepEqual(plain.tracks.flatMap(track => track.flatMap(event => event.type === 'noteOn' ? [event.noteNumber] : [])), [60]);

  const independent = { ...muted, xml: muted.xml
    .replace('<part-name>P2</part-name>', '<part-name>P2</part-name><midi-device port="3">Device</midi-device>')
    .replace(/(<part id="P3"><measure number="1"><attributes><divisions>1<\/divisions><\/attributes>)/u, '$1<sound soft-pedal="yes"/>') };
  const result = parseMidi(await exportScoreMidi(independent));
  assert.equal(result.tracks.length, 4);
  assert.equal(result.tracks.flatMap(events => events).filter(event => event.type === 'portPrefix' && event.port === 2).length, 1);
  assert.equal(result.tracks.flatMap(events => events).filter(event => event.type === 'controller' && event.controllerType === 67 && event.value === 127).length, 1);
});

test('a pedal on another staff leaves a silent default Clip out of the receiving routes during scale', async () => {
  const head = (id: string, step: string, instrument: string, voice: string, staff: number) =>
    `<note id="${id}"><pitch><step>${step}</step><octave>4</octave></pitch><duration>1</duration><instrument id="${instrument}"/><voice>${voice}</voice><type>eighth</type><staff>${staff}</staff></note>`;
  const declaration = '<score-part id="P1"><part-name>Keys</part-name>' +
    ['a', 'b'].map(id => `<score-instrument id="${id}"><instrument-name>${id}</instrument-name></score-instrument>`).join('') +
    '<midi-instrument id="a"/><midi-instrument id="b"/></score-part>';
  const written = importScoreDocument(`<score-partwise version="4.0"><part-list>${declaration}</part-list><part id="P1"><measure number="1">
    <attributes><divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>
    <direction><direction-type><pedal type="start"/></direction-type><staff>2</staff></direction>
    ${head('anchor', 'C', 'a', 'x', 2)}<forward><duration>2</duration></forward>${head('chosen', 'D', 'a', 'x', 2)}
    <forward><duration>3</duration></forward>${head('peer', 'E', 'b', 'y', 2)}
    <backup><duration>8</duration></backup>${head('quiet', 'F', 'a', 'z', 1)}
    </measure></part></score-partwise>`);
  const { group: quiet } = await importClipScore([{ startTime: 0, duration: .5, pitch: 65, muted: true }], { title: 'Default Clip' });
  const { group: captured } = await importClipScore([
    { startTime: 1.5, duration: .5, pitch: 62 }, { startTime: 3.5, duration: .5, pitch: 64 },
  ], { title: 'Routed Clip', sourceEndBeat: 4 });
  const routed = { ...captured, id: 'routed-clip', routing: 'part' as const };
  const leaf = {
    ...written, groups: [quiet, routed], defaults: [{ partId: 'P1', groupId: quiet.id }],
    bindings: [
      { noteId: 'quiet', source: { groupId: quiet.id, sourceId: quiet.sources[0]!.id } },
      ...routed.sources.map(source => ({ noteId: source.pitch === 62 ? 'chosen' : 'peer', source: { groupId: routed.id, sourceId: source.id } })),
    ],
  };
  const decode = async (value: ScoreDocument) => {
    const events = await midiEvents(value);
    const notes = events.flatMap(({ event, beat }) => event.type === 'noteOn' || event.type === 'noteOff'
      ? [[event.noteNumber, event.channel, event.type, beat]] : []).sort((a, b) => Number(a[0]) - Number(b[0]));
    const pedal = events.flatMap(({ event, beat }) => event.type === 'controller' && event.controllerType === 64
      ? [[event.channel, beat, event.value]] : []).sort((a, b) => a[0]! - b[0]!);
    return { notes, pedal };
  };
  const before = await decode(leaf);
  assert.deepEqual(before, {
    notes: [[60, 0, 'noteOn', 0], [60, 0, 'noteOff', .5], [62, 0, 'noteOn', 1.5], [62, 0, 'noteOff', 2], [64, 1, 'noteOn', 3.5], [64, 1, 'noteOff', 4]],
    pedal: [[0, 0, 127], [1, 0, 127]],
  });
  const one = await createScoreEditor(leaf), two = await createScoreEditor(leaf);
  const scaled = await one.apply([{ type: 'scale-rhythm', noteIds: ['anchor', 'chosen'], factor: 'double' }], 0);
  const manual = await two.apply([
    { type: 'transform-events', mode: 'move', noteIds: ['chosen'], anchorNoteId: 'chosen', target: { partId: 'P1', sharedAt: '3' } },
    { type: 'set-duration', noteIds: ['anchor', 'chosen'], duration: { value: 'quarter', dots: 0 } },
  ], 0);
  const after = await decode(scaled.document);
  assert.deepEqual(after, await decode(manual.document));
  assert.deepEqual(after, {
    notes: [[60, 0, 'noteOn', 0], [60, 0, 'noteOff', 1], [62, 0, 'noteOn', 3], [62, 0, 'noteOff', 4], [64, 1, 'noteOn', 3.5], [64, 1, 'noteOff', 4]],
    pedal: before.pedal,
  });
});

test('a hidden recorded part contributes timing only for its actual repeat visits', async () => {
  const capture = await importClipScore([{ pitch: 65, startTime: 0, duration: 1 }], { title: 'Hidden Clip', grid: '1/16', sourceEndBeat: 4 });
  const raw = await midi([
    { type: 'noteOn', deltaTime: 0, channel: 2, noteNumber: 65, velocity: 83 },
    { type: 'noteOff', deltaTime: 480, channel: 2, noteNumber: 65, velocity: 27 },
  ]);
  for (const [original, routing] of [[capture.document, undefined], [capture.document, 'part'], [raw, undefined], [raw, 'part']] as const) {
    const hiddenId = original.bindings[0]!.noteId;
    const hiddenPart = inspectScoreDocument(original).parts[0]!.id;
    const configured = original.xml
      .replace('</part-list>', '<score-part id="Visible"><part-name>Visible XML</part-name></score-part></part-list>')
      .replace('</measure>', '<barline location="right"><repeat direction="backward"/></barline></measure>')
      .replace('</score-partwise>', `<part id="Visible"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>${note('E')}<forward><duration>3</duration></forward></measure></part></score-partwise>`);
    for (const pass of [2, 3]) {
      const leaf = {
        ...original,
        ...(routing ? {groups:original.groups.map(group => ({ ...group, routing }))} : {}),
        xml: configured.replace(`id="${hiddenId}"`, `id="${hiddenId}" time-only="${pass}"`),
        layouts: [{ id: 'solo', name: 'Solo', partIds: ['Visible'] }],
      };
      const full = await projectScoreNotes(leaf);
      const selected = await projectScoreNotes(leaf, { parts: new Set(['Visible']) });
      assert.deepEqual(selected.notes, full.notes.filter(row => row.partId === 'Visible'));
      assert.deepEqual(selected.notes.map(row => [row.pitch, row.start.toFraction()]), [[64, '0'], [64, '4']]);
      assert.equal(selected.end.toFraction(), full.end.toFraction());
      assert.equal((await midiEvents(leaf, 'solo')).at(-1)?.beat, (await midiEvents(leaf)).at(-1)?.beat);
      assert.deepEqual(full.notes.filter(row => row.partId === hiddenPart).map(row => row.start.toFraction()), pass === 2 ? ['4'] : []);
      if (original === capture.document) {
        const linked = await projectLinkedClip(leaf, capture.group.id, hiddenPart);
        assert.deepEqual(linked.map(row => [row.id, row.pitch, row.startTime, row.duration]), [[capture.group.sources[0]!.id, 65, 0, 1]]);
      }
    }
  }
});
