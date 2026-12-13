import type { BarPosition, NoteMark, SpanKind, SymbolInsert, SymbolChange } from './symbol-types.js';
import type { UiMessageDescriptor } from '../i18n/ui-message.js';
import type { WrittenDuration, WrittenPitch } from './types.js';
import type { HarmonyFrame, HarmonyFrameFields, ImportedFrameIssue } from './harmony-frame.js';
import type { HarmonyStructure, NumeralHarmonyStructure } from './harmony-symbol.js';
export type Placement = 'above' | 'below';
export type Syllabic = 'single' | 'begin' | 'middle' | 'end';
export interface DirectionPosition {
  partId: string;
  measureIndex: number;
  offset: string;
  staff: number | null;
  voice: string | null;
}
export type HarmonyPosition = Omit<DirectionPosition, 'voice'>;
export interface PitchClass {
  step: WrittenPitch['step'];
  alter: number;
}
export const DYNAMIC_SYMBOLS = ['p', 'pp', 'ppp', 'pppp', 'ppppp', 'pppppp', 'f', 'ff', 'fff', 'ffff', 'fffff', 'ffffff', 'mp', 'mf', 'sf', 'sfp', 'sfpp', 'fp', 'rf', 'rfz', 'sfz', 'sffz', 'fz', 'n', 'pf', 'sfzp'] as const;
export type DynamicMark = {
  symbol: typeof DYNAMIC_SYMBOLS[number];
} | {
  text: string;
};
export const HARMONY_KINDS = ['major', 'minor', 'augmented', 'diminished', 'dominant', 'major-seventh', 'minor-seventh', 'diminished-seventh', 'augmented-seventh', 'half-diminished', 'major-minor', 'major-sixth', 'minor-sixth', 'dominant-ninth', 'major-ninth', 'minor-ninth', 'dominant-11th', 'major-11th', 'minor-11th', 'dominant-13th', 'major-13th', 'minor-13th', 'suspended-second', 'suspended-fourth', 'Neapolitan', 'Italian', 'French', 'German', 'pedal', 'power', 'Tristan', 'other', 'none'] as const;
export type HarmonyKind = typeof HARMONY_KINDS[number];
export interface HarmonyDegree {
  value: number;
  alter: number;
  type: 'add' | 'alter' | 'subtract';
  printObject?: boolean;
}
export const NUMERAL_MODES = ['major', 'minor', 'natural minor', 'harmonic minor', 'melodic minor'] as const;
export type NumeralKey = { fifths: number; mode: typeof NUMERAL_MODES[number] };
export interface HarmonyNumeral {
  value: number;
  alter?: number | null;
  text?: string | null;
  key?: NumeralKey | null;
}
export interface HarmonyInversion {
  inversion?: number | null;
  inversionText?: string | null;
}
export interface HarmonyChordView {
  index: number;
  root: PitchClass | null;
  numeral: string | null;
  numeralText?: string;
  inversionText?: string;
  numeralAlter?: number;
  numeralKey?: { fifths: number; mode: string };
  function: string | null;
  kind: string;
  text: string | null;
  inversion: number | null;
  bass: PitchClass | null;
  degrees: HarmonyDegree[];
  symbol: string;
  stackedDegrees?: { lead: string; degrees: string[]; end: string };
}
export interface AnnotationDiagnostic {
  code: string;
  message: UiMessageDescriptor;
}
export interface AnnotationBase {
  id: string;
  /** At least one endpoint or symbol exists only in the projected view. */
  generated?: true;
  position: DirectionPosition;
  at: string;
  placement: Placement | null;
  editableFields: string[];
  diagnostics: AnnotationDiagnostic[];
}
export interface BassFigure {
  prefix?: string;
  number?: string;
  suffix?: string;
  extend?: 'start' | 'continue' | 'stop' | true;
}
interface FiguredBass {
  kind: 'figured-bass';
  noteId: string;
  figures: BassFigure[];
  /** Exact quarter-note beats. An omitted final duration uses the rest of the attack. */
  duration?: string;
  parentheses?: boolean;
  visible?: boolean;
}
export type AnnotationOwner = {
  kind: 'direction';
  directionId: string;
} | {
  kind: 'note';
  noteId: string;
};
export const ANNOTATION_OFFSETS = [['relativeX', 'relative-x'], ['relativeY', 'relative-y']] as const;
export type AnnotationOffsets = Partial<Record<typeof ANNOTATION_OFFSETS[number][0], number>>;
export type AnnotationOffsetPatch = Partial<Record<keyof AnnotationOffsets, number | null>>;
/** These fields belong to the entire harmony, across all of its chord groups. */
export const HARMONY_SHARED_FIELDS: ReadonlySet<string> = new Set(['frame', 'printFrame', ...ANNOTATION_OFFSETS.map(([field]) => field)]);
export const POSITIONABLE_ANNOTATION_KINDS = ['words', 'rehearsal', 'dynamics', 'tempo', 'harmony', 'lyric', 'figured-bass'] as const;
export function isPositionableAnnotation<T extends { kind: string }>(mark: T): mark is T & { kind: typeof POSITIONABLE_ANNOTATION_KINDS[number] } {
  return POSITIONABLE_ANNOTATION_KINDS.some(kind => mark.kind === kind);
}
type TextMark = { kind: 'words' } | { kind: 'rehearsal' };
export type PointAnnotation = PositionableAnnotation | AnnotationBase & (
  | { kind: 'note-mark'; noteId: string; mark: NoteMark | null }
  | { kind: 'grace'; noteId: string | null; graceNoteId: string; pitch: WrittenPitch | null; style: 'acciaccatura' | 'appoggiatura' }
  | { kind: 'barline'; barPosition: BarPosition; style: string }
  | { kind: 'repeat'; barPosition: BarPosition; direction: string; times: number }
  | { kind: 'navigation'; directionId: string; symbol: Extract<SymbolInsert, {kind:'navigation'}>['symbol']; target: string }
);
export type PositionableAnnotation = AnnotationBase & AnnotationOffsets & (FiguredBass | TextMark & {
  directionId: string;
  text: string;
} | {
  kind: 'dynamics';
  owner: AnnotationOwner;
  marks: DynamicMark[];
} | {
  kind: 'tempo';
  directionId: string;
  value: {
    beat: WrittenDuration;
    perMinute: string;
  } | null;
} | {
  kind: 'harmony';
  chords: HarmonyChordView[];
  frame?: HarmonyFrame;
  printFrame?: boolean;
  frameIssue?: ImportedFrameIssue;
  visible?: boolean;
  arrangement?: 'horizontal' | 'vertical' | 'diagonal';
} | {
  kind: 'lyric';
  noteId: string;
  verse: string;
  name: string | null;
  contentKind: 'text' | 'extend' | 'humming' | 'laughing';
  runs: {
    index: number;
    text: string;
    syllableIndex: number;
  }[];
  syllabics: {
    syllableIndex: number;
    value: Syllabic | null;
  }[];
  elisions: {
    index: number;
    text: string;
  }[];
  extend: null | 'untyped' | 'start' | 'continue' | 'stop';
});
export interface AnnotationEndpoint extends AnnotationBase {
  kind: 'endpoint';
  spanKind: SpanKind;
  type: string;
  number: number;
  noteId?: string;
  directionId?: string;
  xmlOrder: number;
  spanId?: string;
}
export interface SpanAnnotation extends AnnotationBase {
  kind: SpanKind;
  number: number;
  startEndpointId: string;
  endEndpointId: string;
  continueEndpointIds: string[];
  start: {
    noteId: string;
  } | DirectionPosition;
  end: {
    noteId: string;
  } | DirectionPosition;
  endpoints: AnnotationEndpoint[];
  shape?: 'crescendo' | 'diminuendo';
  niente?: boolean;
  size?: 8 | 15 | 22;
  shift?: 'up' | 'down';
  line?: boolean;
  strokes?: number;
  startBar?: BarPosition;
  endBar?: BarPosition;
  numbers?: number[];
  endType?: 'stop' | 'discontinue';
}
export type ScoreAnnotation = PointAnnotation | SpanAnnotation | AnnotationEndpoint;
export function hasAnnotationContent(mark: ScoreAnnotation): boolean {
  return mark.kind !== 'words' || !!mark.text.trim();
}

