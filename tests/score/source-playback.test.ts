import { readFileSync } from 'node:fs';
import { backedScore } from './support/async-measures/performance.js';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import test from 'node:test';
import { writeMidi, type MidiEvent } from 'midi-file';
import { importClipScore } from '../../src/score/clip-source.js';
import { importMidiScore } from '../../src/score/midi.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { exportScoreMidi, projectXmlPlayback } from '../../src/score/midi-export.js';
import { projectLinkedClip } from '../../src/score/linked-clip-projection.js';
import { scorePerformanceView } from '../../src/score/performance-groups.js';
import { snapshotScoreDocument } from '../../src/score/snapshot.js';
import { parseMidiPerformance, performanceNotes } from '../../src/score/midi-performance.js';
import { parseMusicXml, serializeMusicXml, child, childElements, appendElement } from '../../src/score/xml.js';
import type { ScoreDocument } from '../../src/score/types.js';
import { noteValues, portSourceBytes } from './support/port-source.js';

const midi = (events: MidiEvent[], ppq = 480) => Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: ppq }, tracks: [events] }));
const sourceBytes = (prefix: MidiEvent[] = []) => midi([...prefix, { type: 'noteOn', deltaTime: 0, channel: 0, noteNumber: 60, velocity: 90 }, { type: 'noteOff', deltaTime: 480, channel: 0, noteNumber: 60, velocity: 40 }, { type: 'endOfTrack', deltaTime: 1440 }]);
async function sources() {
  return [(await importClipScore([{ pitch: 60, startTime: 0, duration: 1, velocity: 90, releaseVelocity: 40, probability: 0 }], { title: 'Clip', sourceEndBeat: 4 })).document,
    (await importMidiScore(sourceBytes(), { title: 'MIDI' })).document];
}
function modify(score: ScoreDocument, edit: (xml: ReturnType<typeof parseMusicXml>, measures: ReturnType<typeof childElements>) => void) {
  const xml = parseMusicXml(score.xml), measures = childElements(child(xml.documentElement!, 'part')!, 'measure');
  edit(xml, measures); return snapshotScoreDocument({ ...score, xml: serializeMusicXml(xml) });
}
function repeat(score: ScoreDocument, first = 0, last?: number) {
  return modify(score, (_xml, measures) => {
    const start = appendElement(measures[first]!, 'barline'); start.setAttribute('location', 'left'); appendElement(start, 'repeat').setAttribute('direction', 'forward');
    const stop = appendElement(measures[last ?? measures.length - 1]!, 'barline'); appendElement(stop, 'repeat').setAttribute('direction', 'backward');
  });
}
function sound(score: ScoreDocument, attributes: Record<string, string>) {
  return modify(score, (xml, measures) => { const value = xml.createElement('sound'); for (const [key, text] of Object.entries(attributes)) value.setAttribute(key, text); const first = measures[0]!, attrs = child(first, 'attributes'); first.insertBefore(value, attrs?.nextSibling ?? first.firstChild); });
}
function notes(bytes: Uint8Array) { const state = parseMidiPerformance(bytes); return performanceNotes(state).map(note => [note.pitch, note.startTick / state.ticksPerQuarterNote, note.endTick / state.ticksPerQuarterNote, note.velocity, note.releaseVelocity]); }
function controls(bytes: Uint8Array) {
  const state = parseMidiPerformance(bytes), result: number[][] = [];
  for (const track of state.tracks) { let port = 0; for (const event of track.events) {
    if (event.kind === 'meta' && event.metaType === 0x21) port = Buffer.from(event.dataBase64, 'base64')[0]!;
    if (event.kind === 'channel' && (event.status & 0xf0) === 0xb0) result.push([event.tick / state.ticksPerQuarterNote, port, event.status & 15, ...event.data]);
  } }
  return result;
}

