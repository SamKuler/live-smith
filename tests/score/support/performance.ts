import { inspectScoreDocument } from '../../../src/score/document.js';
import type { ClipScoreBacking, MidiScoreBacking, ScoreDocument } from '../../../src/score/types.js';

/** Project a single-source score for assertions shared by legacy and grouped snapshots. */
export function midiBacking(score: ScoreDocument): MidiScoreBacking {
  if (score.version === 1) return score.midi!;
  const group = score.groups.find(value => value.kind === 'midi');
  if (!group || group.kind !== 'midi') throw new Error('Expected MIDI backing.');
  const byNote = new Map(score.bindings.filter(value => value.source.groupId === group.id).map(value => [value.noteId, value.source.sourceId]));
  return { performance: group.performance, parts: group.parts, endpointResiduals: group.endpointResiduals,
    bindings: inspectScoreDocument(score).notes.flatMap(note => byNote.has(note.id) ? [{ noteId: note.id, sourceIds: [byNote.get(note.id)!] }] : note.kind !== 'pitched' ? [{ noteId: note.id, sourceIds: [] }] : []) };
}
export function clipBacking(score: ScoreDocument): ClipScoreBacking {
  if (score.version === 1) return score.clipSource!;
  const group = score.groups.find(value => value.kind === 'clip');
  if (!group || group.kind !== 'clip') throw new Error('Expected Clip backing.');
  const byNote = new Map(score.bindings.filter(value => value.source.groupId === group.id).map(value => [value.noteId, value.source.sourceId]));
  return { sources: group.sources, sourceOrigin: group.sourceOrigin, endpointResiduals: group.endpointResiduals,
    partId: score.defaults.find(value => value.groupId === group.id)?.partId ?? 'P1',
    bindings: inspectScoreDocument(score).notes.flatMap(note => byNote.has(note.id) ? [{ noteId: note.id, sourceIds: [byNote.get(note.id)!] }] : note.kind !== 'pitched' ? [{ noteId: note.id, sourceIds: [] }] : []) };
}
