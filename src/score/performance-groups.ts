import { cloneJsonValue } from '../model/json-clone.js';
import { endpointResiduals } from './midi-endpoints.js';
import { indexMusicXml } from './index.js';
import { parseMusicXml } from './xml.js';
import { projectedMeterMaps } from './meter-projection.js';
import { type ScoreDocument, type ScoreDocumentV2, type ScorePerformanceGroup } from './types.js';

export function transactionPerformance(input:readonly ScorePerformanceGroup[],results:readonly (import('./types.js').MidiScoreBacking|import('./types.js').ClipScoreBacking)[]) {
    const groups = input.map((group, i) => {
      const result = results[i]!;
      if (group.kind === 'midi') {
        const midi = result as import('./types.js').MidiScoreBacking;
        return { id: group.id, kind: 'midi' as const, ...(group.routing ? { routing: group.routing } : {}), performance: midi.performance, parts: midi.parts, endpointResiduals: midi.endpointResiduals! };
      }
      const { partId: _partId, bindings: _bindings, ...clip } = result as import('./types.js').ClipScoreBacking;
      return { ...group, ...clip };
    });
    const bindings = results.flatMap((result, i) => result.bindings.flatMap(binding => binding.sourceIds.map(sourceId => ({ noteId: binding.noteId, source: { groupId: groups[i]!.id, sourceId } }))));
  return {groups,bindings};
}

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
  return cloneJsonValue({ format: 'musicxml', version: 2, revision: document.revision, xml: document.xml, ...(document.reviewComments ? {reviewComments:document.reviewComments} : {}), ...(document.layouts ? {layouts:document.layouts} : {}), groups, bindings, defaults, ...(meterProjections.length ? { meterProjections } : {}) });
}
