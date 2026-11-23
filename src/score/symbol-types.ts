import type { DirectionPosition, Placement } from './annotation-types.js';
import type { WrittenPitch } from './types.js';

export const FERMATA_SHAPES = [
  'normal',
  'angled',
  'square',
  'double-angled',
  'double-square',
  'double-dot',
  'half-curve',
  'curlew',
] as const;
export const BREATH_SHAPES = ['comma', 'tick', 'upbow', 'salzedo'] as const;
export const CAESURA_SHAPES = ['normal', 'thick', 'short', 'curved', 'single'] as const;
export const ORNAMENT_SYMBOLS = [
  'trill-mark',
  'turn',
  'delayed-turn',
  'inverted-turn',
  'delayed-inverted-turn',
  'vertical-turn',
  'inverted-vertical-turn',
  'shake',
  'mordent',
  'inverted-mordent',
  'schleifer',
] as const;
export const TECHNICAL_SYMBOLS = ['up-bow', 'down-bow', 'open-string', 'snap-pizzicato', 'vibrato'] as const;
export const BAR_STYLES = [
  'regular',
  'dotted',
  'dashed',
  'heavy',
  'light-light',
  'light-heavy',
  'heavy-light',
  'heavy-heavy',
  'tick',
  'short',
  'none',
] as const;
export const NAVIGATION_SYMBOLS = ['segno', 'coda', 'dc', 'ds', 'fine', 'to-coda'] as const;
export const NOTE_SPANS = ['tie', 'hammer-on', 'pull-off', 'slide', 'paired-tremolo'] as const;
export type NoteSpanKind = (typeof NOTE_SPANS)[number];
export type SpanKind = 'slur' | 'wedge' | 'octave-shift' | 'pedal' | 'ending' | NoteSpanKind;
export type NoteMark =
  | { type: 'fermata'; shape: (typeof FERMATA_SHAPES)[number] }
  | { type: 'breath-mark'; shape: (typeof BREATH_SHAPES)[number] }
  | { type: 'caesura'; shape: (typeof CAESURA_SHAPES)[number] }
  | { type: 'ornament'; symbol: (typeof ORNAMENT_SYMBOLS)[number] }
  | { type: 'tremolo'; strokes: number }
  | { type: 'fingering' | 'pluck'; text: string }
  | { type: 'harmonic'; harmonic: 'natural' | 'artificial'; pitch?: 'base-pitch' | 'touching-pitch' | 'sounding-pitch' }
  | { type: 'bend'; semitones: number }
  | { type: (typeof TECHNICAL_SYMBOLS)[number] };
export interface BarPosition {
  partId: string;
  measureIndex: number;
  location: 'left' | 'right';
}
export type SymbolInsert =
  | { kind: 'note-mark'; noteId: string; mark: NoteMark }
  | { kind: 'grace'; noteId: string; pitch: WrittenPitch; style: 'acciaccatura' | 'appoggiatura' }
  | { kind: Exclude<NoteSpanKind, 'paired-tremolo'>; startNoteId: string; endNoteId: string }
  | { kind: 'paired-tremolo'; startNoteId: string; endNoteId: string; strokes: number }
  | {
      kind: 'octave-shift';
      start: DirectionPosition;
      end: DirectionPosition;
      shift: 'up' | 'down';
      size: 8 | 15 | 22;
      placement: Placement;
    }
  | { kind: 'pedal'; start: DirectionPosition; end: DirectionPosition; line: boolean; placement: Placement }
  | { kind: 'barline'; position: BarPosition; style: (typeof BAR_STYLES)[number] }
  | { kind: 'repeat'; position: BarPosition; direction: 'forward' | 'backward'; times: number }
  | { kind: 'ending'; start: BarPosition; end: BarPosition; numbers: number[]; endType: 'stop' | 'discontinue' }
  | {
      kind: 'navigation';
      position: DirectionPosition;
      placement: Placement;
      symbol: (typeof NAVIGATION_SYMBOLS)[number];
      target: string;
    };
type Patch<T extends { kind: string }> = T extends unknown ? Pick<T, 'kind'> & Partial<Omit<T, 'kind'>> : never;
export type SymbolChange = Patch<SymbolInsert>;
