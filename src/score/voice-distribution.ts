import Fraction from 'fraction.js';
import type { Document } from '@xmldom/xmldom';
import { hasBeamFlag, setBeamFlag } from './beam-flags.js';
import { indexMusicXml, type IndexedScoreNote } from './index.js';
import { lyricVerse } from './lyric-relations.js';
import { measureKey, measureTimeline } from './measure-timeline.js';
import { beamDepth } from './rhythm-beams.js';
import { ScoreError, type ScoreEditFeedback, type ScoreVoiceDistribution, type SoundTieSource } from './types.js';
import { voiceDistributionSelection } from './voice-distribution-selection.js';
import { writeDistributedMeasures } from './voice-distribution-time.js';
import { writeVoice } from './voice-exchange.js';
import { voiceDirectionContext } from './voice-exchange-directions.js';
import { captureVoiceRelations, verifyVoiceSoundTies } from './voice-exchange-relations.js';
import { child, childElements } from './xml.js';

/** Flags belong to written stems. A shared flag follows each new stem and coalesces on a merged carrier. */
function distributeFlags(before: ReturnType<typeof indexMusicXml>, after: ReturnType<typeof indexMusicXml>, selected: readonly string[]) {
  const carriers = new Set<string>();
  for (const id of selected) {
    const previous = before.notes.get(id)!;
    if (hasBeamFlag(before.notes.get(previous.chordLeaderId)!.element)) carriers.add(after.notes.get(id)!.chordLeaderId);
  }
  for (const id of selected) {
    const note = after.notes.get(id)!;
    if (!carriers.has(note.chordLeaderId)) continue;
    if (child(note.element, 'beam') || !note.view.chord && beamDepth(note.element, new Fraction(note.view.duration)) < 1)
      throw new ScoreError('invalid-edit', 'Resolve independent beam marks on this chord tone before editing the stem.');
    setBeamFlag(note.element, !note.view.chord);
  }
}

function checkMergedChord(notes: IndexedScoreNote[]) {
  const verses = new Set<string>();
  for (const { view, element } of notes) {
    if (view.cue !== notes[0]!.view.cue)
      throw new ScoreError('invalid-edit', 'Keep cue notes and playing notes in separate chords.');
    for (const lyric of childElements(element, 'lyric')) {
      const verse = lyricVerse(lyric);
      if (verses.has(verse))
        throw new ScoreError('invalid-edit', 'Keep each lyric verse on a single note of the merged chord.');
      verses.add(verse);
    }
  }
}

export function applyVoiceDistribution(document: Document, edit: ScoreVoiceDistribution,
  soundTieSource: (note: IndexedScoreNote) => SoundTieSource | undefined): ScoreEditFeedback {
  const index = indexMusicXml(document);
  const { groups, width, multipleVoices } = voiceDistributionSelection(index, edit.noteIds);
  const split = edit.type === 'split-voices';
  if (!width) throw new ScoreError('invalid-edit', 'Select measured pitched notes to distribute voices.');
  if (split && width < 2)
    throw new ScoreError('invalid-edit', 'Select simultaneous notes on the same staff to split voices.');
  if (!split && !multipleVoices)
    throw new ScoreError('invalid-edit', 'Select notes from at least two voices on the same staff to merge.');
  const labels = split ? edit.voices ?? Array.from({ length: width }, (_, i) => String(i + 1)) : [edit.voice ?? '1'];
  if (split && labels.length < width || new Set(labels).size !== labels.length || labels.some(label => !label || label.trim() !== label))
    throw new ScoreError('invalid-edit', 'Choose a distinct voice label for each simultaneous pitch.');

  const assignments = new Map<string, string>();
  for (const group of groups.values()) {
    if (split) group.sort((a, b) => b.view.midiPitch! - a.view.midiPitch!);
    else if (group.length > 1) checkMergedChord(group);
    for (const [i, note] of group.entries()) assignments.set(note.view.id, labels[split ? i : 0]!);
  }

  const clock = measureTimeline(index);
  const selection = [...assignments.keys()], selected = new Set(selection);
  const notes = selection.map(id => index.notes.get(id)!);
  const changed = notes.some(n => n.view.voice !== assignments.get(n.view.id) || split && n.view.chord);
  if (changed) {
    const directions = voiceDirectionContext(index);
    const verify = captureVoiceRelations(index, directions, new Set(notes.map(n => n.view.partId)), selected);
    const principals = new Set<string>();
    for (const { view } of index.annotations.annotations) {
      if (view.kind !== 'grace' || !view.noteId) continue;
      principals.add(view.noteId);
      const voice = assignments.get(view.noteId);
      if (voice) assignments.set(view.graceNoteId, voice);
    }
    verifyVoiceSoundTies(index, clock, assignments, soundTieSource);
    // A voice-scoped direction can follow its owners only when they still agree on a voice.
    for (const [direction, owners] of directions.owners) {
      const { voice } = direction.view.position;
      if (voice === null || !owners.some(n => assignments.has(n.view.id))) continue;
      const targets = new Set(owners.map(n => assignments.get(n.view.id) ?? n.view.voice));
      if (targets.size === 1 && !targets.has(voice)) writeVoice(direction.element, [...targets][0]!);
    }
    writeDistributedMeasures(document, index, assignments, directions, principals);
    const candidate = indexMusicXml(document);
    distributeFlags(index, candidate, selection);
    verify(candidate, new Set(assignments.keys()));
  }

  const onset = (n: IndexedScoreNote) => clock.at(clock.measureMap.get(measureKey(n.view.partId, n.view.measureIndex))!, new Fraction(n.view.at));
  const first = notes.reduce((a, b) => onset(a).compare(onset(b)) <= 0 ? a : b).view;
  const measure = clock.measureMap.get(measureKey(first.partId, first.measureIndex))!;
  return { selection, cursor: { partId: first.partId, measureIndex: first.measureIndex, staff: first.staff,
    voice: assignments.get(first.id)!, offset: new Fraction(first.at).sub(measure.start).toFraction() } };
}
