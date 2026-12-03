import { cloneJsonValue } from '../model/json-clone.js';
import { isDeepStrictEqual } from 'node:util';
import { clipExpressionFields, clipMusicFields, clipMusicKey, clipMusicValue } from './clip-note-values.js';
import { captureClipNote } from './clip-validation.js';
import { clipNumberFraction, clipRational } from './clip-time.js';
import { indexMusicXml, midiToPitch } from './index.js';
import { applyLeafScoreEdits } from './leaf-transaction.js';
import { indexPlaybackBindings, linkedAttackVelocity, playbackBindingKey } from './playback-bindings.js';
import { linkedClipPlayback, projectLinkedClip } from './linked-clip-projection.js';
import { NOTE_PLAYBACK_FIELDS, readNotePlayback, writeNotePlayback } from './note-playback.js';
import { durationBeats } from './rhythm-time.js';
import { snapshotScoreDocument } from './snapshot.js';
import { NOTE_VALUES, ScoreError, type ClipScoreSource, type ClipSourceNote, type ScoreDocument } from './types.js';
import { parseMusicXml, serializeMusicXml } from './xml.js';

const fail = (): never => { throw new ScoreError('invalid-edit', 'The Live notes cannot be matched to this score safely. Keep this draft or capture the Clip as a new score.'); };
const position = ['pitch', 'startTime', 'duration'] as const;
const coordinatePairs = [['pitch', 'startTime'], ['pitch', 'duration'], ['startTime', 'duration']] as const;
const publishedCoordinates = [['pitch'], ['startTime','duration']] as const;
type Side = 'before' | 'after';
type Bucket = Record<Side, Set<number>>;
type Rows = Record<Side, readonly ClipSourceNote[]>;
type Matches = Record<Side, Map<number, number>>;

function indexRow(index: Map<string, Bucket>, key: string, side: Side, i: number) {
  let bucket = index.get(key);
  if (!bucket) {
    bucket = { before: new Set(), after: new Set() };
    index.set(key, bucket);
  }
  bucket[side].add(i);
  return bucket;
}

function coordinateGroups(rows:Rows, keys:readonly (readonly (typeof position[number])[])[]) {
  const buckets = new Map<string,Bucket>();
  function index(side:Side) {
    return rows[side].map((note,i)=>keys.map((fields,group)=>
      indexRow(buckets,JSON.stringify([group,...fields.map(field=>note[field])]),side,i)));
  }
  return {before:index('before'),after:index('after')};
}

function matchCoordinates(rows: Rows, matches: Matches, allowTimeMoves: boolean) {
  // In a published Clip either both times can move at a fixed pitch or pitch can
  // change at fixed endpoints. Every same-pitch alternative belongs in the graph.
  const groups = coordinateGroups(rows,allowTimeMoves ? publishedCoordinates : coordinatePairs);
  const pending: { side: Side; i: number }[] = [];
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
  return groups.before;
}

function matchFixedPositions(rows: Rows, matches: Matches, coordinates: readonly Bucket[][]) {
  const positions = new Map<string, Bucket>();
  for (const side of ['before', 'after'] as const) for (const [i, note] of rows[side].entries()) {
    if (!matches[side].has(i)) indexRow(positions, JSON.stringify(position.map(field => note[field])), side, i);
  }
  // A value lost at one position and gained at another compatible position can belong to a moved note.
  // Track each expression independently within the same unresolved candidate groups.
  const transfers = new Map<Bucket, { gained: Set<string>; lost: Set<string> }>();
  for (const {before, after} of positions.values()) {
    if (before.size !== after.size) fail();
    if (before.size !== 1) continue;
    const i = before.values().next().value!, j = after.values().next().value!;
    for (const field of clipExpressionFields) {
      const from = clipMusicValue(rows.before[i]!, field), to = clipMusicValue(rows.after[j]!, field);
      if (from === to) continue;
      const lost = JSON.stringify([field, from]), gained = JSON.stringify([field, to]);
      for (const peers of coordinates[i]!) {
        if (peers.before.size < 2) continue;
        let values = transfers.get(peers);
        if (!values) {
          values = { gained: new Set(), lost: new Set() };
          transfers.set(peers, values);
        }
        if (values.gained.has(lost) || values.lost.has(gained)) fail();
        values.lost.add(lost);
        values.gained.add(gained);
      }
    }
    matches.before.set(i, j);
    matches.after.set(j, i);
  }
}

