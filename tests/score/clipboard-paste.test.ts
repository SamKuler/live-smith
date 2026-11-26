import assert from 'node:assert/strict';
import test from 'node:test';
import { writeMidi } from 'midi-file';
import { importMidiScore } from '../../src/score/midi.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { createScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { parseMidiPerformance, performanceNotes } from '../../src/score/midi-performance.js';
import { snapshotScoreDocument } from '../../src/score/snapshot.js';

function playedPorts(bytes: Uint8Array, pitch: number) {
  const state = parseMidiPerformance(bytes), result: number[] = [];
  for (const track of state.tracks) {
    let port = 0;
    for (const event of track.events) {
      if (event.kind === 'meta' && event.metaType === 0x21) port = Buffer.from(event.dataBase64, 'base64')[0]!;
      if (event.kind === 'channel' && (event.status & 0xf0) === 0x90 && event.data[1]! > 0 && event.data[0] === pitch) result.push(port);
    }
  }
  return result;
}

const destination = () => createScoreDocument({ title: 'Destination', parts: [{ id: 'P1', name: 'Piano', clef: 'treble' }], measures: 2, meter: { beats: 3, beatType: 4 } });
const target = { partId: 'P1', measureIndex: 0, offset: '1', voice: '1', staff: 1 };

test('MIDI and Clip fragments paste atomically, survive undo and redo and can be copied again', async () => {
  const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 100 }, tracks: [[
    { type: 'noteOn', channel: 0, deltaTime: 1, noteNumber: 60, velocity: 90 },
    { type: 'noteOn', channel: 0, deltaTime: 99, noteNumber: 60, velocity: 0 },
    { type: 'endOfTrack', deltaTime: 0 },
  ]] }));
  const midi = (await importMidiScore(bytes, { title: 'MIDI' })).document;
  const source = await createScoreEditor(midi), sourceId = inspectScoreDocument(midi).notes.find(note => note.kind === 'pitched')!.id;
  const text = source.prepareClipboard([sourceId], sourceId, 0).text;
  const original = destination(), editor = await createScoreEditor(original);
  const pasted = await editor.pasteClipboard(text, target, undefined, 0);
  assert.equal(pasted.document.version, 2); if (pasted.document.version !== 2) return;
  const group = pasted.document.groups[0]!; assert.equal(group.kind, 'midi'); if (group.kind !== 'midi') return;
  assert.deepEqual(performanceNotes(group.performance).map(note => [note.startTick, note.endTick, note.velocity]), [[101, 200, 90]]);
  assert.deepEqual(pasted.document.defaults, []);
  assert.equal(inspectScoreDocument(pasted.document).notes.find(note => note.id === pasted.selection[0])!.at, '1');
  assert.deepEqual(snapshotScoreDocument(JSON.parse(JSON.stringify(pasted.document))), pasted.document);
  assert.equal((await editor.undo(1)).xml, original.xml);
  assert.equal((await editor.redo(2)).xml, pasted.document.xml);
  assert.ok(editor.prepareClipboard([pasted.selection[0]!], pasted.selection[0]!, 3).text);
  const clip = (await importClipScore([{ pitch: 64, startTime: 0, duration: 1, velocity: 72.5, probability: 0.2, selected: true }], { title: 'Clip' })).document;
  const clipEditor = await createScoreEditor(clip), clipId = inspectScoreDocument(clip).notes.find(note => note.kind === 'pitched')!.id;
  const next = (await editor.pasteClipboard(clipEditor.prepareClipboard([clipId], clipId, 0).text, { ...target, offset: '2' }, undefined, 3)).document;
  assert.equal(next.version, 2); if (next.version !== 2) return;
  const pastedClip = next.groups.find(value => value.kind === 'clip')!; assert.equal(pastedClip.kind, 'clip'); if (pastedClip.kind !== 'clip') return;
  assert.deepEqual(pastedClip.sources.map(note => [note.startTime, note.velocity, note.probability, note.selected]), [[2, 72.5, 0.2, undefined]]);
  const replaced = await editor.pasteClipboard(text, { ...target, offset: '2' }, undefined, 4);
  assert.equal(inspectScoreDocument(replaced.document).notes.find(note => note.id === replaced.selection[0])!.midiPitch, 60);
  assert.equal(replaced.document.version, 2);
  if (replaced.document.version === 2) {
    const retired = replaced.document.groups.find(group => group.id === pastedClip.id)!;
    assert.ok(retired.kind === 'clip' && retired.sources.length === 0);
    assert.equal(replaced.document.bindings.filter(binding => binding.noteId === replaced.selection[0]).length, 1);
  }
  assert.equal((await editor.undo(5)).xml, next.xml);
});

test('repeated part-routed pastes share the destination MIDI control channel', async () => {
  const { exportScoreMidi } = await import('../../src/score/midi-export.js');
  const { parseMidiPerformance } = await import('../../src/score/midi-performance.js');
  const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[
    { type: 'controller', channel: 3, deltaTime: 0, controllerType: 64, value: 127 },
    { type: 'noteOn', channel: 3, deltaTime: 0, noteNumber: 60, velocity: 90 },
    { type: 'noteOff', channel: 3, deltaTime: 480, noteNumber: 60, velocity: 40 },
    { type: 'endOfTrack', deltaTime: 960 },
  ]] }));
  const destination = (await importMidiScore(bytes, { title: 'Target', grid: '1/16' })).document;
  const clip = (await importClipScore([{ pitch: 64, startTime: 0, duration: 0.5, velocity: 80 }], { title: 'Source' })).document;
  const source = await createScoreEditor(clip), id = inspectScoreDocument(clip).notes.find(note => note.kind === 'pitched')!.id;
  const text = source.prepareClipboard([id], id, 0).text;
  const editor = await createScoreEditor(destination), partId = inspectScoreDocument(destination).parts[0]!.id;
  await editor.pasteClipboard(text, { partId, measureIndex: 0, offset: '1', voice: '1', staff: 1 }, undefined, 0);
  const result = (await editor.pasteClipboard(text, { partId, measureIndex: 0, offset: '2', voice: '1', staff: 1 }, undefined, 1)).document;
  const output = parseMidiPerformance(await exportScoreMidi(result));
  assert.deepEqual(performanceNotes(output).map(note => [note.pitch, note.channel]).sort(), [[60, 4], [64, 4], [64, 4]]);
  assert.ok(output.tracks.flatMap(track => track.events).some(event => event.kind === 'channel' && event.status === 0xb3 && event.data[0] === 64));
});

