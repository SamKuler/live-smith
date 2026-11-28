import type { ScoreOwnerDocument } from './project.js';
import type { ProjectNotation } from './project-notation.js';
import { indexMusicXml } from './index.js';
import { noteVelocityTargets } from './note-velocity.js';
import { scorePerformanceView } from './performance-groups.js';
import { playbackBindingKey } from './playback-bindings.js';
import { noteVelocityValue } from './playback-note.js';
import type { ScoreDocument, ScoreDocumentView } from './types.js';
import { child, parseMusicXml } from './xml.js';

type Velocity = NonNullable<ScoreDocumentView['noteVelocities']>[string];
/** Only exceptions to an inherited attack need travel with the editable score view. */
function nativeNoteVelocities(score: ScoreDocument): Map<string, Velocity> {
  const index = indexMusicXml(parseMusicXml(score.xml));
  const performance = score.version === 2 ? score : score.midi || score.clipSource ? scorePerformanceView(score) : undefined;
  const bindings = new Map(performance?.bindings.map(({noteId, source}) => [noteId, playbackBindingKey(source.groupId, source.sourceId)]));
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
  return values;
}
export function scoreNoteVelocities(owner: ScoreOwnerDocument, sourceId: string | undefined, projection: Pick<ProjectNotation, 'sourceNode'> | undefined,
  visible: () => Iterable<string>, cache = new WeakMap<ScoreDocument, Map<string, Velocity>>()) {
  const sources = owner.version === 3 ? owner.sources.filter(source => sourceId === undefined || source.id === sourceId) : [{ id: '', document: owner }];
  const maps = new Map(sources.map(source => {
    let values = cache.get(source.document);
    if (!values) { values = nativeNoteVelocities(source.document); cache.set(source.document, values); }
    return [source.id, values] as const;
  }));
  if (![...maps.values()].some(map => map.size)) return;
  const entries: [string, Velocity][] = [];
  for (const id of visible()) {
    const node = projection?.sourceNode(id);
    const value = maps.get(node?.sourceId ?? sourceId ?? '')?.get(node?.localId ?? id);
    if (value !== undefined) entries.push([id, value]);
  }
  return entries.length ? Object.fromEntries(entries) : undefined;
}
