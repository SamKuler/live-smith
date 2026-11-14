import { midiBacking, clipBacking } from './support/performance.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { writeMidi, type MidiEvent } from 'midi-file';
import { importClipScore } from '../../src/score/clip-source.js';
import { importMidiScore } from '../../src/score/midi.js';
import { snapshotScoreDocument } from '../../src/score/snapshot.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { indexMusicXml } from '../../src/score/index.js';
import { parseMusicXml, serializeMusicXml, appendElement, child, childElements } from '../../src/score/xml.js';
import type { ScoreDocument } from '../../src/score/types.js';

async function sourceDocument(kind: 'clip' | 'midi', notes: { pitch: number; startTime: number; duration: number }[]) {
  if (kind === 'clip') return (await importClipScore(notes, { title: 'Source ties', sourceEndBeat: 8, grid: '1/16' })).document;
  const events: { tick: number; event: MidiEvent }[] = notes.flatMap(note => [
    { tick: note.startTime * 480, event: { type: 'noteOn', channel: 0, deltaTime: 0, noteNumber: note.pitch, velocity: 80 } as MidiEvent },
    { tick: (note.startTime + note.duration) * 480, event: { type: 'noteOff', channel: 0, deltaTime: 0, noteNumber: note.pitch, velocity: 64 } as MidiEvent },
  ]).sort((a, b) => a.tick - b.tick || Number(a.event.type === 'noteOn') - Number(b.event.type === 'noteOn'));
  let last = 0;
  const track = events.map(({ tick, event }) => { const result = { ...event, deltaTime: tick - last }; last = tick; return result; });
  track.push({ type: 'endOfTrack', deltaTime: 3840 - last });
  return (await importMidiScore(Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [track] })), { title: 'Source ties', grid: '1/16' })).document;
}
const backing = (document: ScoreDocument) => document.version === 1 ? document.clipSource ?? document.midi! : document.groups[0]?.kind === 'clip' ? clipBacking(document) : midiBacking(document);
function addTie(document: ScoreDocument, noteId: string, type: 'start' | 'stop', form: 'sound' | 'notation' | 'both') {
  const xml = parseMusicXml(document.xml), note = indexMusicXml(xml).notes.get(noteId)!.element;
  if (form !== 'notation') appendElement(note, 'tie').setAttribute('type', type);
  if (form !== 'sound') appendElement(child(note, 'notations') ?? appendElement(note, 'notations'), 'tied').setAttribute('type', type);
  document.xml = serializeMusicXml(xml);
}

for (const kind of ['clip', 'midi'] as const) {
  test(`${kind} source admission rejects ties joining separate performance occurrences`, async () => {
    const initial = await sourceDocument(kind, [{ pitch: 60, startTime: 0, duration: 1 }, { pitch: 60, startTime: 1, duration: 1 }]);
    const ids = backing(initial).bindings.filter(binding => binding.sourceIds.length).map(binding => binding.noteId);
    const corrupted = structuredClone(initial);
    addTie(corrupted, ids[0]!, 'start', 'both'); addTie(corrupted, ids[1]!, 'stop', 'both');
    assert.throws(() => snapshotScoreDocument(corrupted), /continuous|tie/u);
    await assert.rejects(async () => await createScoreEditor(corrupted), /continuous|tie/u);
    const editor = await createScoreEditor(initial), changed = (await editor.apply([{ type: 'set-pitch', noteId: ids[0]!, pitch: { step: 'D', octave: 4 } }], 0)).document;
    assert.deepEqual(indexMusicXml(parseMusicXml(changed.xml)).view.notes.filter(note => note.kind === 'pitched').map(note => note.midiPitch), [62, 60]);
    assert.deepEqual(snapshotScoreDocument(changed), changed); assert.deepEqual((await editor.undo(1)).xml, initial.xml);
  });

  test(`${kind} source admission rejects isolated and outer-chain tie endpoints`, async () => {
    for (const duration of [1, 5]) {
      const initial = await sourceDocument(kind, [{ pitch: 60, startTime: 0, duration }]);
      const ids = backing(initial).bindings.filter(binding => binding.sourceIds.length).map(binding => binding.noteId);
      for (const [noteId, type] of [[ids[0]!, 'stop'], [ids.at(-1)!, 'start']] as const) for (const form of ['sound', 'notation', 'both'] as const) {
        const corrupted = structuredClone(initial); addTie(corrupted, noteId, type, form);
        assert.throws(() => snapshotScoreDocument(corrupted), /continuous|tie/u);
      }
    }
  });

  test(`${kind} exact-source tied unisons remain independently editable across staves`, async () => {
    const initial = await sourceDocument(kind, [{ pitch: 60, startTime: 0, duration: 5 }, { pitch: 60, startTime: 0, duration: 5 }]);
    const xml = parseMusicXml(initial.xml), index = indexMusicXml(xml);
    const sources = [...new Set(backing(initial).bindings.flatMap(binding => binding.sourceIds))];
    const ids = backing(initial).bindings.filter(binding => binding.sourceIds[0] === sources[0]).map(binding => binding.noteId);
    const firstMeasure = child(child(xml.documentElement!, 'part')!, 'measure')!, attributes = child(firstMeasure, 'attributes')!;
    appendElement(attributes, 'staves', '2');
    const clef = appendElement(attributes, 'clef'); clef.setAttribute('number', '2'); appendElement(clef, 'sign', 'F'); appendElement(clef, 'line', '4');
    for (const id of ids.slice(1)) {
      const note = index.notes.get(id)!.element;
      const staff = child(note, 'staff') ?? appendElement(note, 'staff'); staff.textContent = '2';
    }
    initial.xml = serializeMusicXml(xml);
    const editor = await createScoreEditor(snapshotScoreDocument(initial));
    const changed = (await editor.apply([{ type: 'set-pitch', noteId: ids.at(-1)!, pitch: { step: 'E', octave: 4 } }], 0)).document;
    const after = indexMusicXml(parseMusicXml(changed.xml));
    for (const binding of backing(changed).bindings) if (binding.sourceIds.length) {
      assert.equal(after.notes.get(binding.noteId)!.view.midiPitch, binding.sourceIds[0] === sources[0] ? 64 : 60);
    }
    assert.ok(ids.slice(1).every(id => after.notes.get(id)!.view.staff === 2));
    assert.deepEqual(snapshotScoreDocument(changed), changed); assert.deepEqual(backing(await editor.undo(1)), backing(initial));
    assert.ok(childElements(after.notes.get(ids[0]!)!.element, 'tie').some(tie => tie.getAttribute('type') === 'start'));
  });
}
