import type { IndexedScoreNote, indexMusicXml } from './index.js';
import { ScoreError } from './types.js';

/** A chord is selected through any head. Separate staves and parts have independent pitch ranks. */
export function voiceDistributionSelection(index: Pick<ReturnType<typeof indexMusicXml>, 'notes'>, noteIds: readonly string[]) {
  const selected = new Set<string>();
  for (const id of noteIds) {
    const note = index.notes.get(id);
    if (!note) throw new ScoreError('missing-note', 'The selected note is no longer in this score.');
    if (note.view.kind !== 'rest') selected.add(note.chordLeaderId);
  }

  const groups = new Map<string, IndexedScoreNote[]>(), voices = new Map<string, Set<string>>();
  let width = 0, multipleVoices = false;
  for (const note of index.notes.values()) {
    if (!selected.has(note.chordLeaderId)) continue;
    const { partId, staff, voice, at, grace, kind } = note.view;
    if (grace || kind !== 'pitched')
      throw new ScoreError('invalid-edit', 'Select measured pitched notes to distribute voices.');
    if (index.notes.get(note.chordLeaderId)!.view.staff !== staff)
      throw new ScoreError('invalid-edit', 'Choose a single staff for each chord.');
    const lane = JSON.stringify([partId, staff]), labels = voices.get(lane) ?? new Set<string>();
    voices.set(lane, labels.add(voice));
    multipleVoices ||= labels.size > 1;
    const onset = JSON.stringify([partId, staff, at]), group = groups.get(onset) ?? [];
    group.push(note);
    groups.set(onset, group);
    width = Math.max(width, group.length);
  }
  return { groups, width, multipleVoices };
}
