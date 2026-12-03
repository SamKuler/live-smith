import type { ScorePitchView } from './types.js';

export const SCORE_STAFF_ROLES = ['regular', 'alternate', 'cue', 'editorial', 'ossia'] as const;
export type ScoreStaffRole = typeof SCORE_STAFF_ROLES[number];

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
  declaredHere: boolean;
}

export interface ScoreStaffRoleEdit {
  type: 'set-staff-role';
  position: ScoreStaffRolePosition;
  role: 'regular' | 'alternate' | null;
}