test('standard repeats share playback across legacy, grouped, edited, and unbound sources', async () => {
  for (const source of await sources()) {
    const repeated = repeat(source), before = JSON.stringify(repeated), id = inspectScoreDocument(repeated).notes.find(note => note.kind === 'pitched')!.id;
    const variants = [repeated, scorePerformanceView(repeated), (await (await createScoreEditor(repeated)).apply([{ type: 'set-lyric', noteId: id, verse: '1', text: 'la' }], 0)).document];
    for (const score of variants) assert.deepEqual(notes(await exportScoreMidi(score)), [[60, 0, 1, 90, 40], [60, 4, 5, 90, 40]]);
    assert.deepEqual(notes(await exportScoreMidi(importScoreDocument(repeated.xml))), [[60, 0, 1, 80, 64], [60, 4, 5, 80, 64]]);
    assert.equal(JSON.stringify(repeated), before);
  }
});
test('all bound parts receive author pedal and absolute dynamics while source fields remain intact', async () => {
  for (const source of await sources()) {
    const score = sound(repeat(source), { 'damper-pedal': 'yes', dynamics: '50' }), before = JSON.stringify(score);
    assert.deepEqual(notes(await exportScoreMidi(score)), [[60, 0, 1, 45, 40], [60, 4, 5, 45, 40]]);
    assert.deepEqual(controls(await exportScoreMidi(score)), [[0, 0, 0, 64, 127], [4, 0, 0, 64, 127]]);
    const explicit = modify(score, (_xml, measures) => { const note = childElements(measures[0]!, 'note').find(note => !!child(note, 'pitch'))!; note.setAttribute('dynamics', '20'); note.setAttribute('end-dynamics', '30'); });
    assert.deepEqual(notes(await exportScoreMidi(explicit)), [[60, 0, 1, 18, 27], [60, 4, 5, 18, 27]]);
    assert.equal(JSON.stringify(score), before);
  }
});
test('same-time raw and author controllers conflict with part and measure diagnostics; later changes remain ordered', async () => {
  const raw = (await importMidiScore(sourceBytes([{ type: 'controller', deltaTime: 0, channel: 0, controllerType: 64, value: 0 }]), { title: 'Control' })).document;
  await assert.rejects(exportScoreMidi(sound(raw, { 'damper-pedal': 'yes' })), /Part .*\(P1\), measure 1, control .*conflict/u);
  const later = modify(raw, (_xml, measures) => { const direction = appendElement(measures[0]!, 'direction'), offset = appendElement(direction, 'offset', '1'); offset.setAttribute('sound', 'yes'); appendElement(direction, 'sound').setAttribute('damper-pedal', 'yes'); });
  const values = controls(await exportScoreMidi(later)); assert.equal(values.length, 2); assert.equal(values[0]!.at(-1), 0); assert.equal(values[1]!.at(-1), 127); assert.ok(values[1]![0]! > values[0]![0]!);
});
test('complete source ties survive consecutive measures and restart only across the backward jump', async () => {
  const score = (await importClipScore([{ pitch: 60, startTime: 0, duration: 10, velocity: 91, releaseVelocity: 41 }], { title: 'Held', sourceEndBeat: 12 })).document;
  assert.deepEqual(notes(await exportScoreMidi(repeat(score, 1, 1))), [[60, 0, 8, 91, 41], [60, 8, 14, 91, 41]]);
});
test('raw control state is restored at a backward entry and original trailing events remain reachable', async () => {
  const bytes = midi([{ type: 'noteOn', deltaTime: 0, channel: 0, noteNumber: 60, velocity: 90 }, { type: 'controller', deltaTime: 480, channel: 0, controllerType: 64, value: 127 }, { type: 'noteOff', deltaTime: 0, channel: 0, noteNumber: 60, velocity: 40 }, { type: 'endOfTrack', deltaTime: 1440 }]);
  const score = (await importMidiScore(bytes, { title: 'Pedal' })).document;
  assert.deepEqual(controls(await exportScoreMidi(repeat(score))), [[1, 0, 0, 64, 127], [4, 0, 0, 64, 0], [5, 0, 0, 64, 127]]);
});
test('same-tick dynamic ports retain raw message order and exact original writer output', async () => {
  for (const prefix of [false, true]) {
    const port: MidiEvent = { type: 'portPrefix', deltaTime: 0, port: 3 }, on: MidiEvent = { type: 'noteOn', deltaTime: 0, channel: 0, noteNumber: 60, velocity: 90 };
    const bytes = midi([...(prefix ? [port, on] : [on, port]), { type: 'controller', deltaTime: 0, channel: 0, controllerType: 1, value: 44 }, ...(!prefix ? [{ type: 'portPrefix' as const, deltaTime: 480, port: 0 }] : []), { type: 'noteOff', deltaTime: prefix ? 480 : 0, channel: 0, noteNumber: 60, velocity: 40 }, { type: 'endOfTrack', deltaTime: 0 }]);
    const score = (await importMidiScore(bytes, { title: 'Ports' })).document;
    assert.deepEqual(await exportScoreMidi(score), bytes);
  }
});
test('raw note pairing uses the effective port even for overlapping same-pitch messages', async () => {
  const bytes = midi([{ type: 'noteOn', deltaTime: 0, channel: 0, noteNumber: 60, velocity: 70 }, { type: 'portPrefix', deltaTime: 0, port: 1 }, { type: 'noteOn', deltaTime: 1, channel: 0, noteNumber: 60, velocity: 90 }, { type: 'noteOff', deltaTime: 1, channel: 0, noteNumber: 60, velocity: 40 }, { type: 'portPrefix', deltaTime: 0, port: 0 }, { type: 'noteOff', deltaTime: 1, channel: 0, noteNumber: 60, velocity: 30 }, { type: 'endOfTrack', deltaTime: 0 }], 100);
  assert.deepEqual(notes(bytes), [[60, 0.01, 0.02, 90, 40], [60, 0, 0.03, 70, 30]]);
  const score = (await importMidiScore(bytes, { title: 'Ports', grid: '1/16' })).document;
  assert.deepEqual(await exportScoreMidi(score), bytes);
});
test('repeat traversal preserves v2 endpoint routes through source projection and actual MIDI encoding', async () => {
  const initial = (await importMidiScore(portSourceBytes(), { title: 'Ports', grid: '1/16' })).document;
  const note = inspectScoreDocument(initial).notes.find(value => value.midiPitch === 60)!;
  const moved = (await (await createScoreEditor(initial)).apply([{ type: 'transform-events', mode: 'move', noteIds: [note.id], anchorNoteId: note.id,
    target: { partId: note.partId, sharedAt: '7/4' } }], 0)).document;
  const output = parseMidiPerformance(await exportScoreMidi(repeat(moved, 0, 0)));
  assert.deepEqual(noteValues(output).map(value => [value.pitch, value.startTick, value.endTick, value.port, value.velocity, value.releaseVelocity]), [
    [60, 840, 1080, 3, 91, 37], [67, 1200, 1320, 4, 82, 44],
    [60, 2760, 3000, 3, 91, 37], [67, 3120, 3240, 4, 82, 44],
  ]);
});
test('unknown device state passes unchanged in order and rejects an actual backward-state restoration', async () => {
  const bytes = sourceBytes([{ type: 'sysEx', deltaTime: 0, data: [0x7d, 1, 0xf7] }]), score = (await importMidiScore(bytes, { title: 'Opaque' })).document;
  assert.deepEqual(await exportScoreMidi(score), bytes);
  await assert.rejects(exportScoreMidi(repeat(score)), /Source .*beat 0.*opaque MIDI device state/u);
});
test('unsupported playback attributes report the same source position for every backing form', async () => {
  for (const source of await sources()) for (const attribute of ['pizzicato', 'pan', 'elevation']) {
    const changed = sound(source, { [attribute]: 'yes' }), variants = [changed, scorePerformanceView(changed), importScoreDocument(changed.xml)];
    for (const score of variants) await assert.rejects(exportScoreMidi(score), /measure 1: MIDI export cannot render .*Export MusicXML/u);
  }
});
test('linked sources keep one full identity while ambiguous unbound repeated occurrences offer MIDI export', async () => {
  const source = (await sources())[0]!, grouped = scorePerformanceView(repeat(source));
  const group = grouped.groups[0]!; if (group.kind !== 'clip') throw new Error('Clip expected');
  assert.deepEqual(await projectLinkedClip(grouped, group.id, 'P1'), group.sources);
  const pure = importScoreDocument(grouped.xml), xmlNotes = await projectXmlPlayback(pure, 'P1', new Set());
  assert.deepEqual(xmlNotes.map(note => [note.start.toFraction(), note.end.toFraction()]), [['0', '1'], ['4', '5']]);
  const withUnbound = scorePerformanceView(pure); withUnbound.groups.push({ ...group, sources: [], endpointResiduals: [] }); withUnbound.defaults = [{ partId: 'P1', groupId: group.id }];
  await assert.rejects(projectLinkedClip(withUnbound, group.id, 'P1'), /multiple occurrences.*Export MIDI/u);
});

