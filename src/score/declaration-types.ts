import type { ScoreClefSetting } from './clefs.js';
import type { ScoreMeter } from './types.js';

export interface ScoreDeclarationPosition {
  partId: string;
  measureIndex: number;
  offset: string;
  staff: number | null;
}

export type ScoreDeclaration = ScoreDeclarationPosition & { id: string; generated?: true } & (
  | { kind: 'clef'; additional?: true; value: Required<ScoreClefSetting> | null }
  | { kind: 'key-signature'; value: { fifths: number; mode: 'major' | 'minor' | null } | null }
  | { kind: 'time-signature'; value: { groups: ScoreMeter[]; symbol?: 'normal' | 'common' | 'cut'; pickup?: string; independentBarlines?: true } | null }
);

export type ScoreTimeEdit = {
  type: 'set-time-signature';
  partId: string;
  measureIndex: number;
  offset: string;
  groups: ScoreMeter[];
  symbol?: 'normal' | 'common' | 'cut';
  declarationId?: string;
} & (
  | { scope: 'part' | 'score'; pickup?: string | null; staff?: never; independentBarlines?: never }
  | { scope: 'staff'; staff: number; pickup?: never; independentBarlines?: boolean }
);

export type ScoreDeclarationEdit =
  | ScoreTimeEdit
  | ({ type: 'set-clef'; partId: string; staff: number; measureIndex: number; offset: string; declarationId?: string } & ScoreClefSetting)
  | ({ type: 'set-key-signature'; fifths: number; mode: 'major' | 'minor'; declarationId?: string } & ScoreDeclarationPosition)
  | { type: 'delete-declaration'; declarationId: string }
  | { type: 'move-declaration'; declarationId: string; position: ScoreDeclarationPosition };
