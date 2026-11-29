import { isDeepStrictEqual } from 'node:util';
import { clipMusicFields, clipMusicKey, clipMusicValue } from './clip-note-values.js';
import { captureClipNote } from './clip-validation.js';
import { clipNumberFraction, clipRational } from './clip-time.js';
import { indexMusicXml, midiToPitch } from './index.js';
import { applyLeafScoreEdits } from './leaf-transaction.js';
import { indexPlaybackBindings, linkedAttackVelocity, playbackBindingKey } from './playback-bindings.js';
import { linkedClipPlayback, projectLinkedClip } from './linked-clip-projection.js';
import { scorePerformanceView } from './performance-groups.js';
import { durationBeats } from './rhythm-time.js';
import { snapshotScoreDocument } from './snapshot.js';
import { NOTE_VALUES, ScoreError, type ClipScoreSource, type ClipSourceNote, type ScoreDocument } from './types.js';
import { parseMusicXml, serializeMusicXml } from './xml.js';

const fail = (): never => { throw new ScoreError('invalid-edit', 'The Live notes cannot be matched to this score safely. Keep this draft or capture the Clip as a new score.'); };
const coordinates = [['pitch', 'startTime'], ['pitch', 'duration'], ['startTime', 'duration']] as const;
type Side = 'before' | 'after';
type Bucket = Record<Side, Set<number>>;

/** A change must be forced by the complete two-coordinate correspondence on both snapshots. */
export function matchedSources(before: ClipScoreSource[], notes: readonly ClipSourceNote[]) {
  if (before.length !== notes.length) return fail();
  const after = notes.map(captureClipNote);
  const buckets = new Map<string, Bucket>();
  function index(values: ClipSourceNote[], side: Side) {
    return values.map((note, i) => coordinates.map(([a, b], pair) => {
      const key = JSON.stringify([pair, note[a], note[b]]);
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { before: new Set(), after: new Set() };
        buckets.set(key, bucket);
      }
      bucket[side].add(i);
      return bucket;
    }));
  }
  const groups = { before: index(before, 'before'), after: index(after, 'after') };
  const pending: { side: Side; i: number }[] = [];
  const matches = { before: new Map<number, number>(), after: new Map<number, number>() };
  for (const side of ['before', 'after'] as const) {
    for (const i of groups[side].keys()) pending.push({ side, i });
  }

  function recordMatch(side: Side, i: number, partner: number) {
    matches[side].set(i, partner);
    const other = side === 'before' ? 'after' : 'before';
    for (const bucket of groups[side][i]!) {
      bucket[side].delete(i);
      // This bucket can yield a new forced match only as its last two members leave.
      if (bucket[side].size <= 1) for (const j of bucket[other]) pending.push({ side: other, i: j });
    }
  }
  while (pending.length) {
    const { side, i } = pending.pop()!;
    if (matches[side].has(i)) continue;
    const other = side === 'before' ? 'after' : 'before';
    const candidates = groups[side][i]!.map(bucket => bucket[other]);
    if (candidates.some(bucket => bucket.size > 1)) continue;
    const distinct = new Set(candidates.flatMap(bucket => [...bucket]));
    if (distinct.size === 0) return fail();
    if (distinct.size > 1) continue;
    const j = distinct.values().next().value!;
    recordMatch(side, i, j);
    recordMatch(other, j, i);
  }

  // Ambiguous sources may retain their own values only if the remaining musical multisets agree.
  const remaining = new Map<string, number>();
  for (const [i, note] of after.entries()) {
    if (matches.after.has(i)) continue;
    const key = clipMusicKey(note);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  return before.map((source, i) => {
    const partner = matches.before.get(i);
    if (partner !== undefined) {
      const next = after[partner]!;
      if (clipMusicKey(next) !== clipMusicKey(source)) return { ...next, id: source.id };
    } else {
      const key = clipMusicKey(source), count = remaining.get(key);
      if (!count) return fail();
      remaining.set(key, count - 1);
    }
    return { ...source };
  });
}

