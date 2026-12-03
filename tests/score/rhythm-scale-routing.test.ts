import assert from 'node:assert/strict';
import test from 'node:test';
import { writeMidi, type MidiEvent } from 'midi-file';
import { createScoreEditor } from '../../src/score/editor.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { importMidiScore } from '../../src/score/midi.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { parseMidiPerformance, performanceNotes } from '../../src/score/midi-performance.js';
import { indexMusicXml, type IndexedScoreNote } from '../../src/score/index.js';
import { appendOrderedNoteChild } from '../../src/score/score-xml-structure.js';
import { childElements, parseMusicXml, serializeMusicXml } from '../../src/score/xml.js';
import { snapshotScoreDocument } from '../../src/score/snapshot.js';
import type { ScoreDocument, ScoreRhythmScale } from '../../src/score/types.js';

async function heard(doc: ScoreDocument) {
  const file = parseMidiPerformance(await exportScoreMidi(doc)), ppq = file.ticksPerQuarterNote;
  return performanceNotes(file).sort((a, b) => a.pitch - b.pitch).map(n => [n.pitch, n.channel, n.port, n.startTick / ppq, n.endTick / ppq]);
}
const scale = (ids: string[], factor: ScoreRhythmScale['factor'] = 'double'): ScoreRhythmScale => ({ type: 'scale-rhythm', noteIds: ids, factor });
function midi(ppq: number, track: MidiEvent[]) {
  return Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: ppq }, tracks: [track] }));
}
async function mono(ppq: number, pitch: number, port: number, change?: number) {
  const track: MidiEvent[] = [{ type: 'portPrefix', deltaTime: 0, port }, { type: 'noteOn', deltaTime: 0, channel: 5, noteNumber: pitch, velocity: 80 },
  { type: 'noteOff', deltaTime: ppq / 2, channel: 5, noteNumber: pitch, velocity: 35 }];
  if (change !== undefined) track.push({ type: 'portPrefix', deltaTime: ppq * 1.5, port: change });
  track.push({ type: 'endOfTrack', deltaTime: ppq * 4 });
  return (await importMidiScore(midi(ppq, track), { title: 'Receiver', grid: '1/16' })).document;
}
for (const kind of ['midi', 'clip'] as const) {
  test(kind + ' clipboard notes keep the receiving port across a scale or reject before losing existing redo', async () => {
    const source = kind === 'midi' ? await mono(96, 66, 9) : (await importClipScore([{ pitch: 66, startTime: 0, duration: .5 }], { title: 'Source', grid: '1/16' })).document;
    const sourceEditor = await createScoreEditor(source), sourceId = inspectScoreDocument(source).notes.find(n => n.kind === 'pitched')!.id;
    const passage = sourceEditor.prepareClipboard([sourceId], sourceId, 0);
    for (const port of [3, 4]) {
      const editor = await createScoreEditor(await mono(480, 60, 3, port));
      const paste = await editor.pasteClipboard(passage.text, { partId: 'P1', staff: 1, voice: '1', measureIndex: 0, offset: '5/2' }, undefined, 0);
      const notes = inspectScoreDocument(paste.document).notes.filter(n => n.kind === 'pitched'), ids = notes.map(n => n.id), copied = notes.find(n => n.midiPitch === 66)!.id;
      const original = [[60, 6, 3, 0, .5], [66, 6, port, 2.5, 3]]; assert.deepEqual(await heard(paste.document), original);
      const move = { type: 'transform-events' as const, mode: 'move' as const, noteIds: [copied], anchorNoteId: copied, target: { partId: 'P1', sharedAt: '3/2' } };
      const moved = await editor.apply([move], 1);
      assert.deepEqual(await heard(moved.document), [[60, 6, 3, 0, .5], [66, 6, 3, 1.5, 2]]);
      const restored = await editor.undo(2);
      if (port === 4) {
        await assert.rejects(editor.apply([scale(ids, 'half'), move], 3), /instrument changes/);
        assert.deepEqual(editor.snapshot(), restored); assert.equal(editor.canRedo, true);
        assert.deepEqual(await heard(editor.snapshot()), original);
        const batch = await editor.apply([move, scale(ids, 'half')], 3);
        assert.deepEqual(await heard(batch.document), [[60, 6, 3, 0, .25], [66, 6, 3, .75, 1]]);
        assert.deepEqual(await editor.undo(4), { ...restored, revision: 5 });
      } else {
        const updated = await editor.apply([scale(ids, 'half')], 3);
        assert.deepEqual(await heard(updated.document), [[60, 6, 3, 0, .25], [66, 6, 3, 1.25, 1.5]]);
      }
    }
  });
}
const head = (id: string, step: string, instrument: string, voice: string) => '<note id="' + id + '"><pitch><step>' + step + '</step><octave>4</octave></pitch><duration>1</duration><instrument id="' + instrument + '"/><voice>' + voice + '</voice><type>eighth</type></note>';
const definition = (id: string, program: number, extra = '') => '<midi-instrument id="' + id + '"><midi-program>' + program + '</midi-program>' + extra + '</midi-instrument>';
const score = (declarations: string, music: string) => importScoreDocument('<score-partwise><part-list><score-part id="P1"><part-name>Keys</part-name>' + ['A', 'B'].map(id => '<score-instrument id="' + id + '"><instrument-name>' + id + '</instrument-name></score-instrument>').join('') + declarations + '</score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>' + music + '</measure></part></score-partwise>');
for (const kind of ['midi', 'clip'] as const) test(kind + ' first-use automatic channels preserve both the chosen and untouched recorded instruments', async () => {
  const input = structuredClone(score(definition('A', 1) + definition('B', 2),
    head('anchor', 'C', 'A', 'x') + '<forward><duration>2</duration></forward>' + head('a', 'D', 'A', 'x') + '<forward><duration>4</duration></forward><backup><duration>4</duration></backup>' + head('b', 'E', 'B', 'y')));
  const raw = midi(96, [{ type: 'noteOn', deltaTime: 144, channel: 5, noteNumber: 62, velocity: 80 }, { type: 'noteOff', deltaTime: 48, channel: 5, noteNumber: 62, velocity: 40 },
  { type: 'noteOn', deltaTime: 0, channel: 5, noteNumber: 64, velocity: 84 }, { type: 'noteOff', deltaTime: 48, channel: 5, noteNumber: 64, velocity: 40 }, { type: 'endOfTrack', deltaTime: 200 }]);
  const recording = kind === 'midi' ? (await importMidiScore(raw, { title: 'Source', grid: '1/16' })).document :
    (await importClipScore([{ startTime: 1.5, duration: .5, pitch: 62 }, { startTime: 2, duration: .5, pitch: 64 }], { title: 'Source', grid: '1/16', sourceEndBeat: 4 })).document;
  const group = structuredClone(recording).groups[0]!;
  input.groups = [{ ...group, routing: 'part' }];
  const records = group.kind === 'midi' ? performanceNotes(group.performance) : group.sources;
  input.bindings = records.map(n => ({ noteId: n.pitch === 62 ? 'a' : 'b', source: { groupId: group.id, sourceId: n.id } }));
  const leaf = snapshotScoreDocument(input), editor = await createScoreEditor(leaf), before = await heard(leaf);
  assert.deepEqual(before, [[60, 1, 0, 0, .5], [62, 1, 0, 1.5, 2], [64, 2, 0, 2, 2.5]]);
  await assert.rejects(editor.apply([scale(['anchor', 'a'], 'double')], 0), /instrument changes/);
  assert.deepEqual(editor.snapshot(), leaf); assert.equal(editor.canUndo, false); assert.deepEqual(await heard(editor.snapshot()), before);
  const safe = await editor.apply([scale(['anchor', 'a'], 'half')], 0);
  assert.deepEqual(await heard(safe.document), [[60, 1, 0, 0, .25], [62, 1, 0, .75, 1], [64, 2, 0, 2, 2.5]]);
});
function cueTail(note: IndexedScoreNote) {
  appendOrderedNoteChild(note.element, 'cue');
  for (const tie of childElements(note.element, 'tie')) note.element.removeChild(tie);
}

