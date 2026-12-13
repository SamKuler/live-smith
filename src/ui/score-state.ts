import { UiMessageError, type UiMessage } from '../i18n/ui-message.js';
import type { ScoreShortcutPreferences } from '../score/shortcuts.js';
import type { UiLanguage, UiLocale } from '../i18n/languages.js';
import type { InstrumentChoice, InstrumentPage, InstrumentDefinition, InstrumentReference } from '../score/instrument-definition.js';
import type { ScoreWorkspaceState } from '../score/workspace-state.js';
import type { ScoreDraftSummary } from '../storage/score-drafts.js';
import type { ScoreEditFeedback } from '../score/types.js';
import type { ScoreMidiControlInspection } from '../score/midi-control-types.js';
import type { ScoreStaffRoleInspection } from '../score/staff-role-types.js';
import type { ScoreStaffTuningInspection } from '../score/staff-tuning-types.js';
import type { ScoreTemplateDetails, ScoreTemplatePage, ScoreTemplateReference } from '../score/ensemble-template-contract.js';
import type { ArtifactVersion } from '../agent/artifact-contracts.js';

export type ScoreWindowDraft = Pick<ScoreDraftSummary, 'id' | 'sessionId' | 'title' | 'revision' | 'updatedAt' | 'original'> & {
  originals?: import('../storage/score-drafts.js').ScoreOriginalFile[];
  published?: { id: string; version: ArtifactVersion; documentRevision: number };
};

/** Window sequence orders complete snapshots independently of each document's edit revision. */
export interface ScoreWindowSnapshot {
  sequence: number;
  sessionId: string;
  draft: ScoreWindowDraft;
  drafts: ScoreWindowDraft[];
  workspace: ScoreWorkspaceState;
  saveState: 'saved' | 'unsaved';
  uiLanguage: UiLanguage;
  shortcutPreferences: ScoreShortcutPreferences;
  live?: ScoreLiveView;
}

/** Selection belongs to its command reply; background snapshots do not move a view's caret. */
export interface ScorePassagePreviewReply {
  draftId: string;
  expectedRevision: number;
  id: string;
  passagePreview: import('../score/passage-preview.js').PassagePreviewContent;
}

export interface ScoreMidiControlsReply {
  midiControls: ScoreMidiControlInspection;
}

export type ScoreMovementSource = { draftId: string; expectedRevision: number; sourceId?: string };
export type ScoreMovementRequest = ScoreMovementSource & { title: string } & (
  { first: number; last: number } | { append: ScoreMovementSource }
);
export interface ScoreMovementSourcesReply {
  movementSources: { sourceId?: string; title: string; bars: string[] }[];
}

export type ScoreOperationReply<Method extends string> = Method extends 'midi_controls' ? ScoreMidiControlsReply
  : Method extends 'live_publish_mapped_tracks' ? ScoreMappedTrackReply
  : Method extends 'movement_sources' ? ScoreMovementSourcesReply : ScoreWindowCommandResult;

export interface ScoreWindowCommandResult extends ScoreWindowSnapshot {
  edit?: Partial<ScoreEditFeedback>;
  staffTuning?: ScoreStaffTuningInspection;
  staffRole?: ScoreStaffRoleInspection;
  clipboard?: { text: string } | import('../score/clipboard-inspect.js').ScoreClipboardInspection;
  instrumentPage?: InstrumentPage;
  instrumentDefinition?: InstrumentDefinition;
  instrumentReference?: InstrumentReference;
  templatePage?: ScoreTemplatePage;
  templateDetails?: ScoreTemplateDetails;
  templateReference?: ScoreTemplateReference;
  templateParts?: string[];
  passagePage?: Awaited<ReturnType<typeof import('../app/score/passage-library.js').listPassages>>;
  passageSources?: { sourceId: string; noteIds: string[]; anchorNoteId: string }[];
  favoriteId?: string;
  liveClips?: ScoreLiveClipChoice[];
  publicationSlots?: ScorePublishSlotChoice[];
}

interface NewScoreBasics {
  title: string;
  measures: number;
  meter: { beats: number; beatType: number };
}

export type InstrumentNewScoreOptions = NewScoreBasics & { parts: InstrumentChoice[]; locale?: UiLocale; template?: never };
export type NewScoreOptions = InstrumentNewScoreOptions
  | (Omit<NewScoreBasics,'meter'> & { meter?: NewScoreBasics['meter']; template: ScoreTemplateReference; parts?: never; locale?: never });

export interface ScoreDocumentConfiguration { token: string; instanceId: string; sessionId: string; native: boolean }

