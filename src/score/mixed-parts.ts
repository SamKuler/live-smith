import type { indexMusicXml } from './index.js';
import type { ScoreDocumentV2 } from './types.js';

/** XML parts participating in the mixed performance alongside source groups. */
export function mixedXmlParts(index: ReturnType<typeof indexMusicXml>, bindings: ReadonlyMap<string, string>, groups: ScoreDocumentV2['groups'], defaults: ReadonlyMap<string, string>) {
  const unboundParts = new Set([...index.notes.values()].filter(note => !bindings.has(note.view.id) && note.view.kind !== 'rest').map(note => note.view.partId));
  const parts = new Set(unboundParts);
  for (const [noteId, groupId] of bindings) {
    const group = groups.find(value => value.id === groupId);
    if (!group?.routing) continue;
    const part = index.notes.get(noteId)!.view.partId, owner = groups.find(value => value.id === defaults.get(part));
    if (!(owner?.kind === 'midi' && !owner.routing)) parts.add(part);
  }
  return { parts, unboundParts };
}