for (const pasted of [false, true]) {
  test((pasted ? 'pasted part-routed' : 'default') + ' Clip keeps an independent edit separate from a peer’s playback role', async () => {
    const capture = structuredClone((await importClipScore([
      { pitch: 60, startTime: 0, duration: 1 },
      { pitch: 64, startTime: 3, duration: 2, velocity: 81, releaseVelocity: 37, probability: .8 },
    ], { title: 'Two recordings', grid: '1/16' })).document);
    let raw = capture;
    if (pasted) {
      const from = await createScoreEditor(capture);
      const ids = inspectScoreDocument(capture).notes.filter(n => n.kind === 'pitched').map(n => n.id);
      const passage = from.prepareClipboard(ids, ids[0]!, 0);
      const target = await createScoreEditor(importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Keys</part-name></score-part></part-list>' +
        '<part id="P"><measure><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><forward><duration>4</duration></forward></measure>' +
        '<measure><forward><duration>4</duration></forward></measure></part></score-partwise>'));
      const paste = await target.pasteClipboard(passage.text, { partId: 'P', staff: 1, voice: '1', measureIndex: 0, offset: '0' }, undefined, 0);
      raw = structuredClone(paste.document);
      assert.equal(raw.groups[0]!.routing, 'part');
      assert.deepEqual(raw.defaults, []);
    }
    for (const partial of [false, true]) {
      const parsed = parseMusicXml(raw.xml), notes = [...indexMusicXml(parsed).notes.values()];
      const attack = notes.find(n => n.view.midiPitch === 60)!, peer = notes.filter(n => n.view.midiPitch === 64);
      if (partial) cueTail(peer.at(-1)!);
      const original = snapshotScoreDocument({ ...raw, xml: serializeMusicXml(parsed) }), revision = original.revision;
      const editor = await createScoreEditor(original);
      const roleError = (error: unknown) => error instanceof Error && error.message.includes(peer.at(-1)!.view.id) && /both cue and ordinary/.test(error.message);
      if (partial) await assert.rejects(exportScoreMidi(original), roleError);
      else assert.deepEqual(await heard(original), [[60, 1, 0, 0, 1], [64, 1, 0, 3, 5]]);

      const { document: changed } = await editor.apply([scale([attack.view.id], 'half')], revision);
      assert.equal(changed.revision, revision + 1);
      assert.equal(inspectScoreDocument(changed).notes.find(n => n.id === attack.view.id)!.duration, '1/2');
      const inspectPeer = (doc: ScoreDocument) => [...indexMusicXml(parseMusicXml(doc.xml)).notes.values()]
        .filter(n => n.view.midiPitch === 64).map(n => [n.view.id, n.view.at, n.view.duration, n.view.cue, childElements(n.element, 'tie').map(t => t.getAttribute('type'))]);
      assert.deepEqual(inspectPeer(changed), inspectPeer(original));
      const group = original.groups[0]!;
      if (group.kind !== 'clip') assert.fail();
      const backing = structuredClone(changed);
      assert.deepEqual(backing.groups, [{ ...group, sources: group.sources.map(n => n.pitch === 60 ? { ...n, duration: .5 } : n) }]);
      assert.deepEqual(backing.bindings, original.bindings);
      assert.deepEqual(backing.defaults, original.defaults);
      if (partial) await assert.rejects(exportScoreMidi(changed), roleError);
      else assert.deepEqual(await heard(changed), [[60, 1, 0, 0, .5], [64, 1, 0, 3, 5]]);

      const undone = await editor.undo(changed.revision);
      assert.deepEqual(undone, { ...original, revision: revision + 2 });
      assert.equal(editor.canUndo, false);
      if (partial) {
        await assert.rejects(editor.apply([scale([attack.view.id], 'half'), scale(peer.map(n => n.view.id), 'half')], undone.revision), roleError);
        assert.deepEqual(editor.snapshot(), undone);
        assert.equal(editor.canUndo, false);
        assert.equal(editor.canRedo, true);
      }
      assert.deepEqual(await editor.redo(undone.revision), { ...changed, revision: revision + 3 });
    }
  });
}
test('a default Clip with a single mixed-role source keeps its channel reservation during another part’s edit', async () => {
  const capture = structuredClone((await importClipScore([{ pitch: 64, startTime: 3, duration: 2 }], { title: 'Keys', grid: '1/16' })).document);
  const xml = parseMusicXml(capture.xml.replace('</part-list>', '<score-part id="P2"><part-name>Strings</part-name></score-part></part-list>')
    .replace('</score-partwise>', '<part id="P2"><measure><attributes><divisions>1</divisions></attributes><note id="c"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note><forward><duration>3</duration></forward></measure><measure><forward><duration>4</duration></forward></measure></part></score-partwise>'));
  const tail = [...indexMusicXml(xml).notes.values()].filter(n => n.view.midiPitch === 64).at(-1)!;
  const ordinary = snapshotScoreDocument({ ...capture, xml: serializeMusicXml(xml) });
  assert.deepEqual(await heard(ordinary), [[60, 2, 0, 0, 1], [64, 1, 0, 3, 5]]);
  cueTail(tail);
  const leaf = snapshotScoreDocument({ ...ordinary, xml: serializeMusicXml(xml) });
  const editor = await createScoreEditor(leaf), changed = (await editor.apply([scale(['c'], 'half')], 0)).document;
  assert.equal(inspectScoreDocument(changed).notes.find(n => n.id === 'c')!.duration, '1/2');
  assert.deepEqual(changed.groups, leaf.groups);
  await assert.rejects(exportScoreMidi(changed), /both cue and ordinary/);
});

