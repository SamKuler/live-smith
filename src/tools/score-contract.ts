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
