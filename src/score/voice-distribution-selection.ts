import type { IndexedScoreNote, indexMusicXml } from './index.js';
import { ScoreError } from './types.js';
import { childElements } from './xml.js';

type Index = ReturnType<typeof indexMusicXml>;

/** A single selected head includes the chord. Traverse only bars containing a selected event. */
export function* distributionNotes(index: Index, noteIds: readonly string[]) {
  const bars = new Set<IndexedScoreNote['element']>();
  const selected = new Set<string>();
  for (const id of noteIds) {
    const note = index.notes.get(id);
    if (!note) throw new ScoreError('missing-note', 'The selected note is no longer in this score.');
    if (note.view.kind === 'rest') continue;
    bars.add(note.element.parentElement!);
    selected.add(note.chordLeaderId);
  }
  for (const bar of bars) for (const element of childElements(bar, 'note')) {
    const note = index.notes.get(element.getAttribute('id')!)!;
    if (!selected.has(note.chordLeaderId)) continue;
    if (note.view.grace || note.view.kind !== 'pitched')
      throw new ScoreError('invalid-edit', 'Select measured pitched notes to distribute voices.');
    yield note;
  }
}

/** Separate staves and parts have independent pitch ranks. */
export function voiceDistributionSelection(index: Index, noteIds: readonly string[]) {
  const groups = new Map<string, IndexedScoreNote[]>(), voices = new Map<string, Set<string>>();
  let width = 0, multipleVoices = false;
  for (const note of distributionNotes(index, noteIds)) {
    const { partId, staff, voice, at } = note.view;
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
  for (const group of groups.values()) group.sort((a, b) => b.view.midiPitch! - a.view.midiPitch!);
  return { groups, width, multipleVoices };
}
