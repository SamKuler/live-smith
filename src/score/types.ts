import type { InstrumentRange, InstrumentRangeStatus } from './instrument-range.js';
import type { DrumAppearance, InstrumentReference } from './instrument-definition.js';
import type { ScoreInstrumentPresetId } from './instrument-presets.js';
import type { AnnotationEdit, ScoreAnnotation, ScoreDirection } from './annotation-types.js';
import type { ScoreDeclaration, ScoreDeclarationEdit } from './declaration-types.js';
export type { ScoreDeclaration, ScoreDeclarationPosition, ScoreDeclarationEdit } from './declaration-types.js';
import type { NotePlaybackPatch } from './note-playback.js';
import type { ScoreControlTrack, ScoreMidiControlEdit } from './midi-control-types.js';
import type { MidiPerformanceState } from './midi-performance.js';
import { UiMessageError, uiMessage, type UiMessage, type UiMessageDescriptor } from '../i18n/ui-message.js';


export interface ClipSourceNote {
  pitch: number;
  startTime: number;
  duration: number;
  velocity?: number;
  muted?: boolean;
  probability?: number;
  velocityDeviation?: number;
  releaseVelocity?: number;
  selected?: boolean;
}
export interface ClipScoreSource extends ClipSourceNote { id: string }
/** The local evidence attached to a confirmed published row never enters the Live SDK. */
export interface LiveScoreSource extends ClipScoreSource {
  originHash?: string | null;
  /** Native note IDs that formed this sounding row at the last confirmation. */
  originMembers?: string[];
  /** Recorded keys with polyphonic pressure inside the confirmed note's lifetime. */
  pressureKeys?: number[];
}

export interface ScorePageSettings {
  paper: 'a4' | 'a3' | 'letter' | 'legal';
  orientation: 'portrait' | 'landscape';
  margins: { top:number; right:number; bottom:number; left:number };
  staffSize: number;
  systemDistance: number;
}
/** One-based physical sheet, including the cover and any blank pages. */
export interface ScorePageOverride extends Pick<ScorePageSettings, 'paper' | 'orientation' | 'margins'> {
  pageNumber: number;
}
export interface ScoreLayoutMeasureRef { partId:string; measureIndex:number }
export interface ScoreLayoutBreak extends ScoreLayoutMeasureRef { kind:'system'|'page' }
export interface ScoreLayoutWord { sourceId?: string; annotationId: string }
export interface HiddenLayoutWord { ref: ScoreLayoutWord; text: string; partName: string; measureIndex: number; offset: string; positionLabel?: UiMessage; displayIds: string[] }
export type ScoreLayoutTarget = { partId: string; at: string; zero?: { ordinal: number; count: number } } & (
  | { kind: 'native' }
  | { kind: 'occurrence'; occurrenceId: string; visit?: number; writtenPass?: number }
  | { kind: 'visit-space'; occurrenceId: string; visit?: number; writtenPass?: number; role: 'async' }
  | { kind: 'visit-space'; occurrenceId: string; visit?: number; writtenPass?: never; role: 'trailing' | 'silent' }
  | { kind: 'lane-space'; laneId: string }
);
export interface ScoreLayoutPartSelection { partId:string; staves:{staff:number; voices?:string[]}[] }
export interface ScoreLayoutPartChoice { partId:string; staves:{staff:number; voices:string[]}[] }
export const MAX_SCORE_BLANK_PAGES = 8;
export const MIN_MEASURE_SPACING_PERCENT = 75;
export const MAX_MEASURE_SPACING_PERCENT = 300;
export interface ScoreFrontMatter { cover?: true; blankPages?: number }
export interface ScoreLayout<Row = ScoreLayoutMeasureRef> {
  id:string; name:string; partIds?:string[]; partSelections?:ScoreLayoutPartSelection[];
  page?:ScorePageSettings; pageOverrides?:ScorePageOverride[]; frontMatter?:ScoreFrontMatter; hiddenWords?:ScoreLayoutWord[];
  breaks?:(Row & {kind:ScoreLayoutBreak['kind']})[];
  measureSpacing?:(Row & {percent:number})[];
  multiMeasureRests?:{splitBefore:Row[]};
}
export type StoredScoreLayout = ScoreLayout<{target:ScoreLayoutTarget}>;
export type ScoreLayoutInput = ScoreLayout<ScoreLayoutMeasureRef | {target:ScoreLayoutTarget}>;
export interface ScoreLayoutRowPosition {
  partId: string;
  measureIndex?: number;
  /** The same printed measure captures a different pass when selected anew. */
  foldedPass?: true;
  positionLabel: UiMessage;
}
export interface ScoreLayoutRead {
  layout: StoredScoreLayout;
  positions: { breaks: ScoreLayoutRowPosition[]; measureSpacing?: ScoreLayoutRowPosition[]; splitBefore: ScoreLayoutRowPosition[] };
}
/** Layout commands share one owner-level revision and a separate batch from notation and arrangement. */
export type ScoreLayoutEdit = {type:'set-layout'; layout:ScoreLayoutInput} | {type:'remove-layout'; layoutId:string};
export function isLayoutEdit(edit:ScoreOwnerEdit):edit is ScoreLayoutEdit { return edit.type==='set-layout' || edit.type==='remove-layout'; }

