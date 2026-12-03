import type { ScoreClefSetting } from './clefs.js';

export type ScoreStaffStructureEdit =
  | { type: 'add-staff'; partId: string; referenceStaff: number; side: 'above' | 'below'; clef?: ScoreClefSetting }
  | { type: 'delete-staff'; partId: string; staff: number };

export interface ScoreStaffChange { type: 'add' | 'delete'; partId: string; staff: number }

/** Map an existing staff in the affected part into the edited score. */
export function mapStaffNumber(change: ScoreStaffChange, staff: number): number | undefined {
  if (staff < change.staff) return staff;
  if (change.type === 'add') return staff + 1;
  return staff === change.staff ? undefined : staff - 1;
}