test('adjacent same-pitch fragments share a track with note-off before the next note-on', async () => {
  const { exportScoreMidi } = await import('../../src/score/midi-export.js');
  const { parseMidiPerformance } = await import('../../src/score/midi-performance.js');
  const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[
    { type: 'noteOn', channel: 2, deltaTime: 0, noteNumber: 60, velocity: 90 },
    { type: 'noteOff', channel: 2, deltaTime: 480, noteNumber: 60, velocity: 40 },
    { type: 'endOfTrack', deltaTime: 960 },
  ]] }));
  const original = (await importMidiScore(bytes, { title: 'Target' })).document;
  const clip = (await importClipScore([{ pitch: 60, startTime: 0, duration: 0.5 }], { title: 'Source' })).document;
  const id = inspectScoreDocument(clip).notes.find(note => note.kind === 'pitched')!.id;
  const text = (await createScoreEditor(clip)).prepareClipboard([id], id, 0).text;
  const editor = await createScoreEditor(original), partId = inspectScoreDocument(original).parts[0]!.id;
  await editor.pasteClipboard(text, { partId, measureIndex: 0, offset: '1', voice: '1', staff: 1 }, undefined, 0);
  const result = (await editor.pasteClipboard(text, { partId, measureIndex: 0, offset: '3/2', voice: '1', staff: 1 }, undefined, 1)).document;
  const output = parseMidiPerformance(await exportScoreMidi(result));
  const notes = performanceNotes(output).sort((a, b) => a.startTick - b.startTick);
  assert.deepEqual(notes.map(note => [note.startTick / output.ticksPerQuarterNote, note.endTick / output.ticksPerQuarterNote, note.channel]), [[0, 1, 3], [1, 1.5, 3], [1.5, 2, 3]]);
  assert.equal(new Set(notes.map(note => note.trackId)).size, 1);
});

test('implicit source percussion keeps its instrument without changing the target implicit instrument', async () => {
  const { importScoreDocument } = await import('../../src/score/document.js');
  const { parseMusicXml, child, childElements } = await import('../../src/score/xml.js');
  const percussion = (part: string, instrument: string, pitch: number, note: string) => importScoreDocument(`<score-partwise><part-list><score-part id="${part}"><part-name>Drums</part-name><score-instrument id="${instrument}"><instrument-name>Drum</instrument-name></score-instrument><midi-instrument id="${instrument}"><midi-channel>10</midi-channel><midi-unpitched>${pitch}</midi-unpitched></midi-instrument></score-part></part-list><part id="${part}"><measure><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>${note}</measure></part></score-partwise>`);
  const unpitched = (id: string) => `<note id="${id}"><unpitched><display-step>C</display-step><display-octave>5</display-octave></unpitched><duration>1</duration><voice>1</voice><type>quarter</type></note>`;
  const source = percussion('S', 'snare', 39, unpitched('snare-note'));
  const target = percussion('T', 'kick', 37, unpitched('kick-note') + '<note id="r"><rest/><duration>3</duration><voice>1</voice></note>');
  const text = (await createScoreEditor(source)).prepareClipboard(['snare-note'], 'snare-note', 0).text;
  const result = await (await createScoreEditor(target)).pasteClipboard(text, { partId: 'T', measureIndex: 0, offset: '1', voice: '1', staff: 1 }, undefined, 0);
  const xml = parseMusicXml(result.document.xml), kick = xml.getElementById('kick-note')!, pasted = xml.getElementById(result.selection[0]!)!;
  assert.equal(child(kick, 'instrument')!.getAttribute('id'), 'kick');
  const snare = child(pasted, 'instrument')!.getAttribute('id')!;
  const declaration = childElements(child(xml.documentElement!, 'part-list')!, 'score-part')[0]!;
  const values = childElements(declaration, 'midi-instrument');
  assert.equal(child(values.find(value => value.getAttribute('id') === 'kick')!, 'midi-unpitched')!.textContent, '37');
  assert.equal(child(values.find(value => value.getAttribute('id') === snare)!, 'midi-unpitched')!.textContent, '39');
});

test('cut expands a selected sustain and removes an explicitly selected decorated rest in one undo', async () => {
  const { importScoreDocument } = await import('../../src/score/document.js');
  const { parseMusicXml } = await import('../../src/score/xml.js');
  const original = importScoreDocument('<score-partwise><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure><attributes><divisions>1</divisions></attributes><note id="a"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><tie type="start"/><voice>1</voice><notations><tied type="start"/></notations></note><note id="b"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><tie type="stop"/><voice>1</voice><notations><tied type="stop"/></notations></note><note id="r"><rest/><duration>1</duration><voice>1</voice><lyric><text>remove</text></lyric></note></measure></part></score-partwise>');
  const editor = await createScoreEditor(original), result = await editor.cutClipboard(['b', 'r'], 'b', 0);
  assert.equal(result.document.revision, 1); assert.deepEqual(result.selection, []);
  assert.equal(inspectScoreDocument(result.document).notes.filter(note => note.kind === 'pitched').length, 0);
  assert.equal(parseMusicXml(result.document.xml).getElementById('r')!.getElementsByTagName('lyric').length, 0);
  assert.equal((await editor.undo(1)).xml, original.xml);
  await assert.rejects(async () => await editor.cutClipboard(['b'], 'b', 0), /revision/u);
});

test('complete tuplets carry their structural rests without selecting them at the destination', async () => {
  const { importScoreDocument } = await import('../../src/score/document.js');
  const tm = '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>';
  const note = (id: string, element: string, mark = '') => `<note id="${id}">${element}<duration>1</duration><voice>1</voice><type>eighth</type>${tm}${mark}</note>`;
  const source = importScoreDocument(`<score-partwise><part-list><score-part id="S"><part-name>Source</part-name></score-part></part-list><part id="S"><measure><attributes><divisions>3</divisions></attributes>${note('a', '<pitch><step>C</step><octave>4</octave></pitch>', '<notations><tuplet type="start"/></notations>')}${note('r', '<rest/>')}${note('b', '<pitch><step>D</step><octave>4</octave></pitch>', '<notations><tuplet type="stop"/></notations>')}</measure></part></score-partwise>`);
  const text = (await createScoreEditor(source)).prepareClipboard(['a', 'b'], 'a', 0).text;
  const result = await (await createScoreEditor(destination())).pasteClipboard(text, { ...target, offset: '0' }, undefined, 0);
  const selected = inspectScoreDocument(result.document).notes.filter(note => result.selection.includes(note.id));
  assert.equal(selected.length, 2); assert.ok(selected.every(note => note.kind === 'pitched'));
  const rests = inspectScoreDocument(result.document).notes.filter(note => note.kind === 'rest' && note.at === '1/3');
  assert.equal(rests.length, 1);
});