test('a part-routed peer needs a complete playback binding when a scale changes its automatic channel', async () => {
  const patch = '<sound><midi-instrument id="A"><midi-channel>8</midi-channel></midi-instrument></sound>';
  const input = structuredClone(score(definition('A', 1) + definition('B', 2),
    patch + head('anchor', 'C', 'A', 'x') + '<forward><duration>2</duration></forward>' + head('a', 'D', 'A', 'x') +
    '<note id="b"><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><tie type="start"/><instrument id="B"/><voice>y</voice><type>half</type><notations><tied type="start"/></notations></note>' +
    '</measure><measure number="2"><note id="tail"><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><tie type="stop"/><instrument id="B"/><voice>y</voice><type>eighth</type><notations><tied type="stop"/></notations></note><forward><duration>7</duration></forward>'));
  const capture = await importClipScore([{ startTime: 1.5, duration: .5, pitch: 62 }, { startTime: 2, duration: 2.5, pitch: 64 }], { title: 'Source', grid: '1/16', sourceEndBeat: 8 });
  const group = structuredClone(capture.document).groups[0]!;
  if (group.kind !== 'clip') assert.fail();
  input.groups = [{ ...group, routing: 'part' }];
  input.bindings = ['a', 'b', 'tail'].map(noteId => ({ noteId, source: { groupId: group.id, sourceId: group.sources.find(n => n.pitch === (noteId === 'a' ? 62 : 64))!.id } }));
  const selected = ['anchor', 'a'];
  const ordinary = await createScoreEditor(input);
  const shortened = await ordinary.apply([scale(selected, 'half')], 0);
  assert.deepEqual(await heard(shortened.document), [[60, 8, 0, 0, .25], [62, 8, 0, .75, 1], [64, 2, 0, 2, 4.5]]);
  await ordinary.undo(1);
  await assert.rejects(ordinary.apply([scale(selected)], 2), /instrument changes/);

  const xml = parseMusicXml(input.xml);
  cueTail(indexMusicXml(xml).notes.get('tail')!);
  const leaf = snapshotScoreDocument({ ...input, xml: serializeMusicXml(xml) }), editor = await createScoreEditor(leaf);
  const changed = await editor.apply([scale(selected, 'half')], 0);
  const restored = await editor.undo(changed.document.revision);
  await assert.rejects(editor.apply([scale(selected)], restored.revision), /note tail:.*both cue and ordinary/);
  assert.deepEqual(editor.snapshot(), restored);
  assert.equal(editor.canUndo, false);
  assert.deepEqual(await editor.redo(restored.revision), { ...changed.document, revision: 3 });
});

