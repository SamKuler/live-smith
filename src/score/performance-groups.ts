import { projectedMeterMaps } from './meter-projection.js';
import type { ScoreDocument, ScorePerformanceGroup, ScoreSourceBinding } from './types.js';

export function localGroupBindings(bindings: ScoreDocument['bindings'], groupId: string): ScoreSourceBinding[] {
  return bindings.filter(binding => binding.source.groupId === groupId)
    .map(({ noteId, source }) => ({ noteId, sourceId: source.sourceId }));
}

export function importedPerformance(xml: string, group: ScorePerformanceGroup, bindings: ScoreSourceBinding[], partIds: string[]) {
  const defaults = partIds.map(partId => ({ partId, groupId: group.id }));
  const meters = projectedMeterMaps(xml);
  const meterProjections = defaults.flatMap(route => {
    const changes = meters?.get(route.partId);
    return changes ? [{ ...route, changes }] : [];
  });
  return { groups: [group], defaults,
    bindings: bindings.map(({noteId, sourceId}) => ({ noteId, source: { groupId: group.id, sourceId } })),
    ...(meterProjections.length ? { meterProjections } : {}) };
}