test('a partial tuplet paste requires and reuses a compatible destination group', async () => {
  const { importScoreDocument } = await import('../../src/score/document.js');
  const tm = '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>';
  const source = importScoreDocument(`<score-partwise><part-list><score-part id="S"><part-name>Source</part-name></score-part></part-list><part id="S"><measure><attributes><divisions>3</divisions></attributes>${['a', 'b', 'c'].map((id, i) => `<note id="${id}"><pitch><step>${['C', 'D', 'E'][i]}</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>eighth</type>${tm}${i === 0 ? '<notations><tuplet type="start"/></notations>' : i === 2 ? '<notations><tuplet type="stop"/></notations>' : ''}</note>`).join('')}</measure></part></score-partwise>`);
  const targetDoc = importScoreDocument(`<score-partwise><part-list><score-part id="P1"><part-name>Target</part-name></score-part></part-list><part id="P1"><measure><attributes><divisions>3</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note id="t"><rest/><duration>3</duration><voice>1</voice><type>quarter</type><dot/>${tm}<notations><tuplet type="start"/><tuplet type="stop"/></notations></note><note><rest/><duration>9</duration><voice>1</voice></note></measure></part></score-partwise>`);
  const text = (await createScoreEditor(source)).prepareClipboard(['a'], 'a', 0).text;
  const result = await (await createScoreEditor(targetDoc)).pasteClipboard(text, { ...target, offset: '0' }, undefined, 0);
  assert.equal(inspectScoreDocument(result.document).notes.find(note => note.id === result.selection[0])!.duration, '1/3');
  await assert.rejects(async () => await (await createScoreEditor(destination())).pasteClipboard(text, { ...target, offset: '0' }, undefined, 0), /compatible destination tuplet/u);
});

test('cross-document complete wavy line retains a matching barline and rejects a missing one atomically', async () => {
  const { importScoreDocument } = await import('../../src/score/document.js');
  const { parseMusicXml } = await import('../../src/score/xml.js');
  const attrs = '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>';
  const rest = (id: string, duration: number) => `<note id="${id}"><rest/><duration>${duration}</duration><voice>1</voice></note>`;
  const note = (id: string, type: string) => `<note id="${id}"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><notations><ornaments><wavy-line type="${type}" number="1"/></ornaments></notations></note>`;
  const wrap = (body: string) => importScoreDocument(`<score-partwise><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1">${body}</part></score-partwise>`);
  const source = wrap(`<measure>${attrs}${rest('r1', 3)}${note('a', 'start')}<barline location="right"><wavy-line type="continue" number="1"/></barline></measure><measure>${note('b', 'stop')}${rest('r2', 3)}</measure>`);
  const targetDoc = wrap(`<measure>${attrs}${rest('t1', 4)}<barline location="right"/></measure><measure>${rest('t2', 4)}</measure>`);
  const text = (await createScoreEditor(source)).prepareClipboard(['a', 'b'], 'a', 0).text;
  const editor = await createScoreEditor(targetDoc), result = await editor.pasteClipboard(text, { ...target, offset: '3' }, undefined, 0);
  assert.equal(parseMusicXml(result.document.xml).getElementsByTagName('barline')[0]!.getElementsByTagName('wavy-line').length, 1);
  const bad = await createScoreEditor(targetDoc);
  await assert.rejects(async () => await bad.pasteClipboard(text, { ...target, offset: '2' }, undefined, 0), /matching destination barline/u);
  assert.deepEqual(bad.snapshot(), targetDoc);
});

test('a pasted MIDI source can move across parts and remain editable after reload', async () => {
  const { importScoreDocument } = await import('../../src/score/document.js');
  const midi = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 100 }, tracks: [[
    { type: 'noteOn', channel: 0, deltaTime: 0, noteNumber: 60, velocity: 90 }, { type: 'noteOff', channel: 0, deltaTime: 100, noteNumber: 60, velocity: 30 }, { type: 'endOfTrack', deltaTime: 0 },
  ]] }));
  const source = (await importMidiScore(midi, { title: 'Source' })).document;
  const sourceId = inspectScoreDocument(source).notes.find(note => note.kind === 'pitched')!.id;
  const text = (await createScoreEditor(source)).prepareClipboard([sourceId], sourceId, 0).text;
  const targetDoc = importScoreDocument('<score-partwise><part-list><score-part id="P1"><part-name>One</part-name></score-part><score-part id="P2"><part-name>Two</part-name></score-part></part-list><part id="P1"><measure><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note id="r1"><rest/><duration>4</duration></note></measure></part><part id="P2"><measure><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note id="r2"><rest/><duration>4</duration></note></measure></part></score-partwise>');
  const editor = await createScoreEditor(targetDoc), pasted = await editor.pasteClipboard(text, target, undefined, 0);
  const id = pasted.selection[0]!;
  const moved = (await editor.apply([{ type: 'transform-events', mode: 'move', noteIds: [id], anchorNoteId: id, target: { partId: 'P2', measureIndex: 0, offset: '1' }, lanes: [{ from: { partId: 'P1', voice: '1', staff: 1 }, to: { partId: 'P2', voice: '1', staff: 1 } }] }], 1)).document;
  const reloaded = await createScoreEditor(snapshotScoreDocument(JSON.parse(JSON.stringify(moved))));
  assert.equal(inspectScoreDocument(moved).notes.find(note => note.id === id)!.partId, 'P2');
  assert.ok(reloaded.prepareClipboard([id], id, 2).text);
});

test('Clip paste preserves a negative performance start from the source residual', async () => {
  const source = (await importClipScore([{ pitch: 60, startTime: 0.99, duration: 0.5 }], { title: 'Offset', grid: '1/16' })).document;
  const note = inspectScoreDocument(source).notes.find(value => value.kind === 'pitched')!;
  const text = (await createScoreEditor(source)).prepareClipboard([note.id], note.id, 0).text;
  const result = (await (await createScoreEditor(destination())).pasteClipboard(text, { ...target, offset: '0' }, undefined, 0)).document;
  assert.equal(result.version, 2); if (result.version !== 2) return;
  const group = result.groups[0]!; assert.equal(group.kind, 'clip'); if (group.kind !== 'clip') return;
  assert.equal(group.sources[0]!.startTime, -0.01);
  assert.equal(group.sources[0]!.duration, 0.5);
});

test('PPQ 100 triplet paste matches Copy to native tick rounding', async () => {
  const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 100 }, tracks: [[
    { type: 'noteOn', channel: 0, noteNumber: 60, velocity: 80, deltaTime: 0 }, { type: 'noteOff', channel: 0, noteNumber: 60, velocity: 64, deltaTime: 33 }, { type: 'endOfTrack', deltaTime: 367 },
  ]] }));
  const original = (await importMidiScore(bytes, { title: 'Triplet', grid: 'triplet' })).document;
  const id = inspectScoreDocument(original).notes.find(note => note.kind === 'pitched')!.id, partId = inspectScoreDocument(original).parts[0]!.id;
  const source = await createScoreEditor(original), text = source.prepareClipboard([id], id, 0).text;
  const same = (await source.apply([{ type: 'transform-events', mode: 'copy', noteIds: [id], anchorNoteId: id, target: { partId, measureIndex: 0, offset: '1' } }], 0)).document;
  const pasted = (await (await createScoreEditor(destination())).pasteClipboard(text, { ...target, offset: '1' }, undefined, 0)).document;
  assert.equal(same.version, 2); assert.equal(pasted.version, 2); if (same.version !== 2 || pasted.version !== 2) return;
  const sameGroup = same.groups[0]!, pastedGroup = pasted.groups[0]!;
  assert.equal(sameGroup.kind, 'midi'); assert.equal(pastedGroup.kind, 'midi'); if (sameGroup.kind !== 'midi' || pastedGroup.kind !== 'midi') return;
  const copied = performanceNotes(sameGroup.performance).find(note => note.startTick === 100)!;
  const imported = performanceNotes(pastedGroup.performance)[0]!;
  assert.deepEqual([imported.startTick, imported.endTick], [copied.startTick, copied.endTick]);
});