test('a handwritten note in a captured MIDI part also follows that part’s effective port', async () => {
  const source = await mono(480, 60, 3, 4), group = structuredClone(source).groups[0]!;
  if (group.kind !== 'midi') assert.fail();
  const leaf = structuredClone(score(definition('A', 1), head('c', 'C', 'A', 'x') + '<forward><duration>4</duration></forward>' + head('g', 'G', 'A', 'x') + '<forward><duration>2</duration></forward>'));
  leaf.groups = [group]; leaf.defaults = [{ partId: 'P1', groupId: group.id }]; leaf.bindings = [{ noteId: 'c', source: { groupId: group.id, sourceId: performanceNotes(group.performance)[0]!.id } }];
  const editor = await createScoreEditor(leaf);
  assert.deepEqual(await heard(leaf), [[60, 6, 3, 0, .5], [67, 6, 4, 2.5, 3]]);
  await assert.rejects(editor.apply([scale(['c', 'g'], 'half')], 0), /instrument changes/);
  assert.deepEqual(editor.snapshot(), leaf); assert.equal(editor.canUndo, false);
});
test('a channel actually used by another native part participates in the default Clip channel allocation', async () => {
  const capture = (await importClipScore([{ startTime: 0, duration: .5, pitch: 60 }, { startTime: 1.5, duration: .5, pitch: 67 }], { title: 'Source', grid: '1/16' })).document;
  const group = structuredClone(capture).groups[0]!; if (group.kind !== 'clip') assert.fail();
  const patch = (id: string, ch: number) => '<sound><midi-instrument id="' + id + '"><midi-channel>' + ch + '</midi-channel></midi-instrument></sound>';
  const authoredPrograms = async (value: ScoreDocument) => {
    const file = parseMidiPerformance(await exportScoreMidi(value));
    return file.tracks.flatMap(track => track.events.flatMap(event => {
      if (event.kind !== 'channel' || event.status < 0xc0 || event.status >= 0xc2) return [];
      return [[(event.status & 15) + 1, event.tick / file.ticksPerQuarterNote, event.data[0]]];
    })).sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!);
  };
  for (const channel of [1, 2]) {
    const native = score(definition('A', 1), head('c', 'C', 'A', 'x') + '<forward><duration>2</duration></forward>' + head('g', 'G', 'A', 'x') + patch('A', channel) + '<forward><duration>4</duration></forward>');
    const xml = native.xml.replace('</part-list>', '<score-part id="P2"><part-name>P2</part-name><score-instrument id="H"><instrument-name>H</instrument-name></score-instrument>' + definition('H', 1) + '</score-part></part-list>').replace('</score-partwise>', '<part id="P2"><measure number="1"><attributes><divisions>2</divisions></attributes>' + patch('H', 1) + head('h', 'F', 'H', '1') + '<forward><duration>7</duration></forward></measure></part></score-partwise>');
    const mixed = structuredClone(importScoreDocument(xml)); mixed.groups = [group]; mixed.defaults = [{ partId: 'P1', groupId: group.id }];
    mixed.bindings = group.sources.map(n => ({ noteId: n.pitch === 60 ? 'c' : 'g', source: { groupId: group.id, sourceId: n.id } }));
    const editor = await createScoreEditor(mixed);
    const originalChannel = channel === 1 ? 2 : 3;
    const before = await heard(mixed), controls = await authoredPrograms(mixed);
    assert.deepEqual(before.find(n => n[0] === 67), [67, originalChannel, 0, 1.5, 2]);
    assert.ok(controls.some(([ch, beat, program]) => ch === 1 && beat === 0 && program === 0));
    assert.ok(controls.some(([ch, beat, program]) => ch === channel && beat === 2 && program === 0));
    await assert.rejects(editor.apply([scale(['c', 'g'])], 0), /instrument changes/);
    assert.deepEqual(editor.snapshot(), mixed);
    const next = await editor.apply([scale(['c', 'g'], 'half')], 0);
    const after = await heard(next.document);
    assert.deepEqual(after.find(n => n[0] === 67), [67, originalChannel, 0, .75, 1]);
    assert.deepEqual(after.find(n => n[0] === 65), before.find(n => n[0] === 65));
    assert.deepEqual(await authoredPrograms(next.document), controls);
  }
});
test('native unison export duplicates the instrument controls while the other voice keeps its authored endpoints', async () => {
  const leaf = score(definition('A', 24, '<midi-channel>1</midi-channel><volume>50</volume>'),
    head('a', 'E', 'A', 'x').replace('<duration>1', '<duration>2') + head('b', 'E', 'A', 'y').replace('<duration>1', '<duration>2') + '<forward><duration>4</duration></forward>');
  const editor = await createScoreEditor(leaf);
  assert.deepEqual(await heard(leaf), [[64, 1, 0, 0, 1], [64, 1, 0, 1, 2]]);
  const next = await editor.apply([scale(['a'], 'double')], 0);
  assert.deepEqual((await heard(next.document)).sort((a, b) => a[3]! - b[3]!), [[64, 1, 0, 0, 2], [64, 2, 0, 1, 2]]);
  const file = parseMidiPerformance(await exportScoreMidi(next.document));
  const controls = (ch: number) => file.tracks.flatMap(t => t.events.flatMap(e => e.kind === 'channel' && (e.status & 15) === ch && [11, 12].includes(e.status >> 4) ? [[e.tick, e.status >> 4, ...e.data]] : []));
  assert.deepEqual(controls(1), controls(0)); assert.ok(controls(0).some(e => e[1] === 12 && e[2] === 23)); assert.ok(controls(0).some(e => e[1] === 11 && e[2] === 7 && e[3] === 64));
  assert.deepEqual(await editor.undo(1), { ...leaf, revision: 2 });
});
test('a same-pitch native extension leaves the recording on its source port and channel', async () => {
  const leaf = structuredClone(score(definition('A', 1),
    head('a', 'E', 'A', 'x').replace('<duration>1', '<duration>2') + head('b', 'E', 'A', 'y').replace('<duration>1', '<duration>2') + '<forward><duration>4</duration></forward>'));
  const raw = midi(96, [{ type: 'portPrefix', port: 7, deltaTime: 0 }, { type: 'programChange', channel: 5, programNumber: 0, deltaTime: 0 },
  { type: 'controller', channel: 5, controllerType: 7, value: 96, deltaTime: 0 }, { type: 'noteOn', deltaTime: 96, channel: 5, noteNumber: 64, velocity: 80 },
  { type: 'noteOff', deltaTime: 96, channel: 5, noteNumber: 64, velocity: 38 }, { type: 'endOfTrack', deltaTime: 192 }]);
  const group = structuredClone((await importMidiScore(raw, { title: 'Fixed', grid: '1/16' })).document).groups[0]!;
  if (group.kind !== 'midi') assert.fail();
  leaf.groups = [group]; leaf.defaults = [{ partId: 'P1', groupId: group.id }];
  leaf.bindings = [{ noteId: 'b', source: { groupId: group.id, sourceId: performanceNotes(group.performance)[0]!.id } }];
  const editor = await createScoreEditor(leaf); assert.deepEqual((await heard(leaf)).sort((a, b) => a[3]! - b[3]!), [[64, 6, 7, 0, 1], [64, 6, 7, 1, 2]]);
  const updated = await editor.apply([scale(['a'], 'double')], 0);
  const [written, bound] = (await heard(updated.document)).sort((a, b) => a[3]! - b[3]!);
  assert.deepEqual(bound, [64, 6, 7, 1, 2]); assert.deepEqual([written![0], ...written!.slice(2)], [64, 7, 0, 2]); assert.notEqual(written![1], 6);
});
test('a newly written drum continuation uses its own mapping even with an unsupported second instrument', async () => {
  const leaf = score(definition('A', 1, '<midi-unpitched>40</midi-unpitched>') + definition('B', 2, '<elevation>30</elevation>'),
    '<forward><duration>7</duration></forward>' + head('a', 'G', 'A', 'x').replace('<pitch><step>G</step><octave>4</octave></pitch>', '<unpitched><display-step>G</display-step><display-octave>4</display-octave></unpitched>') + '</measure><measure number="2"><forward><duration>8</duration></forward>');
  const editor = await createScoreEditor(leaf), result = await editor.apply([scale(['a'], 'double')], 0);
  assert.deepEqual(inspectScoreDocument(result.document).notes.filter(n => n.kind === 'unpitched').map(n => [n.at, n.duration]), [['7/2', '1/2'], ['4', '1/2']]);
  await assert.rejects(exportScoreMidi(result.document), /spatial elevation/);
});
test('MIDI-only technique and spatial restrictions stay with export', async () => {
  for (const [attribute, extension, error] of [[' pizzicato="yes"', '', /playback techniques/], ['', '<elevation>30</elevation>', /spatial elevation/]] as const) {
    const first = head('a', 'C', 'A', 'x').replace('<note id="a"', '<note id="a"' + attribute);
    const leaf = score(definition('A', 1) + definition('B', 2, extension), first + '<forward><duration>3</duration></forward>' + head('b', 'E', 'B', 'x') + '<forward><duration>3</duration></forward>');
    const editor = await createScoreEditor(leaf); await assert.rejects(exportScoreMidi(leaf), error);
    const updated = await editor.apply([scale(['a'], 'half')], 0);
    const notes = inspectScoreDocument(updated.document).notes.filter(n => n.kind === 'pitched');
    assert.deepEqual(notes.map(n => [n.id, n.at, n.duration]), [['a', '0', '1/4'], ['b', '2', '1/2']]);
    await assert.rejects(exportScoreMidi(updated.document), error);
    assert.deepEqual(await editor.undo(1), { ...leaf, revision: 2 });
  }
});

