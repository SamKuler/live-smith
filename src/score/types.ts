import type { MidiPerformanceState } from './midi-performance.js';
import { UiMessageError, uiMessage, type UiMessageDescriptor } from '../i18n/ui-message.js';

export interface MidiScoreBacking {
  performance: MidiPerformanceState;
  bindings: { noteId: string; sourceIds: string[] }[];
  parts: { partId: string; trackId: string; channel: number }[];
}

export interface ScoreDocument {
  format: 'musicxml';
  version: 1;
  revision: number;
  xml: string;
  midi?: MidiScoreBacking;
}

export const WRITTEN_PITCH_STEPS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'] as const;
export interface WrittenPitch { step: typeof WRITTEN_PITCH_STEPS[number]; alter?: number; octave: number }
export interface ScoreMeter { beats: number; beatType: number }
export interface ScoreNote {
  id: string;
  partId: string;
  measureIndex: number;
  voice: string;
  staff: number;
  kind: 'pitched' | 'rest' | 'unpitched';
  at: string;
  duration: string;
  chord: boolean;
  grace: boolean;
  pitch?: WrittenPitch;
  midiPitch?: number;
  tab?: { string: number; fret: number };
}
export interface ScoreMeasure {
  number: string;
  at: string;
  duration: string;
  meter: ScoreMeter | null;
}
export interface ScorePart { id: string; name: string; measures: ScoreMeasure[] }
export interface ScoreIndex { title: string; parts: ScorePart[]; notes: ScoreNote[] }
export const SCORE_ARTICULATIONS = ['staccato', 'tenuto', 'accent', 'strong-accent', 'detached-legato'] as const;
export type ScoreArticulation = typeof SCORE_ARTICULATIONS[number];
export type ScoreNoteInput =
  | { kind: 'pitched'; pitch: WrittenPitch }
  | { kind: 'tab'; string: number; fret: number };
export type ScoreEdit =
  | { type: 'set-pitch'; noteId: string; pitch: WrittenPitch }
  | { type: 'add-chord-note'; noteId: string; input: ScoreNoteInput }
  | { type: 'delete-note'; noteId: string }
  | { type: 'set-tab'; noteId: string; string: number; fret: number }
  | { type: 'set-lyric'; noteId: string; verse: string; text: string }
  | { type: 'set-articulation'; noteId: string; articulation: ScoreArticulation; enabled: boolean };

export class ScoreError extends UiMessageError {
  constructor(readonly code: 'invalid-musicxml' | 'unsupported-musicxml' | 'missing-note' | 'revision-conflict' | 'invalid-edit', message: string | UiMessageDescriptor) {
    super(typeof message === 'string' ? uiMessage(message) : message); this.name = 'ScoreError';
  }
}
