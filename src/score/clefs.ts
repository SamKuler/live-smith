import type { Element } from '@xmldom/xmldom';
import { childText } from './xml.js';

export const SCORE_CLEF_NOTATION = {
  treble: { sign: 'G', line: 2 },
  bass: { sign: 'F', line: 4 },
  alto: { sign: 'C', line: 3 },
  tenor: { sign: 'C', line: 4 },
} as const;

export type ScoreClef = keyof typeof SCORE_CLEF_NOTATION;
export const SCORE_CLEFS = Object.keys(SCORE_CLEF_NOTATION) as readonly ScoreClef[];

export interface ClefNotation {
  sign: string | undefined;
  line: string | undefined;
}

export function readClefNotation(declaration: Element | undefined): ClefNotation | undefined {
  if (!declaration) return undefined;
  return { sign: childText(declaration, 'sign')?.trim(), line: childText(declaration, 'line')?.trim() };
}

export function scoreClefFor(notation: ClefNotation | undefined): ScoreClef | undefined {
  if (!notation?.line || !/^\+?\d+$/u.test(notation.line)) return undefined;
  const line = Number(notation.line);
  return SCORE_CLEFS.find(clef => SCORE_CLEF_NOTATION[clef].sign === notation.sign && SCORE_CLEF_NOTATION[clef].line === line);
}