for (const mutePeer of [false, true]) test('part-routed SMF first-use channels ignore author-muted recordings: peer muted ' + mutePeer, async () => {
  const input = structuredClone(score(definition('A', 1) + definition('B', 2),
    head('anchor', 'C', 'A', 'x') + '<forward><duration>2</duration></forward>' + head('a', 'D', 'A', 'x') +
    head('b', 'E', 'B', 'y') + '<backup><duration>5</duration></backup>' + head('quiet', 'F', 'A', 'z') + '<forward><duration>7</duration></forward>'));
  const raw = midi(96, [
    { type: 'noteOn', deltaTime: 0, channel: 5, noteNumber: 65, velocity: 80 },
    { type: 'noteOff', deltaTime: 48, channel: 5, noteNumber: 65, velocity: 40 },
    { type: 'noteOn', deltaTime: 96, channel: 5, noteNumber: 62, velocity: 80 },
    { type: 'noteOff', deltaTime: 48, channel: 5, noteNumber: 62, velocity: 40 },
    { type: 'noteOn', deltaTime: 0, channel: 5, noteNumber: 64, velocity: 84 },
    { type: 'noteOff', deltaTime: 48, channel: 5, noteNumber: 64, velocity: 40 },
    { type: 'endOfTrack', deltaTime: 200 },
  ]);
  const recorded = (await importMidiScore(raw, { title: 'Source', grid: '1/16' })).document;
  const group = recorded.groups[0]!;
  assert.equal(group.kind, 'midi');
  if (group.kind !== 'midi') return;
  const noteIds = new Map([[62, 'a'], [64, 'b'], [65, 'quiet']]);
  input.groups = [{ ...group, routing: 'part' }];
  input.bindings = performanceNotes(group.performance).map(n => ({ noteId: noteIds.get(n.pitch)!, source: { groupId: group.id, sourceId: n.id } }));
  const editor = await createScoreEditor(snapshotScoreDocument(input));
  const { document } = await editor.apply(mutePeer ? [
    { type: 'delete-note', noteId: 'quiet' },
    { type: 'set-note-playback', noteId: 'b', muted: true },
  ] : [{ type: 'set-note-playback', noteId: 'quiet', muted: true }], 0);
  if (mutePeer) {
    assert.deepEqual(await heard(document), [[60, 1, 0, 0, .5], [62, 1, 0, 1.5, 2]]);
    const result = await editor.apply([scale(['anchor', 'a'])], 1);
    assert.deepEqual(await heard(result.document), [[60, 1, 0, 0, 1], [62, 1, 0, 3, 4]]);
  } else {
    const before = [[60, 1, 0, 0, .5], [62, 1, 0, 1.5, 2], [64, 2, 0, 2, 2.5]];
    assert.deepEqual(await heard(document), before);
    await assert.rejects(editor.apply([scale(['anchor', 'a'])], 1), /instrument changes/);
    assert.deepEqual(editor.snapshot(), document);
  }
});