test('a first MIDI fragment uses the destination XML guitar program and channel with or without explicit meter', async () => {
  const { importScoreDocument } = await import('../../src/score/document.js');
  const { exportScoreMidi } = await import('../../src/score/midi-export.js');
  const { parseMidiPerformance } = await import('../../src/score/midi-performance.js');
  const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 100 }, tracks: [[
    { type: 'noteOn', channel: 0, deltaTime: 0, noteNumber: 60, velocity: 90 }, { type: 'noteOff', channel: 0, deltaTime: 100, noteNumber: 60, velocity: 30 }, { type: 'endOfTrack', deltaTime: 0 },
  ]] }));
  const source = (await importMidiScore(bytes, { title: 'Source' })).document;
  const id = inspectScoreDocument(source).notes.find(note => note.kind === 'pitched')!.id;
  const text = (await createScoreEditor(source)).prepareClipboard([id], id, 0).text;
  for (const meter of ['', '<time><beats>3</beats><beat-type>4</beat-type></time>']) {
    const document = importScoreDocument(`<score-partwise><part-list><score-part id="P1"><part-name>Guitar</part-name><score-instrument id="guitar"><instrument-name>Guitar</instrument-name></score-instrument><midi-instrument id="guitar"><midi-channel>3</midi-channel><midi-program>25</midi-program></midi-instrument></score-part></part-list><part id="P1"><measure><attributes><divisions>1</divisions>${meter}</attributes><note id="r"><rest/><duration>3</duration><voice>1</voice></note></measure></part></score-partwise>`);
    const result = (await (await createScoreEditor(document)).pasteClipboard(text, { ...target, offset: '0' }, undefined, 0)).document;
    const output = parseMidiPerformance(await exportScoreMidi(result));
    assert.deepEqual(performanceNotes(output).map(note => [note.pitch, note.channel]), [[60, 3]]);
    assert.ok(output.tracks.flatMap(track => track.events).some(event => event.kind === 'channel' && event.status === 0xc2 && event.data[0] === 24));
  }
});

test('one source lane preserves distinct percussion instrument references', async () => {
  const { importScoreDocument } = await import('../../src/score/document.js');
  const { parseMusicXml, child, childElements } = await import('../../src/score/xml.js');
  const source = importScoreDocument('<score-partwise><part-list><score-part id="S"><part-name>Kit</part-name><score-instrument id="kick"><instrument-name>Kick</instrument-name></score-instrument><score-instrument id="snare"><instrument-name>Snare</instrument-name></score-instrument><midi-instrument id="kick"><midi-channel>10</midi-channel><midi-unpitched>37</midi-unpitched></midi-instrument><midi-instrument id="snare"><midi-channel>10</midi-channel><midi-unpitched>39</midi-unpitched></midi-instrument></score-part></part-list><part id="S"><measure><attributes><divisions>1</divisions></attributes><note id="a"><unpitched><display-step>C</display-step><display-octave>5</display-octave></unpitched><duration>1</duration><instrument id="kick"/><voice>1</voice></note><note id="b"><unpitched><display-step>D</display-step><display-octave>5</display-octave></unpitched><duration>1</duration><instrument id="snare"/><voice>1</voice></note></measure></part></score-partwise>');
  const text = (await createScoreEditor(source)).prepareClipboard(['a', 'b'], 'a', 0).text;
  const result = await (await createScoreEditor(destination())).pasteClipboard(text, { ...target, offset: '0' }, undefined, 0);
  const xml = parseMusicXml(result.document.xml), parts = childElements(child(xml.documentElement!, 'part-list')!, 'score-part'), definitions = childElements(parts[0]!, 'midi-instrument');
  const ids = result.selection.map(id => child(xml.getElementById(id)!, 'instrument')!.getAttribute('id'));
  assert.equal(new Set(ids).size, 2);
  assert.deepEqual(ids.map(id => child(definitions.find(value => value.getAttribute('id') === id)!, 'midi-unpitched')!.textContent), ['37', '39']);
});

test('an explicit lane instrument chooses the matching XML playback route', async () => {
  const { importScoreDocument } = await import('../../src/score/document.js');
  const { exportScoreMidi } = await import('../../src/score/midi-export.js');
  const { parseMidiPerformance } = await import('../../src/score/midi-performance.js');
  const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 100 }, tracks: [[
    { type: 'noteOn', channel: 0, deltaTime: 0, noteNumber: 60, velocity: 90 }, { type: 'noteOff', channel: 0, deltaTime: 100, noteNumber: 60, velocity: 30 }, { type: 'endOfTrack', deltaTime: 0 },
  ]] }));
  const source = (await importMidiScore(bytes, { title: 'Source' })).document, id = inspectScoreDocument(source).notes.find(note => note.kind === 'pitched')!.id;
  const text = (await createScoreEditor(source)).prepareClipboard([id], id, 0).text;
  const doc = importScoreDocument('<score-partwise><part-list><score-part id="P1"><part-name>Pair</part-name><score-instrument id="piano"><instrument-name>Piano</instrument-name></score-instrument><score-instrument id="guitar"><instrument-name>Guitar</instrument-name></score-instrument><midi-instrument id="piano"><midi-channel>1</midi-channel><midi-program>1</midi-program></midi-instrument><midi-instrument id="guitar"><midi-channel>3</midi-channel><midi-program>25</midi-program></midi-instrument></score-part></part-list><part id="P1"><measure><attributes><divisions>1</divisions></attributes><note id="r"><rest/><duration>4</duration><voice>1</voice></note></measure></part></score-partwise>');
  const result = (await (await createScoreEditor(doc)).pasteClipboard(text, { ...target, offset: '0' }, [{ lane: 'lane-1', to: { partId: 'P1', voice: '1', staff: 1, instrumentId: 'guitar' } }], 0)).document;
  const output = parseMidiPerformance(await exportScoreMidi(result));
  assert.deepEqual(performanceNotes(output).map(note => note.channel), [3]);
  assert.ok(output.tracks.flatMap(track => track.events).some(event => event.kind === 'channel' && event.status === 0xc2 && event.data[0] === 24));
});