test('author pedal follows bound notes through same-tick and later port changes', async () => {
  const bytes = midi([{ type: 'noteOn', deltaTime: 0, channel: 0, noteNumber: 60, velocity: 90 }, { type: 'portPrefix', deltaTime: 0, port: 3 }, { type: 'portPrefix', deltaTime: 480, port: 0 }, { type: 'noteOff', deltaTime: 0, channel: 0, noteNumber: 60, velocity: 40 }, { type: 'portPrefix', deltaTime: 0, port: 3 }, { type: 'noteOn', deltaTime: 0, channel: 0, noteNumber: 62, velocity: 80 }, { type: 'noteOff', deltaTime: 480, channel: 0, noteNumber: 62, velocity: 30 }, { type: 'endOfTrack', deltaTime: 960 }]);
  const source = (await importMidiScore(bytes, { title: 'Routes' })).document;
  assert.deepEqual(controls(await exportScoreMidi(sound(source, { 'damper-pedal': 'yes' }))), [[0, 0, 0, 64, 127], [1, 3, 0, 64, 127]]);
});
test('conditional note playback and dynamics use the actual repeat pass for every source', async () => {
  for (const source of await sources()) {
    const score = modify(sound(repeat(source), { dynamics: '50', 'time-only': '2' }), (_xml, measures) => childElements(measures[0]!, 'note').find(note => !!child(note, 'pitch'))!.setAttribute('time-only', '2'));
    assert.deepEqual(notes(await exportScoreMidi(score)), [[60, 4, 5, 45, 40]]);
  }
});
test('bound expansion remains within the decoded MIDI note capacity and services cancellation', async () => {
  const source = modify(repeat((await sources())[0]!), (_xml, measures) => child(childElements(measures[0]!, 'barline').find(barline => child(barline, 'repeat')?.getAttribute('direction') === 'backward')!, 'repeat')!.setAttribute('times', '5000'));
  await assert.rejects(exportScoreMidi(source), /4096/u);
  const abort = new AbortController(), pending = exportScoreMidi(source, { signal: abort.signal });
  setImmediate(() => abort.abort()); await assert.rejects(pending, { name: 'AbortError' });
});


