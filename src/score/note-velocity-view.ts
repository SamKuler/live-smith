import type { ScoreOwnerDocument } from './project.js';
import type { ProjectNotation } from './project-notation.js';
import { indexMusicXml } from './index.js';
import { scoreReleaseTargets } from './note-release-velocity.js';
import { noteVelocityTargets } from './note-velocity.js';
import { scorePerformanceView } from './performance-groups.js';
import { playbackBindingKey, soundTieSourceReader } from './playback-bindings.js';
import { noteVelocityValue } from './playback-note.js';
import type { ScoreDocument, ScoreDocumentView, SoundTieSource } from './types.js';
import { child, parseMusicXml } from './xml.js';

type Velocity = NonNullable<ScoreDocumentView['noteVelocities']>[string];
/** Attack overrides use the source notation; tie ownership is queried for the heads in each final view. */
function nativeNotePlayback(score: ScoreDocument) {
  const index = indexMusicXml(parseMusicXml(score.xml));
  const performance = score.version === 2 ? score : score.midi || score.clipSource ? scorePerformanceView(score) : undefined;
  const bindings = new Map(performance?.bindings.map(({noteId, source}) => [noteId, playbackBindingKey(source.groupId, source.sourceId)]));
  const tieSource = performance && soundTieSourceReader(bindings, performance.groups);
  const targets = noteVelocityTargets(index, bindings, performance?.groups ?? []);
  const values = new Map<string, Velocity>(), inspected = new Set<string>();
  for (const note of index.notes.values()) {
    const id = note.view.id;
    if (note.view.kind === 'rest' || inspected.has(id)) continue;
    if (!note.alternate && !note.view.cue && !bindings.has(id) && !note.element.hasAttribute('dynamics') && !child(note.element, 'tie')) continue;
    const peers = targets.members(id);
    if (!peers.length) { values.set(id, 'unavailable'); continue; }
    const value = noteVelocityValue(peers);
    for (const peer of peers) {
      inspected.add(peer.view.id);
      if (value !== null) values.set(peer.view.id, value);
    }
  }
  const releases = new Map<string, Velocity>();
  const targetsForRelease = scoreReleaseTargets(performance ?? score, index);
  for (const note of index.notes.values()) {
    if (note.view.kind === 'rest') continue;
    const ends = targetsForRelease(note.view.id);
    const value = ends.length ? noteVelocityValue(ends, 'end-dynamics') : 'unavailable';
    if (value !== null) releases.set(note.view.id, value);
  }
  return {velocities:values, releases, tieSource};
}
export function scoreNotePlaybackView(owner: ScoreOwnerDocument, sourceId: string | undefined, projection: Pick<ProjectNotation, 'sourceNode' | 'sourceNativeIndex'> | undefined,
  visible: () => Iterable<{id:string; partId:string; soundTie?:boolean}>, cache = new WeakMap<ScoreDocument, ReturnType<typeof nativeNotePlayback>>()): Pick<ScoreDocumentView,'noteVelocities'|'noteReleaseVelocities'|'soundTieSources'> {
  const sources = owner.version === 3 ? owner.sources.filter(source => sourceId === undefined || source.id === sourceId) : [{ id: '', document: owner }];
  const maps = new Map(sources.map(source => {
    let values = cache.get(source.document);
    if (!values) { values = nativeNotePlayback(source.document); cache.set(source.document, values); }
    return [source.id, values] as const;
  }));
  const hasVelocities = [...maps.values()].some(map => map.velocities.size || map.releases.size);
  if (!hasVelocities && ![...maps.values()].some(map => map.tieSource)) return {};
  const velocities: [string, Velocity][] = [], releases: [string, Velocity][] = [], ties: [string, SoundTieSource][] = [];
  for (const {id,partId,soundTie} of visible()) {
    if (!hasVelocities && !soundTie) continue;
    const node = projection?.sourceNode(id), localId = node?.localId ?? id;
    const map = maps.get(node?.sourceId ?? sourceId ?? '');
    const velocity = map?.velocities.get(localId);
    if (velocity !== undefined) velocities.push([id, velocity]);
    const release = map?.releases.get(localId);
    if (release !== undefined) releases.push([id, release]);
    if (soundTie && map?.tieSource) {
      const sourcePart = node ? projection!.sourceNativeIndex(node.sourceId).index.notes.get(localId)?.view.partId : partId;
      const source = sourcePart === undefined ? undefined : map.tieSource(localId, sourcePart);
      if (source !== undefined) ties.push([id, source]);
    }
  }
  return {
    ...(velocities.length ? {noteVelocities:Object.fromEntries(velocities)} : {}),
    ...(releases.length ? {noteReleaseVelocities:Object.fromEntries(releases)} : {}),
    ...(ties.length ? {soundTieSources:Object.fromEntries(ties)} : {}),
  };
}