export interface ReviewPosition { partId: string; staff: number; measureIndex: number; offset: string }
export type ReviewTarget = {kind:'note'; noteId:string} | {kind:'point'; position:ReviewPosition} | {kind:'range'; start:ReviewPosition; end:ReviewPosition};
export type ReviewAnchor = (
  | {kind:'note'; noteId:string; offset:string}
  | {kind:'staff'; partId:string; staff:number; at:string; end?:string; laneId?:string}
  | {kind:'detached'}
) & { sourceId?:string; occurrenceId?:string; last:ReviewPosition & {partName:string} };
export const REVIEW_RESOLUTIONS = ['open', 'resolved'] as const;
export type ReviewResolution = typeof REVIEW_RESOLUTIONS[number];
export function isReviewResolution(value:unknown):value is ReviewResolution {
  return REVIEW_RESOLUTIONS.some(resolution=>resolution===value);
}
export interface ReviewComment { id:string; text:string; anchors:ReviewAnchor[]; resolution?:'resolved' }
export interface ReviewMarker { position:ReviewPosition; end?:ReviewPosition; noteId?:string }
export interface ReviewCommentView {
  id:string; text:string; resolution:ReviewResolution; markers:ReviewMarker[]; segments:number; detached:number;
  last:ReviewAnchor['last']; sourceIds:string[]; related:boolean;
}
export type ReviewCommentEdit =
  | {type:'add-review-comment'; text:string; target:ReviewTarget[]}
  | {type:'update-review-comment'; commentId:string; text?:string; target?:ReviewTarget[]; resolution?:ReviewResolution}
  | {type:'delete-review-comment'; commentId:string};
export function isReviewCommentEdit(edit:ScoreOwnerEdit):edit is ReviewCommentEdit {
  return edit.type==='add-review-comment' || edit.type==='update-review-comment' || edit.type==='delete-review-comment';
}

export interface MidiPerformanceGroup {
  id: string; kind: 'midi'; routing?: 'part';
  performance: MidiPerformanceState;
  endpointResiduals: {sourceId: string; startTicks: string; endTicks: string}[];
  parts: {partId: string; trackId: string; channel: number}[];
}
export interface ClipPerformanceGroup {
  id: string; kind: 'clip'; routing?: 'part';
  sources: ClipScoreSource[]; sourceOrigin: string; sourceEnd?: string;
  endpointResiduals: {sourceId: string; startBeats: string; endBeats: string}[];
}
export type ScorePerformanceGroup = MidiPerformanceGroup | ClipPerformanceGroup;
export interface ScoreSourceBinding { noteId: string; sourceId: string }
export interface ScoreDocument {
  reviewComments?: ReviewComment[];
  layouts?: StoredScoreLayout[];
  format: 'musicxml'; version: 2; revision: number; xml: string;
  groups: ScorePerformanceGroup[];
  controlTracks?: ScoreControlTrack[];
  bindings: { noteId: string; source: { groupId: string; sourceId: string } }[];
  defaults: { partId: string; groupId: string }[];
  /** After authoring meter, the first written part supplies the SMF time signatures. */
  meterPlayback?: 'primary-part';
  meterProjections?: { partId: string; groupId: string; changes: { at: string; numerator: number; denominator: number }[] }[];
}
export const SCORE_PITCH_VIEWS = ['written', 'concert'] as const;
export type ScorePitchView = typeof SCORE_PITCH_VIEWS[number];
export function isScorePitchView(value: unknown): value is ScorePitchView {
  return SCORE_PITCH_VIEWS.some(mode => mode === value);
}
export interface ScoreSourceFingering {
  sourceId: string;
  localNoteId: string;
  measureIndex: number;
  staff: number;
}

