import { isDeepStrictEqual } from 'node:util';
import { ScoreError } from './types.js';

export function conflictingProjectEdits(): never {
  throw new ScoreError('invalid-edit', 'These occurrences request different edits to the same source item. Choose one value or edit the source.');
}

export type FieldClaims = Map<string, { visits: Set<string>; value: unknown }>;

export function claimField(claims: FieldClaims, field: string, value: unknown, visit: string) {
  const previous = claims.get(field);
  if (previous && !isDeepStrictEqual(previous.value,value) &&
      (previous.visits.size > 1 || !previous.visits.has(visit))) conflictingProjectEdits();
  const visits = previous?.visits ?? new Set<string>();
  visits.add(visit);
  claims.set(field,{visits,value});
}

/** Independent slots can acquire a common destination when a barline disappears. */
export function mergeFieldClaims(groups: FieldClaims[], currentValue: (field: string) => unknown): FieldClaims {
  if (groups.length === 1) return groups[0]!;
  const merged: FieldClaims = new Map(), differing = new Set<string>();
  for (const fields of groups) for (const [field, claim] of fields) {
    const first = merged.get(field);
    if (!first) {
      merged.set(field,{visits:new Set(claim.visits),value:claim.value});
      continue;
    }
    if (!isDeepStrictEqual(first.value,claim.value)) differing.add(field);
    for (const visit of claim.visits) first.visits.add(visit);
  }
  for (const field of differing) {
    const claim = merged.get(field)!;
    if (claim.visits.size > 1) conflictingProjectEdits();
    claim.value = currentValue(field);
  }
  return merged;
}
