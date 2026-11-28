import { isDeepStrictEqual } from 'node:util';
import { respellScorePitch } from './event-transform-pitch.js';
import { indexMusicXml } from './index.js';
import { applyLeafScoreEdits } from './leaf-transaction.js';
import type { PerformanceOrigin } from './note-performance.js';
import { scorePerformanceView } from './performance-groups.js';
import { pitchFraction, soundingPitchFraction } from './pitch-arithmetic.js';
import type { NativeReviewChange } from './review-comments.js';
import { rational } from './rhythm-time.js';
import { assertCompleteSourceTies, scoreSustainKeys } from './ties.js';
import { ScoreError, type ScoreDocument, type ScoreEdit } from './types.js';
import { parseMusicXml } from './xml.js';

export interface PublishedPitchChange { origin: PerformanceOrigin; baselinePressureKeys?: readonly number[]; baselinePitch: number; localPitch: number; observedPitch: number }

export function sharedPublishedNote(): never {
  throw new ScoreError('invalid-edit', 'Several playback visits share this score note. Capture the Clip as a new score to keep this performance.');
}

function incomplete(): never {
  throw new ScoreError('invalid-edit', 'This Clip contains only part of the original sounding note. Capture the Clip as a new score.');
}

/** The pitch setter must own exactly the native members heard in the published row. */
export function applyPublishedPitches(leaf: ScoreDocument, changes: readonly PublishedPitchChange[], review?: NativeReviewChange) {
  const score = leaf.version === 2 ? leaf : scorePerformanceView(leaf);
  const index = indexMusicXml(parseMusicXml(score.xml));
  const keys = scoreSustainKeys(index.notes, score.bindings);
  const sustains = new Map<string, string[]>();
  for (const [id, key] of keys) {
    const members = sustains.get(key) ?? [];
    members.push(id);
    sustains.set(key, members);
  }
  const edits: ScoreEdit[] = [], touched = new Set<string>();
  for (const { origin, baselinePressureKeys, baselinePitch, localPitch, observedPitch } of changes) {
    if (origin.repeated) sharedPublishedNote();
    if (!origin.complete) incomplete();
    if (origin.percussion) throw new ScoreError('invalid-edit',
      'This MIDI key selects a percussion instrument. Capture the Clip as a new score.');
    const protectsPitch = (key:number) => key === baselinePitch || key === observedPitch;
    if (baselinePressureKeys?.some(protectsPitch) || origin.pressureKeys?.some(protectsPitch)) throw new ScoreError('invalid-edit',
      'The original or new key carries recorded polyphonic pressure during this note. Capture the Clip as a new score.');
    if (!origin.ordinary) throw new ScoreError('invalid-edit',
      'This note needs its original percussion, tablature or grace-note notation. Capture the Clip as a new score.');
    const members = origin.members.map(id => index.notes.get(id) ?? incomplete())
      .sort((a, b) => rational(a.view.at).compare(b.view.at));
    const head = members[0]!;
    const peers = sustains.get(keys.get(head.view.id)!);
    if (!peers || !isDeepStrictEqual([...peers].sort(), origin.members)) incomplete();
    assertCompleteSourceTies(members);
    if (localPitch !== baselinePitch && localPitch !== observedPitch ||
      members.some(note => !soundingPitchFraction(note.view.pitch!, note.transpose).equals(localPitch)))
      throw new ScoreError('invalid-edit', 'Live and the score changed the pitch of the same note. Capture the Clip as a new score.');
    for (const id of origin.members) {
      if (touched.has(id)) sharedPublishedNote();
      touched.add(id);
    }
    if (localPitch !== observedPitch) {
      const written = pitchFraction(observedPitch).sub(pitchFraction(head.transpose));
      edits.push({ type: 'set-pitch', noteId: head.view.id, pitch: respellScorePitch(written, head.view.pitch!) });
    }
  }
  return { touched, document: edits.length ? applyLeafScoreEdits(leaf, edits, undefined, undefined, review).document : leaf };
}