export type SoundTieSource = 'recorded' | number;
export type NoteVelocityState = number | 'mixed' | 'unavailable';
export interface ScoreDocumentView {
  frontMatter?: ScoreFrontMatter;
  pageOverrides?: ScorePageOverride[];
  measureSpacing?: NonNullable<ScoreLayout['measureSpacing']>;
  reviewCommentViews?: ReviewCommentView[];
  pitchView?: ScorePitchView;
  format: 'musicxml';
  version: 1;
  revision: number;
  xml: string;
  diagnostics?: UiMessage[];
  /** Native word identities and recovery labels for this named layout. */
  layoutWords?: { visible?: Record<string, ScoreLayoutWord>; hidden: HiddenLayoutWord[] };
  /** Exact native sounding semitones for visible notes whose engraving changes that value. */
  soundingPitchOverrides?: Readonly<Record<string, string>>;
  /** Native attack overrides and editing availability, keyed by visible note ID. */
  noteVelocities?: Readonly<Record<string, NoteVelocityState>>;
  noteReleaseVelocities?: Readonly<Record<string, NoteVelocityState>>;
  /** Tied heads backed by recordings, or their source part's inherited zero-based MIDI channel. */
  soundTieSources?: Readonly<Record<string, SoundTieSource>>;
  /** Native classifications when an engraved spelling rounds across a range boundary. */
  rangeStatusOverrides?: Readonly<Record<string, InstrumentRangeStatus>>;
  /** Visible continuations whose parenthesized fingering belongs to the source attack. */
  sourceFingerings?: Readonly<Record<string, ScoreSourceFingering>>;
  /** Display-only symbols whose source score has no writable notation node. */
  generatedSymbolIds?: readonly string[];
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
  articulations: ScoreArticulation[];
  chord: boolean;
  grace: boolean;
  cue: boolean;
  pitch?: WrittenPitch;
  instrumentId?: string;
  percussion?: Pick<ScorePercussionInput, 'kind' | 'instrumentId'> & Partial<Pick<ScorePercussionInput, 'displayStep' | 'displayOctave' | 'notehead'>>;
  midiPitch?: number;
  rangeStatus?: InstrumentRangeStatus;
  tab?: { string: number; fret: number };
}
export interface ScoreMeasure {
  number: string;
  at: string;
  duration: string;
  meter: ScoreMeter | null;
}
export interface ScorePart {
  id: string; name: string; abbreviation: string | null; nameDisplay: boolean; abbreviationDisplay: boolean; measures: ScoreMeasure[];
  range?: InstrumentRange;
  pitchedInstruments?: { id: string; name: string }[];
  requiresNoteInstrument?: true;
  percussion?: { id: string; name: string; key?: number; keys?: number[]; gmChannel: boolean; defaultAppearance?: DrumAppearance }[];
}
export interface ScoreIndex { declarations: ScoreDeclaration[]; title: string; parts: ScorePart[]; notes: ScoreNote[]; annotations: ScoreAnnotation[]; directions: ScoreDirection[] }
export const SCORE_ARTICULATIONS = ['staccato', 'tenuto', 'accent', 'strong-accent', 'detached-legato'] as const;
export type ScoreArticulation = typeof SCORE_ARTICULATIONS[number];
export const SCORE_NOTEHEADS = ['normal','x','circle-x','diamond','triangle','slash','square','cross','plus','inverted triangle','arrow down','arrow up','back slashed','circled','slashed','cluster','circle dot','left triangle','rectangle','none','do','re','mi','fa','fa up','so','la','ti','other'] as const;
export interface ScorePercussionInput { kind:'unpitched'; instrumentId:string; displayStep:WrittenPitch['step']; displayOctave:number; notehead:typeof SCORE_NOTEHEADS[number] }
export type ScorePercussionChange = Pick<ScorePercussionInput,'kind'> & Partial<Omit<ScorePercussionInput,'kind'>>;
export type ScoreNoteInput =
  | ScorePercussionInput
  | { kind: 'pitched'; pitch: WrittenPitch; string?: number; instrumentId?: string }
  | { kind: 'tab'; string: number; fret: number; instrumentId?: string };
