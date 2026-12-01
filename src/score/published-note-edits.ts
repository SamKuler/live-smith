import { isDeepStrictEqual } from 'node:util';
import { clipMusicValue } from './clip-note-values.js';
import { respellScorePitch } from './event-transform-pitch.js';
import type { indexMusicXml } from './index.js';
import { beginLeafScoreEdits } from './leaf-transaction.js';
import type { PerformanceOrigin } from './note-performance.js';
import { pitchFraction, soundingPitchFraction } from './pitch-arithmetic.js';
import type { NativeReviewChange } from './review-comments.js';
import { rational } from './rhythm-time.js';
import { assertCompleteSourceTies, scoreSustainKeys } from './ties.js';
import { ScoreError, type LiveScoreSource, type ScoreDocument, type ScoreEdit, type ScoreVelocityEdit } from './types.js';

type PublishedField = 'pitch' | 'velocity' | 'releaseVelocity';
export interface PublishedNoteChange {
  origin: PerformanceOrigin;
  baseline: LiveScoreSource;
  local: LiveScoreSource;
  observed: LiveScoreSource;
  fields: readonly PublishedField[];
}

const conflicts: Record<PublishedField, string> = {
  pitch: 'Live and the score changed the pitch of the same note. Capture the Clip as a new score.',
  velocity: 'Live and the score changed the attack velocity of the same note. Capture the Clip as a new score.',
  releaseVelocity: 'Live and the score changed the release velocity of the same note. Capture the Clip as a new score.',
};

export function sharedPublishedNote(): never {
  throw new ScoreError('invalid-edit', 'Several playback visits share this score note. Capture the Clip as a new score to keep this performance.');
}

function incomplete(): never {
  throw new ScoreError('invalid-edit', 'This Clip contains only part of the original sounding note. Capture the Clip as a new score.');
}

function publishedPitchEdit(index: ReturnType<typeof indexMusicXml>, bindings: ScoreDocument['bindings']) {
  const keys = scoreSustainKeys(index.notes, bindings);
  const sustains = new Map<string, string[]>();
  for (const [id, key] of keys) {
    const members = sustains.get(key) ?? [];
    members.push(id);
    sustains.set(key, members);
  }
  return ({ origin, baseline, local, observed }: PublishedNoteChange): ScoreEdit | undefined => {
    if (origin.percussion) throw new ScoreError('invalid-edit',
      'This MIDI key selects a percussion instrument. Capture the Clip as a new score.');
    const protectsPitch = (key:number) => key === baseline.pitch || key === observed.pitch;
    if (baseline.pressureKeys?.some(protectsPitch) || origin.pressureKeys?.some(protectsPitch)) throw new ScoreError('invalid-edit',
      'The original or new key carries recorded polyphonic pressure during this note. Capture the Clip as a new score.');
    if (!origin.ordinary) throw new ScoreError('invalid-edit',
      'This note needs its original percussion, tablature or grace-note notation. Capture the Clip as a new score.');
    const members = origin.members.map(id => index.notes.get(id) ?? incomplete())
      .sort((a, b) => rational(a.view.at).compare(b.view.at));
    const head = members[0]!;
    const peers = sustains.get(keys.get(head.view.id)!);
    if (!peers || !isDeepStrictEqual([...peers].sort(), origin.members)) incomplete();
    assertCompleteSourceTies(members);
    if (members.some(note => !soundingPitchFraction(note.view.pitch!, note.transpose).equals(local.pitch)))
      throw new ScoreError('invalid-edit', conflicts.pitch);
    if (local.pitch !== observed.pitch) {
      const written = pitchFraction(observed.pitch).sub(pitchFraction(head.transpose));
      return { type: 'set-pitch', noteId: head.view.id, pitch: respellScorePitch(written, head.view.pitch!) };
    }
  };
}

/** Resolve all edits against the native endpoints heard in the published performance. */
export function applyPublishedNoteEdits(leaf: ScoreDocument, changes: readonly PublishedNoteChange[], review?: NativeReviewChange) {
  const transaction = beginLeafScoreEdits(leaf, undefined, undefined, undefined, review);
  let pitchEdit: ReturnType<typeof publishedPitchEdit> | undefined;
  const pitches: ScoreEdit[] = [], attacks: ScoreVelocityEdit[] = [], releases: ScoreVelocityEdit[] = [];
  const touched = new Set<string>();
  for (const change of changes) {
    const { origin, baseline, local, observed } = change;
    if (origin.repeated) sharedPublishedNote();
    if (!origin.complete) incomplete();
    for (const id of origin.members) {
      if (touched.has(id)) sharedPublishedNote();
      touched.add(id);
    }
    for (const field of change.fields) {
      const current = clipMusicValue(local, field), value = clipMusicValue(observed, field);
      if (current !== value && current !== clipMusicValue(baseline, field))
        throw new ScoreError('invalid-edit', conflicts[field]);
      if (field === 'pitch') {
        pitchEdit ??= publishedPitchEdit(transaction.readNotation().index, leaf.bindings);
        const edit = pitchEdit(change);
        if (edit) pitches.push(edit);
        continue;
      }
      if (!Number.isInteger(value) || value < (field === 'velocity' ? 1 : 0) || value > 127)
        throw new ScoreError('invalid-edit', 'Score readback needs whole-number attack velocities from 1 to 127 and release velocities from 0 to 127. Capture the Clip as a new score to keep these values.');
      const noteId = origin.members[0]!;
      if (field === 'velocity') {
        const members = transaction.velocityMembers(noteId, 'set-note-velocity');
        if (!isDeepStrictEqual(members.map(note => note.view.id).sort(), origin.members)) incomplete();
        if (current !== value) attacks.push({ type: 'set-note-velocity', noteId, velocity: value });
      } else {
        const ends = transaction.velocityMembers(noteId, 'set-note-release-velocity');
        if (ends.length !== 1 || !origin.members.includes(ends[0]!.view.id)) incomplete();
        if (current !== value) releases.push({ type: 'set-note-release-velocity', noteId, releaseVelocity: value });
      }
    }
  }
  // Resolve release endpoints on the original ties before changing attacks or pitches.
  const edits = [...releases, ...attacks, ...pitches];
  for (const edit of edits) transaction.applyOne(edit);
  return { touched, document: edits.length ? transaction.finish().document : leaf };
}