test('silent native parts reserve channels only for independent authored controls', async () => {
  const captured = (await importClipScore([{ startTime: 0, duration: 1, pitch: 70 }], { title: 'Source', grid: '1/16' })).document;
  const channels = Array.from({ length: 16 }, (_, i) => i + 1).filter(channel => channel !== 10);
  for (const control of [false, true]) {
    const declarations = channels.map(channel => '<score-part id="S' + channel + '"><part-name>Silent</part-name>' +
      '<score-instrument id="I' + channel + '"><instrument-name>Silent</instrument-name></score-instrument>' +
      '<midi-instrument id="I' + channel + '"><midi-channel>' + channel + '</midi-channel>' +
      (channel === 1 && control ? '<midi-program>24</midi-program>' : '') + '</midi-instrument></score-part>').join('');
    const measures = channels.map(channel => '<part id="S' + channel + '"><measure number="1"><attributes><divisions>1</divisions></attributes>' +
      head('silent-' + channel, 'E', 'I' + channel, '1').replace('</note>', '<play><other-play type="live-smith-muted">true</other-play></play></note>') +
      '<forward><duration>3</duration></forward></measure></part>').join('');
    const leaf = snapshotScoreDocument({ ...captured, xml: captured.xml.replace('</part-list>', declarations + '</part-list>')
      .replace('</score-partwise>', measures + '</score-partwise>') });
    const editor = await createScoreEditor(leaf);
    const expectedChannel = control ? 2 : 1;
    assert.deepEqual(await heard(leaf), [[70, expectedChannel, 0, 0, 1]]);
    const { document } = await editor.apply([scale(leaf.bindings.map(binding => binding.noteId), 'half')], 0);
    assert.deepEqual(await heard(document), [[70, expectedChannel, 0, 0, .5]]);
  }
});

async function mixedClipRouting(controlOnly: boolean, rawMuted = true, dynamics = '0') {
  const input = structuredClone(score(definition('A', 1) + definition('B', 1),
    head('anchor', 'C', 'A', 'x') + '<forward><duration>2</duration></forward>' + head('a', 'D', 'A', 'x') +
    head('b', 'E', 'B', 'y') + '<backup><duration>5</duration></backup>' +
    head('quiet', 'F', 'A', 'z').replace('id="quiet"', 'id="quiet" dynamics="' + dynamics + '"') + '<forward><duration>7</duration></forward>'));
  const quiet = { startTime: 0, duration: .5, pitch: 65, muted: rawMuted };
  const active = [{ startTime: 1.5, duration: .5, pitch: 62 }, { startTime: 2, duration: .5, pitch: 64 }];
  const routed = (await importClipScore(controlOnly ? active : [quiet, ...active], { title: 'Source', grid: '1/16', sourceEndBeat: 4 })).group;
  const noteIds = new Map([[62, 'a'], [64, 'b'], [65, 'quiet']]);
  input.groups = [{ ...routed, id: 'routed-clip', routing: 'part' }];
  input.bindings = routed.sources.map(source => ({ noteId: noteIds.get(source.pitch)!, source: { groupId: 'routed-clip', sourceId: source.id } }));
  if (controlOnly) {
    const group = (await importClipScore([quiet], { title: 'Original', grid: '1/16', sourceEndBeat: 4 })).group;
    input.groups.unshift(group);
    input.defaults = [{ partId: 'P1', groupId: group.id }];
    input.bindings.push({ noteId: 'quiet', source: { groupId: group.id, sourceId: group.sources[0]!.id } });
  }
  return snapshotScoreDocument(input);
}