export const NOTE_VALUES = ['maxima', 'long', 'breve', 'whole', 'half', 'quarter', 'eighth', '16th', '32nd', '64th', '128th', '256th', '512th', '1024th'] as const;
export type NoteValue = typeof NOTE_VALUES[number];
export interface WrittenDuration { value: NoteValue; dots: number }
export interface ScorePosition { partId: string; measureIndex: number; offset: string; voice: string; staff: number }
export interface ScoreEventLane { partId: string; voice: string; staff: number }
export interface ScoreEventLaneMapping { from: ScoreEventLane; to: ScoreEventLane & { instrumentId?: string } }
export type ScoreTransformTarget = { partId: string } & ({ measureIndex: number; offset: string } | { sharedAt: string });
export interface ScoreInsertion { scope: 'voice' | 'part' | 'score' }
export type ScoreIntervalEdit = ({ type:'insert-time' } | { type:'remove-time' }) & { position:ScorePosition; durationBeats:string; scope:ScoreInsertion['scope'] };
export type ScorePasteTarget = ScoreTransformTarget & { voice: string; staff: number; insertion?: ScoreInsertion };
export interface ScoreEventTransform {
  type: 'transform-events'; mode: 'move' | 'copy'; noteIds: string[]; anchorNoteId: string;
  target: ScoreTransformTarget;
  lanes?: ScoreEventLaneMapping[];
  pitch?: { basis: 'sounding' | 'written'; chromatic: number; diatonic: number };
}
export type { ScoreClef } from './clefs.js';
export type PresetScorePartTemplate = { presetId: ScoreInstrumentPresetId; name?: string };
export type AddScorePartEdit = { type: 'add-part'; partId: string; referencePartId: string; referenceStaff: number } & (
  | PresetScorePartTemplate
  | (InstrumentReference & { name?: string; presetId?: never })
);
export interface ScoreInstrumentChange {
  type: 'set-instrument-change';
  position: import('./staff-role-types.js').ScoreStaffRolePosition;
  presetId: ScoreInstrumentPresetId | null;
  label?: string;
}
export type ScoreStructureEdit =
  | ScoreInstrumentChange
  | import('./staff-structure-types.js').ScoreStaffStructureEdit
  | import('./staff-role-types.js').ScoreStaffRoleEdit
  | import('./staff-tuning-types.js').ScoreStaffTuningEdit
  | { type: 'insert-measures'; partId: string; staff: number; voice?: string; beforeMeasureIndex?: number; count?: number; durationBeats?: string }
  | { type: 'delete-part'; partId: string }
  | AddScorePartEdit
  | { type: 'set-part-range'; partId: string; range: InstrumentRange | null }
  | { type: 'set-part-name'; partId: string; name: string; resetDisplay?: true }
  | { type: 'set-part-abbreviation'; partId: string; abbreviation: string | null; resetDisplay?: true }
  | ScoreDeclarationEdit
  | { type: 'reorder-parts'; partIds: string[] };
export type ScoreTupletEdit = { type: 'edit-tuplet'; tupletId: string; change:
  | { kind:'bracket'; visible: boolean }
  | { kind:'ratio'; actual: number; normal: number }
  | { kind:'dissolve' } };
export type ScoreBeamChange = { kind: 'auto' | 'group' } | { kind: 'split-primary' | 'split-secondary'; beforeNoteId: string };
export type ScoreVelocityEdit = { type: 'set-note-velocity'; noteId: string; velocity: number | null }
  | { type: 'set-note-release-velocity'; noteId: string; releaseVelocity: number | null };
export type ScoreNotePerformanceEdit = ScoreVelocityEdit | ({ type: 'set-note-playback'; noteId: string } & NotePlaybackPatch);
export function isScoreNotePerformanceEdit(edit: ScoreEdit): edit is ScoreNotePerformanceEdit {
  return edit.type === 'set-note-playback' || edit.type === 'set-note-velocity' || edit.type === 'set-note-release-velocity';
}
export type ScoreBeamEdit = { type: 'set-beaming'; noteIds: string[]; change: ScoreBeamChange };
export const MAX_SCORE_EDIT_COMMANDS = 4096;
export interface LyricFlowEdit {
  type: 'flow-lyrics';
  target: { kind: 'voice'; position: ScorePosition } | { kind: 'selection'; noteIds: string[] };
  verses: { verse: string; text: string }[];
  conflicts?: 'preserve' | 'replace';
}
export type ScoreVoiceDistribution =
  | { type: 'split-voices'; noteIds: string[]; voices?: string[] }
  | { type: 'merge-voices'; noteIds: string[]; voice?: string };
