import type { MidiPerformanceState } from './midi-performance.js';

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

export interface WrittenPitch { step: 'C' | 'D' | 'E' | 'F' | 'G' | 'A' | 'B'; alter?: number; octave: number }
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
export type ScoreArticulation = 'staccato' | 'tenuto' | 'accent' | 'strong-accent' | 'detached-legato';
export type ScoreEdit =
  | { type: 'set-pitch'; noteId: string; pitch: WrittenPitch }
  | { type: 'add-chord-note'; noteId: string; pitch: WrittenPitch }
  | { type: 'delete-note'; noteId: string }
  | { type: 'set-tab'; noteId: string; string: number; fret: number }
  | { type: 'set-lyric'; noteId: string; verse: string; text: string }
  | { type: 'set-articulation'; noteId: string; articulation: ScoreArticulation; enabled: boolean };

export class ScoreError extends Error {
  constructor(readonly code: 'invalid-musicxml' | 'unsupported-musicxml' | 'missing-note' | 'revision-conflict' | 'invalid-edit', message: string) {
    super(message); this.name = 'ScoreError';
  }
}
