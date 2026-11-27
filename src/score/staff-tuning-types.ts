import type { ScorePitchView, WrittenPitch } from './types.js';

export interface ScoreStaffTuningPosition {
  partId: string;
  measureIndex: number;
  offset: string;
  staff: number;
}

export interface ScoreStaffTuningScope {
  sourceId?: string;
  layoutId?: string;
  pitchView?: ScorePitchView;
}

export interface ScoreStaffTuningInspection {
  documentRevision: number;
  pitchView: ScorePitchView;
  position: ScoreStaffTuningPosition;
  source: { sourceId?: string; position: ScoreStaffTuningPosition };
  lines: number;
  strings: { string: number; pitch: WrittenPitch | null; effectiveOpen: number | null; declaredHere: boolean }[];
  capo: { value: number | null; declaredHere: boolean };
}

export interface ScoreStaffTuningEdit {
  type: 'set-staff-tuning';
  position: ScoreStaffTuningPosition;
  strings?: { string: number; pitch: WrittenPitch | null }[];
  capo?: number | null;
}