test('a recorded unmute with zero effective velocity cannot reserve a receiving channel', async () => {
  const editor = await createScoreEditor(await mixedClipRouting(false));
  const { document } = await editor.apply([{ type: 'set-note-playback', noteId: 'quiet', muted: false }], 0);
  const before = [[60, 1, 0, 0, .5], [62, 1, 0, 1.5, 2], [64, 2, 0, 2, 2.5]];
  assert.deepEqual(await heard(document), before);
  await assert.rejects(editor.apply([scale(['anchor', 'a'])], 1), /instrument changes/);
  assert.deepEqual(editor.snapshot(), document);
  const updated = await editor.apply([scale(['anchor', 'a'], 'half')], 1);
  assert.deepEqual(await heard(updated.document), [[60, 1, 0, 0, .25], [62, 1, 0, .75, 1], [64, 2, 0, 2, 2.5]]);
});

test('independent controls retain the receiving channel of a silent default Clip during scale', async () => {
  const leaf = await mixedClipRouting(true), editor = await createScoreEditor(leaf);
  const programs = async (value: ScoreDocument) => {
    const file = parseMidiPerformance(await exportScoreMidi(value));
    return file.tracks.flatMap(track => track.events.flatMap(event => event.kind === 'channel' && event.status >> 4 === 12
      ? [[(event.status & 15) + 1, event.tick / file.ticksPerQuarterNote, event.data[0]]] : []));
  };
  assert.deepEqual(await heard(leaf), [[60, 1, 0, 0, .5], [62, 1, 0, 1.5, 2], [64, 1, 0, 2, 2.5]]);
  const before = await programs(leaf);
  assert.ok(before.some(([channel, beat, program]) => channel === 1 && beat === 0 && program === 0));
  const { document } = await editor.apply([scale(['anchor', 'a'])], 0);
  assert.deepEqual(await heard(document), [[60, 1, 0, 0, 1], [62, 1, 0, 3, 4], [64, 1, 0, 2, 2.5]]);
  assert.deepEqual(await programs(document), before);

  const unmatched = snapshotScoreDocument({ ...leaf, xml: leaf.xml.replace(definition('A', 1), '<midi-instrument id="A"/>') });
  const otherInstrument = await createScoreEditor(unmatched);
  assert.deepEqual(await heard(unmatched), [[60, 1, 0, 0, .5], [62, 1, 0, 1.5, 2], [64, 2, 0, 2, 2.5]]);
  await assert.rejects(otherInstrument.apply([scale(['anchor', 'a'])], 0), /instrument changes/);
  assert.deepEqual(otherInstrument.snapshot(), unmatched);
});

test('rhythm scaling leaves an empty part with multiple declared ports outside the route lookup', async () => {
  const { document: capture, group } = await importClipScore([{ startTime: 0, duration: 1, pitch: 70 }], { title: 'Source', grid: '1/16', sourceEndBeat: 4 });
  const empty = '<score-part id="P2"><part-name>Unused</part-name>' +
    '<score-instrument id="I1"><instrument-name>One</instrument-name></score-instrument>' +
    '<score-instrument id="I2"><instrument-name>Two</instrument-name></score-instrument>' +
    '<midi-device id="I1" port="1">One</midi-device><midi-device id="I2" port="2">Two</midi-device></score-part>';
  const xml = capture.xml.replace('</part-list>', empty + '</part-list>')
    .replace('</score-partwise>', '<part id="P2"><measure number="1"><attributes><divisions>1</divisions></attributes><forward><duration>4</duration></forward></measure></part></score-partwise>');
  const leaf = snapshotScoreDocument({ ...capture, xml }), editor = await createScoreEditor(leaf);
  const { document } = await editor.apply([scale(leaf.bindings.map(binding => binding.noteId), 'half')], 0);
  assert.deepEqual(document.bindings, leaf.bindings);
  const captured = document.groups[0]!;
  assert.equal(captured.kind, 'clip');
  if (captured.kind !== 'clip') return;
  assert.deepEqual(captured.sources, [{ ...group.sources[0], duration: .5 }]);
  assert.equal(parseMusicXml(document.xml).getElementById('P2')?.getElementsByTagName('midi-device').length, 2);
});

test('equal explicit and inherited mute retain the same actual zero-velocity route eligibility', async () => {
  const leaf = await mixedClipRouting(false, false, '.25'), editor = await createScoreEditor(leaf);
  const explicit = (await editor.apply([{ type: 'set-note-playback', noteId: 'quiet', muted: false }], 0)).document;
  const explicitPerformance = await heard(explicit);
  const explicitWriter = await createScoreEditor(explicit);
  const cleared = (await editor.apply([{ type: 'set-note-playback', noteId: 'quiet', muted: null }], 1)).document;
  assert.deepEqual(await heard(cleared), explicitPerformance);
  await assert.rejects(explicitWriter.apply([scale(['anchor', 'a'])], explicit.revision), /instrument changes/);
  await assert.rejects(editor.apply([scale(['anchor', 'a'])], 2), /instrument changes/);

  const { document } = await editor.apply([
    { type: 'transform-events', mode: 'move', noteIds: ['a'], anchorNoteId: 'a', target: { partId: 'P1', sharedAt: '3' } },
    { type: 'set-duration', noteIds: ['anchor', 'a'], duration: { value: 'quarter', dots: 0 } },
  ], 2);
  assert.deepEqual(await heard(document), [[60, 2, 0, 0, 1], [62, 2, 0, 3, 4], [64, 1, 0, 2, 2.5]]);
});