export interface ScoreDirection {
  id: string;
  position: DirectionPosition;
  at: string;
  placement: Placement | null;
  childIds: string[];
  otherTypes: string[];
  hasSound: boolean;
  hasListening: boolean;
  sound: {
    at: string;
    tempo: string | null;
    dynamics: string | null;
  } | null;
  listening: {
    at: string;
  } | null;
  diagnostics: AnnotationDiagnostic[];
}
type PointInsert = (FiguredBass & { placement?: Placement }) | TextMark & {
  position: DirectionPosition;
  placement: Placement;
  text: string;
} | {
  kind: 'dynamics';
  position: DirectionPosition;
  placement: Placement;
  marks: DynamicMark[];
} | {
  kind: 'tempo';
  position: DirectionPosition;
  placement: Placement;
  beat: WrittenDuration;
  perMinute: string;
} | {
  kind: 'harmony';
  position: HarmonyPosition;
  placement: Placement;
} & HarmonyFrameFields & (HarmonyStructure | NumeralHarmonyStructure | { symbol: string; root?: never; numeral?: never } & HarmonyInversion);
export type AnnotationInsert = SymbolInsert | AnnotationOffsets & PointInsert | {
  kind: 'slur';
  startNoteId: string;
  endNoteId: string;
  placement: Placement | null;
} | {
  kind: 'wedge';
  start: DirectionPosition;
  end: DirectionPosition;
  shape: 'crescendo' | 'diminuendo';
  placement: Placement;
  niente: boolean;
};
type PointChange = {
  kind: 'figured-bass';
  figures?: BassFigure[];
  duration?: string | null;
  parentheses?: boolean;
  placement?: Placement;
  visible?: boolean;
} | TextMark & {
  text?: string;
} | {
  kind: 'dynamics';
  marks?: DynamicMark[];
} | {
  kind: 'tempo';
  beat?: WrittenDuration;
  perMinute?: string;
} | {
  kind: 'harmony';
  chordIndex: number;
  frame?: HarmonyFrame | null;
  printFrame?: boolean;
  numeral?: Partial<HarmonyNumeral>;
  root?: PitchClass;
  kindValue?: HarmonyKind;
  bass?: PitchClass | null;
  degrees?: HarmonyDegree[];
  kindText?: string | null;
  symbol?: string;
} & HarmonyInversion | {
  kind: 'lyric';
  verse?: string;
  runs?: {
    index: number;
    text: string;
  }[];
  syllabics?: {
    syllableIndex: number;
    value: Syllabic | null;
  }[];
  extend?: null | 'untyped' | 'start' | 'continue' | 'stop';
};
export type AnnotationChange = SymbolChange | AnnotationOffsetPatch & PointChange | {
  kind: 'slur';
  startNoteId?: string;
  endNoteId?: string;
  placement?: Placement | null;
} | {
  kind: 'wedge';
  start?: DirectionPosition;
  end?: DirectionPosition;
  shape?: 'crescendo' | 'diminuendo';
  placement?: Placement;
  niente?: boolean;
};
export type AnnotationEdit = {
  type: 'insert-annotation';
  annotation: AnnotationInsert;
} | {
  type: 'update-annotation';
  annotationId: string;
  change: AnnotationChange;
} | {
  type: 'delete-annotation';
  annotationId: string;
} | {
  type: 'update-direction';
  directionId: string;
  position?: DirectionPosition;
  placement?: Placement | null;
} | {
  type: 'move-harmony';
  harmonyId: string;
  position: HarmonyPosition;
} | {
  type: 'delete-direction';
  directionId: string;
} | {
  type: 'resolve-annotation-span';
  kind: SpanKind;
  startEndpointId: string;
  endEndpointId: string;
  continueEndpointIds: string[];
} | {
  type: 'delete-annotation-endpoint';
  endpointId: string;
};