test('clipboard preserves sounding pitch across transposing parts and local namespace payload', async () => {
  const { importScoreDocument } = await import('../../src/score/document.js');
  const { parseMusicXml } = await import('../../src/score/xml.js');
  const source = importScoreDocument('<score-partwise xmlns:x="urn:payload"><part-list><score-part id="S"><part-name>Transposing</part-name></score-part></part-list><part id="S"><measure><attributes><divisions>1</divisions><transpose><diatonic>1</diatonic><chromatic>2</chromatic></transpose></attributes><note id="a"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><x:payload><!--keep--><?layout value?></x:payload></note></measure></part></score-partwise>');
  const text = (await createScoreEditor(source)).prepareClipboard(['a'], 'a', 0).text;
  const result = await (await createScoreEditor(destination())).pasteClipboard(text, { ...target, offset: '0' }, undefined, 0);
  const note = inspectScoreDocument(result.document).notes.find(value => value.id === result.selection[0])!;
  assert.equal(note.midiPitch, 62);
  const payload = parseMusicXml(result.document.xml).getElementById(note.id)!.getElementsByTagNameNS('urn:payload', 'payload')[0]!;
  assert.deepEqual(Array.from(payload.childNodes).map(value => value.nodeType), [8, 7]);
});

test('multiple source lanes require explicit mappings and retain the clicked anchor', async () => {
  const { importScoreDocument } = await import('../../src/score/document.js');
  const source = importScoreDocument('<score-partwise><part-list><score-part id="S1"><part-name>One</part-name></score-part><score-part id="S2"><part-name>Two</part-name></score-part></part-list><part id="S1"><measure><attributes><divisions>1</divisions></attributes><note id="a"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice></note></measure></part><part id="S2"><measure><attributes><divisions>1</divisions></attributes><note id="b"><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice></note></measure></part></score-partwise>');
  const dest = importScoreDocument('<score-partwise><part-list><score-part id="P1"><part-name>One</part-name></score-part><score-part id="P2"><part-name>Two</part-name></score-part></part-list><part id="P1"><measure><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note id="r1"><rest/><duration>4</duration><voice>1</voice></note></measure></part><part id="P2"><measure><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note id="r2"><rest/><duration>4</duration><voice>1</voice></note></measure></part></score-partwise>');
  const text = (await createScoreEditor(source)).prepareClipboard(['a', 'b'], 'b', 0).text;
  const editor = await createScoreEditor(dest), position = { partId: 'P2', measureIndex: 0, offset: '1', voice: '1', staff: 1 };
  await assert.rejects(async () => await editor.pasteClipboard(text, position, undefined, 0), /Map each source lane/u);
  const result = await editor.pasteClipboard(text, position, [{ lane: 'lane-1', to: { partId: 'P1', voice: '1', staff: 1 } }, { lane: 'lane-2', to: { partId: 'P2', voice: '1', staff: 1 } }], 0);
  const anchor = inspectScoreDocument(result.document).notes.find(note => note.id === result.selection[0])!;
  assert.equal(anchor.partId, 'P2'); assert.equal(anchor.midiPitch, 67); assert.equal(result.cursor!.partId, 'P2');
  assert.equal(inspectScoreDocument(result.document).notes.filter(note => note.kind === 'pitched').length, 2);
});

test('mixed PPQ fragment groups retain their native endpoints and share destination controls', async () => {
  const { exportScoreMidi } = await import('../../src/score/midi-export.js');
  const { parseMidiPerformance } = await import('../../src/score/midi-performance.js');
  const make = (ppq: number, pitch: number, duration: number, channel: number) => Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: ppq }, tracks: [[
    { type: 'controller', channel, deltaTime: 0, controllerType: 64, value: 127 }, { type: 'noteOn', channel, deltaTime: 0, noteNumber: pitch, velocity: 90 }, { type: 'noteOff', channel, deltaTime: duration, noteNumber: pitch, velocity: 30 }, { type: 'endOfTrack', deltaTime: ppq * 4 - duration },
  ]] }));
  const targetDoc = (await importMidiScore(make(480, 60, 480, 3), { title: 'Target' })).document;
  const triplet = (await importMidiScore(make(100, 64, 33, 0), { title: 'Triplet', grid: 'triplet' })).document;
  const other = (await importMidiScore(make(480, 67, 240, 1), { title: 'Other' })).document;
  const prepare = async (doc: typeof triplet) => { const id = inspectScoreDocument(doc).notes.find(note => note.kind === 'pitched')!.id; return (await createScoreEditor(doc)).prepareClipboard([id], id, 0).text; };
  const editor = await createScoreEditor(targetDoc), partId = inspectScoreDocument(targetDoc).parts[0]!.id;
  await editor.pasteClipboard(await prepare(triplet), { partId, measureIndex: 0, offset: '1', voice: '1', staff: 1 }, undefined, 0);
  const doc = (await editor.pasteClipboard(await prepare(other), { partId, measureIndex: 0, offset: '2', voice: '1', staff: 1 }, undefined, 1)).document;
  const output = parseMidiPerformance(await exportScoreMidi(doc));
  const actual = performanceNotes(output).map(note => [note.pitch, note.startTick / output.ticksPerQuarterNote, note.endTick / output.ticksPerQuarterNote, note.channel]).sort((a, b) => a[0]! - b[0]!);
  assert.deepEqual(actual, [[60, 0, 1, 4], [64, 1, 1.33, 4], [67, 2, 2.5, 4]]);
  assert.equal(doc.version, 2); if (doc.version === 2) assert.deepEqual(doc.groups.filter(group => group.kind === 'midi').map(group => group.kind === 'midi' ? group.performance.ticksPerQuarterNote : 0), [480, 100, 480]);
});

test('clipboard paste assigns a playable TAB string and preserves sounding pitch', async () => {
  const { importScoreDocument } = await import('../../src/score/document.js');
  const source = importScoreDocument('<score-partwise><part-list><score-part id="S"><part-name>Source</part-name></score-part></part-list><part id="S"><measure><attributes><divisions>1</divisions></attributes><note id="a"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice></note></measure></part></score-partwise>');
  const dest = importScoreDocument('<score-partwise><part-list><score-part id="P1"><part-name>TAB</part-name></score-part></part-list><part id="P1"><measure><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>TAB</sign></clef><staff-details><staff-lines>2</staff-lines><staff-tuning line="1"><tuning-step>C</tuning-step><tuning-octave>3</tuning-octave></staff-tuning><staff-tuning line="2"><tuning-step>G</tuning-step><tuning-octave>3</tuning-octave></staff-tuning></staff-details></attributes><note id="r"><rest/><duration>4</duration><voice>1</voice></note></measure></part></score-partwise>');
  const text = (await createScoreEditor(source)).prepareClipboard(['a'], 'a', 0).text;
  const pasted = await (await createScoreEditor(dest)).pasteClipboard(text, { ...target, offset: '0' }, undefined, 0);
  const note = inspectScoreDocument(pasted.document).notes.find(value => value.id === pasted.selection[0])!;
  assert.equal(note.midiPitch, 60); assert.ok(note.tab && note.tab.string >= 1 && note.tab.string <= 2 && note.tab.fret >= 0);
});

