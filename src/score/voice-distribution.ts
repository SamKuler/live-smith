import Fraction from 'fraction.js';
import type { Document } from '@xmldom/xmldom';
import { hasBeamFlag, setBeamFlag } from './beam-flags.js';
import { indexMusicXml, type IndexedScoreNote } from './index.js';
import { lyricVerse } from './lyric-relations.js';
import { measureKey, measureTimeline } from './measure-timeline.js';
import { beamDepth } from './rhythm-beams.js';
import { captureStaffRecordingControls, type StaffRecordingSnapshot } from './staff-recording-controls.js';
import { staffAssignments, transferStaffNotes } from './staff-distribution.js';
import { ScoreError, type ScoreDistribution, type ScoreEditFeedback, type ScoreVoiceDistribution, type SoundTieSource } from './types.js';
import { staffDistributionChanges, type DistributionLane } from './staff-distribution-selection.js';
import { voiceDistributionSelection } from './voice-distribution-selection.js';
import { writeDistributedMeasures } from './voice-distribution-time.js';
import { plainVoiceSpace, writeVoice } from './voice-exchange.js';
import { voiceDirectionContext } from './voice-exchange-directions.js';
import { captureVoiceRelations, verifyVoiceSoundTies } from './voice-exchange-relations.js';
import { child, childElements, replaceText } from './xml.js';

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

function voiceAssignments(index: ReturnType<typeof indexMusicXml>, edit: ScoreVoiceDistribution) {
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

  const assignments = new Map<string, DistributionLane>();
  for (const group of groups.values()) {
    for (const [i, note] of group.entries())
      assignments.set(note.view.id, { staff: note.view.staff, voice: labels[split ? i : 0]! });
  }
  return assignments;
}

export function applyVoiceDistribution(document: Document, edit: ScoreDistribution,
  soundTieSource: (note: IndexedScoreNote) => SoundTieSource | undefined, current: StaffRecordingSnapshot): ScoreEditFeedback {
  const index = indexMusicXml(document);
  const byStaff = edit.type === 'split-staves' || edit.type === 'merge-staves';
  const assignments = byStaff
    ? staffAssignments(index, edit) : voiceAssignments(index, edit);
  const clock = measureTimeline(index);
  const selection = [...assignments.keys()], selected = new Set(selection);
  const notes = selection.map(id => index.notes.get(id)!);
  const changed = byStaff ? staffDistributionChanges(notes, edit) : notes.some(({ view }) =>
    view.voice !== assignments.get(view.id)!.voice || edit.type === 'split-voices' && view.chord);
  if (changed) {
    const attacks = new Map<string, IndexedScoreNote[]>();
    for (const note of notes) {
      const { staff, voice } = assignments.get(note.view.id)!;
      const key = JSON.stringify([note.view.partId, staff, voice, note.view.at]);
      const chord = attacks.get(key) ?? [];
      chord.push(note);
      attacks.set(key, chord);
    }
    for (const chord of attacks.values()) if (chord.length > 1) checkMergedChord(chord);
    const directions = voiceDirectionContext(index, plainVoiceSpace);
    const verify = captureVoiceRelations(index, directions, new Set(notes.map(n => n.view.partId)), selected);
    const principals = new Set<string>();
    for (const { view } of index.annotations.annotations) {
      if (view.kind === 'figured-bass') principals.add(view.noteId);
      if (view.kind !== 'grace' || !view.noteId) continue;
      principals.add(view.noteId);
      const lane = assignments.get(view.noteId);
      if (lane) assignments.set(view.graceNoteId, lane);
    }
    verifyVoiceSoundTies(index, clock, new Map([...assignments].map(([id, lane]) => [id, lane.voice])), soundTieSource);
    const verifyControls = byStaff ? captureStaffRecordingControls(index, assignments, soundTieSource, current) : undefined;
    const checkStaff = byStaff ? transferStaffNotes(index, clock, assignments, soundTieSource) : undefined;
    for (const [direction, owners] of directions.owners) {
      const { voice, staff } = direction.view.position;
      if (voice === null || !owners.some(n => assignments.has(n.view.id))) continue;
      const targets = owners.map(n => assignments.get(n.view.id) ?? n.view);
      const first = targets[0]!;
      if (first.voice !== voice && targets.every(t => t.voice === first.voice)) writeVoice(direction.element, first.voice);
      if (byStaff && staff !== null && first.staff !== staff && targets.every(t => t.staff === first.staff)) {
        const { element, view } = direction;
        const sound = child(element, 'sound');
        if (view.hasListening || [...directions.kinds.get(direction)!.keys()].some(kind => kind.startsWith('pedal:')) ||
            sound && (Array.from(sound.attributes).some(a => a.name !== 'dynamics' && a.name !== 'id') || childElements(sound).length))
          throw new ScoreError('invalid-edit','Keep playback controls on their original staff.');
        replaceText(child(element, 'staff')!, String(first.staff));
      }
    }
    writeDistributedMeasures(document, index, assignments, directions, principals);
    const candidate = indexMusicXml(document);
    checkStaff?.(candidate);
    distributeFlags(index, candidate, selection);
    verify(candidate, new Set(assignments.keys()));
    verifyControls?.();
  }

  const onset = (n: IndexedScoreNote) => clock.at(clock.measureMap.get(measureKey(n.view.partId, n.view.measureIndex))!, new Fraction(n.view.at));
  const first = notes.reduce((a, b) => onset(a).compare(onset(b)) <= 0 ? a : b).view;
  const measure = clock.measureMap.get(measureKey(first.partId, first.measureIndex))!;
  return { selection, cursor: { partId: first.partId, measureIndex: first.measureIndex, ...assignments.get(first.id)!, offset: new Fraction(first.at).sub(measure.start).toFraction() } };
}
