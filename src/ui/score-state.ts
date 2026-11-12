import type { UiLanguage } from '../i18n/languages.js';
import type { ScoreWorkspaceState } from '../score/workspace-state.js';
import type { ScoreDraftSummary } from '../storage/score-drafts.js';

/** Window sequence orders complete snapshots independently of each document's edit revision. */
export interface ScoreWindowSnapshot {
  sequence: number;
  sessionId: string;
  draft: ScoreDraftSummary;
  drafts: ScoreDraftSummary[];
  workspace: ScoreWorkspaceState;
  saveState: 'saved' | 'unsaved';
  uiLanguage: UiLanguage;
}

export interface NewScoreOptions {
  title: string;
  kind: 'piano' | 'guitar' | 'bass';
  measures: number;
  meter: { beats: number; beatType: number };
}

export interface ScoreDocumentConfiguration { token: string; instanceId: string; sessionId: string; native: boolean }