test('XML destination port, program and controller precede a pasted note at the same tick', async () => {
  const { importScoreDocument } = await import('../../src/score/document.js');
  const { exportScoreMidi } = await import('../../src/score/midi-export.js');
  const { parseMidiPerformance } = await import('../../src/score/midi-performance.js');
  const clip = (await importClipScore([{ pitch: 60, startTime: 0, duration: 1 }], { title: 'Source' })).document;
  const id = inspectScoreDocument(clip).notes.find(note => note.kind === 'pitched')!.id;
  const text = (await createScoreEditor(clip)).prepareClipboard([id], id, 0).text;
  const doc = importScoreDocument('<score-partwise><part-list><score-part id="P1"><part-name>Guitar</part-name><score-instrument id="g"><instrument-name>Guitar</instrument-name></score-instrument><midi-device port="3"/><midi-instrument id="g"><midi-channel>3</midi-channel><midi-program>25</midi-program></midi-instrument></score-part></part-list><part id="P1"><measure><attributes><divisions>1</divisions></attributes><direction><sound damper-pedal="yes"/></direction><note id="r"><rest/><duration>4</duration><voice>1</voice></note></measure></part></score-partwise>');
  const result = (await (await createScoreEditor(doc)).pasteClipboard(text, { ...target, offset: '0' }, undefined, 0)).document;
  const state = parseMidiPerformance(await exportScoreMidi(result));
  const track = state.tracks.find(t => t.events.some(e => e.kind === 'channel' && (e.status & 0xf0) === 0x90 && e.data[1]! > 0))!;
  const events = track.events.filter(e => e.tick === 0), on = events.findIndex(e => e.kind === 'channel' && (e.status & 0xf0) === 0x90 && e.data[1]! > 0);
  const control = [events.findIndex(e => e.kind === 'meta' && e.metaType === 0x21 && Buffer.from(e.dataBase64, 'base64')[0] === 2), events.findIndex(e => e.kind === 'channel' && e.status === 0xc2 && e.data[0] === 24), events.findIndex(e => e.kind === 'channel' && e.status === 0xb2 && e.data[0] === 64)];
  assert.ok(on >= 0 && control.every(index => index >= 0 && index < on));
});

test('MIDI destination ignores metadata before the effective port but rejects real route changes', async () => {
  const { exportScoreMidi } = await import('../../src/score/midi-export.js');
  const { parseMidiPerformance } = await import('../../src/score/midi-performance.js');
  const source = (await importClipScore([{ pitch: 64, startTime: 0, duration: 1 }], { title: 'Source' })).document;
  const id = inspectScoreDocument(source).notes.find(note => note.kind === 'pitched')!.id, text = (await createScoreEditor(source)).prepareClipboard([id], id, 0).text;
  const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[
    { type: 'trackName', deltaTime: 0, text: 'Guitar' }, { type: 'portPrefix', deltaTime: 0, port: 3 }, { type: 'programChange', deltaTime: 0, channel: 0, programNumber: 24 },
    { type: 'noteOn', deltaTime: 0, channel: 0, noteNumber: 60, velocity: 90 }, { type: 'noteOff', deltaTime: 480, channel: 0, noteNumber: 60, velocity: 64 }, { type: 'endOfTrack', deltaTime: 1440 },
  ]] }));
  const dest = (await importMidiScore(bytes, { title: 'Target' })).document, editor = await createScoreEditor(dest);
  const result = (await editor.pasteClipboard(text, { ...target, offset: '2' }, undefined, 0)).document;
  const output = parseMidiPerformance(await exportScoreMidi(result));
  const track = output.tracks.find(t => performanceNotes(output).some(n => n.trackId === t.id && n.pitch === 64))!;
  assert.ok(track.events.some(e => e.kind === 'meta' && e.metaType === 0x21 && Buffer.from(e.dataBase64, 'base64')[0] === 3));
});

test('pasting into a sixteen-track MIDI source preserves its original channel streams', async () => {
  const { exportScoreMidi } = await import('../../src/score/midi-export.js');
  const { parseMidiPerformance } = await import('../../src/score/midi-performance.js');
  const tracks = Array.from({ length: 16 }, (_, i) => [
    { type: 'noteOn' as const, channel: 0, deltaTime: 0, noteNumber: 48 + i, velocity: 90 }, { type: 'noteOff' as const, channel: 0, deltaTime: 480, noteNumber: 48 + i, velocity: 64 }, { type: 'endOfTrack' as const, deltaTime: 1440 },
  ]);
  const dest = (await importMidiScore(Uint8Array.from(writeMidi({ header: { format: 1, numTracks: 16, ticksPerBeat: 480 }, tracks })), { title: 'Target' })).document;
  const source = (await importClipScore([{ pitch: 72, startTime: 0, duration: 1 }], { title: 'Source' })).document;
  const id = inspectScoreDocument(source).notes.find(note => note.kind === 'pitched')!.id, editor = await createScoreEditor(dest);
  const result = (await editor.pasteClipboard((await createScoreEditor(source)).prepareClipboard([id], id, 0).text, { ...target, partId: inspectScoreDocument(dest).parts[0]!.id, offset: '2' }, undefined, 0)).document;
  const notes = performanceNotes(parseMidiPerformance(await exportScoreMidi(result)));
  assert.equal(notes.length, 17); assert.ok(notes.every(note => note.channel === 1));
});

test('part-routed export follows a MIDI destination port change', async () => {
  const { exportScoreMidi } = await import('../../src/score/midi-export.js');
  const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[
    { type: 'portPrefix', deltaTime: 0, port: 3 }, { type: 'noteOn', deltaTime: 0, channel: 0, noteNumber: 60, velocity: 90 }, { type: 'noteOff', deltaTime: 480, channel: 0, noteNumber: 60, velocity: 64 },
    { type: 'portPrefix', deltaTime: 0, port: 4 }, { type: 'noteOn', deltaTime: 480, channel: 0, noteNumber: 62, velocity: 90 }, { type: 'noteOff', deltaTime: 480, channel: 0, noteNumber: 62, velocity: 64 }, { type: 'endOfTrack', deltaTime: 480 },
  ]] }));
  const dest = (await importMidiScore(bytes, { title: 'Target' })).document, editor = await createScoreEditor(dest);
  const source = (await importClipScore([{ pitch: 64, startTime: 0, duration: 0.5 }], { title: 'Source' })).document, id = inspectScoreDocument(source).notes.find(note => note.kind === 'pitched')!.id;
  const pasted = (await editor.pasteClipboard((await createScoreEditor(source)).prepareClipboard([id], id, 0).text, { ...target, offset: '1' }, undefined, 0)).document;
  assert.deepEqual(playedPorts(await exportScoreMidi(pasted), 64), [4]);
});

