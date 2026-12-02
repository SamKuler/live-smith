import type Fraction from 'fraction.js';
import { isDeepStrictEqual } from 'node:util';
import { clipNumberFraction } from './clip-time.js';
import type { RoutedTransform, SharedNoteSpan } from './event-transform-plan.js';
import { measureTimeline } from './measure-timeline.js';
import { writtenNoteBeat } from './section-note-beats.js';
import { clipMusicValue } from './clip-note-values.js';
import { respellScorePitch } from './event-transform-pitch.js';
import type { indexMusicXml, IndexedScoreNote } from './index.js';
import { beginLeafScoreEdits } from './leaf-transaction.js';
import type { PerformanceOrigin } from './note-performance.js';
import { pitchFraction, soundingPitchFraction } from './pitch-arithmetic.js';
import { insertPublishedNotes, preservePublishedStructure, publishedDeletionPitchMatches, type PublishedAddition } from './published-note-structure.js';
import type { NativeReviewChange } from './review-comments.js';
import { rational } from './rhythm-time.js';
import { assertCompleteSourceTies, scoreSustainKeys } from './ties.js';
import { ScoreError, type LiveScoreSource, type ScoreDocument, type ScoreEdit, type ScoreVelocityEdit } from './types.js';

type PublishedField = 'pitch' | 'startTime' | 'duration' | 'velocity' | 'releaseVelocity';
export interface PublishedNoteChange {
  origin: PerformanceOrigin;
  baseline: LiveScoreSource;
  local: LiveScoreSource;
  observed: LiveScoreSource;
  fields: readonly PublishedField[];
}