test('expanded canonical rests define the endpoint while unchanged MIDI keeps its original short EOT', async () => {
  for (const source of await sources()) {
    for (const score of [repeat(source), importScoreDocument(repeat(source).xml)]) {
      const state = parseMidiPerformance(await exportScoreMidi(score));
      assert.equal(Math.max(...state.tracks.flatMap(track => track.events).map(event => event.tick)) / state.ticksPerQuarterNote, 8);
    }
  }
  const bytes = midi([{ type: 'noteOn', deltaTime: 0, channel: 0, noteNumber: 60, velocity: 90 }, { type: 'noteOff', deltaTime: 480, channel: 0, noteNumber: 60, velocity: 40 }, { type: 'endOfTrack', deltaTime: 0 }]);
  const score = (await importMidiScore(bytes, { title: 'Short raw end' })).document;
  assert.deepEqual(await exportScoreMidi(score), bytes);
  const state = parseMidiPerformance(await exportScoreMidi(repeat(score)));
  assert.equal(Math.max(...state.tracks.flatMap(track => track.events).map(event => event.tick)) / state.ticksPerQuarterNote, 8);
});


test('unbound grace timing moves the backed neighbor in the common performance without changing its source', async () => {
  const source = scorePerformanceView((await sources())[0]!), original = JSON.stringify(source);
  const score = modify(source, (xml, measures) => {
    const first = childElements(measures[0]!, 'note').find(note => !!child(note, 'pitch'))!;
    const grace = xml.createElement('note'); grace.setAttribute('id', 'added-grace'); appendElement(grace, 'grace'); const pitch = appendElement(grace, 'pitch'); appendElement(pitch, 'step', 'D'); appendElement(pitch, 'octave', '4'); appendElement(grace, 'type', 'eighth');
    measures[0]!.insertBefore(grace, first);
  });
  assert.deepEqual(notes(await exportScoreMidi(score)).sort((a, b) => a[0]! - b[0]!), [[60, 0.125, 1, 90, 40], [62, 0, 0.125, 80, 64]]);
  assert.equal(JSON.stringify(source), original);
});