export function matchedSources(before: ClipScoreSource[], notes: readonly ClipSourceNote[], allowTimeMoves = false) {
  if (before.length !== notes.length) return fail();
  const after = notes.map(captureClipNote), rows = {before, after};
  const matches = { before: new Map<number, number>(), after: new Map<number, number>() };
  const coordinates = matchCoordinates(rows, matches, allowTimeMoves);
  if (matches.before.size < before.length) matchFixedPositions(rows, matches, coordinates);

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

/** A structural delta needs exact anchors in an imbalanced component. Keep all
 * pitch and timing alternatives together when any survivor may have moved. */
export function matchPublishedClipNotes(before: readonly ClipScoreSource[], notes: readonly ClipSourceNote[]) {
  const added: ClipSourceNote[] = [], deleted: ClipScoreSource[] = [];
  if (before.length === notes.length) return {matched:matchedSources([...before],notes,true),added,deleted};
  const after = notes.map(captureClipNote), neighbors=coordinateGroups({before,after},publishedCoordinates);
  const sides = ['before','after'] as const;
  const seen = {before:new Set<number>(),after:new Set<number>()}, visitedBuckets = new Set<Bucket>();
  const retained = new Map<string,ClipScoreSource>();
  for (const side of sides) for (const i of neighbors[side].keys()) {
    if (seen[side].has(i)) continue;
    const indices = {before:[] as number[],after:[] as number[]};
    const queue = [{side,i}];
    seen[side].add(i);
    for (const row of queue) {
      indices[row.side].push(row.i);
      for (const bucket of neighbors[row.side][row.i]!) {
        if (!bucket.before.size || !bucket.after.size || visitedBuckets.has(bucket)) continue;
        visitedBuckets.add(bucket);
        for (const peer of sides) for (const j of bucket[peer]) {
          if (seen[peer].has(j)) continue;
          seen[peer].add(j); queue.push({side:peer,i:j});
        }
      }
    }
    const old = indices.before.map(j=>before[j]!), current = indices.after.map(j=>after[j]!);
    if (old.length === current.length) {
      for (const row of matchedSources(old,current,true)) retained.set(row.id,row);
      continue;
    }
    const oldValues = new Map(old.map(row=>[clipMusicKey(row),row]));
    const liveValues = new Map(current.map(row=>[clipMusicKey(row),row]));
    if (oldValues.size!==old.length || liveValues.size!==current.length) fail();
    // Only a complete unchanged subset resolves which identities survived an
    // imbalanced component. A partial anchor can otherwise hide a move or exchange.
    for (const [key,row] of oldValues) {
      if (liveValues.has(key)) retained.set(row.id,row);
      else if (old.length>current.length) deleted.push(row);
      else fail();
    }
    for (const [key,row] of liveValues) {
      if (oldValues.has(key)) continue;
      if (current.length>old.length) added.push(row);
      else fail();
    }
  }
  if (added.length && deleted.length) fail();
  return {matched:before.flatMap(row=>retained.has(row.id)?[retained.get(row.id)!]:[]),added,deleted};
}

export async function refreshClipNotation(document: ScoreDocument, groupId: string, partId: string, before: ClipScoreSource[], notes: readonly ClipSourceNote[],review?:import('./review-comments.js').NativeReviewChange) {
  const sources = matchedSources(before, notes);
  const {sources:original, authoredReleases, authoredPlayback} = await linkedClipPlayback(document, groupId, partId);
  const expected = new Map(original.map(source => [source.id, { ...source }]));
  const velocityChanges = new Set<string>(), releaseChanges = new Set<string>();
  const playbackChanges = new Map<string, (typeof NOTE_PLAYBACK_FIELDS[number])[]>();
  let score = cloneJsonValue(document);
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
    const attack = authoredPlayback.get(host.id);
    const fields = NOTE_PLAYBACK_FIELDS.filter(field=>changed.includes(field));
    if (attack && fields.length) playbackChanges.set(attack,fields);
  }
  if (velocityChanges.size || releaseChanges.size || playbackChanges.size) {
    const xml = parseMusicXml(score.xml);
    const index = indexMusicXml(xml);
    let cleared = false, bindings: ReturnType<typeof indexPlaybackBindings> | undefined;
    for (const id of velocityChanges) {
      bindings ??= indexPlaybackBindings(score.bindings,index);
      const binding = bindings.get(playbackBindingKey(groupId, id));
      if (!binding || linkedAttackVelocity(binding) === undefined) continue;
      for (const note of binding.notes) note.element.removeAttribute('dynamics');
      cleared = true;
    }
    for (const id of releaseChanges) {
      const endpoint = index.notes.get(id)?.element;
      if (endpoint?.hasAttribute('end-dynamics')) { endpoint.removeAttribute('end-dynamics'); cleared = true; }
    }
    for (const [id,fields] of playbackChanges) {
      const attack = index.notes.get(id)!.element;
      const authored = readNotePlayback(attack);
      const adopted = fields.filter(field=>authored[field] !== undefined);
      if (!adopted.length) continue;
      writeNotePlayback(attack,Object.fromEntries(adopted.map(field=>[field,null])));
      cleared = true;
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
      score = applyLeafScoreEdits(score, [{ type: 'set-pitch', noteId: note.view.id, pitch: midiToPitch(host.pitch - note.transpose) }],undefined,undefined,review).document;
    }
    if (changed.includes('startTime') && local.startTime !== host.startTime) {
      const note = root(), at = clipNumberFraction(host.startTime).sub(clipNumberFraction(local.startTime)).add(note.view.at);
      score = applyLeafScoreEdits(score, [{ type: 'transform-events', mode: 'move', noteIds: [note.view.id], anchorNoteId: note.view.id, target: { partId, sharedAt: at.toFraction() } }],undefined,undefined,review).document;
    }
    if (changed.includes('duration') && local.duration !== host.duration) {
      const note = root(), bindings = score.bindings.filter(b => b.source.groupId === groupId && b.source.sourceId === host.id);
      if (bindings.length !== 1) return fail();
      const length = clipNumberFraction(host.duration).sub(clipNumberFraction(local.duration)).add(note.view.duration);
      const duration = NOTE_VALUES.flatMap(value => [0, 1, 2, 3].map(dots => ({ value, dots }))).find(d => durationBeats(d).equals(length));
      if (!duration) return fail();
      score = applyLeafScoreEdits(score, [{ type: 'set-duration', noteIds: [note.view.id], duration }],undefined,undefined,review).document;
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
  return { document: isDeepStrictEqual(document, candidate) ? document : candidate, sources };
}