const conflicts: Record<PublishedField, string> = {
  startTime: 'Live and the score changed the start of the same note. Capture the Clip as a new score.',
  duration: 'Live and the score changed the duration of the same note. Capture the Clip as a new score.',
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

function nativeSustain(index: ReturnType<typeof indexMusicXml>, bindings: ScoreDocument['bindings']) {
  const keys = scoreSustainKeys(index.notes, bindings);
  const sustains = new Map<string, string[]>();
  for (const [id, key] of keys) {
    const members = sustains.get(key) ?? [];
    members.push(id);
    sustains.set(key, members);
  }
  return (origin: PerformanceOrigin) => {
    const members = origin.members.map(id => index.notes.get(id) ?? incomplete())
      .sort((a, b) => rational(a.view.at).compare(b.view.at));
    const head = members[0]!;
    const peers = sustains.get(keys.get(head.view.id)!);
    if (!peers || !isDeepStrictEqual([...peers].sort(), origin.members)) incomplete();
    assertCompleteSourceTies(members);
    return members;
  };
}

function publishedPitchEdit({ origin, baseline, local, observed }: PublishedNoteChange, sustain: ReturnType<typeof nativeSustain>): ScoreEdit | undefined {
  if (origin.percussion) throw new ScoreError('invalid-edit',
    'This MIDI key selects a percussion instrument. Capture the Clip as a new score.');
  const protectsPitch = (key:number) => key === baseline.pitch || key === observed.pitch;
  if (baseline.pressureKeys?.some(protectsPitch) || origin.pressureKeys?.some(protectsPitch)) throw new ScoreError('invalid-edit',
    'The original or new key carries recorded polyphonic pressure during this note. Capture the Clip as a new score.');
  if (!origin.ordinary) throw new ScoreError('invalid-edit',
    'This note needs its original percussion, tablature or grace-note notation. Capture the Clip as a new score.');
  const members = sustain(origin), head = members[0]!;
  if (members.some(note => !soundingPitchFraction(note.view.pitch!, note.transpose).equals(local.pitch)))
    throw new ScoreError('invalid-edit', conflicts.pitch);
  if (local.pitch !== observed.pitch) {
    const written = pitchFraction(observed.pitch).sub(pitchFraction(head.transpose));
    return { type: 'set-pitch', noteId: head.view.id, pitch: respellScorePitch(written, head.view.pitch!) };
  }
}

function mergedPerformedSpan({origin:{performed}, local, observed, fields}: PublishedNoteChange): SharedNoteSpan {
  const start = fields.includes('startTime') && local.startTime !== observed.startTime
    ? clipNumberFraction(observed.startTime) : performed.start;
  const duration = fields.includes('duration') && local.duration !== observed.duration
    ? clipNumberFraction(observed.duration) : performed.end.sub(performed.start);
  return {start,end:start.add(duration)};
}

export function invertPublishedTime(mapTime: PerformanceOrigin['clock']['mapTime'], wanted: Fraction, release: boolean) {
  const at = mapTime.inverse(wanted);
  if (!mapTime(at,release).equals(wanted)) throw new ScoreError('invalid-edit',
    'The performed timing cannot be written exactly at this score position. Capture the Clip as a new score.');
  return at;
}

/** Move on the performed clock, invert the actual visit, then retain the recording's
 * offset from its native engraving. Start and release use opposite insertion edges. */
function publishedSpan(origin: PerformanceOrigin, target: SharedNoteSpan, members: readonly IndexedScoreNote[], timeline: ReturnType<typeof measureTimeline>) {
  const {clock,performed} = origin;
  function nativeEndpoint(written: Fraction, key: 'start'|'end') {
    const source = (clock.recorded?.[key] ?? written).add(clock.runOffset);
    const endpoint = key === 'end';
    const wanted = clock.mapTime(source,endpoint).add(target[key].sub(performed[key]));
    const beat = invertPublishedTime(clock.mapTime,wanted,endpoint);
    return written.add(beat.sub(source));
  }
  const head = members[0]!, tail = members.at(-1)!;
  const start = nativeEndpoint(writtenNoteBeat(timeline,head),'start');
  const end = nativeEndpoint(writtenNoteBeat(timeline,tail).add(tail.view.duration),'end');
  if (end.compare(start) <= 0) throw new ScoreError('invalid-edit', 'The performed duration cannot retain the original note timing. Capture the Clip as a new score.');
  return {start,end};
}

interface PublishedDeletion {origin:PerformanceOrigin; baseline:LiveScoreSource}
export interface PublishedNoteStructure {deleted:readonly PublishedDeletion[]; added:readonly PublishedAddition[]}

function velocityRange():never {
  throw new ScoreError('invalid-edit', 'Score readback needs whole-number attack velocities from 1 to 127 and release velocities from 0 to 127. Capture the Clip as a new score to keep these values.');
}

function noteVelocity(value:number, minimum:number) {
  if (!Number.isInteger(value) || value<minimum || value>127) velocityRange();
  return value;
}

/** Resolve all edits against the native endpoints heard in the published performance. */
export function applyPublishedNoteEdits(leaf: ScoreDocument, changes: readonly PublishedNoteChange[], review?: NativeReviewChange, structure?: PublishedNoteStructure) {
  const transaction = beginLeafScoreEdits(leaf, undefined, undefined, undefined, review);
  let sustain: ReturnType<typeof nativeSustain> | undefined, clock: ReturnType<typeof measureTimeline> | undefined;
  const originalSustain = (origin:PerformanceOrigin) => (sustain ??= nativeSustain(transaction.readNotation().index,leaf.bindings))(origin);
  const spans = new Map<string, SharedNoteSpan>();
  const rows = new Map<string,{id:string;target:SharedNoteSpan}>();
  const timing = new Map<string,{target:SharedNoteSpan; members:readonly string[]}>();
  const pitches: ScoreEdit[] = [], attacks: ScoreVelocityEdit[] = [], releases: ScoreVelocityEdit[] = [];
  const touched = new Set<string>();
  function claim(origin:PerformanceOrigin) {
    if (origin.repeated) sharedPublishedNote();
    if (!origin.complete) incomplete();
    for (const id of origin.members) {
      if (touched.has(id)) sharedPublishedNote();
      touched.add(id);
    }
  }
  for (const change of changes) {
    const { origin, baseline, local, observed } = change;
    claim(origin);
    for (const field of change.fields) {
      const current = clipMusicValue(local, field), value = clipMusicValue(observed, field);
      if (current !== value && current !== clipMusicValue(baseline, field))
        throw new ScoreError('invalid-edit', conflicts[field]);
      if (field === 'pitch') {
        const edit = publishedPitchEdit(change,originalSustain);
        if (edit) pitches.push(edit);
        continue;
      }
      if (field === 'startTime' || field === 'duration') continue;
      noteVelocity(value,field === 'velocity' ? 1 : 0);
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
    if (change.fields.some(field => (field === 'startTime' || field === 'duration') && local[field] !== observed[field])) {
      const members = originalSustain(origin), head = members[0]!.view.id;
      clock ??= measureTimeline(transaction.readNotation().index);
      const target=mergedPerformedSpan(change);
      spans.set(head,publishedSpan(origin,target,members,clock));
      rows.set(head,{id:local.id,target});
    }
  }
  const removals:string[] = [], removedMembers=new Set<string>();
  for (const {origin,baseline} of structure?.deleted ?? []) {
    claim(origin);
    const members=originalSustain(origin);
    if (!origin.percussion && members.some(note=>!publishedDeletionPitchMatches(note,baseline.pitch)))
      throw new ScoreError('invalid-edit','Live deleted a note that changed in the score. Capture the Clip as a new score.');
    removals.push(members[0]!.view.id);
    for (const member of members) removedMembers.add(member.view.id);
  }
  const edits = [...releases, ...attacks, ...pitches];
  function applyEdits() {
    for (const noteId of removals) transaction.applyOne({type:'delete-note',noteId});
    // Resolve release endpoints on the original ties before changing attacks or pitches.
    for (const edit of edits) transaction.applyOne(edit);
    if (spans.size) {
      const [anchor,span] = spans.entries().next().value!;
      const move: RoutedTransform = {type:'transform-events',mode:'move',noteIds:[...spans.keys()],anchorNoteId:anchor,
        target:{partId:changes[0]!.origin.partId,sharedAt:span.start.toFraction()},sharedSpans:spans};
      transaction.applyOne(move,feedback=>{
        for (const [head,row] of rows) {
          const members=feedback.byOriginalNote?.get(head)?.selection ?? incomplete();
          timing.set(row.id,{target:row.target,members:[...members].sort()});
        }
      });
    }
    const additions=(structure?.added ?? []).map(addition=>({...addition,anchors:addition.anchors.map(anchor=>({...anchor,members:timing.get(anchor.id)?.members ?? anchor.members}))}));
    const inserted=insertPublishedNotes(transaction,additions);
    for (const [i,ids] of inserted.entries()) {
      const observed=additions[i]!.observed, noteId=ids[0] ?? incomplete();
      const releaseVelocity=noteVelocity(clipMusicValue(observed,'releaseVelocity'),0);
      const velocity=noteVelocity(clipMusicValue(observed,'velocity'),1);
      transaction.applyOne({type:'set-note-release-velocity',noteId,releaseVelocity});
      transaction.applyOne({type:'set-note-velocity',noteId,velocity});
    }
    return inserted;
  }
  const inserted=removals.length || spans.size || structure?.added.length
    ? preservePublishedStructure(transaction,applyEdits,removedMembers)
    : applyEdits();
  return { touched, timing, inserted, document: edits.length || spans.size || removals.length || inserted.length ? transaction.finish().document : leaf };
}
