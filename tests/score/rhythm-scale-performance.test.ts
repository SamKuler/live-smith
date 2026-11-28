import assert from 'node:assert/strict';
import test from 'node:test';
import { writeMidi, type MidiEvent } from 'midi-file';
import { importClipScore, type ClipSourceNote } from '../../src/score/clip-source.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { indexMusicXml } from '../../src/score/index.js';
import { importMidiScore } from '../../src/score/midi.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { parseMidiPerformance, performanceNotes } from '../../src/score/midi-performance.js';
import { clipBacking } from './support/performance.js';
import { snapshotScoreDocument } from '../../src/score/snapshot.js';
import { appendElement, parseMusicXml, serializeMusicXml } from '../../src/score/xml.js';
import type { ScoreDocument, ScoreRhythmScale } from '../../src/score/types.js';

const scale = (noteIds: string[], factor: ScoreRhythmScale['factor']): ScoreRhythmScale => ({ type: 'scale-rhythm', noteIds, factor });
async function recording(kind: 'midi' | 'clip', notes: ClipSourceNote[]) {
  if (kind === 'clip') return (await importClipScore(notes, { title: 'Recording', sourceEndBeat: 8, grid: '1/16' })).document;
  const track: MidiEvent[] = [{ type: 'portPrefix', deltaTime: 0, port: 7 }];
  let tick = 0;
  for (const note of notes) {
    const start = note.startTime * 480, end = start + note.duration * 480;
    track.push({ type: 'noteOn', deltaTime: start - tick, channel: 5, noteNumber: note.pitch, velocity: 81 },
      { type: 'noteOff', deltaTime: end - start, channel: 5, noteNumber: note.pitch, velocity: 37 });
    tick = end;
  }
  track.push({ type: 'endOfTrack', deltaTime: 3840 - tick });
  const data = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [track] }));
  return (await importMidiScore(data, { title: 'Recording', grid: '1/16' })).document;
}
function notation(doc: ScoreDocument, options: { repeat?: boolean; offset?: number; silent?: boolean; invalidLater?: boolean } = {}) {
  const xml = parseMusicXml(doc.xml), index = indexMusicXml(xml);
  const notes = [...index.notes.values()].filter(n => n.view.kind === 'pitched');
  if (options.repeat) appendElement(appendElement(index.measures[0]!.element, 'barline'), 'repeat').setAttribute('direction', 'backward');
  if (options.offset) notes[0]!.element.setAttribute('attack', String(options.offset * Number(notes[0]!.divisions)));
  if (options.silent) notes.at(-1)!.element.setAttribute('dynamics', '0');
  if (options.invalidLater) notes.at(-1)!.element.setAttribute('attack', String(4 * Number(notes.at(-1)!.divisions)));
  return { leaf: snapshotScoreDocument({ ...doc, xml: serializeMusicXml(xml) }), ids: notes.map(n => n.view.id) };
}
async function heard(doc: ScoreDocument, pitch: number) {
  const file = parseMidiPerformance(await exportScoreMidi(doc)), ppq = file.ticksPerQuarterNote;
  return performanceNotes(file).filter(n => n.pitch === pitch).map(n => [n.startTick / ppq, n.endTick / ppq, n.port, n.channel]);
}
for (const kind of ['midi', 'clip'] as const) {
  const route = kind === 'midi' ? [7, 6] : [0, 1];
  test(kind + ' validates the recorded release and authored attack together before publishing a batch', async () => {
    for (const [attack, tail, accepted] of [[.75, 0, false], [17 / 32, 1 / 16, true], [.25, 0, true]] as const) {
      const { leaf, ids } = notation(await recording(kind, [{ pitch: 61, startTime: 0, duration: 1 + tail }]), { offset: attack });
      assert.deepEqual(await heard(leaf, 61), [[attack, 1 + tail, ...route]]);
      const editor = await createScoreEditor(leaf);
      if (accepted) {
        if (tail) {
          await assert.rejects(editor.apply([scale(ids, 'half'), scale(ids, 'half')], 0), /invalid endpoint/);
          assert.deepEqual(editor.snapshot(), leaf); assert.equal(editor.canUndo, false);
        }
        const next = await editor.apply([scale(ids, 'half')], 0);
        assert.deepEqual(await heard(next.document, 61), [[attack, .5 + tail, ...route]]);
        assert.deepEqual(await editor.undo(1), { ...leaf, revision: 2 });
      } else {
        await editor.apply([scale(ids, 'double')], 0);
        const prior = await editor.undo(1);
        await assert.rejects(editor.apply([{ type: 'transform-events', mode: 'move', noteIds: ids, anchorNoteId: ids[0]!, target: { partId: 'P1', sharedAt: '2' } }, scale(ids, 'half')], 2), /invalid endpoint/);
        assert.deepEqual(editor.snapshot(), prior); assert.equal(editor.canUndo, false); assert.equal(editor.canRedo, true);
      }
    }
  });
  test(kind + ' compares real release clipping on each repeat and preserves both traversals at a zero-residual boundary', async () => {
    for (const tail of [0, 1 / 16]) {
      const { leaf, ids } = notation(await recording(kind, [{ pitch: 60, startTime: 0, duration: .5 }, { pitch: 67, startTime: 1.5, duration: .5 + tail }]), { repeat: true, offset: 1 / 8 });
      assert.deepEqual(await heard(leaf, 67), [[1.5, 2 + tail, ...route], [5.5, 6 + tail, ...route]]);
      const editor = await createScoreEditor(leaf);
      if (tail) {
        await assert.rejects(editor.apply([scale(ids, 'double')], 0), /playback visit/);
        assert.deepEqual(editor.snapshot(), leaf); assert.equal(editor.canUndo, false);
      } else {
        const next = await editor.apply([scale(ids, 'double')], 0);
        assert.deepEqual(await heard(next.document, 67), [[3, 4, ...route], [7, 8, ...route]]);
      }
    }
  });
  test(kind + ' limits endpoint validation to the sustained notes in the edit', async () => {
    const { leaf, ids } = notation(await recording(kind, [{ pitch: 60, startTime: 0, duration: 1 }, { pitch: 67, startTime: 6, duration: .5 }]), { invalidLater: true });
    await assert.rejects(exportScoreMidi(leaf), /invalid endpoint/);
    const editor = await createScoreEditor(leaf), result = await editor.apply([scale([ids[0]!], 'half')], 0);
    assert.equal(indexMusicXml(parseMusicXml(result.document.xml)).notes.get(ids[0]!)!.view.duration, '1/2');
    assert.deepEqual(await editor.undo(1), { ...leaf, revision: 2 });
  });
  for (const silent of [false, true]) test(kind + ' resolves authored silence on a bound attack before comparing its repeat visits: ' + silent, async () => {
    const { leaf, ids } = notation(await recording(kind, [{ pitch: 60, startTime: 2, duration: .5 }, { pitch: 67, startTime: 3.5, duration: .5 }]), { repeat: true, silent });
    const editor = await createScoreEditor(leaf);
    if (silent) {
      const next = await editor.apply([scale(ids, 'double')], 0);
      assert.deepEqual(await heard(leaf, 67), []); assert.deepEqual(await heard(next.document, 67), []);
      assert.deepEqual(await heard(next.document, 60), [[2, 3, ...route], [6, 7, ...route]]);
    } else await assert.rejects(editor.apply([scale(ids, 'double')], 0), /playback visit/);
  });
}
test('muted Clip notes retain their source fields when their inaudible written occurrence crosses a repeat', async () => {
  const { leaf, ids } = notation(await recording('clip', [{ pitch: 60, startTime: 2, duration: .5 }, { pitch: 67, startTime: 3.5, duration: .5, muted: true, probability: .3, velocityDeviation: 4 }]), { repeat: true });
  const editor = await createScoreEditor(leaf), result = await editor.apply([scale(ids, 'double')], 0);
  assert.deepEqual(await heard(result.document, 67), []); assert.deepEqual(await heard(result.document, 60), [[2, 3, 0, 1], [6, 7, 0, 1]]);
  assert.deepEqual(clipBacking(result.document).sources[1], { ...clipBacking(leaf).sources[1], startTime: 5, duration: 1 });
});
