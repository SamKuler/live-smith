import type { Schema } from '@cfworker/json-schema';
import type { Element } from '@xmldom/xmldom';
import { child, directText } from './xml.js';

const signs = ['G', 'F', 'C'] as const;
const lines = [1, 2, 3, 4, 5] as const;
const commonClefs = { G2: 'treble', F4: 'bass', C3: 'alto', C4: 'tenor' } as const;
type ClefPosition = `${typeof signs[number]}${typeof lines[number]}`;
export type ScoreClef = typeof commonClefs[keyof typeof commonClefs] | Exclude<ClefPosition, keyof typeof commonClefs>;

export const SCORE_CLEF_NOTATION = Object.fromEntries(signs.flatMap(sign => lines.map(line => {
  const code = `${sign}${line}` as ClefPosition;
  return [commonClefs[code as keyof typeof commonClefs] ?? code, { sign, line }];
}))) as Record<ScoreClef, { sign: typeof signs[number]; line: typeof lines[number] }>;
export const SCORE_CLEFS = Object.keys(SCORE_CLEF_NOTATION) as readonly ScoreClef[];
export const SCORE_CLEF_OCTAVES = [-2, -1, 0, 1, 2] as const;
export interface ScoreClefSetting { clef: ScoreClef; octaveChange?: number }
export const scoreClefSettingProperties = {
  clef: { enum: [...SCORE_CLEFS], description: 'G, F or C clef on staff line 1–5. G2=treble, F4=bass, C3=alto, C4=tenor; other positions use their sign and line, such as G3 or F2.' },
  octaveChange: { type: 'integer', enum: [...SCORE_CLEF_OCTAVES], description: 'Display octave shift. Omit to keep an existing declaration; 0 clears its octave shift. New declarations and instrument staves default to 0.' },
} satisfies Record<string, Schema>;

export interface ClefNotation {
  sign: string | undefined;
  line: string | undefined;
  octaveChange?: string;
}

export function readClefNotation(declaration: Element | undefined): ClefNotation | undefined {
  if (!declaration) return undefined;
  const sign = child(declaration,'sign'), line = child(declaration,'line');
  const octave = child(declaration, 'clef-octave-change');
  return { sign: sign && directText(sign).trim(), line: line && directText(line).trim(), ...(octave ? { octaveChange: directText(octave).trim() } : {}) };
}

export function scoreClefFor(notation: ClefNotation | undefined): ScoreClef | undefined {
  if (!notation?.line || !/^\+?\d+$/u.test(notation.line)) return undefined;
  const line = Number(notation.line);
  return SCORE_CLEFS.find(clef => SCORE_CLEF_NOTATION[clef].sign === notation.sign && SCORE_CLEF_NOTATION[clef].line === line);
}

export function scoreClefOctaveFor(notation: ClefNotation | undefined): number | undefined {
  const raw = notation?.octaveChange ?? '0';
  if (!/^[+-]?\d+$/u.test(raw)) return undefined;
  const value = Number(raw);
  return SCORE_CLEF_OCTAVES.find(octave => octave === value);
}