test('a zero-velocity recording outside every played pass leaves the other instrument channels stable', async () => {
  const base = await mixedClipRouting(false);
  const leaf = snapshotScoreDocument({ ...base, xml: base.xml.replace('id="a"', 'id="a" time-only="3" dynamics="0"')
    .replace('</measure>', '<barline location="right"><repeat direction="backward"/></barline></measure>') });
  const editor = await createScoreEditor(leaf);
  const before = [[60, 2, 0, 0, .5], [60, 2, 0, 4, 4.5], [64, 1, 0, 2, 2.5], [64, 1, 0, 6, 6.5]];
  const heardBefore = await heard(leaf);
  const { document } = await editor.apply([scale(['anchor', 'a'])], 0);
  const after = await heard(document);
  assert.deepEqual(after.filter(([pitch]) => pitch === 64), heardBefore.filter(([pitch]) => pitch === 64));
  assert.deepEqual(heardBefore, before);
  assert.deepEqual(after, [[60, 2, 0, 0, 1], [60, 2, 0, 4, 5], ...before.slice(2)]);
});

test('an unvisited zero-velocity recording cannot conceal a real channel change', async () => {
  const base = await mixedClipRouting(false, false);
  const leaf = snapshotScoreDocument({ ...base, xml: base.xml.replace('id="quiet"', 'id="quiet" time-only="3"')
    .replace('</measure>', '<barline location="right"><repeat direction="backward"/></barline></measure>') });
  const editor = await createScoreEditor(leaf);
  const before = [[60, 1, 0, 0, .5], [60, 1, 0, 4, 4.5], [62, 1, 0, 1.5, 2], [62, 1, 0, 5.5, 6], [64, 2, 0, 2, 2.5], [64, 2, 0, 6, 6.5]];
  assert.deepEqual(await heard(leaf), before);
  await assert.rejects(editor.apply([scale(['anchor', 'a'])], 0), /instrument changes/);
  assert.deepEqual(editor.snapshot(), leaf);
  const { document } = await editor.apply([
    { type: 'transform-events', mode: 'move', noteIds: ['a'], anchorNoteId: 'a', target: { partId: 'P1', sharedAt: '3' } },
    { type: 'set-duration', noteIds: ['anchor', 'a'], duration: { value: 'quarter', dots: 0 } },
  ], 0);
  assert.deepEqual(await heard(document), [[60, 2, 0, 0, 1], [60, 2, 0, 4, 5], [62, 2, 0, 3, 4], [62, 2, 0, 7, 8], [64, 1, 0, 2, 2.5], [64, 1, 0, 6, 6.5]]);
});

test('scaling an audible recording does not interpret an unrelated silent recording instrument', async () => {
  const capture = await importClipScore([{ startTime: 0, duration: 1, pitch: 70 }], { title: 'Source', grid: '1/16', sourceEndBeat: 4 });
  const quiet = (await importClipScore([{ startTime: 0, duration: 1, pitch: 65 }], { title: 'Silent', grid: '1/16', sourceEndBeat: 4 })).group;
  const declaration = '<score-part id="P2"><part-name>Silent</part-name>' +
    '<score-instrument id="I1"><instrument-name>One</instrument-name></score-instrument>' +
    '<score-instrument id="I2"><instrument-name>Two</instrument-name></score-instrument>' +
    '<midi-instrument id="I1"/><midi-instrument id="I2"/></score-part>';
  const body = '<part id="P2"><measure number="1"><attributes><divisions>1</divisions></attributes>' +
    '<note id="silent"><pitch><step>F</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type>' +
    '<play><other-play type="live-smith-muted">true</other-play></play></note><forward><duration>3</duration></forward></measure></part>';
  const leaf = snapshotScoreDocument({ ...capture.document,
    xml: capture.document.xml.replace('</part-list>', declaration + '</part-list>').replace('</score-partwise>', body + '</score-partwise>'),
    groups: [...capture.document.groups, { ...quiet, id: 'quiet', routing: 'part' }],
    bindings: [...capture.document.bindings, { noteId: 'silent', source: { groupId: 'quiet', sourceId: quiet.sources[0]!.id } }],
  });
  const editor = await createScoreEditor(leaf);
  const { document } = await editor.apply([scale(capture.document.bindings.map(binding => binding.noteId), 'half')], 0);
  assert.deepEqual(document.bindings, leaf.bindings);
  assert.deepEqual(document.groups[1], leaf.groups[1]);
  const updated = document.groups[0]!;
  if (updated.kind !== 'clip') assert.fail();
  assert.deepEqual(updated.sources, [{ ...capture.group.sources[0], duration: .5 }]);
  assert.equal(parseMusicXml(document.xml).getElementById('silent')?.getElementsByTagName('instrument').length, 0);
});
