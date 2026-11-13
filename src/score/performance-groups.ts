import { cloneJsonValue } from '../model/json-clone.js';
import { endpointResiduals } from './midi-endpoints.js';
import { indexMusicXml } from './index.js';
import { parseMusicXml } from './xml.js';
import { projectedMeterMaps } from './meter-projection.js';
import { ScoreError, type ScoreDocument, type ScoreDocumentV2, type ScorePerformanceGroup } from './types.js';

/** Construct the same local source identities every time a legacy document is read. */
export function scorePerformanceView(document: ScoreDocument): ScoreDocumentV2 {
  if (document.version === 2) return cloneJsonValue(document);
  const groups: ScorePerformanceGroup[] = [], bindings: ScoreDocumentV2['bindings'] = [], defaults: ScoreDocumentV2['defaults'] = [];
  if (document.midi) {
    const { bindings: oldBindings, ...backing } = document.midi;
    const id = 'legacy-midi';
    groups.push({ id, kind: 'midi', ...backing, endpointResiduals: backing.endpointResiduals ?? endpointResiduals(document.midi, indexMusicXml(parseMusicXml(document.xml))) });
    for (const binding of oldBindings) for (const sourceId of binding.sourceIds) bindings.push({ noteId: binding.noteId, source: { groupId: id, sourceId } });
    for (const part of backing.parts) defaults.push({ partId: part.partId, groupId: id });
  }
  if (document.clipSource) {
    const { bindings: oldBindings, partId, ...backing } = document.clipSource;
    const id = 'legacy-clip';
    groups.push({ id, kind: 'clip', ...backing });
    for (const binding of oldBindings) for (const sourceId of binding.sourceIds) bindings.push({ noteId: binding.noteId, source: { groupId: id, sourceId } });
    defaults.push({ partId, groupId: id });
  }
  const meters = projectedMeterMaps(document.xml);
  const meterProjections = meters ? defaults.flatMap(route => { const changes = meters.get(route.partId); return changes ? [{ ...route, changes }] : []; }) : [];
  bindings.sort((a, b) => a.noteId < b.noteId ? -1 : a.noteId > b.noteId ? 1 : 0);
  return cloneJsonValue({ format: 'musicxml', version: 2, revision: document.revision, xml: document.xml, groups, bindings, defaults, ...(meterProjections.length ? { meterProjections } : {}) });
}

/** Resolve the local source group selected by a Live record. */
export function projectLinkedClip(document: ScoreDocument, groupId: string) {
  const group = scorePerformanceView(document).groups.find(value => value.id === groupId);
  if (!group || group.kind !== 'clip') throw new ScoreError('invalid-edit', 'The linked Clip source group is unavailable.');
  return group.sources;
}
