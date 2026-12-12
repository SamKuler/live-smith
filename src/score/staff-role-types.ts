import type { ScorePitchView } from './types.js';
import type { ScoreInstrumentPresetId } from './instrument-presets.js';

export const SCORE_STAFF_ROLES = ['regular', 'alternate', 'cue', 'editorial', 'ossia'] as const;
export type ScoreStaffRole = typeof SCORE_STAFF_ROLES[number];
export const DEFAULT_OSSIA_SIZE = 75;

/** Both roles leave performance to the main notation. Only alternate requires a predecessor. */
export function alternatePlaybackRole(role: ScoreStaffRole | null | undefined) {
  return role === 'alternate' || role === 'ossia' ? role : undefined;
}

export interface ScoreStaffRolePosition {
  partId: string;
  measureIndex: number;
  offset: string;
  staff: number;
}

export interface ScoreStaffRoleScope {
  sourceId?: string;
  layoutId?: string;
  pitchView?: ScorePitchView;
}

export interface ScoreStaffRoleInspection {
  documentRevision: number;
  pitchView: ScorePitchView;
  position: ScoreStaffRolePosition;
  source: { sourceId?: string; position: ScoreStaffRolePosition };
  role: ScoreStaffRole | null;
  size?: number;
  instrumentChange?: { presetId: ScoreInstrumentPresetId; label: string };
  declaredHere: boolean;
}

export interface ScoreStaffRoleEdit {
  type: 'set-staff-role';
  position: ScoreStaffRolePosition;
  role: 'regular' | 'alternate' | 'ossia' | null;
  size?: number;
}