test('asynchronous alternate endings expand backed events with exact residuals and truncate the skipped ending', async () => {
  const xml = readFileSync(new URL('./support/async-measures/ending9.musicxml', import.meta.url), 'utf8').replace(/<time>.*?<\/time>/gu, '');
  for (const kind of ['clip', 'midi'] as const) {
    const score = backedScore(xml, kind), before = JSON.stringify(score), played = notes(await exportScoreMidi(score));
    assert.deepEqual(played.filter(note => note[0] === 60).map(note => note.slice(1, 3)), [[0.01, 4.02], [4.01, 8.02], [8.01, 12], [12.01, 16.02], [16.01, 20.02], [20.01, 21]]);
    assert.deepEqual(played.filter(note => note[0] === 62).map(note => note[1]), [0.01, 3.01, 6.01, 9.01, 12.01, 15.01, 18.01]);
    assert.ok(played.every(note => note[3] === 87 && note[4] === 43));
    assert.equal(JSON.stringify(score), before);
  }
});
test('zero-duration repeat owners retain authored control order around backed notes', async () => {
  const xml = readFileSync(new URL('./support/async-measures/zero-repeat.musicxml', import.meta.url), 'utf8').replace(/<note id="g">.*?<\/note>/u, '<sound damper-pedal="yes"/>');
  for (const kind of ['clip', 'midi'] as const) {
    const score = backedScore(xml, kind), played = notes(await exportScoreMidi(score));
    assert.deepEqual(played, [[60, 0.01, 4, 87, 43], [60, 4.01, 8.02, 87, 43]]);
    const pedal = controls(await exportScoreMidi(score)).filter(event => event[3] === 64 && event[4] === 127);
    assert.ok(pedal.some(event => event[0] === 4)); assert.ok(pedal.some(event => event[0] === 8));
  }
});


test('shared grace make-time shifts precise source endpoints once', async () => {
  const source = scorePerformanceView((await importClipScore([{ pitch: 60, startTime: 0.01, duration: 0.99, velocity: 90, releaseVelocity: 40 }], { title: 'Residual', sourceEndBeat: 4, grid: '1/16' })).document);
  const score = modify(source, (xml, measures) => {
    const first = childElements(measures[0]!, 'note').find(note => !!child(note, 'pitch'))!;
    const note = xml.createElement('note'); note.setAttribute('id', 'made-grace'); const grace = appendElement(note, 'grace');
    grace.setAttribute('make-time', String(Number(child(child(measures[0]!, 'attributes')!, 'divisions')!.textContent) / 2));
    const pitch = appendElement(note, 'pitch'); appendElement(pitch, 'step', 'D'); appendElement(pitch, 'octave', '4'); appendElement(note, 'type', 'eighth'); measures[0]!.insertBefore(note, first);
  });
  assert.deepEqual(notes(await exportScoreMidi(score)).sort((a, b) => a[0]! - b[0]!), [[60, 0.51, 1.5, 90, 40], [62, 0, 0.5, 80, 64]]);
});


