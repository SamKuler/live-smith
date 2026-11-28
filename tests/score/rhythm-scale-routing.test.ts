import assert from 'node:assert/strict';
import test from 'node:test';
import { writeMidi, type MidiEvent } from 'midi-file';
import { createScoreEditor } from '../../src/score/editor.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { importMidiScore } from '../../src/score/midi.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { parseMidiPerformance, performanceNotes } from '../../src/score/midi-performance.js';
import { scorePerformanceView } from '../../src/score/performance-groups.js';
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
  const input = scorePerformanceView(score(definition('A', 1) + definition('B', 2),
    head('anchor', 'C', 'A', 'x') + '<forward><duration>2</duration></forward>' + head('a', 'D', 'A', 'x') + '<forward><duration>4</duration></forward><backup><duration>4</duration></backup>' + head('b', 'E', 'B', 'y')));
  const raw = midi(96, [{ type: 'noteOn', deltaTime: 144, channel: 5, noteNumber: 62, velocity: 80 }, { type: 'noteOff', deltaTime: 48, channel: 5, noteNumber: 62, velocity: 40 },
  { type: 'noteOn', deltaTime: 0, channel: 5, noteNumber: 64, velocity: 84 }, { type: 'noteOff', deltaTime: 48, channel: 5, noteNumber: 64, velocity: 40 }, { type: 'endOfTrack', deltaTime: 200 }]);
  const recording = kind === 'midi' ? (await importMidiScore(raw, { title: 'Source', grid: '1/16' })).document :
    (await importClipScore([{ startTime: 1.5, duration: .5, pitch: 62 }, { startTime: 2, duration: .5, pitch: 64 }], { title: 'Source', grid: '1/16', sourceEndBeat: 4 })).document;
  const group = scorePerformanceView(recording).groups[0]!;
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
    const capture = scorePerformanceView((await importClipScore([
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
      raw = scorePerformanceView(paste.document);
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
      const backing = scorePerformanceView(changed);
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
  const capture = scorePerformanceView((await importClipScore([{ pitch: 64, startTime: 3, duration: 2 }], { title: 'Keys', grid: '1/16' })).document);
  const xml = parseMusicXml(capture.xml.replace('</part-list>', '<score-part id="P2"><part-name>Strings</part-name></score-part></part-list>')
    .replace('</score-partwise>', '<part id="P2"><measure><attributes><divisions>1</divisions></attributes><note id="c"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note><forward><duration>3</duration></forward></measure><measure><forward><duration>4</duration></forward></measure></part></score-partwise>'));
  const tail = [...indexMusicXml(xml).notes.values()].filter(n => n.view.midiPitch === 64).at(-1)!;
  const ordinary = snapshotScoreDocument({ ...capture, xml: serializeMusicXml(xml) });
  assert.deepEqual(await heard(ordinary), [[60, 2, 0, 0, 1], [64, 1, 0, 3, 5]]);
  cueTail(tail);
  const leaf = snapshotScoreDocument({ ...ordinary, xml: serializeMusicXml(xml) });
  const editor = await createScoreEditor(leaf), changed = (await editor.apply([scale(['c'], 'half')], 0)).document;
  assert.equal(inspectScoreDocument(changed).notes.find(n => n.id === 'c')!.duration, '1/2');
  assert.deepEqual(scorePerformanceView(changed).groups, leaf.groups);
  await assert.rejects(exportScoreMidi(changed), /both cue and ordinary/);
});

test('a part-routed peer needs a complete playback binding when a scale changes its automatic channel', async () => {
  const patch = '<sound><midi-instrument id="A"><midi-channel>8</midi-channel></midi-instrument></sound>';
  const input = scorePerformanceView(score(definition('A', 1) + definition('B', 2),
    patch + head('anchor', 'C', 'A', 'x') + '<forward><duration>2</duration></forward>' + head('a', 'D', 'A', 'x') +
    '<note id="b"><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><tie type="start"/><instrument id="B"/><voice>y</voice><type>half</type><notations><tied type="start"/></notations></note>' +
    '</measure><measure number="2"><note id="tail"><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><tie type="stop"/><instrument id="B"/><voice>y</voice><type>eighth</type><notations><tied type="stop"/></notations></note><forward><duration>7</duration></forward>'));
  const capture = await importClipScore([{ startTime: 1.5, duration: .5, pitch: 62 }, { startTime: 2, duration: 2.5, pitch: 64 }], { title: 'Source', grid: '1/16', sourceEndBeat: 8 });
  const group = scorePerformanceView(capture.document).groups[0]!;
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
  const source = await mono(480, 60, 3, 4), group = scorePerformanceView(source).groups[0]!;
  if (group.kind !== 'midi') assert.fail();
  const leaf = scorePerformanceView(score(definition('A', 1), head('c', 'C', 'A', 'x') + '<forward><duration>4</duration></forward>' + head('g', 'G', 'A', 'x') + '<forward><duration>2</duration></forward>'));
  leaf.groups = [group]; leaf.defaults = [{ partId: 'P1', groupId: group.id }]; leaf.bindings = [{ noteId: 'c', source: { groupId: group.id, sourceId: performanceNotes(group.performance)[0]!.id } }];
  const editor = await createScoreEditor(leaf);
  assert.deepEqual(await heard(leaf), [[60, 6, 3, 0, .5], [67, 6, 4, 2.5, 3]]);
  await assert.rejects(editor.apply([scale(['c', 'g'], 'half')], 0), /instrument changes/);
  assert.deepEqual(editor.snapshot(), leaf); assert.equal(editor.canUndo, false);
});
test('a channel actually used by another native part participates in the default Clip channel allocation', async () => {
  const capture = (await importClipScore([{ startTime: 0, duration: .5, pitch: 60 }, { startTime: 1.5, duration: .5, pitch: 67 }], { title: 'Source', grid: '1/16' })).document;
  const group = scorePerformanceView(capture).groups[0]!; if (group.kind !== 'clip') assert.fail();
  const patch = (id: string, ch: number) => '<sound><midi-instrument id="' + id + '"><midi-channel>' + ch + '</midi-channel></midi-instrument></sound>';
  for (const channel of [1, 2]) {
    const native = score(definition('A', 1), head('c', 'C', 'A', 'x') + '<forward><duration>2</duration></forward>' + head('g', 'G', 'A', 'x') + patch('A', channel) + '<forward><duration>4</duration></forward>');
    const xml = native.xml.replace('</part-list>', '<score-part id="P2"><part-name>P2</part-name><score-instrument id="H"><instrument-name>H</instrument-name></score-instrument>' + definition('H', 1) + '</score-part></part-list>').replace('</score-partwise>', '<part id="P2"><measure number="1"><attributes><divisions>2</divisions></attributes>' + patch('H', 1) + head('h', 'F', 'H', '1') + '<forward><duration>7</duration></forward></measure></part></score-partwise>');
    const mixed = scorePerformanceView(importScoreDocument(xml)); mixed.groups = [group]; mixed.defaults = [{ partId: 'P1', groupId: group.id }];
    mixed.bindings = group.sources.map(n => ({ noteId: n.pitch === 60 ? 'c' : 'g', source: { groupId: group.id, sourceId: n.id } }));
    const editor = await createScoreEditor(mixed);
    assert.deepEqual((await heard(mixed)).find(n => n[0] === 67), [67, 2, 0, 1.5, 2]);
    if (channel === 1) { await assert.rejects(editor.apply([scale(['c', 'g'])], 0), /instrument changes/); assert.deepEqual(editor.snapshot(), mixed); }
    else { const next = await editor.apply([scale(['c', 'g'])], 0); assert.deepEqual((await heard(next.document)).find(n => n[0] === 67), [67, 2, 0, 3, 4]); }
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
  const leaf = scorePerformanceView(score(definition('A', 1),
    head('a', 'E', 'A', 'x').replace('<duration>1', '<duration>2') + head('b', 'E', 'A', 'y').replace('<duration>1', '<duration>2') + '<forward><duration>4</duration></forward>'));
  const raw = midi(96, [{ type: 'portPrefix', port: 7, deltaTime: 0 }, { type: 'programChange', channel: 5, programNumber: 0, deltaTime: 0 },
  { type: 'controller', channel: 5, controllerType: 7, value: 96, deltaTime: 0 }, { type: 'noteOn', deltaTime: 96, channel: 5, noteNumber: 64, velocity: 80 },
  { type: 'noteOff', deltaTime: 96, channel: 5, noteNumber: 64, velocity: 38 }, { type: 'endOfTrack', deltaTime: 192 }]);
  const group = scorePerformanceView((await importMidiScore(raw, { title: 'Fixed', grid: '1/16' })).document).groups[0]!;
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