export async function refreshClipNotation(document: ScoreDocument, groupId: string, partId: string, before: ClipScoreSource[], notes: readonly ClipSourceNote[],review?:import('./review-comments.js').NativeReviewChange) {
  const sources = matchedSources(before, notes);
  const {sources:original, authoredReleases} = await linkedClipPlayback(document, groupId, partId);
  const expected = new Map(original.map(source => [source.id, { ...source }]));
  const velocityChanges = new Set<string>(), releaseChanges = new Set<string>();
  let score = scorePerformanceView(document);
  const group = () => {
    const target = score.groups.find(item => item.id === groupId);
    return target?.kind === 'clip' ? target : fail();
  };
  const ownedIds = new Set(group().sources.map(source => source.id));
  const changes = sources.flatMap((host, i) => {
    const old = before[i]!, local = expected.get(old.id);
    const changed = clipMusicFields.filter(key => clipMusicValue(host, key) !== clipMusicValue(old, key));
    if (!changed.length) return [];
    if (!local || !ownedIds.has(old.id) || changed.some(key => clipMusicValue(local, key) !== clipMusicValue(old, key) && clipMusicValue(local, key) !== clipMusicValue(host, key))) return fail();
    return [{host, local, changed}];
  });
  // Clear accepted expression while the binding still owns its original XML endpoints.
  for (const {host, changed} of changes) {
    if (changed.includes('releaseVelocity')) for (const id of authoredReleases.get(host.id) ?? []) releaseChanges.add(id);
    if (changed.includes('velocity')) velocityChanges.add(host.id);
  }
  if (velocityChanges.size || releaseChanges.size) {
    const xml = parseMusicXml(score.xml);
    const index = indexMusicXml(xml), bindings = indexPlaybackBindings(score.bindings, index);
    let cleared = false;
    for (const id of velocityChanges) {
      const binding = bindings.get(playbackBindingKey(groupId, id));
      if (!binding || linkedAttackVelocity(binding) === undefined) continue;
      for (const note of binding.notes) note.element.removeAttribute('dynamics');
      cleared = true;
    }
    for (const id of releaseChanges) {
      const endpoint = index.notes.get(id)?.element;
      if (endpoint?.hasAttribute('end-dynamics')) { endpoint.removeAttribute('end-dynamics'); cleared = true; }
    }
    if (cleared) score.xml = serializeMusicXml(xml);
  }
  for (const {host, local, changed} of changes) {
    const root = () => {
      const index = indexMusicXml(parseMusicXml(score.xml));
      const bound = score.bindings.filter(b => b.source.groupId === groupId && b.source.sourceId === host.id).map(b => index.notes.get(b.noteId)!);
      const first = bound.sort((a, b) => clipRational(a.view.at).compare(b.view.at))[0];
      if (!first || first.view.partId !== partId) return fail();
      return first;
    };
    if (changed.includes('pitch') && local.pitch !== host.pitch) {
      const note = root();
      score = scorePerformanceView(applyLeafScoreEdits(score, [{ type: 'set-pitch', noteId: note.view.id, pitch: midiToPitch(host.pitch - note.transpose) }],undefined,undefined,review).document);
    }
    if (changed.includes('startTime') && local.startTime !== host.startTime) {
      const note = root(), at = clipNumberFraction(host.startTime).sub(clipNumberFraction(local.startTime)).add(note.view.at);
      score = scorePerformanceView(applyLeafScoreEdits(score, [{ type: 'transform-events', mode: 'move', noteIds: [note.view.id], anchorNoteId: note.view.id, target: { partId, sharedAt: at.toFraction() } }],undefined,undefined,review).document);
    }
    if (changed.includes('duration') && local.duration !== host.duration) {
      const note = root(), bindings = score.bindings.filter(b => b.source.groupId === groupId && b.source.sourceId === host.id);
      if (bindings.length !== 1) return fail();
      const length = clipNumberFraction(host.duration).sub(clipNumberFraction(local.duration)).add(note.view.duration);
      const duration = NOTE_VALUES.flatMap(value => [0, 1, 2, 3].map(dots => ({ value, dots }))).find(d => durationBeats(d).equals(length));
      if (!duration) return fail();
      score = scorePerformanceView(applyLeafScoreEdits(score, [{ type: 'set-duration', noteIds: [note.view.id], duration }],undefined,undefined,review).document);
    }
  }
  const updatedSources = new Map(group().sources.map(source => [source.id, source]));
  for (const {host, local, changed} of changes) {
    const updated = updatedSources.get(host.id);
    if (!updated) return fail();
    for (const key of changed) {
      if (host[key] === undefined) { delete local[key]; delete updated[key]; }
      else {
        Object.assign(local, { [key]: host[key] });
        if (key !== 'pitch' && key !== 'startTime' && key !== 'duration') Object.assign(updated, { [key]: host[key] });
      }
    }
  }
  const candidate = snapshotScoreDocument(score);
  if (candidate.xml !== document.xml) {
    const ids = (xml: string) => {
      const { parts, annotations, directions, declarations } = indexMusicXml(parseMusicXml(xml)).view;
      return new Set([...parts, ...annotations, ...directions, ...declarations].map(item => item.id));
    };
    const retained = ids(candidate.xml);
    for (const id of ids(document.xml)) if (!retained.has(id)) fail();
  }
  const projected = await projectLinkedClip(candidate, groupId, partId);
  if (projected.length !== expected.size || projected.some(source => !expected.has(source.id) || clipMusicKey(source) !== clipMusicKey(expected.get(source.id)!))) fail();
  return { document: isDeepStrictEqual(scorePerformanceView(document), candidate) ? document : candidate, sources };
}