test('merging a source preserves original MIDI control order before a simultaneous pasted note', async () => {
  const { exportScoreMidi } = await import('../../src/score/midi-export.js');
  const { parseMidiPerformance } = await import('../../src/score/midi-performance.js');
  const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[
    { type: 'trackName', deltaTime: 0, text: 'Original' }, { type: 'portPrefix', deltaTime: 0, port: 3 }, { type: 'programChange', deltaTime: 0, channel: 0, programNumber: 24 }, { type: 'controller', deltaTime: 0, channel: 0, controllerType: 64, value: 127 },
    { type: 'noteOn', deltaTime: 0, channel: 0, noteNumber: 60, velocity: 90 }, { type: 'noteOff', deltaTime: 480, channel: 0, noteNumber: 60, velocity: 64 }, { type: 'endOfTrack', deltaTime: 0 },
  ]] }));
  const dest = (await importMidiScore(bytes, { title: 'Target' })).document, source = (await importClipScore([{ pitch: 64, startTime: 0, duration: 1 }], { title: 'Source' })).document;
  const id = inspectScoreDocument(source).notes.find(note => note.kind === 'pitched')!.id, text = (await createScoreEditor(source)).prepareClipboard([id], id, 0).text;
  const result = (await (await createScoreEditor(dest)).pasteClipboard(text, { ...target, offset: '0', voice: '2' }, undefined, 0)).document;
  const state = parseMidiPerformance(await exportScoreMidi(result)), track = state.tracks.find(t => performanceNotes(state).some(n => n.trackId === t.id && n.pitch === 64))!;
  const events = track.events.filter(e => e.tick === 0), at = (predicate: (e: typeof events[number]) => boolean) => events.findIndex(predicate);
  const name = at(e => e.kind === 'meta' && e.metaType === 3), port = at(e => e.kind === 'meta' && e.metaType === 0x21 && Buffer.from(e.dataBase64, 'base64')[0] === 3), program = at(e => e.kind === 'channel' && e.status === 0xc0), pedal = at(e => e.kind === 'channel' && e.status === 0xb0 && e.data[0] === 64), original = at(e => e.kind === 'channel' && e.status === 0x90 && e.data[0] === 60), pasted = at(e => e.kind === 'channel' && e.status === 0x90 && e.data[0] === 64);
  assert.ok(name >= 0 && name < port && port < program && program < pedal && pedal < original && original < pasted);
});

test('pasted notes follow ports changed before another channel, SysEx, or a trailing prefix', async () => {
  const { exportScoreMidi } = await import('../../src/score/midi-export.js');
  const source = (await importClipScore([{ pitch: 64, startTime: 0, duration: 1 }], { title: 'Source' })).document;
  const id = inspectScoreDocument(source).notes.find(note => note.kind === 'pitched')!.id;
  const text = (await createScoreEditor(source)).prepareClipboard([id], id, 0).text;
  const endings = [
    [{ type: 'noteOn' as const, deltaTime: 0, channel: 1, noteNumber: 62, velocity: 90 }, { type: 'noteOff' as const, deltaTime: 480, channel: 1, noteNumber: 62, velocity: 64 }],
    [{ type: 'sysEx' as const, deltaTime: 0, data: [0x7d, 1, 0xf7] }],
    [],
  ];
  for (const ending of endings) {
    const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[
      { type: 'portPrefix', deltaTime: 0, port: 3 },
      { type: 'noteOn', deltaTime: 0, channel: 0, noteNumber: 60, velocity: 90 },
      { type: 'noteOff', deltaTime: 480, channel: 0, noteNumber: 60, velocity: 64 },
      { type: 'portPrefix', deltaTime: 0, port: 4 },
      ...ending, { type: 'endOfTrack', deltaTime: 960 },
    ]] }));
    const dest = (await importMidiScore(bytes, { title: 'Target' })).document;
    if (!dest.midi) throw new Error('Expected MIDI source.');
    const partId = dest.midi.parts.find(part => part.channel === 1)!.partId;
    const editor = await createScoreEditor(dest), result = (await editor.pasteClipboard(text, { partId, measureIndex: 0, offset: '2', voice: '1', staff: 1 }, undefined, 0)).document;
    assert.deepEqual(playedPorts(await exportScoreMidi(result), 64), [4]);
  }
});

test('port changes before the first source note still protect an earlier pasted note', async () => {
  const { exportScoreMidi } = await import('../../src/score/midi-export.js');
  const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[
    { type: 'trackName', deltaTime: 0, text: 'Target' },
    { type: 'portPrefix', deltaTime: 480, port: 4 },
    { type: 'portPrefix', deltaTime: 480, port: 3 },
    { type: 'noteOn', deltaTime: 0, channel: 0, noteNumber: 60, velocity: 90 },
    { type: 'noteOff', deltaTime: 480, channel: 0, noteNumber: 60, velocity: 64 },
    { type: 'endOfTrack', deltaTime: 480 },
  ]] }));
  const dest = (await importMidiScore(bytes, { title: 'Target' })).document;
  const source = (await importClipScore([{ pitch: 64, startTime: 0, duration: 0.5 }], { title: 'Source' })).document;
  const id = inspectScoreDocument(source).notes.find(note => note.kind === 'pitched')!.id, text = (await createScoreEditor(source)).prepareClipboard([id], id, 0).text;
  const result = (await (await createScoreEditor(dest)).pasteClipboard(text, { ...target, offset: '3/2' }, undefined, 0)).document;
  assert.deepEqual(playedPorts(await exportScoreMidi(result), 64), [4]);
});

test('multiple initial port declarations before playback use the final effective port', async () => {
  const { exportScoreMidi } = await import('../../src/score/midi-export.js');
  const { parseMidiPerformance } = await import('../../src/score/midi-performance.js');
  const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[
    { type: 'portPrefix', deltaTime: 0, port: 4 }, { type: 'trackName', deltaTime: 0, text: 'Target' }, { type: 'portPrefix', deltaTime: 0, port: 3 },
    { type: 'noteOn', deltaTime: 0, channel: 0, noteNumber: 60, velocity: 90 }, { type: 'noteOff', deltaTime: 480, channel: 0, noteNumber: 60, velocity: 64 }, { type: 'endOfTrack', deltaTime: 1440 },
  ]] }));
  const dest = (await importMidiScore(bytes, { title: 'Target' })).document;
  const source = (await importClipScore([{ pitch: 64, startTime: 0, duration: 1 }], { title: 'Source' })).document;
  const id = inspectScoreDocument(source).notes.find(note => note.kind === 'pitched')!.id, text = (await createScoreEditor(source)).prepareClipboard([id], id, 0).text;
  const result = (await (await createScoreEditor(dest)).pasteClipboard(text, { ...target, offset: '2' }, undefined, 0)).document;
  const state = parseMidiPerformance(await exportScoreMidi(result));
  const track = state.tracks.find(t => performanceNotes(state).some(n => n.trackId === t.id && n.pitch === 64))!;
  let port = 0, pastedPort = -1;
  for (const event of track.events) {
    if (event.kind === 'meta' && event.metaType === 0x21) port = Buffer.from(event.dataBase64, 'base64')[0]!;
    if (event.kind === 'channel' && (event.status & 0xf0) === 0x90 && event.data[0] === 64 && event.data[1]! > 0) pastedPort = port;
  }
  assert.equal(pastedPort, 3);
});

