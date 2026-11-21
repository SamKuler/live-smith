import type { ScoreClef } from './clefs.js';
import type { ScoreMeter } from './types.js';

export interface ScoreDeclarationPosition {
  partId: string;
  measureIndex: number;
  offset: string;
  staff: number | null;
}

export type ScoreDeclaration = ScoreDeclarationPosition & { id: string; generated?: true } & (
  | { kind: 'clef'; additional?: true; value: { clef: ScoreClef; octaveChange: number } | null }
  | { kind: 'key-signature'; value: { fifths: number; mode: 'major' | 'minor' | null } | null }
  | { kind: 'time-signature'; value: { groups: ScoreMeter[]; symbol?: 'normal' | 'common' | 'cut'; pickup?: string } | null }
);

export interface ScoreTimeEdit {
  type: 'set-time-signature';
  partId: string;
  measureIndex: number;
  offset: string;
  scope: 'part' | 'score';
  groups: ScoreMeter[];
  symbol?: 'normal' | 'common' | 'cut';
  pickup?: string | null;
  declarationId?: string;
}

export type ScoreDeclarationEdit =
  | ScoreTimeEdit
  | { type: 'set-clef'; partId: string; staff: number; clef: ScoreClef; octaveChange?: number; measureIndex?: number; offset?: string; declarationId?: string }
  | ({ type: 'set-key-signature'; fifths: number; mode: 'major' | 'minor'; declarationId?: string } & ScoreDeclarationPosition)
  | { type: 'delete-declaration'; declarationId: string }
  | { type: 'move-declaration'; declarationId: string; position: ScoreDeclarationPosition };