test('restored author tempo remains the same effective map owner on an interior repeat', async () => {
  const source = (await importClipScore([{ pitch: 60, startTime: 0, duration: 1 }, { pitch: 64, startTime: 4, duration: 1 }], { title: 'Interior repeat', sourceEndBeat: 8 })).document;
  const score = modify(sound(repeat(source, 1, 1), { tempo: '60' }), (xml, measures) => {
    const control = xml.createElement('sound'); control.setAttribute('tempo', '120');
    const division = Number(child(child(measures[0]!, 'attributes')!, 'divisions')!.textContent); appendElement(control, 'offset', String(2 * division));
    measures[1]!.insertBefore(control, measures[1]!.firstChild);
  });
  const state = parseMidiPerformance(await exportScoreMidi(score));
  assert.deepEqual(state.tracks.flatMap(track => track.events).filter(event => event.kind === 'meta' && event.metaType === 0x51).map(event => [event.tick / state.ticksPerQuarterNote, event.kind === 'meta' ? Buffer.from(event.dataBase64, 'base64').readUIntBE(0, 3) : 0]), [[0, 1000000], [6, 500000], [8, 1000000], [10, 500000]]);
});

test('a complete tied event keeps one logical identity across a jump into its later segment', async () => {
  const source = (await importClipScore([{ pitch: 60, startTime: 0, duration: 10 }], { title: 'Tie identity', sourceEndBeat: 12 })).document;
  const score = scorePerformanceView(importScoreDocument(repeat(source, 1, 1).xml));
  score.groups.push({ id: 'target', kind: 'clip', sources: [], sourceOrigin: '0', endpointResiduals: [] });
  score.defaults = [{ partId: 'P1', groupId: 'target' }];
  const played = await projectXmlPlayback(score, 'P1', new Set());
  assert.deepEqual(played.map(note => [note.start.toFraction(), note.end.toFraction()]), [['0', '8'], ['8', '14']]);
  assert.equal(new Set(played.map(note => note.logicalId)).size, 1);
  await assert.rejects(projectLinkedClip(score, 'target', 'P1'), /multiple occurrences.*Export MIDI/u);
  const onlySecond = modify(score, (_xml, measures) => { for (const measure of measures) for (const note of childElements(measure, 'note')) if (child(note, 'pitch')) note.setAttribute('time-only', '2'); });
  const once = await projectLinkedClip(onlySecond, 'target', 'P1');
  assert.equal(once.length, 1); assert.deepEqual([once[0]!.startTime, once[0]!.duration], [8, 6]);
});
test('a backward jump restores the established MIDI default before the first explicit tempo', async () => {
  const bytes = midi([{ type: 'noteOn', deltaTime: 0, channel: 0, noteNumber: 60, velocity: 90 }, { type: 'setTempo', deltaTime: 480, microsecondsPerBeat: 1000000 }, { type: 'noteOff', deltaTime: 0, channel: 0, noteNumber: 60, velocity: 40 }, { type: 'endOfTrack', deltaTime: 1440 }]);
  const state = parseMidiPerformance(await exportScoreMidi(repeat((await importMidiScore(bytes, { title: 'Default tempo' })).document)));
  assert.deepEqual(state.tracks.flatMap(track => track.events).filter(event => event.kind === 'meta' && event.metaType === 0x51).map(event => [event.tick / state.ticksPerQuarterNote, event.kind === 'meta' ? Buffer.from(event.dataBase64, 'base64').readUIntBE(0, 3) : 0]), [[1, 1000000], [4, 500000], [5, 1000000]]);
});

test('pass-aware tie playback preserves shared continuation provenance across different starts', async () => {
  const { indexMusicXml } = await import('../../src/score/index.js');
  const { indexScoreTies } = await import('../../src/score/ties.js');
  const xml = readFileSync(new URL('./support/midi-export/pass-ties.musicxml', import.meta.url), 'utf8');
  const score = scorePerformanceView(importScoreDocument(xml));
  score.groups.push({ id: 'empty', kind: 'clip', sources: [], sourceOrigin: '0', endpointResiduals: [] });
  const staticTies = indexScoreTies(indexMusicXml(parseMusicXml(score.xml)).notes.values());
  assert.deepEqual([...staticTies.ambiguous].sort(), ['a', 'b', 'c']);
  const played = await projectXmlPlayback(score, 'P', new Set());
  assert.deepEqual(played.map(note => [note.start.toFraction(), note.end.toFraction()]), [['0', '2'], ['2', '4']]);
  assert.deepEqual(played.map(note => [...note.sourceNoteIds].sort()), [['a', 'c'], ['b', 'c']]);
  assert.deepEqual(notes(await exportScoreMidi(score)), [[60, 0, 2, 80, 64], [60, 2, 4, 80, 64]]);
});