test('target port reflects the full chronological state including the initial interval', async () => {
  const { exportScoreMidi } = await import('../../src/score/midi-export.js');
  const { parseMidiPerformance } = await import('../../src/score/midi-performance.js');
  const source = (await importClipScore([{ pitch: 64, startTime: 0, duration: 0.25 }], { title: 'Source' })).document;
  const id = inspectScoreDocument(source).notes.find(note => note.kind === 'pitched')!.id, text = (await createScoreEditor(source)).prepareClipboard([id], id, 0).text;
  const endings = [
    [{ type: 'portPrefix' as const, deltaTime: 0, port: 3 }, { type: 'portPrefix' as const, deltaTime: 480, port: 0 }],
    [{ type: 'trackName' as const, deltaTime: 0, text: 'Target' }, { type: 'portPrefix' as const, deltaTime: 480, port: 3 }],
    [{ type: 'portPrefix' as const, deltaTime: 0, port: 3 }, { type: 'portPrefix' as const, deltaTime: 480, port: 4 }, { type: 'sysEx' as const, deltaTime: 0, data: [0x7d, 1, 0xf7] }, { type: 'portPrefix' as const, deltaTime: 0, port: 3 }],
  ];
  for (const prefix of endings) {
    const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[
      ...prefix, { type: 'noteOn', channel: 0, deltaTime: 0, noteNumber: 60, velocity: 90 }, { type: 'noteOff', channel: 0, deltaTime: 480, noteNumber: 60, velocity: 64 }, { type: 'endOfTrack', deltaTime: 960 },
    ]] }));
    const dest = (await importMidiScore(bytes, { title: 'Target' })).document;
    const editor = await createScoreEditor(dest), result = (await editor.pasteClipboard(text, { ...target, offset: '1/2' }, undefined, 0)).document;
    assert.deepEqual(playedPorts(await exportScoreMidi(result), 64), [prefix[0]!.type === 'portPrefix' ? 3 : 0]);
  }
  const stable = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[
    { type: 'portPrefix', deltaTime: 0, port: 3 }, { type: 'portPrefix', deltaTime: 480, port: 4 }, { type: 'portPrefix', deltaTime: 0, port: 3 },
    { type: 'noteOn', channel: 0, deltaTime: 0, noteNumber: 60, velocity: 90 }, { type: 'noteOff', channel: 0, deltaTime: 480, noteNumber: 60, velocity: 64 }, { type: 'endOfTrack', deltaTime: 960 },
  ]] }));
  const dest = (await importMidiScore(stable, { title: 'Target' })).document;
  const result = (await (await createScoreEditor(dest)).pasteClipboard(text, { ...target, offset: '1/2' }, undefined, 0)).document;
  const midi = parseMidiPerformance(await exportScoreMidi(result)), track = midi.tracks.find(value => performanceNotes(midi).some(note => note.trackId === value.id && note.pitch === 64))!;
  let port = 0, actual = -1;
  for (const event of track.events) {
    if (event.kind === 'meta' && event.metaType === 0x21) port = Buffer.from(event.dataBase64, 'base64')[0]!;
    if (event.kind === 'channel' && (event.status & 0xf0) === 0x90 && event.data[0] === 64 && event.data[1]! > 0) actual = port;
  }
  assert.equal(actual, 3);
});

test('unpitched fragment with a plain rest retains destination instrument and needs no rest mapping', async () => {
  const { importScoreDocument } = await import('../../src/score/document.js');
  const { inspectScoreClipboard } = await import('../../src/score/clipboard-inspect.js');
  const { parseMusicXml, child, childElements } = await import('../../src/score/xml.js');
  const source = importScoreDocument('<score-partwise><part-list><score-part id="P1"><part-name>Snare</part-name><score-instrument id="snare"><instrument-name>Snare</instrument-name></score-instrument><midi-instrument id="snare"><midi-channel>10</midi-channel><midi-unpitched>39</midi-unpitched></midi-instrument></score-part></part-list><part id="P1"><measure><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note id="hit"><unpitched><display-step>C</display-step><display-octave>4</display-octave></unpitched><duration>1</duration><voice>1</voice><type>quarter</type></note><note id="pause"><rest/><duration>1</duration><voice>1</voice><type>quarter</type></note></measure></part></score-partwise>');
  const dest = importScoreDocument('<score-partwise><part-list><score-part id="P2"><part-name>Kick</part-name><score-instrument id="kick"><instrument-name>Kick</instrument-name></score-instrument><midi-instrument id="kick"><midi-channel>10</midi-channel><midi-unpitched>36</midi-unpitched></midi-instrument></score-part></part-list><part id="P2"><measure><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note id="k"><unpitched><display-step>C</display-step><display-octave>4</display-octave></unpitched><duration>1</duration><voice>1</voice><type>quarter</type></note><note id="r"><rest/><duration>3</duration><voice>1</voice><type>half</type><dot/></note></measure></part></score-partwise>');
  const editor = await createScoreEditor(dest), text = (await createScoreEditor(source)).prepareClipboard(['hit', 'pause'], 'hit', 0).text;
  const target = { partId: 'P2', voice: '1', staff: 1, measureIndex: 0, offset: '1' };
  assert.equal(inspectScoreClipboard(dest, text, target).lanes[0]!.instrumentRequired, false);
  const pasted = await editor.pasteClipboard(text, target, undefined, 0);
  const xml = parseMusicXml(pasted.document.xml), notes = Array.from(xml.getElementsByTagName('note'));
  assert.equal(child(notes.find(note => note.getAttribute('id') === 'k')!, 'instrument')!.getAttribute('id'), 'kick');
  const inserted = notes.filter(note => pasted.selection.includes(note.getAttribute('id')!));
  assert.equal(inserted.filter(note => !!child(note, 'unpitched')).length, 1);
  assert.equal(inserted.filter(note => !!child(note, 'rest')).length, 1);
  const importedInstrument = child(inserted.find(note => !!child(note, 'unpitched'))!, 'instrument')!.getAttribute('id');
  assert.ok(importedInstrument && importedInstrument !== 'kick');
  const definitions = childElements(child(xml.documentElement!, 'part-list')!, 'score-part').flatMap(part => childElements(part, 'midi-instrument'));
  assert.equal(child(definitions.find(value => value.getAttribute('id') === 'kick')!, 'midi-unpitched')!.textContent, '36');
  assert.equal(child(definitions.find(value => value.getAttribute('id') === importedInstrument)!, 'midi-unpitched')!.textContent, '39');
});
