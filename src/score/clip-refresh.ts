import { isDeepStrictEqual } from 'node:util';
import { captureClipNote } from './clip-validation.js';
import { clipNumberFraction, clipRational } from './clip-time.js';
import { indexMusicXml, midiToPitch } from './index.js';
import { applyLeafScoreEdits } from './leaf-transaction.js';
import { projectLinkedClip } from './linked-clip-projection.js';
import { scorePerformanceView } from './performance-groups.js';
import { durationBeats } from './rhythm-time.js';
import { snapshotScoreDocument } from './snapshot.js';
import { NOTE_VALUES, ScoreError, type ClipScoreSource, type ClipSourceNote, type ScoreDocument } from './types.js';
import { parseMusicXml } from './xml.js';

const fields = ['pitch', 'startTime', 'duration', 'velocity', 'muted', 'probability', 'velocityDeviation', 'releaseVelocity'] as const;
const fail = (): never => { throw new ScoreError('invalid-edit', 'The Live notes cannot be matched to this score safely. Keep this draft or capture the Clip as a new score.'); };
const musicKey = (note: ClipSourceNote) => JSON.stringify(fields.map(field => note[field] ?? null));
function groupBy<T>(values: readonly T[], key: (value: T) => string) {
  const groups = new Map<string, T[]>();
  for (const value of values) {
    const id = key(value), existing = groups.get(id);
    if (existing) existing.push(value); else groups.set(id, [value]);
  }
  return groups;
}

/** Coincident sources have no host identity. Only an unchanged expressive multiset can retain their bindings. */
function matchedSources(before: ClipScoreSource[], notes: readonly ClipSourceNote[]) {
  const captured = notes.map(captureClipNote);
  const position = (note: ClipSourceNote) => JSON.stringify([note.pitch, note.startTime, note.duration]);
  const oldPositions = groupBy(before, position), newPositions = groupBy(captured, position);
  for (const key of new Set([...oldPositions.keys(), ...newPositions.keys()])) {
    const previous = oldPositions.get(key) ?? [], current = newPositions.get(key) ?? [];
    if (previous.length < 2 && current.length < 2) continue;
    if (previous.length !== current.length || !isDeepStrictEqual(previous.map(musicKey).sort(), current.map(musicKey).sort())) fail();
  }
  const old = groupBy(before, musicKey), fresh = groupBy(captured, musicKey);
  const matched = new Map<string, ClipSourceNote>();
  for (const [key, values] of old) {
    const same = fresh.get(key);
    if (!same) continue;
    if (same.length !== values.length) fail();
    // Selection is host presentation. Equal duplicates require no per-occurrence assignment.
    for (const value of values) matched.set(value.id, value);
    fresh.delete(key);
  }
  const remaining = [...fresh.values()].flat(), unmatched = before.filter(s => !matched.has(s.id));
  if (remaining.length !== unmatched.length) fail();
  const pairs = [['pitch', 'startTime'], ['pitch', 'duration'], ['startTime', 'duration']] as const;
  const indices = pairs.map(([a, b]) => groupBy(remaining, n => JSON.stringify([n[a], n[b]])));
  const taken = new Set<ClipSourceNote>();
  for (const value of unmatched) {
    const candidates = new Set(pairs.flatMap(([a, b], i) => indices[i]!.get(JSON.stringify([value[a], value[b]])) ?? []));
    if (candidates.size !== 1) fail();
    const next = [...candidates][0]!;
    if (taken.has(next)) fail();
    taken.add(next); matched.set(value.id, next);
  }
  return before.map(({ id }) => ({ ...captureClipNote(matched.get(id)!), id }));
}

export async function refreshClipNotation(document: ScoreDocument, groupId: string, partId: string, before: ClipScoreSource[], notes: readonly ClipSourceNote[]) {
  const sources = matchedSources(before, notes);
  const original = await projectLinkedClip(document, groupId, partId);
  const expected = new Map(original.map(source => [source.id, { ...source }]));
  let score = scorePerformanceView(document);
  const group = () => {
    const target = score.groups.find(item => item.id === groupId);
    return target?.kind === 'clip' ? target : fail();
  };
  for (const [i, host] of sources.entries()) {
    const old = before[i]!, local = expected.get(old.id);
    const changed = fields.filter(key => host[key] !== old[key]);
    if (!changed.length) continue;
    if (!local || changed.some(key => local[key] !== old[key] && local[key] !== host[key])) return fail();
    const source = group().sources.find(s => s.id === old.id);
    if (!source) return fail();
    const root = () => {
      const index = indexMusicXml(parseMusicXml(score.xml));
      const bound = score.bindings.filter(b => b.source.groupId === groupId && b.source.sourceId === old.id).map(b => index.notes.get(b.noteId)!);
      const first = bound.sort((a, b) => clipRational(a.view.at).compare(b.view.at))[0];
      if (!first || first.view.partId !== partId) return fail();
      return first;
    };
    if (changed.includes('pitch') && local.pitch !== host.pitch) {
      const note = root();
      score = scorePerformanceView(applyLeafScoreEdits(score, [{ type: 'set-pitch', noteId: note.view.id, pitch: midiToPitch(host.pitch - note.transpose) }]).document);
    }
    if (changed.includes('startTime') && local.startTime !== host.startTime) {
      const note = root(), at = clipNumberFraction(host.startTime).sub(clipNumberFraction(local.startTime)).add(note.view.at);
      score = scorePerformanceView(applyLeafScoreEdits(score, [{ type: 'transform-events', mode: 'move', noteIds: [note.view.id], anchorNoteId: note.view.id, target: { partId, sharedAt: at.toFraction() } }]).document);
    }
    if (changed.includes('duration') && local.duration !== host.duration) {
      const note = root(), bindings = score.bindings.filter(b => b.source.groupId === groupId && b.source.sourceId === old.id);
      if (bindings.length !== 1) return fail();
      const length = clipNumberFraction(host.duration).sub(clipNumberFraction(local.duration)).add(note.view.duration);
      const duration = NOTE_VALUES.flatMap(value => [0, 1, 2, 3].map(dots => ({ value, dots }))).find(d => durationBeats(d).equals(length));
      if (!duration) return fail();
      score = scorePerformanceView(applyLeafScoreEdits(score, [{ type: 'set-duration', noteIds: [note.view.id], duration }]).document);
    }
    const updated = group().sources.find(s => s.id === old.id);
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
  if (projected.length !== expected.size || projected.some(source => !expected.has(source.id) || musicKey(source) !== musicKey(expected.get(source.id)!))) fail();
  return { document: isDeepStrictEqual(scorePerformanceView(document), candidate) ? document : candidate, sources };
}