test('complete source ownership uses effective sounding context before ending jumps clip its segments', async () => {
  const { sourceContextScore } = await import('./support/playback-source-context.js');
  for (const mode of ['none', 'note', 'rounded', 'direction', 'pass', 'cue'] as const) {
    const score = sourceContextScore(mode), original = JSON.stringify(score), played = await projectXmlPlayback(score, 'P', new Set());
    assert.deepEqual(played.map(note => [note.pitch, note.start.toFraction(), note.end.toFraction()]), [[60, '4', '8'], [60, '12', '16']], mode);
    assert.deepEqual(played.map(note => [...note.sourceNoteIds].sort()), [['b', 'c'], ['b', 'c']], mode);
    assert.ok(played.every(note => note.sourceComplete), mode);
    assert.equal(JSON.stringify(score), original);
  }
});
test('unresolved complete source context remains uncertain even when navigation plays only one branch', async () => {
  const { sourceContextScore } = await import('./support/playback-source-context.js');
  const played = await projectXmlPlayback(sourceContextScore('conditional-direction'), 'P', new Set());
  assert.deepEqual(played.map(note => [note.start.toFraction(), note.end.toFraction()]), [['4', '8'], ['12', '16']]);
  assert.equal(played[0]!.sourceComplete, true); assert.equal(played[1]!.sourceComplete, false);
  assert.deepEqual([...played[1]!.sourceNoteIds].sort(), ['a', 'b', 'c']);
});