export type ScoreStaffDistribution =
  | { type: 'split-staves'; noteIds: string[]; upperStaff: number; lowerStaff: number; splitPitch: number; upperVoice?: string; lowerVoice?: string }
  | { type: 'merge-staves'; noteIds: string[]; staff: number; voice?: string };
export type ScoreDistribution = ScoreVoiceDistribution | ScoreStaffDistribution;
export function isDistributionEdit(edit: Pick<ScoreOwnerEdit, 'type'>): edit is ScoreDistribution {
  return edit.type === 'split-voices' || edit.type === 'merge-voices' || edit.type === 'split-staves' || edit.type === 'merge-staves';
}
export interface ScoreVoiceExchange {
  type: 'swap-voices';
  range: {
    start: Pick<ScorePosition, 'partId' | 'measureIndex' | 'offset'>;
    end: Pick<ScorePosition, 'partId' | 'measureIndex' | 'offset'>;
    staves: Pick<ScorePosition, 'partId' | 'staff'>[];
  };
  voices: [string, string];
}
export type ScoreRetrograde = { type: 'retrograde-events'; noteIds: string[] };
export type ScoreRhythmScale = { type: 'scale-rhythm'; noteIds: string[]; factor: 'double' | 'half' };
export type ScoreEdit = ScoreNotePerformanceEdit | ScoreRhythmScale | LyricFlowEdit | ScoreBeamEdit | ScoreStructureEdit | AnnotationEdit | ScoreTupletEdit
  | ScoreEventTransform | ScoreIntervalEdit | ScoreRetrograde | ScoreVoiceExchange | ScoreDistribution
  | { type: 'delete-events'; noteIds: string[]; insertion?: ScoreInsertion }
  | { type: 'create-tuplet'; position: ScorePosition; actual: number; normal: number; unit: WrittenDuration }
  | { type: 'set-duration'; insertion?: ScoreInsertion; noteIds: string[]; duration: WrittenDuration }
  | { type: 'insert-event'; insertion?: ScoreInsertion; placement?: 'empty' | 'overwrite'; position: ScorePosition; duration: WrittenDuration; content: { kind: 'rest' } | { kind: 'chord'; notes: ScoreNoteInput[] } }
  | { type: 'split-event'; noteId: string; offset: string }
  | { type: 'set-unpitched'; noteId:string; input:ScorePercussionChange }
  | { type: 'set-pitch'; noteId: string; pitch: WrittenPitch; instrumentId?: string }
  | { type: 'set-cue'; noteId: string; enabled: boolean }
  | { type: 'add-chord-note'; noteId: string; input: ScoreNoteInput }
  | { type: 'delete-note'; noteId: string }
  | { type: 'set-tab'; noteId: string; string: number; fret: number; instrumentId?: string }
  | { type: 'set-lyric'; noteId: string; verse: string; text: string }
  | { type: 'set-articulation'; noteId: string; articulation: ScoreArticulation; enabled: boolean };

export interface ScoreOccurrenceWindow { sourceStart: string; sourceEnd: string }

export type ScoreSectionEdit =
  | { type: 'add-section'; at: string; text: string }
  | { type: 'update-section'; sectionId: string; at: string; text: string }
  | { type: 'remove-section'; sectionId: string };
export interface ProjectMeterEvent {
  id: string;
  at: string;
  groups: ScoreMeter[];
  symbol?: 'normal' | 'common' | 'cut';
  pickup?: string;
  firstBarLength?: string;
  midi?: { metronome: number; thirtyseconds: number };
}
export interface ProjectTempoEvent {
  id: string;
  at: string;
  bpm: number;
  ramp?: { endAt: string; endBpm: number };
}
export interface ScoreProjectTiming {
  meter?: ProjectMeterEvent[];
  tempo?: ProjectTempoEvent[];
}
export type ScoreTimingEdit =
  | ({ type: 'set-project-meter'; eventId?: string; pickup?: string | null; firstBarLength?:string|null } & Omit<
      ProjectMeterEvent,
      'id' | 'pickup' | 'firstBarLength' | 'midi'
    >)
  | ({ type: 'set-project-tempo'; eventId?: string } & Omit<ProjectTempoEvent, 'id'>)
  | { type: 'remove-project-timing'; eventId: string };
