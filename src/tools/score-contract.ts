import type { ArtifactVersion } from '../agent/artifact-contracts.js';
import type { ScoreOwnerEdit, ScoreEditFeedback, ScorePitchView } from '../score/types.js';
import type { InstrumentReference } from '../score/instrument-definition.js';
import type { ScoreMidiControlInspection, ScoreMidiControlQuery, ScoreMidiControlScope } from '../score/midi-control-types.js';
import type { ScoreWorkspaceState } from '../score/workspace-state.js';
import type { ScoreStaffRoleInspection, ScoreStaffRolePosition, ScoreStaffRoleScope } from '../score/staff-role-types.js';
import type { ScoreStaffTuningInspection, ScoreStaffTuningPosition, ScoreStaffTuningScope } from '../score/staff-tuning-types.js';

export type ToolMidiScoreSource = { kind: 'midi-input'; artifactRef: string } | { kind: 'midi-result'; resultId: string };
export type ToolScoreSource = { kind: 'score-artifact'; artifactRef: string } | { kind: 'score-draft'; draftId: string } | ToolMidiScoreSource;
export type ToolScoreFormat = import('../score/export-contracts.js').ScoreFileFormat;
export type ToolScoreSaveResult = 'saved' | 'cancelled' | 'downloaded';
export interface ToolScorePublication { artifactRef: string; documentRevision: number; version: ArtifactVersion }
export interface ToolScoreState {
  editorId: string; sequence: number; draftId: string; workspace: ScoreWorkspaceState;
  saveState: 'saved' | 'unsaved'; published?: ToolScorePublication;
}
export type ToolScoreUpdate = ToolScoreState & { edit?: Partial<ScoreEditFeedback> };
export interface ToolScoreDraftSummary {
  draftId: string; title: string; revision: number; updatedAt: string;
  source: ToolMidiScoreSource; toolArtifactId: string; copyNumber: number;
}
export const SCORE_ARRANGEMENT_GUIDE =
  'Arrange a project in a separate full-score batch using absolute quarter beats as strings. ' +
  'copy-project-range(start,end,at) links all lanes in [start,end) at a free destination, preserving gaps and project timing. ' +
  'place-occurrence with repeatOf copies that placement’s playback window. Omit explicit window fields in this case. ' +
  'split-occurrence(occurrenceId,at) splits inside the placement and keeps its first ID. Each side needs source material. ' +
  'join-occurrences(firstId,secondId) combines touching placements on one lane into a continuous or looping source window.';

export const SCORE_ORCHESTRATION_GUIDE =
  'For staff role and instrument changes use the full score or a project source. Pass source.position as position. Project edits use source.sourceId as sourceId and affect every occurrence of that source. ' +
  'For set-staff-role choose regular, alternate on a staff after the first, or ossia for a silent staff with optional size in percent (integer 50–100, default 75). A null role restores inheritance. ' +
  'On a single pitched staff with one instrument, use set-instrument-change with a built-in presetId and optional printed label. It adjusts written pitch for all voices until the next change, preserving sounding pitch. Use the same command to revise its label or set presetId to null to remove the change. ' +
  'For set-time-signature with scope "staff", pass partId, one-based staff, zero-based measureIndex, measure-relative quarter-note offset and groups of {beats,beatType}. Omit pickup. Set independentBarlines:true to draw barlines at the local meter, or false to follow shared bars. The playback clock stays fixed. ' +
  'To revise a staff meter, include its declarationId. Use move-declaration with declarationId and the destination position including staff, or delete-declaration with declarationId to restore inheritance. With a project meter, edit visible independent staff meters in the project or use sourceId for the original staff timing. ' +
  'To split or merge voices or staves, pass noteIds from the full score, a whole-part layout or a source. Use sourceId and local IDs for cropped or repeated occurrences. Select measured pitched notes. Any head selects its entire chord. Rests are skipped. ' +
  'For split-voices, supply distinct voices in descending pitch order at each onset on each staff (default "1", "2", …). For merge-voices, select at least two voices on the same staff and set the destination voice (default "1"). ' +
  'For split-staves and merge-staves, use existing one-based staff numbers in a single part. For split-staves, choose upperStaff < lowerStaff. Sounding MIDI pitches at or above splitPitch (integer 1–127) go to upperStaff, lower pitches to lowerStaff. Both upperVoice and lowerVoice default to "1". ' +
  'For merge-staves, select notes from at least two staves and specify the destination staff and optional voice (default "1"). ' +
  'Set relativeX (right) or relativeY (up) on words, rehearsal, dynamics, tempo, harmony or figured-bass annotations, or when updating a lyric. Units are tenths of a staff space. Use null on update to reset an axis. Position grouped text and dynamics through the first run, and supply chordIndex for harmony updates. The offset applies to the whole chord symbol. ' +
  'For insert-annotation with kind "figured-bass", use the bass noteId and list figures from top to bottom, e.g. [{"number":"6"},{"prefix":"sharp","number":"4"}]. ' +
  'Insert successive columns on the same note in order. Each preceding column needs a duration in quarter notes, e.g. "1/2". Use update-annotation with annotationId and duration:null to let the final column fill the rest of the note. Figured bass leaves playback unchanged.';