const noteDiagnosticCases = [
  { name: 'pizzicato', attributes: 'pizzicato="yes"', error: 'MIDI export does not yet interpret explicit note playback techniques.' },
  { name: 'play element', content: '<play><mute>on</mute></play>', error: 'MIDI export does not yet interpret explicit note playback techniques.' },
  { name: 'unmapped percussion', pitch: '<unpitched><display-step>C</display-step><display-octave>4</display-octave></unpitched>', error: 'Unpitched notes require an explicit MIDI instrument note mapping.' },
  { name: 'fractional pitch', pitch: '<pitch><step>C</step><alter>0.5</alter><octave>4</octave></pitch>', error: 'MIDI export cannot represent this sounding MIDI pitch.' },
  { name: 'out of range pitch', pitch: '<pitch><step>B</step><octave>9</octave></pitch>', error: 'MIDI export cannot represent this sounding MIDI pitch.' },
  { name: 'nonfinite attack dynamic', attributes: 'dynamics="NaN"', error: 'MIDI export requires a finite dynamic.' },
  { name: 'nonfinite release dynamic', attributes: 'end-dynamics="Infinity"', error: 'MIDI export requires a finite dynamic.' },
];
for (const example of noteDiagnosticCases) for (const path of ['excluded-pass', 'skipped-ending', 'active-pass', 'active-ending'] as const) {
  test(`note diagnostics follow actual occurrences: ${example.name}, ${path}`, async () => {
    const active = path.startsWith('active'), ending = path.endsWith('ending');
    const note = `<note id="silent-pass" ${example.attributes ?? ''} ${ending ? '' : `time-only="${active ? 1 : 2}"`}>${example.pitch ?? '<pitch><step>C</step><octave>4</octave></pitch>'}<duration>1</duration>${example.content ?? ''}</note>`;
    const sounding = '<note id="sounding"><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration></note>';
    const body = ending
      ? `<measure number="1"><attributes><divisions>1</divisions></attributes><barline location="left"><repeat direction="forward"/></barline><note><rest/><duration>1</duration></note></measure><measure number="2"><barline location="left"><ending number="1" type="start"/></barline>${sounding}<barline location="right"><ending number="1" type="stop"/><repeat direction="backward"/></barline></measure><measure number="3"><barline location="left"><ending number="${active ? 2 : 3}" type="start"/></barline>${note}<barline location="right"><ending number="${active ? 2 : 3}" type="stop"/></barline></measure>`
      : `<measure number="1"><attributes><divisions>1</divisions></attributes>${note}${sounding}</measure>`;
    const pure = importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>P</part-name></score-part></part-list><part id="P">${body}</part></score-partwise>`);
    const grouped = scorePerformanceView(pure);
    grouped.groups.push({ id: 'target', kind: 'clip', sources: [], sourceOrigin: '0', endpointResiduals: [] }); grouped.defaults = [{ partId: 'P', groupId: 'target' }];
    const original = JSON.stringify([pure, grouped]);
    for (const document of [pure, grouped]) {
      if (active) await assert.rejects(exportScoreMidi(document), { name: 'ScoreError', code: 'unsupported-musicxml', message: example.error });
      else assert.deepEqual(notes(await exportScoreMidi(document)), [[62, 1, 2, 80, 64]]);
    }
    if (active) await assert.rejects(projectLinkedClip(grouped, 'target', 'P'), { name: 'ScoreError', code: 'unsupported-musicxml', message: example.error });
    else assert.deepEqual((await projectLinkedClip(grouped, 'target', 'P')).map(note => [note.pitch, note.startTime, note.duration, note.velocity]), [[62, 1, 1, 80]]);
    assert.equal(JSON.stringify([pure, grouped]), original);
  });
}

test('unvisited tied endpoints retain known ownership and defer only occurrence diagnostics', async () => {
  const { sourceContextScore } = await import('./support/playback-source-context.js');
  for (const mode of ['plain', 'technique', 'release', 'unknown-dynamic', 'unknown-pitch'] as const) {
    const score = sourceContextScore('none'), xml = parseMusicXml(score.xml), tail = xml.getElementById('c')!, measure = tail.parentNode as import('@xmldom/xmldom').Element;
    for (const barline of childElements(measure, 'barline')) child(barline, 'ending')!.setAttribute('number', '3');
    if (mode === 'technique') tail.setAttribute('pizzicato', 'yes');
    if (mode === 'release') tail.setAttribute('end-dynamics', 'Infinity');
    if (mode === 'unknown-dynamic' || mode === 'unknown-pitch') {
      const alternative = tail.cloneNode(true) as import('@xmldom/xmldom').Element; alternative.setAttribute('id', 'd');
      if (mode === 'unknown-dynamic') alternative.setAttribute('dynamics', 'NaN');
      else { alternative.removeChild(child(alternative, 'pitch')!); const unpitched = appendElement(alternative, 'unpitched'); appendElement(unpitched, 'display-step', 'C'); appendElement(unpitched, 'display-octave', '4'); }
      const backup = xml.createElement('backup'); appendElement(backup, 'duration', '4'); measure.insertBefore(backup, tail.nextSibling); measure.insertBefore(alternative, backup.nextSibling);
    }
    score.xml = importScoreDocument(serializeMusicXml(xml)).xml;
    const original = JSON.stringify(score), played = await projectXmlPlayback(score, 'P', new Set());
    assert.deepEqual(notes(await exportScoreMidi(score)), [[60, 4, 8, 80, 64]], mode);
    assert.equal(played.length, 1, mode);
    assert.ok(played[0]!.sourceNoteIds.has('b') && played[0]!.sourceNoteIds.has('c'), mode);
    const known = !mode.startsWith('unknown');
    assert.equal(played[0]!.sourceComplete, known, mode);
    if (known) assert.deepEqual((await projectLinkedClip(score, 'target', 'P')).map(note => [note.pitch, note.startTime, note.duration]), [[60, 4, 4]], mode);
    else await assert.rejects(projectLinkedClip(score, 'target', 'P'), /ambiguous tie source.*Export MIDI/u, mode);
    assert.equal(JSON.stringify(score), original, mode);
  }
});