export interface ScoreLiveClipChoice {
  token: string;
  name: string;
  trackName?: string;
  trackIndex?: number;
  context?: Pick<ScoreLiveSourceContext, 'startTime' | 'endTime'>;
  location: { kind: 'arrangement'; clipIndex: number } | { kind: 'session'; slotIndex: number } |
    { kind: 'take-lane'; laneIndex: number; laneName: string; clipIndex: number };
}
export interface ScorePublishSlotChoice {
  token: string;
  trackIndex: number;
  trackName: string;
  slotIndex: number;
  sceneName: string;
}
export interface ScorePublishLaneChoice { token: string; takeLaneIndex: number; laneName: string }
export interface ScoreLaneFormReply { draftId: string; expectedRevision: number; publicationLanes: ScorePublishLaneChoice[] }
export type ScoreTrackFormMethod = 'live_publish_tracks' | 'live_publish_binding';
export interface ScoreTrackFormReply { draftId: string; expectedRevision: number; publicationTracks: ScorePublishTracks }
export interface ScoreTrackRetry {
  tracks: ScorePublishTracks;
  selectedToken: string;
  lane?: { choices: ScorePublishLaneChoice[]; selectedToken: string };
}
export interface ScoreMappedTrackRetry { replacements: Record<string, string> }
export class ScoreTrackRetryError extends UiMessageError {
  constructor(message: UiMessage, readonly retry: ScoreTrackRetry | ScoreMappedTrackRetry) { super(message); }
}
export interface ScorePublishTracks {
  choices: (Pick<ScorePublishSlotChoice, 'token' | 'trackIndex' | 'trackName'> & { trackKey?: string })[];
  suggestedToken?: string;
  saved?: { trackLabel: string; choiceToken?: string; clearToken: string };
}
export type ScorePublicationView = { sourceId?: string; layoutId?: string };
export type ScorePublicationTrackForm = ScorePublicationView & { draftId: string; expectedRevision: number; partId: string };
export type ScoreMappedTrackForm = ScorePublicationView & { draftId: string; expectedRevision: number; partIds: string[] };
export interface ScorePublishMappedTracks {
  choices: ScorePublishTracks['choices'];
  saved: { partId: string; trackLabel: string; choiceToken?: string }[];
}
export interface ScoreMappedTrackReply {
  draftId: string;
  expectedRevision: number;
  mappedTracks: ScorePublishMappedTracks;
}
export type ScoreMappedDestination = Pick<ScorePublishSlotChoice, 'trackIndex' | 'trackName'> & { partLabel?: string };
export interface ScoreSceneDestination {
  sceneIndex: number;
  sceneName: string;
  tracks: ScoreMappedDestination[];
}
export type ScorePublicationInput = ScorePublicationView & {
  draftId: string;
  expectedRevision: number;
} & (
  | { partIds: string[]; startBeat: number; syncTempo: boolean; destination?: never }
  | { partIds: [string]; startBeat: number; syncTempo?: never; destination: { kind: 'arrangement-track' | 'take-lane'; token: string } }
  | { partIds: string[]; startBeat: number; syncTempo?: never; destination: { kind: 'arrangement-tracks'; trackTokens: string[] } }
  | { partIds: string[]; destination: { kind: 'new-scene'; name: string; trackTokens: string[] }; startBeat?: never; syncTempo?: never }
  | { partIds: [string]; destination: { kind: 'session'; token: string }; startBeat?: never; syncTempo?: never }
);
export type ScoreSetAction = import('../storage/score-live-project.js').ScoreSetAction;
export type ScoreLivePlanAction = ScoreSetAction | Extract<import('../agent/action-schema.js').AgentAction, {
  type: 'create_midi_track' | 'create_midi_clip' | 'create_session_midi_clip' | 'create_scene';
}>;
export type ScoreLiveSourceContext = Omit<import('../live/score-binding.js').ScoreClipSnapshot, 'notes' | 'trackName' | 'clipName' | 'location' | 'duration'>;
export interface ScorePublicationSelection extends ScorePublicationView {
  kind: 'new-tracks' | NonNullable<ScorePublicationInput['destination']>['kind'];
  startBeat?: number;
  partIds: string[];
}
export interface ScorePublicationOverwrite { partIndex: number; clipName: string; noteCount: number; unchanged?: true }
export interface ScoreLiveView {
  lastPublication?: ScorePublicationSelection;
  canPublish?: boolean;
  canCaptureSource?: boolean;
  canSetTempo?: boolean;
  setTempo?: number;
  canSyncLocators?: boolean;
  status: 'offline' | 'review' | 'pending' | 'synced' | 'conflict' | 'unconfirmed';
  linked: boolean;
  canChoose: boolean;
  canImportLocators?: boolean;
  canLink?: boolean;
  canReadSource?: boolean;
  canRecheck?: boolean;
  lastResult?: { revision: number; scene?: { index: number; name: string; partCount: number }; status: 'pending' | 'applied' | 'partial' | 'cancelled'; targets: { targetId: string; outcome?: 'candidate' | 'baseline' | 'external' | 'unavailable' }[] };
  sources?: { targetId: string; sourceId?: string; partId?: string; laneIndex?: number; canRefresh?: boolean; trackName: string; clipName: string; projectBeat: number; available: boolean; location?: import('../live/score-binding.js').ScoreClipLocation; context?: ScoreLiveSourceContext }[];
  source?: { context?: ScoreLiveSourceContext; clipName: string; trackName: string; location: import('../live/score-binding.js').ScoreClipLocation };
  error?: import('../i18n/ui-message.js').UiMessage;
  preview?: {
    purpose: 'tempo' | 'locators' | 'notes' | 'publish';
    actions?: ScoreLivePlanAction[];
    overwrites?: ScorePublicationOverwrite[];
    arrangementDestinations?: ScoreMappedDestination[];
    arrangementDestination?: Pick<ScorePublishSlotChoice, 'trackIndex' | 'trackName'>;
    takeLaneDestination?: Pick<ScorePublishSlotChoice, 'trackIndex' | 'trackName'> & Pick<ScorePublishLaneChoice, 'takeLaneIndex' | 'laneName'>;
    sceneDestination?: ScoreSceneDestination;
    sessionDestination?: Pick<ScorePublishSlotChoice, 'trackIndex' | 'trackName' | 'sceneName'>;
    token: string;
    revision: number;
    previews: import('../agent/action-preview.js').AgentActionPreview[];
  };
}