export interface ToolScoreEditor {
  readonly element: HTMLElement;
  ready(): Promise<ToolScoreState>;
  /** Send an entry's workspace.layouts[i].layout in set-layout to preserve its saved targets. */
  getState(): ToolScoreState;
  onStateChange(listener: (state: ToolScoreState) => void): () => void;
  getView(expectedRevision: number, options?: { sourceId?: string; layoutId?: string; pitchView?: ScorePitchView }): Promise<ScoreWorkspaceState['document']>;
  getSourceView(sourceId: string, expectedRevision: number): Promise<ScoreWorkspaceState['document']>;
  getMidiControls(query: ScoreMidiControlQuery, expectedRevision: number, scope?: ScoreMidiControlScope): Promise<ScoreMidiControlInspection>;
  getStaffRole(position: ScoreStaffRolePosition, expectedRevision: number, scope?: ScoreStaffRoleScope): Promise<ScoreStaffRoleInspection>;
  getStaffTuning(position: ScoreStaffTuningPosition, expectedRevision: number, scope?: ScoreStaffTuningScope): Promise<ScoreStaffTuningInspection>;
  edit(edits: readonly Exclude<ScoreOwnerEdit, InstrumentReference>[], expectedRevision: number, sourceId?: string, pitchView?: ScorePitchView,layoutId?:string): Promise<ToolScoreUpdate>;
  history(direction: 'undo' | 'redo', expectedRevision: number): Promise<ToolScoreState>;
  save(expectedRevision: number): Promise<ToolScoreState>;
  reload(): Promise<ToolScoreState>;
  saveVersion(expectedRevision: number): Promise<ToolScorePublication>;
  export<F extends ToolScoreFormat>(format: F, expectedRevision: number, options?: { signal?: AbortSignal; layoutId?: string; pitchView?: F extends 'midi' ? never : ScorePitchView }): Promise<ToolScoreSaveResult>;
  dispose(): void;
}
export interface ToolScoreMountOptions { source: ToolScoreSource; fresh?: boolean }
export const TOOL_RPC_BYTES = 1024 * 1024;
export const TOOL_RPC_ENVELOPE_BYTES = 4096;
/** All three admission points count this same operation, excluding routing metadata. */
export function toolOperationJson(method: string, params: unknown): string { return JSON.stringify({ method, params }); }
const scoreViewMethods = ['scoreSourceView', 'scoreMidiControls', 'scoreStaffTuning', 'scoreStaffRole'] as const;
export const toolScoreMethods = ['scoreDrafts', 'scoreOpen', 'scoreState', ...scoreViewMethods, 'scoreEdit', 'scoreHistory', 'scoreSave', 'scoreReload', 'scoreSaveVersion', 'scoreDetach'] as const;
export function isToolScoreViewMethod(method: string) {
  return scoreViewMethods.some(view => view === method);
}