export type ScoreOccurrenceRangeEdit =
  | { type: 'copy-project-range'; start: string; end: string; at: string }
  | { type: 'split-occurrence'; occurrenceId: string; at: string }
  | { type: 'join-occurrences'; firstId: string; secondId: string };

export function isOccurrenceRangeEdit(edit: ScoreOwnerEdit): edit is ScoreOccurrenceRangeEdit {
  return edit.type === 'copy-project-range' || edit.type === 'split-occurrence' || edit.type === 'join-occurrences';
}

export type ScoreArrangementEdit = ScoreSectionEdit | ScoreTimingEdit | ScoreOccurrenceRangeEdit
  | ({ type: 'place-occurrence'; repeatOf?: string; playLength?: string; repeatFrom?: string; sourceId: string; at: string; laneId?: string } & Partial<ScoreOccurrenceWindow>)
  | { type: 'set-occurrence-window'; occurrenceId: string; sourceStart: string | null; sourceEnd: string | null }
  | { type: 'move-occurrence'; occurrenceId: string; at: string }
  | { type: 'remove-occurrence'; occurrenceId: string };
export interface ScoreDocumentInfo {
  subtitle?: string;
  composers?: string[];
  lyricists?: string[];
  copyright?: string;
}
export const SCORE_DOCUMENT_INFO_FIELDS = ['title', 'subtitle', 'composers', 'lyricists', 'copyright'] as const;
export type ScoreDocumentInfoChanges = ScoreDocumentInfo & { title?: string };
export type ScoreDocumentInfoEdit = { type: 'set-document-info'; changes: ScoreDocumentInfoChanges };
export type ScoreOwnerEdit = ScoreEdit | ReviewCommentEdit | ScoreArrangementEdit | ScoreLayoutEdit | ScoreDocumentInfoEdit | ScoreMidiControlEdit;

export function isProjectTimelineEdit(edit: { type?: unknown } | null) {
  return edit?.type === 'set-project-meter' || edit?.type === 'set-project-tempo' || edit?.type === 'remove-project-timing' ||
    edit?.type === 'add-section' || edit?.type === 'update-section' || edit?.type === 'remove-section';
}

export function isArrangementEdit(edit: ScoreOwnerEdit): edit is ScoreArrangementEdit {
  return isOccurrenceRangeEdit(edit) || isProjectTimelineEdit(edit) || edit.type === 'move-occurrence' ||
    edit.type === 'place-occurrence' || edit.type === 'remove-occurrence' || edit.type === 'set-occurrence-window';
}

export interface ScoreEditFeedback { midiControlSelection?: string; staffChanges?: import('./staff-structure-types.js').ScoreStaffChange[]; createdCommentIds?:string[]; projectTimingSelection?:string; selection: string[]; cursor?: ScorePosition; annotationSelection?: string; declarationSelection?: string; tupletSelection?: string }
export type ScoreEditResult = { document: ScoreDocument } & Partial<ScoreEditFeedback>;
export type ScoreEditResultWithFeedback = { document: ScoreDocument } & ScoreEditFeedback;
export type ScoreAnnotationEdit = AnnotationEdit | Extract<ScoreEdit, {type: 'set-lyric' | 'set-articulation' | 'flow-lyrics'}>;
export type ScoreSourceEdit = Exclude<ScoreEdit, ScoreAnnotationEdit | ScoreStructureEdit | ScoreBeamEdit | ScoreVoiceExchange | ScoreDistribution | ScoreNotePerformanceEdit>;

export class ScoreError extends UiMessageError {
  constructor(readonly code: 'invalid-musicxml' | 'unsupported-musicxml' | 'missing-note' | 'revision-conflict' | 'invalid-edit', message: string | UiMessageDescriptor) {
    super(typeof message === 'string' ? uiMessage(message) : message); this.name = 'ScoreError';
  }
}

/** Standard notation cannot express the requested pitch representation at this object. */
export class PitchViewError extends ScoreError {
  constructor(message:string|UiMessageDescriptor) { super('unsupported-musicxml',message); }
}
