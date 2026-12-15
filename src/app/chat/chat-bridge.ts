import { isChatDraft, type ChatDraft } from "../../model/chat-draft.js";
import { isMaterialLibraryRequest, type MaterialLibraryRequest } from "../session/material-library-contracts.js";
import type { MaterialLibraryResponse } from "../session/material-library-view.js";
import { createEventStreamClient } from "./event-stream-client.js";
import { createWebSocketStream, WebSocketServer } from "ws";
import type { ChatCommandActivity } from "../../ui/chat-state.js";
import { isInterfaceMode, type InterfaceMode } from "../../model/interface-mode.js";
import { Buffer } from "node:buffer";
import { isParameterArtifactRead, type ParameterArtifactRead } from "../parameters/contracts.js";
import { randomUUID } from "node:crypto";
import { setTimeout, clearTimeout } from "node:timers";
import { isSessionTabs, type SessionShortcutId } from "../../model/session-tabs.js";
import { UiMessageError, type UiMessage } from "../../i18n/ui-message.js";
import { sendMediaAssetResponse, sendStoredMediaResponse } from "./media-response.js";
import type { IntegrationConnectionsView } from "../../plugins/integration-connections.js";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { URL } from "node:url";

import { resolveEditScopes, type EditScope } from "../../agent/edit-scopes.js";
import type { AgentActionPreview } from "../../agent/action-preview.js";
import type { SessionEvent, SessionMessageEdit } from "../../storage/events.js";
import { isArtifactRef, type ArtifactRef } from "../../agent/artifact-contracts.js";
import type { MidiArtifactDiff } from "../midi/midi-artifact-diff.js";
import type {
  ScoreArtifactDiff, ScoreArtifactDiffLocation, ScoreArtifactDiffLocationRequest, ScoreArtifactDiffRequest,
} from "../score/artifact-diff.js";
import type { MidiPartPreview, SessionArtifactDetail } from "../session/session-artifacts.js";
import { MAX_SEARCH_QUERY_LENGTH, normalizeSearchQuery, type SessionSearchInput, type SessionSearchResult } from "../session/search-contracts.js";
import type { SessionFileExport } from "../../storage/file-export.js";
import { isScoreDiffTarget } from "../../score/version-diff-target.js";
import { scoreMediaTypes, type ScoreFile } from "../../score/export-contracts.js";
import { isMeasureExcerpt, type MeasureExcerpt } from "../../score/measure-excerpt.js";
import { MAX_PENDING_ATTACHMENT_COUNT } from "../../attachments/contracts.js";
import type { SessionAttachmentRef } from "../../storage/attachments.js";
import type { SessionModelSelection } from "../../storage/sessions.js";
import { isSafeStorageId } from "../../storage/id.js";
import { isStorageCommitOutcomeUnknownError } from "../../storage/persistence.js";
import type {
  ModelContextUsage,
  ModelHostedWebSearch,
  ModelReasoningStreamUpdate,
} from "../../model/contracts.js";
import type { OAuthAuthState } from "../../model/provider.js";
import type { PluginInstallPreview } from "../../plugins/view.js";
import { MAX_PLUGIN_APP_PAGE_REQUEST_BYTES, parsePluginAppRequest, type PluginAppRequest } from "../plugins/plugin-apps.js";
import { startPluginAppSandbox, type PluginAppSandbox } from "../plugins/plugin-app-sandbox.js";
import type { McpUiResourceCsp } from "@modelcontextprotocol/ext-apps/app-bridge";
import {
  compareContextUsageVisibilityRevisions,
  compareDefaultFollowUpBehaviorRevisions,
  compareCustomInstructionsRevisions,
  compareNetworkProxyRevisions,
  compareInterfaceModeRevisions,
  compareUiLanguageRevisions,
  compareSessionTabsRevisions,
  isSessionTabsRevision,
  type SessionTabsRevision,
  isUiLanguage,
  isInterfaceModeRevision,
  isUiLanguageRevision,
  type UiLanguage,
  type UiLanguageRevision,
  isContextUsageVisibilityRevision,
  isDefaultFollowUpBehavior,
  isDefaultFollowUpBehaviorRevision,
  isCustomInstructionsRevision,
  isNetworkProxyRevision,
  isNetworkProxySettings,
  ProfileValidationError,
  type ApprovalMode,
  type ContextUsageVisibilityRevision,
  type DefaultFollowUpBehavior,
  type DefaultFollowUpBehaviorRevision,
  type CustomInstructionsRevision,
  type NetworkProxyRevision,
  type NetworkProxySettings,
  type OAuthSubscriptionProvider,
} from "../../model/profile.js";
import { createHostAbortController, throwIfAborted } from "../../runtime/host.js";
import {
  SteeringCapacityError,
  SteeringChannel,
  SteeringClosedError,
  SteeringConflictError,
  SteeringPersistenceOutcomeUnknownError,
} from "./steering.js";
import type { GlobalSettingsChange } from "./global-settings-events.js";
import type { ProfileSettingsChange } from "../model/profile-settings-events.js";
import type { ActionDiffGroup } from "../../ui/action-diff.js";
import type { AgentPlan } from "../../agent/actions.js";
import {
  MAX_TRANSIENT_ASSISTANT_DRAFT_BYTES,
  chatDialogStateForWire,
  chatSessionEvent,
  type ChatSessionEvent,
  type ChatBridgeState,
  type ChatDialogState,
  type ChatSessionActivity,
  type ChatSessionActivityStatus,
} from "../../ui/chat-state.js";
import {
  ChatBridgeConflictError,
  ChatBridgePayloadTooLargeError,
  ChatBridgeRequestTimeoutError,
  ChatBridgeRequestValidationError,
  assertEmptyInput,
  assertExactQueryParameters,
  assertJsonContentType,
  commandIdForRequest,
  correlationIdPattern,
  attachmentIdsForRequest,
  messageEditForRequest,
  parseAttachmentReferenceQuery,
  parseAttachmentSelectionQuery,
  parseAttachmentUploadQuery,
  parseCommandInput,
  parseConfirmationInput,
  parseSendInput,
  parsePluginInstallQuery,
  parseSkillDeleteQuery,
  parseSkillInstallQuery,
  parseSteeringInput,
  readJsonBody,
  readRawAttachmentBody,
  openAttachmentBodyStream,
  readRawSkillBody,
  readRawPluginBody,
  sendIdForRequest,
  steeringIdForRequest,
  steeringSendIdForRequest,
  stopTargetForRequest,
  tokenForRequest,
  type ChatBridgeAttachmentSelectionInput,
  type ChatBridgeAttachmentDeleteInput,
  type ChatBridgeAttachmentInput,
  type ChatBridgeCommandInput,
  type ChatBridgeSendInput,
  type ChatBridgeSkillDeleteInput,
  type ChatBridgeSkillInstallInput,
  type ChatBridgePluginInspectInput,
  type ChatBridgePluginInstallInput,
  type RawAttachmentBodyReadOptions,
  type RawSkillBodyReadOptions,
  type RawPluginBodyReadOptions,
} from "./chat-bridge-http.js";

export {
  ChatBridgeConflictError,
  ChatBridgePayloadTooLargeError,
} from "./chat-bridge-http.js";
export type {
  ChatBridgeAttachmentSelectionInput,
  ChatBridgeAttachmentDeleteInput,
  ChatBridgeAttachmentInput,
  ChatBridgeCommandInput,
  ChatBridgeSendInput,
  ChatBridgeSkillDeleteInput,
  ChatBridgeSkillInstallInput,
  ChatBridgePluginInspectInput,
  ChatBridgePluginInstallInput,
} from "./chat-bridge-http.js";

const sensitiveResponseHeaders = {
  "Cache-Control": "no-store, private, max-age=0",
  Pragma: "no-cache",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
} as const;
const maxRetainedSendStopTombstones = 64;
const maxRetainedCommandIds = 64;
const stateSnapshotCommandId = "bridge-state-snapshot";
const globalStateCoverageHeader = "x-live-smith-global-state-covered-through";
const sessionStateCoverageHeader = "x-live-smith-session-state-covered-through";

function stateCoverageRevisionForRequest(
  request: IncomingMessage,
  header: string,
): string {
  const value = request.headers[header];
  if (value === undefined) return "0";
  if (
    Array.isArray(value) ||
    !/^(?:0|[1-9][0-9]*)$/.test(value)
  ) {
    throw new ChatBridgeRequestValidationError(
      `${header} must be a decimal state revision.`,
    );
  }
  return value;
}

export interface ChatBridgeSendContext {
  sendId: string;
  messageEdit?: SessionMessageEdit;
  attachmentIds?: readonly string[];
  /** Rechecks the state revisions after request configuration is snapshotted. */
  assertStateCoverageCurrent(): void;
}

export interface ChatBridgeCommandContext {
  commandId: string;
  requestConfirmation?(request: ChatBridgeConfirmationRequest): Promise<boolean>;
  progress(message: UiMessage): Promise<void>;
}

export interface ChatBridgeSteeringReceiptLookupInput {
  sessionId: string;
  sendId: string;
  steerId: string;
  prompt: string;
  attachmentIds?: readonly string[];
}

export type ChatBridgeSteeringReceiptLookupResult =
  | "accepted"
  | "absent"
  | "conflict";

export interface ChatBridgeSkillInstallResult {
  state: ChatDialogState;
  receipt: { id: string; sha256: string };
}

export interface ChatBridgePluginInstallResult {
  state: ChatDialogState;
  receipt: { id: string; sha256: string };
}

export interface ChatBridgePluginInspectResult {
  preview: PluginInstallPreview;
}


export type PromptPersistence = "persisted" | "not_persisted" | "unknown";
export type ChatBridgeSendFailureKind = "session_unavailable" | "state_stale" | "input_too_large";
type ChatBridgeCommandOutcome = "stopped" | "unknown";

export class ChatBridgePromptPersistenceUnknownError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ChatBridgePromptPersistenceUnknownError";
  }
}

class ChatBridgeSendStateStaleError extends ChatBridgeConflictError {
  constructor(readonly coveredThroughRevision: string) {
    super(
      "Live Smith state changed while the request was being prepared. Review the refreshed state and send again.",
    );
    this.name = "ChatBridgeSendStateStaleError";
  }
}

export class ChatBridgeSendFailureError extends Error {
  readonly originalError: unknown;
  readonly authoritativeState: ChatDialogState | undefined;
  readonly sendFailureKind: ChatBridgeSendFailureKind | undefined;

  constructor(
    originalError: unknown,
    authoritativeState?: ChatDialogState,
    sendFailureKind?: ChatBridgeSendFailureKind,
  ) {
    super(
      originalError instanceof Error ? originalError.message : String(originalError),
      { cause: originalError },
    );
    this.name = "ChatBridgeSendFailureError";
    this.originalError = originalError;
    this.authoritativeState = authoritativeState;
    this.sendFailureKind = sendFailureKind;
  }
}

function promptPersistenceForSendOutcome(
  observed: PromptPersistence | undefined,
  reportedError: unknown,
): PromptPersistence {
  if (observed === "persisted") return "persisted";
  if (reportedError instanceof ChatBridgePromptPersistenceUnknownError) {
    return "unknown";
  }
  return observed ?? "not_persisted";
}

export class ChatBridgeCommandOutcomeUnknownError extends UiMessageError {
  readonly authoritativeState: ChatDialogState | undefined;
  readonly authoritativeStateAttempted: boolean;

  constructor(
    message: UiMessage,
    options?: ErrorOptions & { authoritativeState?: ChatDialogState | undefined },
  ) {
    super(message, options);
    this.name = "ChatBridgeCommandOutcomeUnknownError";
    this.authoritativeState = options?.authoritativeState;
    this.authoritativeStateAttempted = options !== undefined &&
      Object.prototype.hasOwnProperty.call(options, "authoritativeState");
  }
}

export class ChatBridgeCommandStoppedError extends ChatBridgeConflictError {
  constructor(public readonly authoritativeState?: ChatDialogState) {
    super("Command stopped by user.");
    this.name = "ChatBridgeCommandStoppedError";
  }
}

export class ChatBridgeResourceNotFoundError extends Error {
  readonly status = 404;

  constructor(message: string) {
    super(message);
    this.name = "ChatBridgeResourceNotFoundError";
  }
}

export class ChatBridgeAttachmentValidationError extends Error {
  readonly status = 400;

  constructor(message: string) {
    super(message);
    this.name = "ChatBridgeAttachmentValidationError";
  }
}

export class ChatBridgeSkillValidationError extends UiMessageError {
  readonly status = 400;

  constructor(message: UiMessage) {
    super(message);
    this.name = "ChatBridgeSkillValidationError";
  }
}

export class ChatBridgePluginValidationError extends Error {
  readonly status = 400;

  constructor(message: string) {
    super(message);
    this.name = "ChatBridgePluginValidationError";
  }
}

export interface ChatBridgeConfirmationRequest {
  kind: "apply" | "resolve_recovery";
  message: string;
  groups: ActionDiffGroup[];
  previews?: AgentActionPreview[];
  operationId?: string;
  plan?: AgentPlan;
}

export interface ChatBridgeStream {
  assistantDelta(delta: string): Promise<void>;
  reasoningUpdate(update: ModelReasoningStreamUpdate): Promise<void>;
  /** Captures the transient projection before one logical provider request. */
  modelRequestStarted(): Promise<void>;
  /** Rolls back only output produced after the latest request checkpoint. */
  modelRequestRetry(): Promise<void>;
  assistantReset(): Promise<void>;
  modelTurnAccepted(usage?: ModelContextUsage): Promise<void>;
  webSearchUpdate(update: ModelHostedWebSearch): Promise<void>;
  sessionEvent(event: SessionEvent): Promise<void>;
  progress(message: UiMessage): Promise<void>;
  requestConfirmation(request: ChatBridgeConfirmationRequest): Promise<boolean>;
}

export interface ChatBridge {
  readonly busy: boolean;
  url: string;
  publishSessionApprovalMode(
    sessionId: string,
    approvalMode: ApprovalMode,
    updatedAt: string,
  ): void;
  publishSessionEditScopes(
    sessionId: string,
    editScopes: EditScope[],
    updatedAt: string,
  ): void;
  publishSessionModelSelection(
    sessionId: string,
    modelSelection: SessionModelSelection,
    updatedAt: string,
  ): void;
  publishSessionStateInvalidation(sessionId: string, sourceViewId?: string): void;
  publishGlobalStateInvalidation(sourceViewId?: string): void;
  publishMaterialLibraryInvalidation(): void;
  publishOAuthAuthState(
    profileId: string,
    provider: OAuthSubscriptionProvider,
    generation: number,
    auth: Extract<OAuthAuthState, { status: "pending" }>,
  ): void;
  publishGlobalSettings(change: GlobalSettingsChange): void;
  publishProfileSettingsChange(change: ProfileSettingsChange): void;
  createAudioDownload(sessionId: string, assetId: string, signal: AbortSignal): Promise<string>;
  createMidiDownload(sessionId: string, artifactRef: string, signal: AbortSignal): Promise<string>;
  close(): Promise<void>;
}

export interface ChatBridgeOptions {
  readStorageUsage?(signal: AbortSignal): Promise<unknown>;
  readSessionStorageUsage?(signal: AbortSignal): Promise<unknown>;
  /** Each page owns its selection and presentation caches; jobs remain bridge-owned. */
  createView?(viewId: string, initialSessionId?: string): ChatBridgeOptions;
  /** Test seam for disconnected-view cleanup; production retains a view for five minutes. */
  viewIdleTimeoutMs?: number;
  readMidiArtifact?(sessionId: string, artifactRef: string, signal: AbortSignal): Promise<{ bytes: Uint8Array; fileName: string }>;
  readAttachmentExport?(sessionId: string, id: string, signal: AbortSignal): Promise<{ attachment: SessionAttachmentRef; file: SessionFileExport }>;
  readAudioAssetExport?(sessionId: string, id: string, signal: AbortSignal): Promise<SessionFileExport>;
  readMidiArtifactExport?(sessionId: string, id: string, signal: AbortSignal): Promise<SessionFileExport>;
  readAttachmentWaveform?(sessionId: string, id: string, signal: AbortSignal): Promise<{ peaks: number[]; durationSeconds: number } | undefined>;
  readAudioWaveform?(sessionId: string, id: string, signal: AbortSignal): Promise<{ peaks: number[]; durationSeconds: number } | undefined>;
  readSessionEvents?(input: { sessionId: string; before?: number; after?: number; historyId?: string; anchorEventId?: string; afterEventId?: string }, signal: AbortSignal): Promise<unknown>;
  handleAttachmentStreamUpload?(input: { sessionId: string; fileName: string; claimedMediaType?: string; chunks: AsyncIterable<Uint8Array>; expectedByteLength?: number }, signal: AbortSignal): Promise<ChatDialogState>;
  saveChatDraft?(sessionId: string, revision: string | null, draft: ChatDraft): Promise<string | null | false>;
  searchSessions?(input: SessionSearchInput, signal: AbortSignal): Promise<SessionSearchResult>;
  materialLibrary?(input: MaterialLibraryRequest, signal: AbortSignal): Promise<MaterialLibraryResponse>;
  readLibraryAudio?(sessionId: string, id: string, signal: AbortSignal): Promise<SessionFileExport>;
  readPortableScore?(sessionId: string, kind: 'artifact' | 'library', id: string, signal: AbortSignal): Promise<ScoreFile>;
  readScoreExcerpt?(sessionId: string, kind: 'artifact' | 'library', id: string, excerpt: MeasureExcerpt, signal: AbortSignal): Promise<ScoreFile>;
  readOriginalScore?(sessionId: string, kind: 'artifact' | 'library', id: string, signal: AbortSignal, fileId?: string): Promise<ScoreFile>;
  readLibraryWaveform?(sessionId: string, id: string, signal: AbortSignal): Promise<{ peaks: number[]; durationSeconds: number } | undefined>;
  readSessionArtifacts?(input: { sessionId: string; offset: number; query?: string; kind?: ArtifactRef["kind"] }, signal: AbortSignal): Promise<unknown>;
  readDeviceParameters?(input: ParameterArtifactRead, signal: AbortSignal): Promise<unknown>;
  readSessionArtifact?(input: { sessionId: string; artifact: ArtifactRef; sourceId?:string }, signal: AbortSignal): Promise<SessionArtifactDetail>;
  readMidiArtifactDiff?(input: { sessionId: string; artifactRef: string; baseArtifactRef?: string }, signal: AbortSignal): Promise<MidiArtifactDiff>;
  readScoreArtifactDiff?(input: ScoreArtifactDiffRequest, signal: AbortSignal): Promise<ScoreArtifactDiff>;
  readScoreArtifactDiffLocation?(input: ScoreArtifactDiffLocationRequest, signal: AbortSignal): Promise<ScoreArtifactDiffLocation>;
  readMidiPartPreview?(input: { sessionId: string; artifactRef: string; partId: string }, signal: AbortSignal): Promise<MidiPartPreview>;
  prepareMidiImport?(input: { sessionId: string; artifactRef: string }, signal: AbortSignal): Promise<unknown>;
  readAttachment?(sessionId: string, attachmentId: string, signal: AbortSignal): Promise<{
    attachment: SessionAttachmentRef; bytes: Uint8Array;
  }>;
  handlePluginAppRequest?(input: PluginAppRequest, signal: AbortSignal): Promise<unknown>;
  closeView?(): Promise<void>;
  readAudioAsset?(sessionId: string, assetId: string, signal: AbortSignal): Promise<{
    bytes: Uint8Array; mediaType: "audio/wav" | "audio/mpeg"; fileName?: string;
  }>;
  buildState(signal?: AbortSignal): Promise<ChatDialogState>;
  buildInvalidatedSessionState?(
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<ChatDialogState>;
  renderHtml(state: ChatBridgeState, bridge: { baseUrl: string; token: string; viewId?: string }): string;
  handleCommand(
    input: ChatBridgeCommandInput,
    signal: AbortSignal,
    context: ChatBridgeCommandContext,
  ): Promise<ChatDialogState>;
  handleSend(
    input: ChatBridgeSendInput,
    stream: ChatBridgeStream,
    signal: AbortSignal,
    steering: SteeringChannel,
    context: ChatBridgeSendContext,
  ): Promise<ChatDialogState | void>;
  lookupSendReceipt?(input: { sessionId: string; sendId: string; prompt: string; attachmentIds: string[]; steerId?: string }, signal: AbortSignal): Promise<{ status: "accepted" | "absent" | "conflict"; event?: ChatSessionEvent }>;
  lookupSteeringReceipt?(
    input: ChatBridgeSteeringReceiptLookupInput,
  ): Promise<ChatBridgeSteeringReceiptLookupResult>;
  preflightAttachmentUpload?(
    input: { sessionId: string },
    signal: AbortSignal,
  ): Promise<void>;
  handleAttachmentUpload?(
    input: ChatBridgeAttachmentInput,
    signal: AbortSignal,
  ): Promise<ChatDialogState>;
  handleAttachmentSelection?(input: ChatBridgeAttachmentSelectionInput, signal: AbortSignal): Promise<ChatDialogState>;
  handleAttachmentDelete?(
    input: ChatBridgeAttachmentDeleteInput,
    signal: AbortSignal,
  ): Promise<ChatDialogState>;
  handleSkillInstall?(
    input: ChatBridgeSkillInstallInput,
    signal: AbortSignal,
  ): Promise<ChatBridgeSkillInstallResult>;
  handleSkillDelete?(
    input: ChatBridgeSkillDeleteInput,
    signal: AbortSignal,
  ): Promise<ChatDialogState>;
  handlePluginInstall?(
    input: ChatBridgePluginInstallInput,
    signal: AbortSignal,
  ): Promise<ChatBridgePluginInstallResult>;
  handlePluginInspect?(
    input: ChatBridgePluginInspectInput,
    signal: AbortSignal,
  ): Promise<ChatBridgePluginInspectResult>;
  /** Test seam; omitted by production callers. */
  attachmentBodyReadOptions?: RawAttachmentBodyReadOptions;
  /** Test seam; omitted by production callers. */
  skillBodyReadOptions?: RawSkillBodyReadOptions;
  /** Test seam; omitted by production callers. */
  pluginBodyReadOptions?: RawPluginBodyReadOptions;
}

async function lookupSteeringReceiptSafely(
  options: ChatBridgeOptions,
  input: ChatBridgeSteeringReceiptLookupInput,
): Promise<ChatBridgeSteeringReceiptLookupResult | "unknown"> {
  if (!options.lookupSteeringReceipt) return "absent";
  try {
    return await options.lookupSteeringReceipt(input);
  } catch {
    return "unknown";
  }
}

interface PendingCommandConfirmation {
  id: string;
  commandId: string;
  sessionId: string;
  request: ChatBridgeConfirmationRequest;
  resolve(apply: boolean): void;
}

interface PendingConfirmation {
  confirmationGeneration: number;
  modelTurnEpoch: number;
  sendId: string;
  sessionId: string;
  request: ChatBridgeConfirmationRequest;
  resolve(apply: boolean): void;
}

interface ActiveSend {
  sendId: string;
  sessionId: string;
  controller: AbortController;
  steering: SteeringChannel;
  stopRequested: boolean;
  nextConfirmationGeneration: number;
  modelTurnEpoch: number;
  assistantDraft: string;
  assistantDraftBytes: number;
  modelRequestAssistantStart: number;
  modelRequestAssistantStartBytes: number;
  reasoningDraft: string | null;
  reasoningDraftBytes: number;
  modelRequestReasoningStart: number | null;
  modelRequestReasoningStartBytes: number;
  reasoningSegmentStart: number;
  reasoningSegmentStartBytes: number;
  reasoningSegmentNeedsSeparator: boolean;
  searchMap: Map<string, ModelHostedWebSearch>;
  modelRequestSearchMap: Map<string, ModelHostedWebSearch>;
  contextUsage?: ModelContextUsage | null;
}

interface PendingSendAdmission {
  sendId: string;
  stopRequested: boolean;
}

type StateChangeEventPayloadBase =
  | { type: "command_activity"; command: ChatCommandActivity | null }
  | { type: "send_activity"; sendId: string; sessionId: string; activity: StateChangeActivity }
  | {
      type: "steer_accepted";
      sendId: string;
      sessionId: string;
      steerId: string;
      activity?: StateChangeActivity;
    }
  | {
      type: "session_event";
      sendId: string;
      sessionId: string;
      modelTurnEpoch: number;
      event: ChatSessionEvent;
      replacesEventId?: string;
      activity?: StateChangeActivity;
    }
  | {
      type: "progress";
      sendId: string;
      sessionId: string;
      message: UiMessage;
      activity: StateChangeActivity;
    }
  | {
      type: "confirm_request";
      sendId: string;
      sessionId: string;
      id: string;
      confirmationGeneration: number;
      modelTurnEpoch: number;
      kind: ChatBridgeConfirmationRequest["kind"];
      message: string;
      groups: ActionDiffGroup[];
      plan?: AgentPlan;
      previews?: AgentActionPreview[];
      operationId?: string;
      activity: StateChangeActivity;
    }
  | {
      type: "confirm_resolved";
      sendId: string;
      sessionId: string;
      id: string;
      confirmationGeneration: number;
      activity?: StateChangeActivity;
    }
  | {
      type: "approval_mode_changed";
      sessionId: string;
      approvalMode: ApprovalMode;
      updatedAt: string;
    }
  | {
      type: "session_edit_scopes_changed";
      sessionId: string;
      editScopes: EditScope[];
      updatedAt: string;
    }
  | {
      type: "session_model_selection_changed";
      sessionId: string;
      modelSelection: SessionModelSelection;
      updatedAt: string;
    }
  | {
      type: "global_settings_changed";
      integrationConnections?: IntegrationConnectionsView;
      defaultFollowUpBehavior: DefaultFollowUpBehavior;
      defaultFollowUpBehaviorRevision: DefaultFollowUpBehaviorRevision;
      showContextUsage: boolean;
      contextUsageVisibilityRevision: ContextUsageVisibilityRevision;
      customInstructions: string;
      customInstructionsRevision: CustomInstructionsRevision;
      networkProxy: NetworkProxySettings;
      networkProxyRevision: NetworkProxyRevision;
      interfaceMode: InterfaceMode;
      uiLanguage: UiLanguage;
      interfaceModeRevision: string;
      uiLanguageRevision: UiLanguageRevision;
      sessionTabs: SessionShortcutId[];
      sessionTabsRevision: SessionTabsRevision;
      commandId: string;
    }
  | {
      type: "profile_settings_changed";
      commandId: string;
    }
  | {
      type: "session_state_invalidated";
      sessionId: string;
    }
  | {
      type: "material_library_invalidated";
    }
  | {
      type: "global_state_invalidated";
    }
  | {
      type: "oauth_auth_changed";
      profileId: string;
      provider: OAuthSubscriptionProvider;
      oauthAuthGeneration: number;
      oauthAuth: Extract<OAuthAuthState, { status: "pending" }>;
    };

type StateChangeEventPayload = StateChangeEventPayloadBase & {
  bridgeStateRevision: string;
};

type ApprovalModeChangedEventPayload = Extract<
  StateChangeEventPayload,
  { type: "approval_mode_changed" }
>;

type SessionModelSelectionChangedEventPayload = Extract<
  StateChangeEventPayload,
  { type: "session_model_selection_changed" }
>;

type SessionEditScopesChangedEventPayload = Extract<
  StateChangeEventPayload,
  { type: "session_edit_scopes_changed" }
>;

type ProfileSettingsChangedEventPayload = Extract<
  StateChangeEventPayload,
  { type: "profile_settings_changed" }
>;

interface StateChangeActivity {
  status: ChatSessionActivityStatus;
  message: UiMessage;
}

type BridgeEventPayload =
  | {
      type: "assistant_delta";
      sendId: string;
      sessionId: string;
      modelTurnEpoch: number;
      delta: string;
    }
  | {
      type: "reasoning_update";
      sendId: string;
      sessionId: string;
      modelTurnEpoch: number;
      update: ModelReasoningStreamUpdate;
    }
  | {
      type: "assistant_reset";
      sendId: string;
      sessionId: string;
      modelTurnEpoch: number;
    }
  | {
      type: "web_search_update";
      sendId: string;
      sessionId: string;
      modelTurnEpoch: number;
      update: ModelHostedWebSearch;
    }
  | {
      type: "context_usage_update";
      sendId: string;
      sessionId: string;
      modelTurnEpoch: number;
      usage: ModelContextUsage | null;
    }
  | {
      type: "model_turn_state";
      sendId: string;
      sessionId: string;
      modelTurnEpoch: number;
      assistantDraft: string;
      reasoningDraft: string | null;
      webSearchUpdates: ModelHostedWebSearch[];
      contextUsage?: ModelContextUsage | null;
      progress: UiMessage;
      resolvedConfirmationGeneration: number;
    }
  | {
      type: "command_progress";
      commandId: string;
      message: UiMessage;
    }
  | ({ type: "command_confirm_request"; commandId: string; sessionId: string; id: string } & ChatBridgeConfirmationRequest)
  | { type: "command_confirm_resolved"; commandId: string; sessionId: string; id: string }
  | StateChangeEventPayload
  | { type: "state"; commandId: string; state: ChatBridgeState }
  | { type: "done"; sendId: string; sessionId: string; state: ChatBridgeState }
  | {
      type: "error";
      sendId?: string;
      sessionId?: string;
      commandId?: string;
      message: string;
      displayMessage?: UiMessage;
      field?: string;
      promptPersistence?: PromptPersistence;
      sendFailureKind?: ChatBridgeSendFailureKind;
      commandOutcome?: ChatBridgeCommandOutcome;
      state?: ChatBridgeState;
      reconciliationRequired?: boolean;
    };

export async function createChatBridge(
  options: ChatBridgeOptions,
): Promise<ChatBridge> {
  const token = randomUUID();
  let appSandbox: Promise<PluginAppSandbox> | undefined;
  const appSandboxRegistrations = new Map<string, { dispose(): void; viewId: string }>();
  const mediaDownloads = new Map<string, { kind: "audio" | "midi"; sessionId: string; assetId: string; expiresAt: number }>();
  const clients = new Map<ReturnType<typeof createEventStreamClient>, string>();
  const sharedOptions = options;
  type View = { options: ChatBridgeOptions; requests: number; connections: number; retirement?: ReturnType<typeof setTimeout> };
  const views = new Map<string, View>();
  const retiringViews = new Set<Promise<void>>();
  const viewRetirementErrors: unknown[] = [];
  const retainView = (view: View): void => {
    if (view.retirement) clearTimeout(view.retirement);
    delete view.retirement;
  };
  const scheduleViewRetirement = (id: string, view: View): void => {
    retainView(view);
    if (closing || view.requests || view.connections || views.get(id) !== view) return;
    view.retirement = setTimeout(() => {
      views.delete(id);
      viewStateRequirements.delete(id);
      for (const [appId, registration] of appSandboxRegistrations) if (registration.viewId === id) {
        registration.dispose(); appSandboxRegistrations.delete(appId);
      }
      const cleanup = Promise.resolve().then(() => view.options.closeView?.()).catch(error => { viewRetirementErrors.push(error); });
      retiringViews.add(cleanup);
      void cleanup.finally(() => retiringViews.delete(cleanup));
    }, options.viewIdleTimeoutMs ?? 5 * 60_000);
    view.retirement.unref();
  };
  const viewStateRequirements = new Map<string, { global: string; sessions: Map<string, string> }>([
    ["", { global: "0", sessions: new Map() }],
  ]);
  const pendingConfirmations = new Map<string, PendingConfirmation>();
  let pendingCommandConfirmation: PendingCommandConfirmation | undefined;
  const pendingRequestBodies = new Set<IncomingMessage>();
  const inFlightMutationHandlers = new Set<Promise<void>>();
  const mutationViews = new Map<Promise<void>, string>();
  const viewNavigations = new Map<string, Promise<void>>();
  const readOnlyBuilds = new Map<ServerResponse, {
    controller: ReturnType<typeof createHostAbortController>;
    terminal: Promise<void>;
    onResponseClose: () => void;
  }>();
  const activeSendsById = new Map<string, ActiveSend>();
  const activeSendsBySession = new Map<string, ActiveSend>();
  const pendingSendAdmissions = new Map<string, PendingSendAdmission>();
  let receiptActivityRevision = 0;
  const latestApprovalModeChanges = new Map<
    string,
    ApprovalModeChangedEventPayload
  >();
  const latestSessionModelSelectionChanges = new Map<
    string,
    SessionModelSelectionChangedEventPayload
  >();
  const latestSessionEditScopesChanges = new Map<
    string,
    SessionEditScopesChangedEventPayload
  >();
  let latestProfileSettingsChange: ProfileSettingsChangedEventPayload | undefined;
  const latestSessionStateInvalidations = new Map<
    string,
    Extract<StateChangeEventPayload, { type: "session_state_invalidated" }>
  >();
  let latestMaterialLibraryInvalidation: Extract<StateChangeEventPayload, { type: "material_library_invalidated" }> | undefined;
  let latestGlobalStateInvalidation:
    | Extract<StateChangeEventPayload, { type: "global_state_invalidated" }>
    | undefined;
  const latestOAuthAuthChanges = new Map<
    string,
    Extract<StateChangeEventPayload, { type: "oauth_auth_changed" }>
  >();
  const sendStopTombstones = new Map<string, PromptPersistence>();
  const retainedCommandIds = new Map<string, "stopped" | "used">();
  const activeAttachmentTerminals = new Map<string, Promise<void>>();
  const activeAttachmentControllers = new Map<string, AbortController>();
  const sessionActivities = new Map<string, ChatSessionActivity>();
  let activeCommandAbort: AbortController | null = null;
  let activeCommandId: string | null = null;
  let commandActivity: ChatCommandActivity | null = null;
  let hasCommandActivity = false;
  let activeCommandStopRequested = false;
  let activeCommandTerminal: Promise<void> | null = null;
  let latestGlobalSettingsChange: GlobalSettingsChange | undefined;
  let latestGlobalSettingsFromState = false;
  let nextBridgeStateRevision = 1;
  let closing = false;
  let closePromise: Promise<void> | null = null;

  const retainSendStopTombstone = (
    sendId: string,
    promptPersistence: PromptPersistence,
  ) => {
    if (closing) return;
    sendStopTombstones.delete(sendId);
    sendStopTombstones.set(sendId, promptPersistence);
    if (sendStopTombstones.size <= maxRetainedSendStopTombstones) return;
    const oldestSendId = sendStopTombstones.keys().next().value;
    if (oldestSendId !== undefined) sendStopTombstones.delete(oldestSendId);
  };

  const retainCommandId = (
    commandId: string,
    outcome: "stopped" | "used",
  ): void => {
    if (closing) return;
    const retainedOutcome = retainedCommandIds.get(commandId) ?? outcome;
    retainedCommandIds.delete(commandId);
    retainedCommandIds.set(commandId, retainedOutcome);
    if (retainedCommandIds.size <= maxRetainedCommandIds) return;
    const oldestCommandId = retainedCommandIds.keys().next().value;
    if (oldestCommandId !== undefined) {
      retainedCommandIds.delete(oldestCommandId);
    }
  };

  const beginReadOnlyBuild = (
    response: ServerResponse,
    terminal: Promise<void>,
  ): AbortSignal => {
    const controller = createHostAbortController();
    const onResponseClose = (): void => {
      controller.abort(new Error("Live Smith state request closed."));
    };
    readOnlyBuilds.set(response, { controller, terminal, onResponseClose });
    response.once("close", onResponseClose);
    if (response.destroyed) onResponseClose();
    return controller.signal;
  };

  const finishReadOnlyBuild = (response: ServerResponse): void => {
    const read = readOnlyBuilds.get(response);
    if (!read) return;
    response.off("close", read.onResponseClose);
    readOnlyBuilds.delete(response);
  };

  const broadcast = (payload: BridgeEventPayload, excludedViewId?: string) => {
    if (closing || clients.size === 0) return;
    const frame = JSON.stringify([payload]);
    for (const [client, owner] of clients) if (owner !== excludedViewId) client.send(frame);
  };

  const nextStateRevision = (): string =>
    String(nextBridgeStateRevision++);

  const latestStateRevision = (): string =>
    String(nextBridgeStateRevision - 1);

  const sendStateCoverageIsCurrent = (
    sessionId: string,
    globalCoverage: string,
    sessionCoverage: string,
    viewId = "",
  ): boolean =>
    BigInt(globalCoverage) >= BigInt(
      viewStateRequirements.get(viewId)?.global ?? "0",
    ) &&
    BigInt(sessionCoverage) >= BigInt(
      viewStateRequirements.get(viewId)?.sessions.get(sessionId) ?? "0",
    );

  const broadcastStateChange = (payload: StateChangeEventPayloadBase, excludedViewId?: string) => {
    if (closing) return undefined;
    const published: StateChangeEventPayload = {
      ...payload,
      bridgeStateRevision: nextStateRevision(),
    };
    broadcast(published, excludedViewId);
    return published;
  };

  const resolveAllConfirmations = (apply: boolean) => {
    for (const [id, pending] of pendingConfirmations) {
      pending.resolve(apply);
      broadcastStateChange({
        type: "confirm_resolved",
        sendId: pending.sendId,
        sessionId: pending.sessionId,
        id,
        confirmationGeneration: pending.confirmationGeneration,
      });
    }
    pendingConfirmations.clear();
  };

  const resolveConfirmationsForSend = (sendId: string, apply: boolean) => {
    for (const [id, pending] of pendingConfirmations) {
      if (pending.sendId !== sendId) continue;
      pendingConfirmations.delete(id);
      pending.resolve(apply);
      broadcastStateChange({
        type: "confirm_resolved",
        sendId,
        sessionId: pending.sessionId,
        id,
        confirmationGeneration: pending.confirmationGeneration,
      });
    }
  };

  const readRequestBody = async <T>(request: IncomingMessage, maximumBytes?: number): Promise<T> => {
    pendingRequestBodies.add(request);
    try {
      return await readJsonBody<T>(request, maximumBytes);
    } finally {
      pendingRequestBodies.delete(request);
    }
  };

  const readCommandRequestBody = async <T>(
    request: IncomingMessage,
    signal: AbortSignal,
  ): Promise<T> => {
    const onAbort = (): void => {
      const reason = "reason" in signal ? signal.reason : undefined;
      request.destroy(
        reason instanceof Error ? reason : new Error("Command body read stopped."),
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    try {
      const value = await readRequestBody<T>(request);
      throwIfBridgeAborted(signal);
      return value;
    } catch (error) {
      throwIfBridgeAborted(signal);
      throw error;
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  };

  const readAttachmentRequestBody = async (
    request: IncomingMessage,
    allowEmpty = false,
  ): Promise<Uint8Array> => {
    pendingRequestBodies.add(request);
    try {
      return await readRawAttachmentBody(
        request,
        options.attachmentBodyReadOptions,
        allowEmpty,
      );
    } finally {
      pendingRequestBodies.delete(request);
    }
  };

  const readSkillRequestBody = async (
    request: IncomingMessage,
  ): Promise<Uint8Array> => {
    pendingRequestBodies.add(request);
    try {
      return await readRawSkillBody(request, options.skillBodyReadOptions);
    } finally {
      pendingRequestBodies.delete(request);
    }
  };

  const readPluginRequestBody = async (
    request: IncomingMessage,
  ): Promise<Uint8Array> => {
    pendingRequestBodies.add(request);
    try {
      return await readRawPluginBody(request, options.pluginBodyReadOptions);
    } finally {
      pendingRequestBodies.delete(request);
    }
  };

  const waitForStateMutations = async (viewId?: string) => {
    for (;;) {
      const command = activeCommandTerminal;
      const candidates = [
        ...(command ? [command] : []),
        ...activeAttachmentTerminals.values(),
      ].filter(terminal => viewId === undefined || mutationViews.get(terminal) === viewId);
      const navigation = viewNavigations.get(viewId ?? "");
      if (navigation) candidates.push(navigation);
      if (candidates.length === 0) return;
      await Promise.all(candidates);
    }
  };

  const reconcileGlobalSettings = (state: ChatDialogState): ChatDialogState => {
    const settings = state.settings;
    if (
      !settings ||
      !isDefaultFollowUpBehavior(settings.defaultFollowUpBehavior) ||
      !isDefaultFollowUpBehaviorRevision(
        settings.defaultFollowUpBehaviorRevision,
      ) ||
      typeof settings.showContextUsage !== "boolean" ||
      !isContextUsageVisibilityRevision(
        settings.contextUsageVisibilityRevision,
      ) ||
      typeof settings.customInstructions !== "string" ||
      !isCustomInstructionsRevision(settings.customInstructionsRevision) ||
      !isNetworkProxySettings(settings.networkProxy) ||
      !isNetworkProxyRevision(settings.networkProxyRevision) ||
      !isInterfaceMode(settings.interfaceMode) ||
      !isInterfaceModeRevision(settings.interfaceModeRevision) ||
      !isUiLanguage(settings.uiLanguage) ||
      !isUiLanguageRevision(settings.uiLanguageRevision) ||
      !isSessionTabs(settings.sessionTabs) ||
      !isSessionTabsRevision(settings.sessionTabsRevision)
    ) return state;
    if (latestGlobalSettingsChange === undefined) {
      latestGlobalSettingsChange = {
        ...(state.integrationConnections ? { integrationConnections: state.integrationConnections } : {}),
        defaultFollowUpBehavior: settings.defaultFollowUpBehavior,
        defaultFollowUpBehaviorRevision:
          settings.defaultFollowUpBehaviorRevision,
        showContextUsage: settings.showContextUsage,
        contextUsageVisibilityRevision:
          settings.contextUsageVisibilityRevision,
        customInstructions: settings.customInstructions,
        customInstructionsRevision: settings.customInstructionsRevision,
        networkProxy: settings.networkProxy,
        networkProxyRevision: settings.networkProxyRevision,
        interfaceMode: settings.interfaceMode,
        uiLanguage: settings.uiLanguage,
        interfaceModeRevision: settings.interfaceModeRevision,
        uiLanguageRevision: settings.uiLanguageRevision,
        sessionTabs: settings.sessionTabs,
        sessionTabsRevision: settings.sessionTabsRevision,
        commandId: stateSnapshotCommandId,
      };
      latestGlobalSettingsFromState = true;
      return state;
    }

    const behaviorFromState = compareDefaultFollowUpBehaviorRevisions(
      settings.defaultFollowUpBehaviorRevision,
      latestGlobalSettingsChange.defaultFollowUpBehaviorRevision,
    ) > 0;
    const contextVisibilityFromState = compareContextUsageVisibilityRevisions(
      settings.contextUsageVisibilityRevision,
      latestGlobalSettingsChange.contextUsageVisibilityRevision,
    ) > 0;
    const customInstructionsFromState = compareCustomInstructionsRevisions(
      settings.customInstructionsRevision,
      latestGlobalSettingsChange.customInstructionsRevision,
    ) > 0;
    const sessionTabsFromState = compareSessionTabsRevisions(
      settings.sessionTabsRevision,
      latestGlobalSettingsChange.sessionTabsRevision,
    ) > 0;
    const interfaceModeFromState = compareInterfaceModeRevisions(
      settings.interfaceModeRevision,
      latestGlobalSettingsChange.interfaceModeRevision,
    ) > 0;
    const uiLanguageFromState = compareUiLanguageRevisions(
      settings.uiLanguageRevision,
      latestGlobalSettingsChange.uiLanguageRevision,
    ) > 0;
    const networkProxyFromState = compareNetworkProxyRevisions(
      settings.networkProxyRevision,
      latestGlobalSettingsChange.networkProxyRevision,
    ) > 0;
    const audioFromState = state.integrationConnections !== undefined && compareNetworkProxyRevisions(
      state.integrationConnections.revision, latestGlobalSettingsChange.integrationConnections?.revision ?? "0",
    ) > 0;
    if (
      behaviorFromState ||
      contextVisibilityFromState ||
      customInstructionsFromState ||
      networkProxyFromState ||
      interfaceModeFromState || uiLanguageFromState || sessionTabsFromState || audioFromState
    ) {
      latestGlobalSettingsChange = {
        ...latestGlobalSettingsChange,
        ...(audioFromState ? { integrationConnections: state.integrationConnections! } : {}),
        ...(behaviorFromState
          ? {
              defaultFollowUpBehavior: settings.defaultFollowUpBehavior,
              defaultFollowUpBehaviorRevision:
                settings.defaultFollowUpBehaviorRevision,
            }
          : {}),
        ...(contextVisibilityFromState
          ? {
              showContextUsage: settings.showContextUsage,
              contextUsageVisibilityRevision:
                settings.contextUsageVisibilityRevision,
          }
          : {}),
        ...(customInstructionsFromState
          ? {
              customInstructions: settings.customInstructions,
              customInstructionsRevision: settings.customInstructionsRevision,
            }
          : {}),
        ...(interfaceModeFromState ? {
          interfaceMode: settings.interfaceMode,
          interfaceModeRevision: settings.interfaceModeRevision,
        } : {}),
        ...(uiLanguageFromState ? {
          uiLanguage: settings.uiLanguage,
          uiLanguageRevision: settings.uiLanguageRevision,
        } : {}),
        ...(sessionTabsFromState ? {
          sessionTabs: settings.sessionTabs,
          sessionTabsRevision: settings.sessionTabsRevision,
        } : {}),
        ...(networkProxyFromState
          ? {
              networkProxy: settings.networkProxy,
              networkProxyRevision: settings.networkProxyRevision,
            }
          : {}),
        commandId: stateSnapshotCommandId,
      };
      latestGlobalSettingsFromState = true;
    }

    return {
      ...state,
      ...(latestGlobalSettingsChange.integrationConnections ? { integrationConnections: latestGlobalSettingsChange.integrationConnections } : {}),
      settings: {
        ...settings,
        defaultFollowUpBehavior:
          latestGlobalSettingsChange.defaultFollowUpBehavior,
        defaultFollowUpBehaviorRevision:
          latestGlobalSettingsChange.defaultFollowUpBehaviorRevision,
        showContextUsage: latestGlobalSettingsChange.showContextUsage,
        contextUsageVisibilityRevision:
          latestGlobalSettingsChange.contextUsageVisibilityRevision,
        customInstructions: latestGlobalSettingsChange.customInstructions,
        customInstructionsRevision:
          latestGlobalSettingsChange.customInstructionsRevision,
        interfaceMode: latestGlobalSettingsChange.interfaceMode,
        uiLanguage: latestGlobalSettingsChange.uiLanguage,
        interfaceModeRevision: latestGlobalSettingsChange.interfaceModeRevision,
        uiLanguageRevision: latestGlobalSettingsChange.uiLanguageRevision,
        sessionTabs: latestGlobalSettingsChange.sessionTabs,
        sessionTabsRevision: latestGlobalSettingsChange.sessionTabsRevision,
        networkProxy: latestGlobalSettingsChange.networkProxy,
        networkProxyRevision:
          latestGlobalSettingsChange.networkProxyRevision,
      },
    };
  };

  const stateWithActivities = (state: ChatDialogState): ChatDialogState => {
    const reconciled = reconcileGlobalSettings(state);
    const activities = (reconciled.sessions ?? [])
      .map((session) => sessionActivities.get(session.id))
      .filter((activity): activity is ChatSessionActivity => activity !== undefined);
    return activities.length || reconciled.sessionActivities !== undefined
      ? { ...reconciled, sessionActivities: activities }
      : reconciled;
  };

  const reconcileSessionEditScopes = (
    state: ChatDialogState,
    bridgeStateCoveredThroughRevision: string,
  ): ChatDialogState => {
    const reconciled = { ...state };
    const coveredRevision = BigInt(bridgeStateCoveredThroughRevision);
    for (const key of ["sessions", "previousSessions", "archivedSessions"] as const) {
      const sessions = state[key];
      if (!Array.isArray(sessions)) continue;
      reconciled[key] = sessions.map((session) => {
        const change = latestSessionEditScopesChanges.get(session.id);
        if (!change || BigInt(change.bridgeStateRevision) <= coveredRevision) {
          return session;
        }
        return {
          ...session,
          editScopes: [...change.editScopes],
          updatedAt: change.updatedAt,
        };
      });
    }
    return reconciled;
  };

  const finalizeBridgeState = (
    state: ChatDialogState,
    bridgeStateCoveredThroughRevision: string,
  ): ChatBridgeState => {
    const projected = chatDialogStateForWire(stateWithActivities(
      reconcileSessionEditScopes(state, bridgeStateCoveredThroughRevision),
    ));
    return {
      ...projected,
      bridgeStateRevision: nextStateRevision(),
      bridgeStateCoveredThroughRevision,
    };
  };

  const buildBridgeState = async (
    bridgeStateCoveredThroughRevision: string,
    signal?: AbortSignal,
    viewOptions = options,
  ): Promise<ChatBridgeState> =>
    finalizeBridgeState(
      await viewOptions.buildState(signal),
      bridgeStateCoveredThroughRevision,
    );

  const updateActivity = (
    sessionId: string,
    status: ChatSessionActivityStatus,
    update: { sendId?: string; message?: UiMessage; unread?: boolean } = {},
  ): ChatSessionActivity => {
    const current = sessionActivities.get(sessionId);
    const message = update.message ?? current?.message;
    const sendId = update.sendId ?? current?.sendId;
    const activity = {
      sessionId,
      ...(sendId === undefined ? {} : { sendId }),
      status,
      ...(message === undefined ? {} : { message }),
      unread: update.unread ?? current?.unread ?? false,
    };
    sessionActivities.set(sessionId, activity);
    return activity;
  };

  const stateChangeActivity = (
    activity: ChatSessionActivity,
  ): StateChangeActivity => ({
    status: activity.status,
    message: activity.message ?? "",
  });

  const publishSteeringAccepted = (
    sendId: string,
    sessionId: string,
    steerId: string,
  ) => {
    const activeSend = activeSendsById.get(sendId);
    const ownsCurrentActivity = activeSend !== undefined &&
      activeSend.sessionId === sessionId &&
      activeSendsBySession.get(sessionId) === activeSend &&
      !activeSend.stopRequested;
    const currentActivity = ownsCurrentActivity
      ? sessionActivities.get(sessionId)
      : undefined;
    const newerConfirmationPending = [...pendingConfirmations.values()].some(
      (pending) => pending.sendId === sendId,
    );
    const activity = !newerConfirmationPending && currentActivity && [
        "running",
        "waiting_confirmation",
      ].includes(currentActivity.status)
      ? stateChangeActivity(updateActivity(sessionId, "running", {
          message: "Guidance applied",
        }))
      : undefined;
    return broadcastStateChange({
      type: "steer_accepted",
      sendId,
      sessionId,
      steerId,
      ...(activity ? { activity } : {}),
    });
  };

  const stateChangeReceipt = (
    published: StateChangeEventPayload | undefined,
  ): {
    bridgeStateRevision?: string;
    confirmationGeneration?: number;
    activity?: StateChangeActivity;
  } =>
    published === undefined
      ? {}
      : {
          bridgeStateRevision: published.bridgeStateRevision,
          ...("confirmationGeneration" in published
            ? { confirmationGeneration: published.confirmationGeneration }
            : {}),
          ...("activity" in published && published.activity
            ? { activity: published.activity }
            : {}),
        };

  const modelTurnStatePayload = (
    activeSend: ActiveSend,
  ): Extract<BridgeEventPayload, { type: "model_turn_state" }> => {
    const pendingConfirmation = [...pendingConfirmations.values()].find(
      (pending) => pending.sendId === activeSend.sendId,
    );
    return {
      type: "model_turn_state",
      sendId: activeSend.sendId,
      sessionId: activeSend.sessionId,
      modelTurnEpoch: activeSend.modelTurnEpoch,
      assistantDraft: activeSend.assistantDraft,
      reasoningDraft: activeSend.reasoningDraft,
      webSearchUpdates: [...activeSend.searchMap.values()],
      ...(activeSend.contextUsage === undefined
        ? {}
        : { contextUsage: activeSend.contextUsage }),
      progress: sessionActivities.get(activeSend.sessionId)?.message ?? "",
      resolvedConfirmationGeneration: pendingConfirmation
        ? pendingConfirmation.confirmationGeneration - 1
        : activeSend.nextConfirmationGeneration - 1,
    };
  };

  const createStream = (
    activeSend: ActiveSend,
    onSessionEvent: (event: SessionEvent) => void,
    messageEdit?: SessionMessageEdit,
  ): ChatBridgeStream => {
    const { sendId, sessionId } = activeSend;
    const acceptsTransientUpdates = (): boolean =>
      !closing &&
      !activeSend.stopRequested &&
      activeSendsById.get(sendId) === activeSend;
    const advanceModelTurn = (): void => {
      activeSend.modelTurnEpoch += 1;
      activeSend.assistantDraft = "";
      activeSend.assistantDraftBytes = 0;
      activeSend.modelRequestAssistantStart = 0;
      activeSend.modelRequestAssistantStartBytes = 0;
      activeSend.reasoningDraft = null;
      activeSend.reasoningDraftBytes = 0;
      activeSend.modelRequestReasoningStart = null;
      activeSend.modelRequestReasoningStartBytes = 0;
      activeSend.reasoningSegmentStart = 0;
      activeSend.reasoningSegmentStartBytes = 0;
      activeSend.reasoningSegmentNeedsSeparator = false;
      activeSend.searchMap.clear();
      activeSend.modelRequestSearchMap.clear();
    };
    return {
      assistantDelta: async (delta) => {
        if (!acceptsTransientUpdates()) return;
        const deltaBytes = Buffer.byteLength(delta, "utf8");
        if (
          deltaBytes >
            MAX_TRANSIENT_ASSISTANT_DRAFT_BYTES - activeSend.assistantDraftBytes
        ) {
          throw new Error(
            `Transient assistant draft exceeded the ${MAX_TRANSIENT_ASSISTANT_DRAFT_BYTES}-byte reconnect limit.`,
          );
        }
        activeSend.assistantDraft += delta;
        activeSend.assistantDraftBytes += deltaBytes;
        broadcast({
          type: "assistant_delta",
          sendId,
          sessionId,
          modelTurnEpoch: activeSend.modelTurnEpoch,
          delta,
        });
      },
      reasoningUpdate: async (update) => {
        if (!acceptsTransientUpdates()) return;
        let publishedUpdate = update;
        if (update.type === "start") {
          activeSend.reasoningDraft ??= "";
          activeSend.reasoningSegmentStart = activeSend.reasoningDraft.length;
          activeSend.reasoningSegmentStartBytes =
            activeSend.reasoningDraftBytes;
          activeSend.reasoningSegmentNeedsSeparator =
            activeSend.reasoningDraft.length > 0;
        } else if (update.type === "delta") {
          const separator = activeSend.reasoningSegmentNeedsSeparator &&
              update.delta
            ? "\n\n"
            : "";
          const publishedDelta = separator + update.delta;
          const deltaBytes = Buffer.byteLength(publishedDelta, "utf8");
          if (
            deltaBytes >
              MAX_TRANSIENT_ASSISTANT_DRAFT_BYTES -
                activeSend.reasoningDraftBytes
          ) {
            throw new Error(
              `Transient reasoning draft exceeded the ${MAX_TRANSIENT_ASSISTANT_DRAFT_BYTES}-byte reconnect limit.`,
            );
          }
          activeSend.reasoningDraft ??= "";
          activeSend.reasoningDraft += publishedDelta;
          activeSend.reasoningDraftBytes += deltaBytes;
          if (separator) {
            activeSend.reasoningSegmentStart += separator.length;
            activeSend.reasoningSegmentStartBytes += Buffer.byteLength(
              separator,
              "utf8",
            );
            activeSend.reasoningSegmentNeedsSeparator = false;
            publishedUpdate = { type: "delta", delta: publishedDelta };
          }
        } else {
          activeSend.reasoningDraft ??= "";
          const separator = activeSend.reasoningSegmentNeedsSeparator &&
              update.content
            ? "\n\n"
            : "";
          const prefix = activeSend.reasoningDraft.slice(
            0,
            activeSend.reasoningSegmentStart,
          ) + separator;
          const prefixBytes = activeSend.reasoningSegmentStartBytes +
            Buffer.byteLength(separator, "utf8");
          const contentBytes = Buffer.byteLength(update.content, "utf8");
          if (
            contentBytes >
              MAX_TRANSIENT_ASSISTANT_DRAFT_BYTES - prefixBytes
          ) {
            throw new Error(
              `Transient reasoning draft exceeded the ${MAX_TRANSIENT_ASSISTANT_DRAFT_BYTES}-byte reconnect limit.`,
            );
          }
          activeSend.reasoningDraft = prefix + update.content;
          activeSend.reasoningDraftBytes = prefixBytes + contentBytes;
          if (separator) {
            activeSend.reasoningSegmentStart = prefix.length;
            activeSend.reasoningSegmentStartBytes = prefixBytes;
            activeSend.reasoningSegmentNeedsSeparator = false;
          }
          publishedUpdate = {
            type: "replace",
            content: activeSend.reasoningDraft,
          };
        }
        broadcast({
          type: "reasoning_update",
          sendId,
          sessionId,
          modelTurnEpoch: activeSend.modelTurnEpoch,
          update: publishedUpdate,
        });
      },
      modelRequestStarted: async () => {
        if (!acceptsTransientUpdates()) return;
        activeSend.modelRequestAssistantStart = activeSend.assistantDraft.length;
        activeSend.modelRequestAssistantStartBytes =
          activeSend.assistantDraftBytes;
        activeSend.modelRequestReasoningStart = activeSend.reasoningDraft === null
          ? null
          : activeSend.reasoningDraft.length;
        activeSend.modelRequestReasoningStartBytes =
          activeSend.reasoningDraftBytes;
        activeSend.modelRequestSearchMap = new Map(activeSend.searchMap);
      },
      modelRequestRetry: async () => {
        if (!acceptsTransientUpdates()) return;
        activeSend.modelTurnEpoch += 1;
        activeSend.assistantDraft = activeSend.assistantDraft.slice(
          0,
          activeSend.modelRequestAssistantStart,
        );
        activeSend.assistantDraftBytes =
          activeSend.modelRequestAssistantStartBytes;
        if (activeSend.modelRequestReasoningStart === null) {
          activeSend.reasoningDraft = null;
          activeSend.reasoningDraftBytes = 0;
          activeSend.reasoningSegmentStart = 0;
          activeSend.reasoningSegmentStartBytes = 0;
        } else {
          activeSend.reasoningDraft = (activeSend.reasoningDraft ?? "").slice(
            0,
            activeSend.modelRequestReasoningStart,
          );
          activeSend.reasoningDraftBytes =
            activeSend.modelRequestReasoningStartBytes;
          activeSend.reasoningSegmentStart = activeSend.reasoningDraft.length;
          activeSend.reasoningSegmentStartBytes =
            activeSend.reasoningDraftBytes;
        }
        activeSend.reasoningSegmentNeedsSeparator = false;
        activeSend.searchMap = new Map(activeSend.modelRequestSearchMap);
        broadcast(modelTurnStatePayload(activeSend));
      },
      assistantReset: async () => {
        if (!acceptsTransientUpdates()) return;
        advanceModelTurn();
        broadcast({
          type: "assistant_reset",
          sendId,
          sessionId,
          modelTurnEpoch: activeSend.modelTurnEpoch,
        });
      },
      modelTurnAccepted: async (usage) => {
        if (!acceptsTransientUpdates()) return;
        advanceModelTurn();
        const acceptedUsage = usage ?? null;
        activeSend.contextUsage = acceptedUsage;
        broadcast({
          type: "context_usage_update",
          sendId,
          sessionId,
          modelTurnEpoch: activeSend.modelTurnEpoch,
          usage: acceptedUsage,
        });
      },
      webSearchUpdate: async (update) => {
        if (!acceptsTransientUpdates()) return;
        activeSend.searchMap.set(update.id, update);
        broadcast({
          type: "web_search_update",
          sendId,
          sessionId,
          modelTurnEpoch: activeSend.modelTurnEpoch,
          update,
        });
      },
      sessionEvent: async (event) => {
        onSessionEvent(event);
        const projectedEvent = chatSessionEvent(event);
        if (activeSendsById.get(sendId) !== activeSend) return;
        if (event.kind === "assistant") {
          activeSend.assistantDraft = "";
          activeSend.assistantDraftBytes = 0;
        } else if (event.kind === "reasoning") {
          activeSend.reasoningDraft = null;
          activeSend.reasoningDraftBytes = 0;
          activeSend.reasoningSegmentStart = 0;
          activeSend.reasoningSegmentStartBytes = 0;
          activeSend.reasoningSegmentNeedsSeparator = false;
        } else if (
          event.kind === "web_search" &&
          event.webSearch &&
          event.webSearch.status !== "searching"
        ) {
          activeSend.searchMap.delete(event.webSearch.id);
          activeSend.modelRequestSearchMap.delete(event.webSearch.id);
        }
        const activity = projectedEvent.steeringAck
          ? stateChangeActivity(activeSend.stopRequested
            ? sessionActivities.get(sessionId) ?? updateActivity(
                sessionId,
                "stopped",
                { message: "Stopped" },
              )
            : updateActivity(sessionId, "running", {
                message: "Guidance applied",
              }))
          : undefined;
        broadcastStateChange({
          type: "session_event",
          sendId,
          sessionId,
          modelTurnEpoch: activeSend.modelTurnEpoch,
          event: projectedEvent,
          ...(messageEdit && event.kind === "user" && !event.steeringReceipt ? { replacesEventId: messageEdit.eventId } : {}),
          ...(activity ? { activity } : {}),
        });
      },
      progress: async (message) => {
        if (!acceptsTransientUpdates()) return;
        const activity = updateActivity(sessionId, "running", { message });
        broadcastStateChange({
          type: "progress",
          sendId,
          sessionId,
          message,
          activity: stateChangeActivity(activity),
        });
      },
      requestConfirmation: (request) => {
        if (
          activeSendsById.get(sendId) !== activeSend ||
          closing ||
          activeSend.stopRequested ||
          activeSend.steering.hasPending()
        ) {
          return Promise.resolve(false);
        }
        const confirmationGeneration = activeSend.nextConfirmationGeneration;
        if (!Number.isSafeInteger(confirmationGeneration)) {
          return Promise.resolve(false);
        }
        activeSend.nextConfirmationGeneration += 1;
        return new Promise<boolean>((resolve) => {
          const id = randomUUID();
          pendingConfirmations.set(id, {
            confirmationGeneration,
            modelTurnEpoch: activeSend.modelTurnEpoch,
            sendId,
            sessionId,
            request,
            resolve,
          });
          const activity = updateActivity(sessionId, "waiting_confirmation", {
            message: "Waiting for confirmation",
          });
          broadcastStateChange({
            type: "confirm_request",
            sendId,
            sessionId,
            id,
            confirmationGeneration,
            modelTurnEpoch: activeSend.modelTurnEpoch,
            kind: request.kind,
            message: request.message,
            groups: request.groups,
            ...(request.plan === undefined ? {} : { plan: request.plan }),
            ...(request.operationId === undefined ? {} : { operationId: request.operationId }),
            ...(request.previews === undefined ? {} : { previews: request.previews }),
            activity: stateChangeActivity(activity),
          });
        });
      },
    };
  };

  const server = createServer(async (request, response) => {
    let options = sharedOptions;
    let viewId: string | undefined;
    let requestView: View | undefined;
    // Capture before any async work. A later publication number describes only
    // response order; this cut is the part of the patch stream the snapshot
    // can safely claim to include.
    const stateSnapshotCutRevision = latestStateRevision();
    let resolveHandlerTerminal!: () => void;
    const handlerTerminal = new Promise<void>((resolve) => {
      resolveHandlerTerminal = resolve;
    });
    let requestPath = "";
    let sendId: string | undefined;
    let sendSessionId: string | undefined;
    let sendAdmission: PendingSendAdmission | undefined;
    let commandId: string | undefined;
    let ownsActiveCommand = false;
    let attachmentSessionId: string | undefined;
    let sendPromptPersistence: PromptPersistence | undefined;
    let attachmentBodyMayBeUnread = false;
    let pluginBodyMayBeUnread = false;
    try {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      requestPath = url.pathname;
      attachmentBodyMayBeUnread = request.method === "POST" &&
        (requestPath === "/attachments" || requestPath.startsWith("/attachments/"));
      const skillBodyMayBeUnread = request.method === "POST" &&
        requestPath === "/skills";
      pluginBodyMayBeUnread = request.method === "POST" &&
        (requestPath === "/plugins" || requestPath === "/plugins/inspect");
      const jsonBodyMayBeUnread = request.method === "POST" && [
        "/command",
        "/session-model-capabilities",
        "/session-tools",
        "/view-session",
        "/midi-import-preview",
        "/session-artifacts",
        "/material-library",
        "/session-events",
        "/send-receipt",
        "/session-draft",
        "/session-search",
        "/session-artifact",
        "/midi-artifact-diff",
        "/score-artifact-diff",
        "/score-artifact-diff-location",
        "/midi-artifact-preview",
        "/confirm",
        "/send",
        "/steer",
        "/stop",
        "/plugin-apps/open", "/plugin-apps/call", "/plugin-apps/resource", "/plugin-apps/close", "/plugin-apps/resources", "/plugin-apps/resource-templates",
      ].includes(requestPath);
      if (request.method === "POST" && requestPath === "/send") {
        sendPromptPersistence = "not_persisted";
      }
      if (closing) {
        if (attachmentBodyMayBeUnread) request.resume();
        if (skillBodyMayBeUnread) request.resume();
        if (pluginBodyMayBeUnread) request.resume();
        if (jsonBodyMayBeUnread) request.resume();
        sendJson(response, {
          error: "Live Smith bridge is closing.",
          ...(sendPromptPersistence ? { promptPersistence: sendPromptPersistence } : {}),
        }, 503);
        return;
      }

      if ((request.method === "GET" || request.method === "HEAD") && ["/audio-download", "/midi-download"].includes(url.pathname)) {
        const kind = url.pathname === "/midi-download" ? "midi" : "audio";
        assertExactQueryParameters(url, ["token"], "Media download request");
        const key = tokenForRequest(url) ?? "";
        const ticket = mediaDownloads.get(key);
        const origin = bridgeBaseUrl(server);
        if (!ticket || ticket.kind !== kind || ticket.expiresAt <= Date.now() || request.headers.host !== new URL(origin).host ||
          request.headers.origin !== undefined && request.headers.origin !== origin) {
          if (ticket?.expiresAt && ticket.expiresAt <= Date.now()) mediaDownloads.delete(key);
          response.writeHead(403).end("Forbidden"); return;
        }
        const streamRead = kind === "audio" ? options.readAudioAssetExport : options.readMidiArtifactExport;
        const byteRead = kind === "audio" ? options.readAudioAsset : options.readMidiArtifact;
        if (!streamRead && !byteRead) { response.writeHead(404).end("Not found"); return; }
        const signal = beginReadOnlyBuild(response, handlerTerminal);
        if (streamRead) {
          const file = await streamRead(ticket.sessionId, ticket.assetId, signal);
          if (!closing && !response.destroyed) await sendStoredMediaResponse(response, file, request.headers.range, signal, request.method === "HEAD", true);
        } else {
          const file = await byteRead!(ticket.sessionId, ticket.assetId, signal);
          if (!closing && !response.destroyed) sendMediaAssetResponse(response, { ...file, mediaType: kind === "midi" ? "audio/midi" : (file as { mediaType: "audio/wav" | "audio/mpeg" }).mediaType }, request.headers.range, request.method === "HEAD", true);
        }
        return;
      }

      if (tokenForRequest(url) !== token) {
        if (attachmentBodyMayBeUnread) request.resume();
        if (skillBodyMayBeUnread) request.resume();
        if (pluginBodyMayBeUnread) request.resume();
        if (jsonBodyMayBeUnread) request.resume();
        if (sendPromptPersistence) {
          sendJson(response, {
            error: "Forbidden",
            promptPersistence: sendPromptPersistence,
          }, 403);
        } else {
          response.writeHead(403).end("Forbidden");
        }
        return;
      }

      const requestedView = request.headers["x-live-smith-view-id"];
      if (requestedView !== undefined && (typeof requestedView !== "string" || !isSafeStorageId(requestedView))) {
        throw new ChatBridgeRequestValidationError("The page view reference is invalid.");
      }
      if (request.method === "GET" && url.pathname === "/chat") {
        assertExactQueryParameters(url, ["token", "sessionId"], "Chat request");
        const sessionIds = url.searchParams.getAll("sessionId");
        if (sessionIds.length > 1 || sessionIds.length === 1 && !isSafeStorageId(sessionIds[0])) {
          throw new ChatBridgeRequestValidationError("The page Session reference is invalid.");
        }
        if (sharedOptions.createView) {
          viewId = randomUUID();
          options = sharedOptions.createView(viewId, sessionIds[0]);
          requestView = { options, requests: 0, connections: 0 };
          views.set(viewId, requestView);
          viewStateRequirements.set(viewId, {
            global: String([latestGlobalStateInvalidation?.bridgeStateRevision, latestProfileSettingsChange?.bridgeStateRevision]
              .reduce((maximum, revision) => BigInt(revision ?? "0") > maximum ? BigInt(revision!) : maximum, 0n)),
            sessions: new Map([...latestSessionStateInvalidations].map(([id, event]) => [id, event.bridgeStateRevision])),
          });
        }
      } else if (requestedView !== undefined) {
        const existing = views.get(requestedView);
        if (!existing) {
          throw new ChatBridgeConflictError("This Live Smith view has expired. Reload the page to open a new view.");
        }
        viewId = requestedView; requestView = existing; options = existing.options;
      }

      if (requestView) { retainView(requestView); requestView.requests++; }

      if ((request.method === "GET" || request.method === "HEAD") && url.pathname.startsWith("/attachments/")) {
        const referenceUrl = new URL(url); referenceUrl.searchParams.delete("waveform");
        const input = parseAttachmentReferenceQuery(request, referenceUrl);
        const waveforms = url.searchParams.getAll("waveform");
        if (waveforms.length > 1 || waveforms.length === 1 && waveforms[0] !== "1" || waveforms.length && request.method !== "GET") throw new ChatBridgeRequestValidationError("Attachment waveform request is invalid.");
        const signal = beginReadOnlyBuild(response, handlerTerminal);
        if (waveforms.length) {
          if (!options.readAttachmentWaveform) { response.writeHead(404).end("Not found"); return; }
          const waveform = await options.readAttachmentWaveform(input.sessionId, input.attachmentId, signal);
          if (!closing && !response.destroyed) sendJson(response, waveform ?? null);
          return;
        }
        if (options.readAttachmentExport) {
          const result = await options.readAttachmentExport(input.sessionId, input.attachmentId, signal);
          if (!closing && !response.destroyed) await sendStoredMediaResponse(response, result.file, request.headers.range, signal, request.method === "HEAD", result.attachment.kind === "document");
          return;
        }
        if (!options.readAttachment) { response.writeHead(404).end("Not found"); return; }
        const file = await options.readAttachment(input.sessionId, input.attachmentId, signal);
        if (closing || response.destroyed) return;
        if (file.attachment.kind === "audio") {
          sendMediaAssetResponse(response, { bytes: file.bytes, mediaType: file.attachment.mediaType },
            request.headers.range, request.method === "HEAD");
          return;
        }
        response.writeHead(200, {
          "Content-Type": file.attachment.mediaType,
          "Content-Length": file.bytes.byteLength,
          "Content-Disposition": file.attachment.kind === "image" ? "inline" : "attachment",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        response.end(request.method === "HEAD" ? undefined : Buffer.from(file.bytes));
        return;
      }

      if (request.method === "GET" && (url.pathname.startsWith("/score-original/") || url.pathname.startsWith("/score-musicxml/"))) {
        const portable = url.pathname.startsWith('/score-musicxml/');
        assertExactQueryParameters(url, portable ? ["token", "sessionId", "excerpt"] : ["token", "sessionId"], portable ? "MusicXML request" : "Original score request");
        const match = /^\/score-(?:original|musicxml)\/(artifact|library)\/([^/]+)(?:\/([^/]+))?$/u.exec(url.pathname), sessionId = url.searchParams.get("sessionId");
        if (!match || !isSafeStorageId(match[2]) || match[3] !== undefined && (portable || !isSafeStorageId(match[3])) || !isSafeStorageId(sessionId) || url.searchParams.getAll("sessionId").length !== 1) {
          throw new ChatBridgeRequestValidationError("Original score request is invalid.");
        }
        let excerpt: MeasureExcerpt | undefined;
        const excerpts = url.searchParams.getAll('excerpt');
        if (excerpts.length) {
          try {
            const value: unknown = JSON.parse(excerpts[0]!);
            if (excerpts.length === 1 && isMeasureExcerpt(value)) excerpt = value;
          } catch { /* The request uses the same validation error as a malformed range. */ }
          if (!excerpt) throw new ChatBridgeRequestValidationError('Score excerpt request is invalid.');
        }
        const artifactKind = match[1] as 'artifact' | 'library', id = match[2];
        const readFile = excerpt ? options.readScoreExcerpt && ((signal: AbortSignal) => options.readScoreExcerpt!(sessionId, artifactKind, id, excerpt, signal))
          : portable ? options.readPortableScore && ((signal: AbortSignal) => options.readPortableScore!(sessionId, artifactKind, id, signal))
            : options.readOriginalScore && ((signal: AbortSignal) => options.readOriginalScore!(sessionId, artifactKind, id, signal, match[3]));
        if (!readFile) { response.writeHead(404).end("Not found"); return; }
        const signal = beginReadOnlyBuild(response, handlerTerminal);
        let file: ScoreFile;
        try { file = await readFile(signal); }
        catch (error) {
          if (!portable || !(error instanceof UiMessageError)) throw error;
          response.writeHead(400, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' }).end(JSON.stringify({ error: error.displayMessage }));
          return;
        }
        if (!closing && !response.destroyed) {
          response.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': scoreMediaTypes[file.format], 'Content-Length': file.bytes.byteLength,
            'X-Content-Type-Options': 'nosniff', 'X-Score-Filename': encodeURIComponent(file.name), 'X-Score-Format': file.format });
          response.end(Buffer.from(file.bytes));
        }
        return;
      }

      if ((request.method === "GET" || request.method === "HEAD") && url.pathname.startsWith("/library-audio/")) {
        assertExactQueryParameters(url, ["token", "sessionId", "waveform"], "Library audio request");
        const id = url.pathname.slice("/library-audio/".length);
        const sessionId = url.searchParams.get("sessionId");
        const waveform = url.searchParams.get("waveform");
        if (!isSafeStorageId(id) || !isSafeStorageId(sessionId) || url.searchParams.getAll("sessionId").length !== 1 ||
            url.searchParams.getAll("waveform").length > 1 || waveform !== null && (waveform !== "1" || request.method !== "GET")) {
          throw new ChatBridgeRequestValidationError("Library audio request is invalid.");
        }
        const signal = beginReadOnlyBuild(response, handlerTerminal);
        if (waveform) {
          if (!options.readLibraryWaveform) { response.writeHead(404).end("Not found"); return; }
          const result = await options.readLibraryWaveform(sessionId, id, signal);
          if (!closing && !response.destroyed) sendJson(response, result ?? null);
        } else {
          if (!options.readLibraryAudio) { response.writeHead(404).end("Not found"); return; }
          const file = await options.readLibraryAudio(sessionId, id, signal);
          if (!closing && !response.destroyed) await sendStoredMediaResponse(response, file, request.headers.range, signal, request.method === "HEAD");
        }
        return;
      }

      if ((request.method === "GET" || request.method === "HEAD") && url.pathname.startsWith("/audio-assets/")) {
        assertExactQueryParameters(url, ["token", "sessionId", "waveform"], "Audio asset request");
        const assetId = url.pathname.slice("/audio-assets/".length);
        const sessionIds = url.searchParams.getAll("sessionId");
        if (!isSafeStorageId(assetId) || sessionIds.length !== 1 || !isSafeStorageId(sessionIds[0])) {
          throw new ChatBridgeRequestValidationError("Audio asset reference is invalid.");
        }
        const signal = beginReadOnlyBuild(response, handlerTerminal);
        const waveforms = url.searchParams.getAll("waveform");
        if (waveforms.length > 1 || waveforms.length === 1 && waveforms[0] !== "1" || waveforms.length && request.method !== "GET") throw new ChatBridgeRequestValidationError("Audio waveform request is invalid.");
        if (waveforms.length) {
          if (!options.readAudioWaveform) { response.writeHead(404).end("Not found"); return; }
          const waveform = await options.readAudioWaveform(sessionIds[0], assetId, signal);
          if (!closing && !response.destroyed) sendJson(response, waveform ?? null);
          return;
        }
        if (options.readAudioAssetExport) {
          const file = await options.readAudioAssetExport(sessionIds[0], assetId, signal);
          if (!closing && !response.destroyed) await sendStoredMediaResponse(response, file, request.headers.range, signal, request.method === "HEAD");
          return;
        }
        if (!options.readAudioAsset) { response.writeHead(404).end("Not found"); return; }
        const audio = await options.readAudioAsset(sessionIds[0], assetId, signal);
        if (closing || response.destroyed) return;
        sendMediaAssetResponse(response, audio, request.headers.range, request.method === "HEAD");
        return;
      }

      if (request.method === "GET" && url.pathname === "/chat") {
        const signal = beginReadOnlyBuild(response, handlerTerminal);
        const state = await buildBridgeState(stateSnapshotCutRevision, signal, options);
        if (closing || response.destroyed) return;
        sendHtml(
          response,
          options.renderHtml(state, { baseUrl: bridgeBaseUrl(server), token, ...(viewId ? { viewId } : {}) }),
        );
        return;
      }

      if (request.method === "GET" && url.pathname === "/state") {
        assertExactQueryParameters(url, ["token", "sessionId"], "State request");
        const invalidatedSessionIds = url.searchParams.getAll("sessionId");
        if (invalidatedSessionIds.length > 1) {
          throw new ChatBridgeRequestValidationError(
            "State request sessionId must appear at most once.",
          );
        }
        const invalidatedSessionId = invalidatedSessionIds[0];
        if (
          invalidatedSessionId !== undefined &&
          !isSafeStorageId(invalidatedSessionId)
        ) {
          throw new ChatBridgeRequestValidationError(
            "State request sessionId is invalid.",
          );
        }
        const signal = beginReadOnlyBuild(response, handlerTerminal);
        await waitForStateMutations(viewId);
        if (closing || response.destroyed) return;
        // The read includes mutations that reached their terminal publication while
        // it waited; later changes during the state build remain outside this cut.
        const readStateSnapshotCutRevision = latestStateRevision();
        sendJson(
          response,
          finalizeBridgeState(
            await (
              invalidatedSessionId === undefined ||
                options.buildInvalidatedSessionState === undefined
                ? options.buildState(signal)
                : options.buildInvalidatedSessionState(
                  invalidatedSessionId,
                  signal,
                )
            ),
            readStateSnapshotCutRevision,
          ),
        );
        return;
      }

      if (request.method === "POST" && url.pathname === "/view-session") {
        assertExactQueryParameters(url, ["token"], "View Session request");
        assertJsonContentType(request);
        commandId = commandIdForRequest(request);
        response.setHeader("X-Live-Smith-Command-Id", commandId);
        if (viewNavigations.has(viewId ?? "")) throw new ChatBridgeConflictError("A Session selection is already in progress in this view.");
        viewNavigations.set(viewId ?? "", handlerTerminal);
        inFlightMutationHandlers.add(handlerTerminal);
        mutationViews.set(handlerTerminal, viewId ?? "");
        const signal = beginReadOnlyBuild(response, handlerTerminal);
        const input = parseCommandInput(await readRequestBody<unknown>(request));
        if (input.kind !== "select_session" && input.kind !== "new_session") {
          throw new ChatBridgeRequestValidationError("View Session requests only support selection and creation.");
        }
        if (retainedCommandIds.has(commandId)) throw new ChatBridgeConflictError("That command correlation ID was already used.");
        retainCommandId(commandId, "used");
        const state = finalizeBridgeState(await options.handleCommand(input, signal, {
          commandId, progress: async () => {},
        }), stateSnapshotCutRevision);
        if (input.kind === "select_session") {
          const activity = sessionActivities.get(input.sessionId);
          if (activity) activity.unread = false;
        }
        if (closing || response.destroyed) return;
        broadcast({ type: "state", commandId, state });
        sendJson(response, state);
        return;
      }

      if (request.method === "POST" && (
        url.pathname === "/session-model-capabilities" || url.pathname === "/session-tools"
      )) {
        const expectedKind = url.pathname === "/session-tools"
          ? "load_session_tools"
          : "load_session_model_capabilities";
        const label = url.pathname === "/session-tools"
          ? "Session tool request"
          : "Session model capability request";
        assertExactQueryParameters(url, ["token"], label);
        assertJsonContentType(request);
        commandId = commandIdForRequest(request);
        response.setHeader("X-Live-Smith-Command-Id", commandId);
        const signal = beginReadOnlyBuild(response, handlerTerminal);
        const input = parseCommandInput(await readRequestBody<unknown>(request));
        if (input.kind !== expectedKind) {
          throw new ChatBridgeRequestValidationError(
            `${label}s only support ${expectedKind}.`,
          );
        }
        throwIfBridgeAborted(signal);
        const state = await options.handleCommand(input, signal, {
          commandId,
          progress: async () => {},
        });
        if (closing || response.destroyed) return;
        sendJson(response, finalizeBridgeState(state, stateSnapshotCutRevision));
        return;
      }

      if (request.method === "GET" && url.pathname === "/events") {
        assertExactQueryParameters(url, ["token", "viewId"], "Event stream request");
        response.writeHead(426, { ...sensitiveResponseHeaders, Upgrade: "websocket" }).end("WebSocket upgrade required");
        return;
      }

      if (request.method === "POST" && url.pathname === "/attachments") {
        if (!options.preflightAttachmentUpload || (!options.handleAttachmentUpload && !options.handleAttachmentStreamUpload)) {
          request.resume();
          response.writeHead(404).end("Not found");
          return;
        }
        const query = parseAttachmentUploadQuery(request, url);
        attachmentSessionId = query.sessionId;
        if (
          activeCommandTerminal ||
          activeAttachmentTerminals.has(query.sessionId)
        ) {
          request.resume();
          sendJson(response, {
            error: "Another Live Smith operation is already in progress for this Session.",
          }, 409);
          return;
        }
        inFlightMutationHandlers.add(handlerTerminal);
        mutationViews.set(handlerTerminal, viewId ?? "");
        activeAttachmentTerminals.set(query.sessionId, handlerTerminal);
        const controller = createHostAbortController();
        activeAttachmentControllers.set(query.sessionId, controller);
        await options.preflightAttachmentUpload(
          { sessionId: query.sessionId },
          controller.signal,
        );
        throwIfBridgeAborted(controller.signal);
        let uploaded: ChatDialogState;
        if (options.handleAttachmentStreamUpload) {
          const stream = openAttachmentBodyStream(request, controller.signal, options.attachmentBodyReadOptions);
          try {
            uploaded = await options.handleAttachmentStreamUpload({ ...query, chunks: stream.chunks, ...(stream.expectedByteLength === undefined ? {} : { expectedByteLength: stream.expectedByteLength }) }, controller.signal);
            attachmentBodyMayBeUnread = false;
          } finally { stream.close(); }
        } else {
          const bytes = await readAttachmentRequestBody(request);
          attachmentBodyMayBeUnread = false;
          throwIfBridgeAborted(controller.signal);
          uploaded = await options.handleAttachmentUpload!({ ...query, bytes }, controller.signal);
        }
        throwIfBridgeAborted(controller.signal);
        const state = finalizeBridgeState(uploaded, stateSnapshotCutRevision);
        sendJson(response, state, 201);
        return;
      }

      if (request.method === "POST" && url.pathname.startsWith("/attachments/")) {
        if (!options.handleAttachmentSelection || !options.preflightAttachmentUpload) {
          request.resume(); response.writeHead(404).end("Not found"); return;
        }
        const input = parseAttachmentSelectionQuery(request, url);
        attachmentSessionId = input.sessionId;
        if (activeCommandTerminal || activeAttachmentTerminals.has(input.sessionId)) {
          request.resume(); sendJson(response, { error: "Another Live Smith operation is already in progress for this Session." }, 409); return;
        }
        inFlightMutationHandlers.add(handlerTerminal);
        mutationViews.set(handlerTerminal, viewId ?? "");
        activeAttachmentTerminals.set(input.sessionId, handlerTerminal);
        const controller = createHostAbortController();
        activeAttachmentControllers.set(input.sessionId, controller);
        const disconnect = () => { if (!response.writableEnded) controller.abort(); };
        response.once("close", disconnect);
        try {
          await options.preflightAttachmentUpload(input, controller.signal);
          const bytes = await readAttachmentRequestBody(request, input.mode !== "convert-mp3");
          attachmentBodyMayBeUnread = false;
          throwIfBridgeAborted(controller.signal);
          const state = finalizeBridgeState(await options.handleAttachmentSelection({ ...input, bytes }, controller.signal), stateSnapshotCutRevision);
          sendJson(response, state, 201);
        } finally { response.removeListener("close", disconnect); }
        return;
      }

      if (request.method === "DELETE" && url.pathname.startsWith("/attachments/")) {
        if (!options.handleAttachmentDelete) {
          response.writeHead(404).end("Not found");
          return;
        }
        const input = parseAttachmentReferenceQuery(request, url);
        attachmentSessionId = input.sessionId;
        if (
          activeCommandTerminal ||
          activeAttachmentTerminals.has(input.sessionId)
        ) {
          sendJson(response, {
            error: "Another Live Smith operation is already in progress for this Session.",
          }, 409);
          return;
        }
        inFlightMutationHandlers.add(handlerTerminal);
        mutationViews.set(handlerTerminal, viewId ?? "");
        activeAttachmentTerminals.set(input.sessionId, handlerTerminal);
        const controller = createHostAbortController();
        activeAttachmentControllers.set(input.sessionId, controller);
        const state = finalizeBridgeState(
          await options.handleAttachmentDelete(input, controller.signal),
          stateSnapshotCutRevision,
        );
        sendJson(response, state);
        return;
      }

      if (request.method === "POST" && url.pathname === "/skills") {
        if (!options.handleSkillInstall) {
          request.resume();
          response.writeHead(404).end("Not found");
          return;
        }
        let query: Pick<ChatBridgeSkillInstallInput, "replace">;
        try {
          commandId = commandIdForRequest(request);
          query = parseSkillInstallQuery(request, url);
        } catch (error) {
          request.resume();
          throw error;
        }
        response.setHeader("X-Live-Smith-Command-Id", commandId);
        if (activeCommandTerminal || activeAttachmentTerminals.size > 0) {
          request.resume();
          sendJson(response, {
            error: "Another Live Smith operation is already in progress.",
          }, 409);
          return;
        }
        inFlightMutationHandlers.add(handlerTerminal);
        mutationViews.set(handlerTerminal, viewId ?? "");
        activeCommandTerminal = handlerTerminal;
        const controller = createHostAbortController();
        activeCommandAbort = controller;
        try {
          const bytes = await readSkillRequestBody(request);
          throwIfBridgeAborted(controller.signal);
          const result = await options.handleSkillInstall(
            { ...query, bytes },
            controller.signal,
          );
          const state = finalizeBridgeState(
            result.state,
            stateSnapshotCutRevision,
          );
          broadcast({ type: "state", commandId, state });
          sendJson(response, { state, receipt: result.receipt }, 201);
        } finally {
          if (activeCommandAbort === controller) activeCommandAbort = null;
        }
        return;
      }

      if (request.method === "DELETE" && url.pathname.startsWith("/skills/")) {
        if (!options.handleSkillDelete) {
          response.writeHead(404).end("Not found");
          return;
        }
        commandId = commandIdForRequest(request);
        response.setHeader("X-Live-Smith-Command-Id", commandId);
        if (activeCommandTerminal || activeAttachmentTerminals.size > 0) {
          sendJson(response, {
            error: "Another Live Smith operation is already in progress.",
          }, 409);
          return;
        }
        inFlightMutationHandlers.add(handlerTerminal);
        mutationViews.set(handlerTerminal, viewId ?? "");
        activeCommandTerminal = handlerTerminal;
        const controller = createHostAbortController();
        activeCommandAbort = controller;
        try {
          const input = parseSkillDeleteQuery(request, url);
          const state = finalizeBridgeState(
            await options.handleSkillDelete(input, controller.signal),
            stateSnapshotCutRevision,
          );
          broadcast({ type: "state", commandId, state });
          sendJson(response, state);
        } finally {
          if (activeCommandAbort === controller) activeCommandAbort = null;
        }
        return;
      }

      if (request.method === "POST" && url.pathname === "/midi-import-preview") {
        if (!options.prepareMidiImport) { request.resume(); response.writeHead(404).end("Not found"); return; }
        assertExactQueryParameters(url, ["token"], "MIDI import preview");
        const input = await readRequestBody(request) as Record<string, unknown>;
        if (!input || typeof input !== "object" || Array.isArray(input) ||
            Object.keys(input).some((key) => !["sessionId", "artifactRef"].includes(key)) ||
            !isSafeStorageId(input.sessionId) || !isSafeStorageId(input.artifactRef)) {
          throw new ChatBridgeRequestValidationError("Choose a saved Session MIDI artifact.");
        }
        const signal = beginReadOnlyBuild(response, handlerTerminal);
        sendJson(response, await options.prepareMidiImport({ sessionId: input.sessionId, artifactRef: input.artifactRef }, signal));
        return;
      }

      if (request.method === "POST" && url.pathname === "/midi-artifact-preview") {
        if (!options.readMidiPartPreview) { request.resume(); response.writeHead(404).end("Not found"); return; }
        assertExactQueryParameters(url, ["token"], "MIDI artifact preview");
        assertJsonContentType(request);
        const input = await readRequestBody(request) as Record<string, unknown>;
        if (!input || typeof input !== "object" || Array.isArray(input) ||
            Object.keys(input).some((key) => !["sessionId", "artifactRef", "partId"].includes(key)) ||
            !isSafeStorageId(input.sessionId) || !isSafeStorageId(input.artifactRef) ||
            typeof input.partId !== "string" || !input.partId || input.partId.length > 64) {
          throw new ChatBridgeRequestValidationError("Choose a source part from a saved Session MIDI artifact.");
        }
        const signal = beginReadOnlyBuild(response, handlerTerminal);
        const preview = await options.readMidiPartPreview({ sessionId: input.sessionId, artifactRef: input.artifactRef, partId: input.partId }, signal);
        if (closing || response.destroyed) return;
        sendJson(response, preview);
        return;
      }

      if (request.method === "POST" && url.pathname === "/send-receipt") {
        if (!options.lookupSendReceipt) { request.resume(); response.writeHead(404).end("Not found"); return; }
        assertExactQueryParameters(url, ["token"], "Send receipt");
        assertJsonContentType(request);
        const input = await readRequestBody(request) as Record<string, unknown>;
        if (!input || typeof input !== "object" || Array.isArray(input) ||
            Object.keys(input).some(key => !["sessionId", "sendId", "prompt", "attachmentIds", "steerId"].includes(key)) ||
            !isSafeStorageId(input.sessionId) || typeof input.sendId !== "string" || !correlationIdPattern.test(input.sendId) ||
            typeof input.prompt !== "string" || !Array.isArray(input.attachmentIds) || input.attachmentIds.length > MAX_PENDING_ATTACHMENT_COUNT ||
            input.attachmentIds.some(id => !isSafeStorageId(id)) || new Set(input.attachmentIds).size !== input.attachmentIds.length ||
            input.steerId !== undefined && (typeof input.steerId !== "string" || !correlationIdPattern.test(input.steerId))) {
          throw new ChatBridgeRequestValidationError("Send receipt reference is invalid.");
        }
        const sendId = input.sendId as string;
        const activityBefore = pendingSendAdmissions.has(sendId) || activeSendsById.has(sendId);
        const revisionBefore = receiptActivityRevision;
        const result = await options.lookupSendReceipt(input as { sessionId: string; sendId: string; prompt: string; attachmentIds: string[]; steerId?: string }, beginReadOnlyBuild(response, handlerTerminal));
        if (result.status === "absent" && (activityBefore || pendingSendAdmissions.has(sendId) || activeSendsById.has(sendId) || receiptActivityRevision !== revisionBefore)) {
          throw new ChatBridgeConflictError("The send receipt may still be committed. Retry the lookup.");
        }
        if (!closing && !response.destroyed) sendJson(response, result);
        return;
      }

      if (request.method === "GET" && ["/storage-usage", "/session-storage-usage"].includes(url.pathname)) {
        const read = url.pathname === "/storage-usage" ? options.readStorageUsage : options.readSessionStorageUsage;
        if (!read) { response.writeHead(404).end("Not found"); return; }
        assertExactQueryParameters(url, ["token", "viewId"], "Storage usage");
        const result = await read(beginReadOnlyBuild(response, handlerTerminal));
        if (!closing && !response.destroyed) sendJson(response, result);
        return;
      }

      if (request.method === "POST" && url.pathname === "/session-events") {
        if (!options.readSessionEvents) { request.resume(); response.writeHead(404).end("Not found"); return; }
        assertExactQueryParameters(url, ["token"], "Session events");
        assertJsonContentType(request);
        const input = await readRequestBody(request) as Record<string, unknown>;
        if (!input || typeof input !== "object" || Array.isArray(input) ||
            Object.keys(input).some(key => !["sessionId", "before", "after", "historyId", "anchorEventId", "afterEventId"].includes(key)) ||
            !isSafeStorageId(input.sessionId) ||
            input.historyId !== undefined && !isSafeStorageId(input.historyId) ||
            input.anchorEventId !== undefined && !isSafeStorageId(input.anchorEventId) ||
            input.afterEventId !== undefined && !isSafeStorageId(input.afterEventId) ||
            [input.before, input.after].some(value => value !== undefined && (!Number.isSafeInteger(value) || (value as number) < 1)) ||
            Number(input.before !== undefined) + Number(input.after !== undefined) + Number(input.anchorEventId !== undefined) + Number(input.afterEventId !== undefined) > 1) {
          throw new ChatBridgeRequestValidationError("Session event page is invalid.");
        }
        const result = await options.readSessionEvents(input as { sessionId: string; before?: number; after?: number; historyId?: string; anchorEventId?: string; afterEventId?: string }, beginReadOnlyBuild(response, handlerTerminal));
        if (!closing && !response.destroyed) sendJson(response, result);
        return;
      }

      if (request.method === "POST" && url.pathname === "/material-library") {
        if (!options.materialLibrary) { request.resume(); response.writeHead(404).end("Not found"); return; }
        assertExactQueryParameters(url, ["token"], "Material Library request");
        assertJsonContentType(request);
        const input = await readRequestBody(request);
        if (!isMaterialLibraryRequest(input)) throw new ChatBridgeRequestValidationError("Material Library request is invalid.");
        if (input.action === "favorite" || input.action === "remove" || input.action === "use") {
          inFlightMutationHandlers.add(handlerTerminal);
          mutationViews.set(handlerTerminal, viewId ?? "");
        }
        const result = await options.materialLibrary(input, beginReadOnlyBuild(response, handlerTerminal));
        if (!closing && !response.destroyed) sendJson(response, result);
        return;
      }

      if (request.method === "POST" && url.pathname === "/session-artifact") {
        if (!options.readSessionArtifact) { request.resume(); response.writeHead(404).end("Not found"); return; }
        assertExactQueryParameters(url, ["token"], "Session artifact");
        assertJsonContentType(request);
        const input = await readRequestBody(request) as Record<string, unknown>;
        if (!input || typeof input !== "object" || Array.isArray(input) ||
            Object.keys(input).some((key) => !["sessionId", "artifact","sourceId"].includes(key)) ||
            !isSafeStorageId(input.sessionId) || !isArtifactRef(input.artifact) || input.sourceId!==undefined && (input.artifact.kind!=="score"||!isSafeStorageId(input.sourceId))) {
          throw new ChatBridgeRequestValidationError("Choose a saved Session artifact.");
        }
        const result = await options.readSessionArtifact({ sessionId: input.sessionId, artifact: input.artifact,...(input.sourceId?{sourceId:input.sourceId}:{}) }, beginReadOnlyBuild(response, handlerTerminal));
        if (closing || response.destroyed) return;
        sendJson(response, result);
        return;
      }

      if (request.method === "POST" && url.pathname === "/midi-artifact-diff") {
        if (!options.readMidiArtifactDiff) { request.resume(); response.writeHead(404).end("Not found"); return; }
        assertExactQueryParameters(url, ["token"], "MIDI artifact differences");
        assertJsonContentType(request);
        const input = await readRequestBody(request) as Record<string, unknown>;
        if (!input || typeof input !== "object" || Array.isArray(input) ||
            Object.keys(input).some((key) => !["sessionId", "artifactRef", "baseArtifactRef"].includes(key)) ||
            !isSafeStorageId(input.sessionId) || !isSafeStorageId(input.artifactRef) ||
            input.baseArtifactRef !== undefined && !isSafeStorageId(input.baseArtifactRef)) {
          throw new ChatBridgeRequestValidationError("Choose a saved MIDI version.");
        }
        const result = await options.readMidiArtifactDiff({ sessionId: input.sessionId, artifactRef: input.artifactRef,
          ...(input.baseArtifactRef === undefined ? {} : { baseArtifactRef: input.baseArtifactRef as string }) }, beginReadOnlyBuild(response, handlerTerminal));
        if (closing || response.destroyed) return;
        sendJson(response, result);
        return;
      }

      if (request.method === "POST" && (url.pathname === "/score-artifact-diff" || url.pathname === "/score-artifact-diff-location")) {
        const locating = url.pathname === "/score-artifact-diff-location";
        const readDiff = options.readScoreArtifactDiff;
        const readLocation = options.readScoreArtifactDiffLocation;
        if (locating ? !readLocation : !readDiff) { request.resume(); response.writeHead(404).end("Not found"); return; }
        const origin = bridgeBaseUrl(server);
        if (request.headers.host !== new URL(origin).host || request.headers.origin !== undefined && request.headers.origin !== origin) {
          request.resume();
          sendJson(response, { error: "Forbidden" }, 403);
          return;
        }
        assertExactQueryParameters(url, ["token"], locating ? "Score artifact diff location" : "Score artifact differences");
        assertJsonContentType(request);
        const input = await readRequestBody<Record<string, unknown>>(request);
        const errorMessage = locating ? "Choose a saved score version and a valid score location." : "Choose a saved score version and a valid difference page.";
        const allowed = ["sessionId", "artifactRef", "baseArtifactRef", ...(locating ? ["side", "sourceId", "noteId", "target"] : ["offset", "limit", "scope"])];
        if (!input || typeof input !== "object" || Array.isArray(input) ||
            Object.keys(input).some(key => !allowed.includes(key)) ||
            !isSafeStorageId(input.sessionId) || !isSafeStorageId(input.artifactRef) ||
            input.baseArtifactRef !== undefined && !isSafeStorageId(input.baseArtifactRef)) {
          throw new ChatBridgeRequestValidationError(errorMessage);
        }
        const pair = { sessionId: input.sessionId, artifactRef: input.artifactRef,
          ...(input.baseArtifactRef === undefined ? {} : { baseArtifactRef: input.baseArtifactRef }) };
        let result: ScoreArtifactDiff | ScoreArtifactDiffLocation;
        if (locating) {
          const { side, sourceId, noteId, target } = input;
          if (side !== "before" && side !== "after") throw new ChatBridgeRequestValidationError(errorMessage);
          let location: ScoreArtifactDiffLocationRequest;
          if (target !== undefined) {
            if (Object.hasOwn(input, "sourceId") || Object.hasOwn(input, "noteId") || !isScoreDiffTarget(target, isSafeStorageId))
              throw new ChatBridgeRequestValidationError(errorMessage);
            location = { ...pair, side, target };
          } else {
            if (sourceId !== undefined && !isSafeStorageId(sourceId) || typeof noteId !== "string" || noteId.length === 0)
              throw new ChatBridgeRequestValidationError(errorMessage);
            location = { ...pair, side, noteId, ...(sourceId === undefined ? {} : { sourceId }) };
          }
          result = await readLocation!(location, beginReadOnlyBuild(response, handlerTerminal));
        } else {
          const { offset, limit, scope } = input;
          if (offset !== undefined && (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0) ||
              limit !== undefined && (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > 256) ||
              scope !== undefined && scope !== "notated-notes" && scope !== "markings-tempo-layouts" && scope !== "review-comments") {
            throw new ChatBridgeRequestValidationError(errorMessage);
          }
          result = await readDiff!({ ...pair, ...(offset === undefined ? {} : { offset }), ...(limit === undefined ? {} : { limit }),
            ...(scope === undefined ? {} : { scope }) }, beginReadOnlyBuild(response, handlerTerminal));
        }
        if (!closing && !response.destroyed) sendJson(response, result);
        return;
      }

      if (request.method === "POST" && url.pathname === "/session-draft") {
        if (!options.saveChatDraft) { request.resume(); response.writeHead(404).end("Not found"); return; }
        assertExactQueryParameters(url, ["token"], "Session draft");
        const input = await readRequestBody<Record<string, unknown>>(request);
        if (!input || !isSafeStorageId(input.sessionId) || (input.revision !== null && !isSafeStorageId(input.revision)) ||
            !isChatDraft(input.draft) || Object.keys(input).some(key => !["sessionId", "revision", "draft"].includes(key))) {
          throw new ChatBridgeRequestValidationError("Invalid Session draft.");
        }
        const revision = await options.saveChatDraft(input.sessionId, input.revision, input.draft);
        if (revision === false) throw new ChatBridgeConflictError("The Session or its draft changed in another window.");
        sendJson(response, { revision });
        return;
      }

      if (request.method === "POST" && url.pathname === "/session-search") {
        if (!options.searchSessions) { request.resume(); response.writeHead(404).end("Not found"); return; }
        assertExactQueryParameters(url, ["token"], "Session search");
        const input = await readRequestBody(request) as Record<string, unknown>;
        if (!input || typeof input !== "object" || Array.isArray(input) ||
            Object.keys(input).some(key => !["query", "offset"].includes(key)) ||
            typeof input.query !== "string" || input.query.length > MAX_SEARCH_QUERY_LENGTH ||
            input.offset !== undefined && (!Number.isSafeInteger(input.offset) || (input.offset as number) < 0)) {
          throw new ChatBridgeRequestValidationError("Session search query or page is invalid.");
        }
        sendJson(response, await options.searchSessions({ query: normalizeSearchQuery(input.query), offset: input.offset as number ?? 0 },
          beginReadOnlyBuild(response, handlerTerminal)));
        return;
      }

      if (request.method === "POST" && url.pathname === "/device-parameters") {
        if (!options.readDeviceParameters) { request.resume(); response.writeHead(404).end("Not found"); return; }
        assertExactQueryParameters(url, ["token"], "Device parameters");
        const input = await readRequestBody(request);
        if (!isParameterArtifactRead(input)) throw new ChatBridgeRequestValidationError("Choose a Session and device parameter version.");
        sendJson(response, await options.readDeviceParameters(input, beginReadOnlyBuild(response, handlerTerminal)));
        return;
      }

      if (request.method === "POST" && url.pathname === "/session-artifacts") {
        if (!options.readSessionArtifacts) { request.resume(); response.writeHead(404).end("Not found"); return; }
        assertExactQueryParameters(url, ["token"], "Session artifacts");
        const input = await readRequestBody(request) as Record<string, unknown>;
        if (!input || typeof input !== "object" || Array.isArray(input) ||
            Object.keys(input).some((key) => !["sessionId", "offset", "query", "kind"].includes(key)) || !isSafeStorageId(input.sessionId) ||
            input.kind !== undefined && (typeof input.kind !== "string" || !["audio", "midi", "device-parameters", "tool", "score"].includes(input.kind)) ||
            input.query !== undefined && (typeof input.query !== "string" || input.query.length > MAX_SEARCH_QUERY_LENGTH) ||
            input.offset !== undefined && (!Number.isSafeInteger(input.offset) || (input.offset as number) < 0)) {
          throw new ChatBridgeRequestValidationError("Choose a Session artifact page.");
        }
        const query = typeof input.query === "string" ? normalizeSearchQuery(input.query) : "";
        sendJson(response, await options.readSessionArtifacts({ sessionId: input.sessionId, offset: input.offset as number ?? 0,
          ...(query ? { query } : {}), ...(input.kind ? { kind: input.kind as ArtifactRef["kind"] } : {}) }, beginReadOnlyBuild(response, handlerTerminal)));
        return;
      }

      if (request.method === "POST" && url.pathname.startsWith("/plugin-apps/")) {
        if (!options.handlePluginAppRequest) { request.resume(); response.writeHead(404).end("Not found"); return; }
        assertExactQueryParameters(url, ["token"], "Plugin app request");
        const operation = url.pathname.slice("/plugin-apps/".length);
        const input = parsePluginAppRequest(operation, await readRequestBody(request,
          operation === "resources" || operation === "resource-templates" ? MAX_PLUGIN_APP_PAGE_REQUEST_BYTES : undefined));
        const signal = beginReadOnlyBuild(response, handlerTerminal);
        const result = await options.handlePluginAppRequest(input, signal);
        if (input.operation === "open") {
          const app = result as { id: string; csp?: McpUiResourceCsp };
          try {
            if (closing || response.destroyed || signal.aborted) throw new Error("Plugin app window closed.");
            appSandbox ??= startPluginAppSandbox(bridgeBaseUrl(server));
            const sandbox = await appSandbox;
            if (closing || response.destroyed || signal.aborted) throw new Error("Plugin app window closed.");
            const registration = sandbox.register(app.csp);
            appSandboxRegistrations.set(app.id, { ...registration, viewId: viewId ?? "" });
            if (closing || response.destroyed || signal.aborted) throw new Error("Plugin app window closed.");
            sendJson(response, { ...(result as Record<string, unknown>), sandboxUrl: registration.url });
          } catch (error) {
            appSandboxRegistrations.get(app.id)?.dispose();
            appSandboxRegistrations.delete(app.id);
            await options.handlePluginAppRequest({ operation: "close", id: app.id }, createHostAbortController().signal);
            throw error;
          }
        } else {
          if (input.operation === "close") {
            appSandboxRegistrations.get(input.id)?.dispose();
            appSandboxRegistrations.delete(input.id);
          }
          sendJson(response, result);
        }
        return;
      }

      if (request.method === "POST" && url.pathname === "/plugins/inspect") {
        if (!options.handlePluginInspect) {
          request.resume();
          response.writeHead(404).end("Not found");
          return;
        }
        assertExactQueryParameters(url, ["token"], "Plugin inspection request");
        const controller = createHostAbortController();
        const bytes = await readPluginRequestBody(request);
        pluginBodyMayBeUnread = false;
        throwIfBridgeAborted(controller.signal);
        const result = await options.handlePluginInspect({ bytes }, controller.signal);
        sendJson(response, result);
        return;
      }

      if (request.method === "POST" && url.pathname === "/plugins") {
        if (!options.handlePluginInstall) {
          request.resume();
          response.writeHead(404).end("Not found");
          return;
        }
        let query: Pick<ChatBridgePluginInstallInput, "replace">;
        try {
          commandId = commandIdForRequest(request);
          query = parsePluginInstallQuery(request, url);
        } catch (error) {
          request.resume();
          throw error;
        }
        response.setHeader("X-Live-Smith-Command-Id", commandId);
        if (activeCommandTerminal || activeAttachmentTerminals.size > 0) {
          request.resume();
          sendJson(response, { error: "Another Live Smith operation is already in progress." }, 409);
          return;
        }
        inFlightMutationHandlers.add(handlerTerminal);
        mutationViews.set(handlerTerminal, viewId ?? "");
        activeCommandTerminal = handlerTerminal;
        const controller = createHostAbortController();
        activeCommandAbort = controller;
        try {
          const bytes = await readPluginRequestBody(request);
          pluginBodyMayBeUnread = false;
          throwIfBridgeAborted(controller.signal);
          const result = await options.handlePluginInstall({ ...query, bytes }, controller.signal);
          const state = finalizeBridgeState(result.state, stateSnapshotCutRevision);
          broadcast({ type: "state", commandId, state });
          sendJson(response, { state, receipt: result.receipt }, 201);
        } finally {
          if (activeCommandAbort === controller) activeCommandAbort = null;
        }
        return;
      }

      if (request.method === "POST" && url.pathname === "/command") {
        assertExactQueryParameters(url, ["token"], "Command request");
        assertJsonContentType(request);
        commandId = commandIdForRequest(request);
        response.setHeader("X-Live-Smith-Command-Id", commandId);
        if (activeCommandTerminal || activeAttachmentTerminals.size > 0) {
          request.resume();
          sendJson(response, { error: "Another Live Smith operation is already in progress." }, 409);
          return;
        }
        const retainedCommandOutcome = retainedCommandIds.get(commandId);
        if (retainedCommandOutcome === "stopped") {
          request.resume();
          throw new ChatBridgeCommandStoppedError();
        }
        if (retainedCommandOutcome === "used") {
          request.resume();
          throw new ChatBridgeConflictError(
            "That command correlation ID was already used and cannot be reused.",
          );
        }
        retainCommandId(commandId, "used");
        inFlightMutationHandlers.add(handlerTerminal);
        mutationViews.set(handlerTerminal, viewId ?? "");
        activeCommandTerminal = handlerTerminal;
        const controller = createHostAbortController();
        activeCommandAbort = controller;
        activeCommandId = commandId;
        activeCommandStopRequested = false;
        ownsActiveCommand = true;
        try {
          const input = parseCommandInput(
            await readCommandRequestBody<unknown>(request, controller.signal),
          );
          if (closing) {
            sendJson(response, { error: "Live Smith bridge is closing." }, 503);
            return;
          }
          throwIfBridgeAborted(controller.signal);
          if (activeCommandTerminal !== handlerTerminal) {
            sendJson(response, { error: "Another Live Smith operation is already in progress." }, 409);
            return;
          }
          if (activeAttachmentTerminals.size > 0) {
            sendJson(response, { error: "Another Live Smith operation is already in progress." }, 409);
            return;
          }
          if (activeSendsBySession.size > 0 && !isCommandAllowedDuringSend(input)) {
            sendJson(response, {
              error: "Profile settings cannot change while an agent request is active.",
            }, 409);
            return;
          }
          if (
            (
              input.kind === "delete_session" ||
              input.kind === "archive_session" ||
              input.kind === "set_session_creative_brief" ||
              input.kind === "set_session_model_selection" ||
              input.kind === "load_session_model_capabilities" ||
              input.kind === "load_session_tools" ||
              input.kind === "run_plugin_tool" || input.kind === "run_audio_tool"
            ) &&
            activeSendsBySession.has(input.sessionId)
          ) {
            sendJson(response, {
              error: input.kind === "set_session_creative_brief"
                ? "Wait for this Session's active request to finish before saving its creative brief."
                : input.kind === "set_session_model_selection"
                ? "Wait for this Session's active request to finish before changing its model."
                : input.kind === "load_session_model_capabilities"
                ? "Wait for this Session's active request to finish before loading model capabilities."
                : input.kind === "load_session_tools"
                ? "Wait for this Session's active request to finish before loading tools."
                : input.kind === "run_plugin_tool" || input.kind === "run_audio_tool"
                ? "Wait for this Session's active request to finish before running a tool."
                : `Stop this Session's active request before ${
                  input.kind === "delete_session" ? "deleting" : "archiving"
                } it.`,
            }, 409);
            return;
          }
          commandActivity = { id: commandId, sessionId: "sessionId" in input ? input.sessionId : null, stopping: false };
          hasCommandActivity = true;
          broadcastStateChange({ type: "command_activity", command: commandActivity });
          const confirmationCommandId = commandId;
          const commandState = await options.handleCommand(
            input,
            controller.signal,
            {
              commandId,
              requestConfirmation: (confirmation) => {
                if (closing || controller.signal.aborted || activeCommandAbort !== controller ||
                    activeCommandId !== confirmationCommandId || activeCommandStopRequested) return Promise.resolve(false);
                if (!("sessionId" in input) || typeof input.sessionId !== "string") {
                  throw new ChatBridgeConflictError("Command confirmation requires a Session.");
                }
                if (pendingCommandConfirmation) throw new ChatBridgeConflictError("A command confirmation is already pending.");
                const id = randomUUID();
                const sessionId = input.sessionId;
                return new Promise<boolean>((resolve) => {
                  const abort = () => pending.resolve(false);
                  const pending: PendingCommandConfirmation = { id, commandId: confirmationCommandId, sessionId, request: confirmation,
                    resolve: (apply) => {
                      if (pendingCommandConfirmation !== pending) return;
                      pendingCommandConfirmation = undefined;
                      controller.signal.removeEventListener("abort", abort);
                      resolve(apply && !controller.signal.aborted && !closing && activeCommandId === confirmationCommandId);
                      broadcast({ type: "command_confirm_resolved", id, commandId: confirmationCommandId, sessionId });
                    },
                  };
                  pendingCommandConfirmation = pending;
                  controller.signal.addEventListener("abort", abort, { once: true });
                  broadcast({ type: "command_confirm_request", id, commandId: confirmationCommandId, sessionId, ...confirmation });
                });
              },
              progress: async (message) => {
                if (
                  activeCommandAbort !== controller ||
                  activeCommandId !== commandId ||
                  activeCommandStopRequested ||
                  controller.signal.aborted
                ) return;
                broadcast({ type: "command_progress", commandId, message });
              },
            },
          );
          if (input.kind === "select_session") {
            const activity = sessionActivities.get(input.sessionId);
            if (activity) activity.unread = false;
          } else if (
            input.kind === "delete_session" ||
            input.kind === "archive_session"
          ) {
            sessionActivities.delete(input.sessionId);
          }
          const state = finalizeBridgeState(
            commandState,
            stateSnapshotCutRevision,
          );
          broadcast({ type: "state", commandId, state });
          sendJson(response, state);
        } finally {
          if (activeCommandAbort === controller) activeCommandAbort = null;
        }
        return;
      }

      if (request.method === "POST" && url.pathname === "/send") {
        assertExactQueryParameters(url, ["token"], "Send request");
        assertJsonContentType(request);
        sendId = sendIdForRequest(request);
        const globalStateCoverage = stateCoverageRevisionForRequest(
          request,
          globalStateCoverageHeader,
        );
        const sessionStateCoverage = stateCoverageRevisionForRequest(
          request,
          sessionStateCoverageHeader,
        );
        if (activeCommandTerminal) {
          request.resume();
          sendJson(response, {
            error: "Another Live Smith operation is already in progress.",
            promptPersistence: "not_persisted",
          }, 409);
          return;
        }
        if (sendStopTombstones.has(sendId)) {
          request.resume();
          retainSendStopTombstone(sendId, "not_persisted");
          sendJson(response, {
            error: "That send correlation ID was already stopped and cannot be reused.",
            promptPersistence: "not_persisted",
          }, 409);
          return;
        }
        if (
          activeSendsById.has(sendId) ||
          pendingSendAdmissions.has(sendId)
        ) {
          request.resume();
          sendJson(response, {
            error: "That send correlation ID is already active.",
            promptPersistence: "not_persisted",
          }, 409);
          return;
        }
        sendAdmission = { sendId, stopRequested: false };
        pendingSendAdmissions.set(sendId, sendAdmission);
        receiptActivityRevision++;
        const input = parseSendInput(await readRequestBody<unknown>(request));
        const attachmentIds = attachmentIdsForRequest(request);
        const messageEdit = messageEditForRequest(request);
        sendSessionId = input.sessionId;
        if (sendAdmission.stopRequested) {
          sendJson(response, {
            error: "The send was stopped before its request body completed.",
            promptPersistence: "not_persisted",
          }, 409);
          return;
        }
        if (closing) {
          sendJson(response, {
            error: "Live Smith bridge is closing.",
            promptPersistence: "not_persisted",
          }, 503);
          return;
        }
        if (activeCommandTerminal) {
          sendJson(response, {
            error: "Another Live Smith operation is already in progress.",
            promptPersistence: "not_persisted",
          }, 409);
          return;
        }
        if (activeAttachmentTerminals.has(input.sessionId)) {
          sendJson(response, {
            error: "This Session already has an attachment operation in progress.",
            promptPersistence: "not_persisted",
          }, 409);
          return;
        }
        if (!sendStateCoverageIsCurrent(
          input.sessionId,
          globalStateCoverage,
          sessionStateCoverage,
          viewId,
        )) {
          sendJson(response, {
            error:
              "Live Smith state changed in another window. Review the refreshed state and send again.",
            promptPersistence: "not_persisted",
            sendFailureKind: "state_stale",
          }, 409);
          return;
        }
        if (
          activeSendsBySession.has(input.sessionId) ||
          activeSendsById.has(sendId)
        ) {
          sendJson(response, {
            error: activeSendsBySession.has(input.sessionId)
              ? "This Session already has an active agent request."
              : "That send correlation ID is already active.",
            promptPersistence: "not_persisted",
          }, 409);
          return;
        }
        inFlightMutationHandlers.add(handlerTerminal);
        mutationViews.set(handlerTerminal, viewId ?? "");
        const controller = createHostAbortController();
        const steering = new SteeringChannel();
        const activeSend: ActiveSend = {
          sendId,
          sessionId: input.sessionId,
          controller,
          steering,
          stopRequested: false,
          nextConfirmationGeneration: 1,
          modelTurnEpoch: 0,
          assistantDraft: "",
          assistantDraftBytes: 0,
          modelRequestAssistantStart: 0,
          modelRequestAssistantStartBytes: 0,
          reasoningDraft: null,
          reasoningDraftBytes: 0,
          modelRequestReasoningStart: null,
          modelRequestReasoningStartBytes: 0,
          reasoningSegmentStart: 0,
          reasoningSegmentStartBytes: 0,
          reasoningSegmentNeedsSeparator: false,
          searchMap: new Map(),
          modelRequestSearchMap: new Map(),
        };
        pendingSendAdmissions.delete(sendId);
        sendAdmission = undefined;
        activeSendsById.set(sendId, activeSend);
        activeSendsBySession.set(input.sessionId, activeSend);
        const activity = updateActivity(input.sessionId, "running", {
          sendId,
          message: "Starting agent loop",
          unread: false,
        });
        broadcastStateChange({ type: "send_activity", sendId, sessionId: input.sessionId,
          activity: stateChangeActivity(activity) });
        let sendOutcomeError: unknown;
        try {
          const stream = createStream(activeSend, (event) => {
            if (event.kind === "user") sendPromptPersistence = "persisted";
          }, messageEdit);
          let handledState: ChatDialogState | void;
          try {
            handledState = await options.handleSend(
              input,
              stream,
              controller.signal,
              steering,
              {
                sendId,
                ...(attachmentIds === undefined ? {} : { attachmentIds }),
                ...(messageEdit ? { messageEdit } : {}),
                assertStateCoverageCurrent: () => {
                  if (!sendStateCoverageIsCurrent(
                    input.sessionId,
                    globalStateCoverage,
                    sessionStateCoverage,
                    viewId,
                  )) {
                    throw new ChatBridgeSendStateStaleError(
                      latestStateRevision(),
                    );
                  }
                },
              },
            );
          } finally {
            steering.close(new SteeringClosedError(
              "The target agent request is no longer accepting steering.",
            ));
          }
          const baseState = handledState ?? await options.buildState();
          if (!activeSend.stopRequested) {
            updateActivity(input.sessionId, "completed", {
              message: "Completed",
              unread: baseState.activeSessionId !== input.sessionId,
            });
          }
          const state = finalizeBridgeState(
            baseState,
            stateSnapshotCutRevision,
          );
          broadcast({
            type: "done",
            sendId,
            sessionId: input.sessionId,
            state,
          });
          sendJson(response, { ok: true, state });
        } catch (error) {
          sendOutcomeError = error instanceof ChatBridgeSendFailureError
            ? error.originalError
            : error;
          throw error;
        } finally {
          steering.close(new SteeringClosedError(
            "The target agent request is no longer accepting steering.",
          ));
          if (activeSend.stopRequested) {
            retainSendStopTombstone(
              sendId,
              promptPersistenceForSendOutcome(
                sendPromptPersistence,
                sendOutcomeError,
              ),
            );
          }
          if (activeSendsById.get(sendId) === activeSend) {
            activeSendsById.delete(sendId);
          }
          if (activeSendsBySession.get(input.sessionId) === activeSend) {
            activeSendsBySession.delete(input.sessionId);
          }
        }
        return;
      }

      if (request.method === "POST" && url.pathname === "/steer") {
        assertExactQueryParameters(url, ["token"], "Steering request");
        assertJsonContentType(request);
        const targetSendId = steeringSendIdForRequest(request);
        const steerId = steeringIdForRequest(request);
        const input = parseSteeringInput(await readRequestBody<unknown>(request));
        const attachmentIds = attachmentIdsForRequest(request);
        if (closing) {
          sendJson(response, { error: "Live Smith bridge is closing." }, 503);
          return;
        }
        const activeSend = activeSendsById.get(targetSendId);
        if (!activeSend || activeSend.sessionId !== input.sessionId) {
          const receiptOutcome = await lookupSteeringReceiptSafely(
            options,
            {
              sessionId: input.sessionId,
              sendId: targetSendId,
              steerId,
              prompt: input.prompt,
              ...(attachmentIds === undefined ? {} : { attachmentIds }),
            },
          );
          if (receiptOutcome === "accepted") {
            const accepted = publishSteeringAccepted(
              targetSendId,
              input.sessionId,
              steerId,
            );
            sendJson(response, {
              ok: true,
              ...stateChangeReceipt(accepted),
            });
            return;
          }
          if (receiptOutcome === "unknown") {
            sendJson(response, {
              error: "The steering persistence outcome could not be confirmed.",
              steeringOutcome: "unknown",
            }, 503);
            return;
          }
          sendJson(response, {
            error: receiptOutcome === "conflict"
              ? "That steering correlation ID belongs to different guidance."
              : "The target agent request is no longer active for this Session.",
          }, 409);
          return;
        }
        try {
          const submission = activeSend.steering.enqueue(steerId, input.prompt, attachmentIds);
          if (submission.created) {
            resolveConfirmationsForSend(targetSendId, false);
          }
          await submission.completion;
        } catch (error) {
          if (
            error instanceof SteeringPersistenceOutcomeUnknownError ||
            error instanceof SteeringClosedError
          ) {
            const receiptOutcome = await lookupSteeringReceiptSafely(
              options,
              {
                sessionId: input.sessionId,
                sendId: targetSendId,
                steerId,
                prompt: input.prompt,
                ...(attachmentIds === undefined ? {} : { attachmentIds }),
              },
            );
            if (receiptOutcome === "accepted") {
              // The durable Session event is the authoritative acknowledgement.
            } else if (receiptOutcome === "unknown") {
              sendJson(response, {
                error: "The steering persistence outcome could not be confirmed.",
                steeringOutcome: "unknown",
              }, 503);
              return;
            } else if (receiptOutcome === "conflict") {
              throw new ChatBridgeConflictError(
                "That steering correlation ID belongs to different guidance.",
              );
            } else if (error instanceof SteeringClosedError) {
              throw new ChatBridgeConflictError(error.message);
            } else {
              sendJson(response, {
                error: "The steering message was not persisted.",
              }, 500);
              return;
            }
          } else if (
            error instanceof SteeringConflictError ||
            error instanceof SteeringCapacityError ||
            error instanceof SteeringClosedError
          ) {
            throw new ChatBridgeConflictError(error.message);
          } else {
            throw error;
          }
        }
        const accepted = publishSteeringAccepted(
          targetSendId,
          input.sessionId,
          steerId,
        );
        sendJson(response, {
          ok: true,
          ...stateChangeReceipt(accepted),
        });
        return;
      }

      if (request.method === "POST" && url.pathname === "/confirm") {
        assertExactQueryParameters(url, ["token"], "Confirmation request");
        assertJsonContentType(request);
        const input = parseConfirmationInput(
          await readRequestBody<unknown>(request),
        );
        if (closing) {
          sendJson(response, { error: "Live Smith bridge is closing." }, 503);
          return;
        }
        if (pendingCommandConfirmation?.id === input.id) {
          pendingCommandConfirmation.resolve(input.apply);
          sendJson(response, { ok: true });
          return;
        }
        const pending = pendingConfirmations.get(input.id);
        if (pending) {
          pendingConfirmations.delete(input.id);
          const apply = input.apply === true;
          pending.resolve(apply);
          const activity = updateActivity(pending.sessionId, "running", {
            message: pending.request.kind === "resolve_recovery"
              ? apply
                ? "Closing unfinished operation"
                : "Keeping unfinished operation active"
              : apply
                ? "Applying confirmed changes"
                : "Continuing after cancellation",
          });
          const resolved = broadcastStateChange({
            type: "confirm_resolved",
            sendId: pending.sendId,
            sessionId: pending.sessionId,
            id: input.id,
            confirmationGeneration: pending.confirmationGeneration,
            activity: stateChangeActivity(activity),
          });
          sendJson(response, {
            ok: true,
            ...stateChangeReceipt(resolved),
          });
          return;
        }
        sendJson(response, { ok: true });
        return;
      }

      if (request.method === "POST" && url.pathname === "/stop") {
        assertExactQueryParameters(url, ["token"], "Stop request");
        assertJsonContentType(request);
        const stopTarget = stopTargetForRequest(request);
        assertEmptyInput(
          await readRequestBody<unknown>(request),
          "Stop request",
        );
        if (stopTarget.kind === "command") {
          const matchesActiveCommand = activeCommandId === stopTarget.id;
          if (!matchesActiveCommand) retainCommandId(stopTarget.id, "stopped");
          if (matchesActiveCommand && activeCommandAbort) {
            activeCommandStopRequested = true;
            if (commandActivity) {
              commandActivity = { ...commandActivity, stopping: true };
              broadcastStateChange({ type: "command_activity", command: commandActivity });
            }
            activeCommandAbort.abort(new ChatBridgeCommandStoppedError());
          }
          sendJson(response, {
            ok: true,
            terminal: !matchesActiveCommand,
            commandId: stopTarget.id,
          });
          return;
        }
        const stoppedSendId = stopTarget.id;
        const activeSend = activeSendsById.get(stoppedSendId);
        const pendingAdmission = pendingSendAdmissions.get(stoppedSendId);
        if (pendingAdmission) pendingAdmission.stopRequested = true;
        if (activeSend) {
          activeSend.stopRequested = true;
          resolveConfirmationsForSend(stoppedSendId, false);
          updateActivity(activeSend.sessionId, "stopped", {
            message: "Stopped",
          });
          const stoppedError = new SteeringClosedError("Stopped by user.");
          activeSend.steering.close(stoppedError);
          activeSend.controller.abort(stoppedError);
        }
        const terminal = activeSend === undefined && pendingAdmission === undefined;
        const promptPersistence = terminal
          ? sendStopTombstones.get(stoppedSendId) ?? "unknown"
          : undefined;
        if (promptPersistence !== undefined) {
          retainSendStopTombstone(stoppedSendId, promptPersistence);
        }
        sendJson(response, {
          ok: true,
          terminal,
          sendId: stoppedSendId,
          ...(promptPersistence === undefined ? {} : { promptPersistence }),
        });
        return;
      }

      if (attachmentBodyMayBeUnread) request.resume();
      if (pluginBodyMayBeUnread) request.resume();
      response.writeHead(404).end("Not found");
    } catch (error) {
      if (attachmentBodyMayBeUnread) request.resume();
      if (pluginBodyMayBeUnread) request.resume();
      if (
        request.method === "POST" &&
        ["/command", "/session-model-capabilities", "/session-tools", "/midi-import-preview", "/session-artifacts", "/session-events", "/send-receipt", "/session-draft", "/session-search", "/session-artifact", "/midi-artifact-diff", "/score-artifact-diff", "/score-artifact-diff-location", "/midi-artifact-preview", "/confirm", "/send", "/steer", "/stop",
          "/plugin-apps/open", "/plugin-apps/call", "/plugin-apps/resource", "/plugin-apps/close", "/plugin-apps/resources", "/plugin-apps/resource-templates"].includes(
          requestPath,
        )
      ) request.resume();
      const reportedError = error instanceof ChatBridgeSendFailureError
        ? error.originalError
        : error;
      const attachmentRequest = requestPath === "/attachments" ||
        requestPath.startsWith("/attachments/");
      const attachmentMutation = attachmentRequest && (request.method === "POST" || request.method === "DELETE");
      const skillMutation = requestPath === "/skills" ||
        requestPath.startsWith("/skills/");
      const displayMessage = (requestPath === "/command" || requestPath === "/device-parameters" || skillMutation) &&
        reportedError instanceof UiMessageError && typeof reportedError.displayMessage === "object"
        ? reportedError.displayMessage : undefined;
      const pluginRequest = requestPath === "/plugins" ||
        requestPath === "/plugins/inspect";
      const pluginMutation = requestPath === "/plugins";
      const commandOutcome: ChatBridgeCommandOutcome | undefined =
        (requestPath === "/command" || attachmentMutation || skillMutation || pluginMutation) &&
            (
              isStorageCommitOutcomeUnknownError(reportedError) ||
              reportedError instanceof ChatBridgeCommandOutcomeUnknownError
            )
          ? "unknown"
          : requestPath === "/command" &&
              reportedError instanceof ChatBridgeCommandStoppedError
            ? "stopped"
            : undefined;
      const message = attachmentRequest
        ? safeAttachmentErrorMessage(reportedError, commandOutcome)
        : skillMutation
          ? safeSkillErrorMessage(reportedError, commandOutcome)
        : pluginRequest
          ? safePluginErrorMessage(reportedError, commandOutcome)
        : reportedError instanceof Error
          ? reportedError.message
          : String(reportedError);
      const field = reportedError instanceof ProfileValidationError
        ? reportedError.field
        : reportedError instanceof ChatBridgeRequestValidationError
          ? reportedError.field
        : undefined;
      const promptPersistence = requestPath === "/send"
        ? promptPersistenceForSendOutcome(sendPromptPersistence, reportedError)
        : undefined;
      const sendFailureKind = error instanceof ChatBridgeSendFailureError
        ? error.sendFailureKind
        : undefined;
      let commandState: ChatBridgeState | undefined;
      let sendErrorState: ChatBridgeState | undefined;
      let reconciliationRequired: true | undefined;
      if (commandOutcome === "stopped" && reportedError instanceof ChatBridgeCommandStoppedError &&
          reportedError.authoritativeState !== undefined) {
        commandState = finalizeBridgeState(reportedError.authoritativeState, stateSnapshotCutRevision);
      }
      if (commandOutcome === "unknown") {
        if (
          reportedError instanceof ChatBridgeCommandOutcomeUnknownError &&
          reportedError.authoritativeStateAttempted
        ) {
          if (reportedError.authoritativeState === undefined) {
            reconciliationRequired = true;
          } else {
            commandState = finalizeBridgeState(
              reportedError.authoritativeState,
              stateSnapshotCutRevision,
            );
          }
        } else try {
          commandState = await buildBridgeState(stateSnapshotCutRevision, undefined, options);
        } catch {
          reconciliationRequired = true;
        }
      }
      if (requestPath === "/send" && sendId && sendSessionId) {
        const activity = sessionActivities.get(sendSessionId);
        if (activity?.status !== "stopped") {
          updateActivity(sendSessionId, "failed", { sendId, message });
        }
        const baseState = error instanceof ChatBridgeSendFailureError
          ? error.authoritativeState
          : undefined;
        if (baseState !== undefined) {
          const failedActivity = sessionActivities.get(sendSessionId);
          if (failedActivity) {
            failedActivity.unread = baseState.activeSessionId !== sendSessionId;
          }
          sendErrorState = finalizeBridgeState(
            baseState,
            reportedError instanceof ChatBridgeSendStateStaleError
              ? reportedError.coveredThroughRevision
              : stateSnapshotCutRevision,
          );
        }
      }
      if (
        !attachmentMutation &&
        requestPath !== "/session-model-capabilities" &&
        requestPath !== "/session-tools" &&
        (
          (requestPath === "/send" && sendId !== undefined) ||
          (requestPath !== "/send" && commandId !== undefined)
        )
      ) {
        broadcast({
          type: "error",
          ...(sendId === undefined ? {} : { sendId }),
          ...(sendSessionId === undefined ? {} : { sessionId: sendSessionId }),
          ...(commandId === undefined ? {} : { commandId }),
          message,
          ...(displayMessage === undefined ? {} : { displayMessage }),
          ...(field === undefined ? {} : { field }),
          ...(promptPersistence === undefined ? {} : { promptPersistence }),
          ...(sendFailureKind === undefined ? {} : { sendFailureKind }),
          ...(commandOutcome === undefined ? {} : { commandOutcome }),
          ...(sendErrorState !== undefined
            ? { state: sendErrorState }
            : commandState === undefined
              ? {}
              : { state: commandState }),
          ...(reconciliationRequired === undefined
            ? {}
            : { reconciliationRequired }),
        });
      }
      sendJson(
        response,
        {
          error: message,
          ...(displayMessage === undefined ? {} : { displayMessage }),
          ...(commandId === undefined ? {} : { commandId }),
          ...(field === undefined ? {} : { field }),
          ...(promptPersistence === undefined ? {} : { promptPersistence }),
          ...(sendFailureKind === undefined ? {} : { sendFailureKind }),
          ...(commandOutcome === undefined ? {} : { commandOutcome }),
          ...(sendErrorState !== undefined
            ? { state: sendErrorState }
            : commandState === undefined
              ? {}
              : { state: commandState }),
          ...(reconciliationRequired === undefined
            ? {}
            : { reconciliationRequired }),
        },
        field !== undefined || reportedError instanceof ChatBridgeRequestValidationError
          ? 400
          : reportedError instanceof ChatBridgeRequestTimeoutError
            ? reportedError.status
            : reportedError instanceof ChatBridgeAttachmentValidationError ||
                reportedError instanceof ChatBridgeSkillValidationError ||
                reportedError instanceof ChatBridgePluginValidationError ||
                reportedError instanceof ChatBridgeResourceNotFoundError ||
                reportedError instanceof ChatBridgeConflictError ||
                reportedError instanceof ChatBridgePayloadTooLargeError
              ? reportedError.status
              : 500,
      );
    } finally {
      if (
        sendAdmission !== undefined &&
        pendingSendAdmissions.get(sendAdmission.sendId) === sendAdmission
      ) {
        pendingSendAdmissions.delete(sendAdmission.sendId);
        if (sendAdmission.stopRequested) {
          retainSendStopTombstone(sendAdmission.sendId, "not_persisted");
        }
      }
      if (activeCommandTerminal === handlerTerminal) activeCommandTerminal = null;
      if (
        ownsActiveCommand &&
        commandId !== undefined &&
        activeCommandId === commandId
      ) {
        pendingCommandConfirmation?.resolve(false);
        activeCommandAbort = null;
        activeCommandId = null;
        activeCommandStopRequested = false;
        if (commandActivity) {
          commandActivity = null;
          broadcastStateChange({ type: "command_activity", command: null });
        }
      }
      if (
        attachmentSessionId !== undefined &&
        activeAttachmentTerminals.get(attachmentSessionId) === handlerTerminal
      ) {
        activeAttachmentTerminals.delete(attachmentSessionId);
        activeAttachmentControllers.delete(attachmentSessionId);
      }
      inFlightMutationHandlers.delete(handlerTerminal);
      mutationViews.delete(handlerTerminal);
      if (viewNavigations.get(viewId ?? "") === handlerTerminal) viewNavigations.delete(viewId ?? "");
      finishReadOnlyBuild(response);
      resolveHandlerTerminal();
      if (requestView && viewId) { requestView.requests--; scheduleViewRetirement(viewId, requestView); }
    }
  });

  const eventServer = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 1024 });
  server.on("upgrade", (request, socket, head) => {
    const reject = (status: number, reason: string): void => {
      socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    try {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const origin = bridgeBaseUrl(server);
      if (closing) { reject(503, "Service Unavailable"); return; }
      if (request.headers.host !== new URL(origin).host || request.headers.origin !== origin ||
          tokenForRequest(url) !== token) {
        reject(403, "Forbidden"); return;
      }
      if (url.pathname !== "/events") { reject(404, "Not Found"); return; }
      assertExactQueryParameters(url, ["token", "viewId"], "Event stream request");
      const viewIds = url.searchParams.getAll("viewId");
      if (viewIds.length > 1 || viewIds.length === 1 && !isSafeStorageId(viewIds[0])) {
        reject(400, "Bad Request"); return;
      }
      if (viewIds.length && !views.has(viewIds[0]!)) { reject(409, "Conflict"); return; }
      eventServer.handleUpgrade(request, socket, head, (webSocket) => {
        // Commands retain the authenticated HTTP admission and cancellation paths.
        webSocket.on("message", () => webSocket.close(1008, "Server events only"));
        const stream = createWebSocketStream(webSocket, { decodeStrings: false });
        stream.resume();
        stream.once("end", () => stream.destroy());
        const ownerId = viewIds[0];
        const owner = ownerId === undefined ? undefined : views.get(ownerId);
        if (owner) { retainView(owner); owner.connections++; }
        const client = createEventStreamClient(stream, () => {
          clients.delete(client);
          if (owner && ownerId) { owner.connections--; scheduleViewRetirement(ownerId, owner); }
        });
        clients.set(client, ownerId ?? "");
        const replayPayloads: BridgeEventPayload[] = [];
        const replay = (payload: BridgeEventPayload): void => {
          replayPayloads.push(payload);
        };
        if (latestGlobalSettingsChange) {
          replay({
            type: "global_settings_changed",
            ...latestGlobalSettingsChange,
            bridgeStateRevision: nextStateRevision(),
          });
        }
        for (const published of latestApprovalModeChanges.values()) {
          replay(published);
        }
        for (const published of latestSessionModelSelectionChanges.values()) {
          replay(published);
        }
        for (const published of latestSessionEditScopesChanges.values()) {
          replay(published);
        }
        if (latestProfileSettingsChange) {
          replay(latestProfileSettingsChange);
        }
        if (latestGlobalStateInvalidation) {
          replay(latestGlobalStateInvalidation);
        }
        if (latestMaterialLibraryInvalidation) replay(latestMaterialLibraryInvalidation);
        for (const published of latestOAuthAuthChanges.values()) {
          replay(published);
        }
        for (const published of latestSessionStateInvalidations.values()) {
          replay(published);
        }
        for (const activeSend of activeSendsById.values()) {
          if (activeSend.stopRequested) continue;
          const activity = sessionActivities.get(activeSend.sessionId)!;
          replay({ type: "send_activity", sendId: activeSend.sendId, sessionId: activeSend.sessionId,
            activity: stateChangeActivity(activity), bridgeStateRevision: nextStateRevision() });
          replay(modelTurnStatePayload(activeSend));
        }
        for (const [id, pending] of pendingConfirmations) {
          const activity = sessionActivities.get(pending.sessionId);
          replay({
            type: "confirm_request",
            sendId: pending.sendId,
            sessionId: pending.sessionId,
            id,
            confirmationGeneration: pending.confirmationGeneration,
            modelTurnEpoch: pending.modelTurnEpoch,
            kind: pending.request.kind,
            message: pending.request.message,
            groups: pending.request.groups,
            ...(pending.request.plan === undefined ? {} : { plan: pending.request.plan }),
            ...(pending.request.operationId === undefined ? {} : { operationId: pending.request.operationId }),
            ...(pending.request.previews === undefined ? {} : { previews: pending.request.previews }),
            activity: stateChangeActivity(activity ?? {
              sessionId: pending.sessionId,
              status: "waiting_confirmation",
              message: "Waiting for confirmation",
              unread: false,
            }),
            bridgeStateRevision: nextStateRevision(),
          });
        }
        if (hasCommandActivity) replay({ type: "command_activity", command: commandActivity, bridgeStateRevision: nextStateRevision() });
        if (pendingCommandConfirmation) {
          const { id, commandId, sessionId, request: confirmation } = pendingCommandConfirmation;
          replay({ type: "command_confirm_request", id, commandId, sessionId, ...confirmation });
        }
        client.send(JSON.stringify(replayPayloads));
      });
    } catch {
      reject(400, "Bad Request");
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const createMediaDownload = async (kind: "audio" | "midi", sessionId: string, assetId: string, signal: AbortSignal): Promise<string> => {
    throwIfAborted(signal);
    const read = kind === "audio" ? (options.readAudioAssetExport ?? options.readAudioAsset) : (options.readMidiArtifactExport ?? options.readMidiArtifact);
    if (closing || !read || !isSafeStorageId(sessionId) || !isSafeStorageId(assetId)) {
      throw new ChatBridgeResourceNotFoundError("Saved media is unavailable.");
    }
    await read(sessionId, assetId, signal);
    throwIfAborted(signal);
    if (closing) throw new ChatBridgeResourceNotFoundError("Live Smith closed before opening the download.");
    for (const [key, ticket] of mediaDownloads) if (ticket.expiresAt <= Date.now()) mediaDownloads.delete(key);
    if (mediaDownloads.size >= 20) throw new ChatBridgeConflictError("Too many pending media downloads. Wait two minutes before opening another.");
    const key = randomUUID();
    mediaDownloads.set(key, { kind, sessionId, assetId, expiresAt: Date.now() + 120_000 });
    return `${bridgeBaseUrl(server)}/${kind}-download?token=${key}`;
  };

  return {
    get busy() { return pendingSendAdmissions.size > 0 || activeSendsById.size > 0 || activeCommandId !== null || inFlightMutationHandlers.size > 0; },
    url: `${bridgeBaseUrl(server)}/chat?token=${token}`,
    createAudioDownload: (sessionId, assetId, signal) => createMediaDownload("audio", sessionId, assetId, signal),
    createMidiDownload: (sessionId, assetId, signal) => createMediaDownload("midi", sessionId, assetId, signal),
    publishSessionApprovalMode: (sessionId, approvalMode, updatedAt) => {
      const published = broadcastStateChange({
        type: "approval_mode_changed",
        sessionId,
        approvalMode,
        updatedAt,
      });
      if (published?.type === "approval_mode_changed") {
        latestApprovalModeChanges.set(sessionId, published);
      }
    },
    publishSessionEditScopes: (sessionId, editScopes, updatedAt) => {
      const published = broadcastStateChange({
        type: "session_edit_scopes_changed",
        sessionId,
        editScopes: resolveEditScopes(editScopes),
        updatedAt,
      });
      if (published?.type === "session_edit_scopes_changed") {
        latestSessionEditScopesChanges.set(sessionId, published);
      }
    },
    publishSessionModelSelection: (sessionId, modelSelection, updatedAt) => {
      const published = broadcastStateChange({
        type: "session_model_selection_changed",
        sessionId,
        updatedAt,
        modelSelection: {
          profileId: modelSelection.profileId,
          model: modelSelection.model,
          ...(modelSelection.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: modelSelection.reasoningEffort }),
        },
      });
      if (published?.type === "session_model_selection_changed") {
        latestSessionModelSelectionChanges.set(sessionId, published);
      }
    },
    publishSessionStateInvalidation: (sessionId, sourceViewId) => {
      const published = broadcastStateChange({ type: "session_state_invalidated", sessionId }, sourceViewId);
      if (published?.type === "session_state_invalidated") {
        latestSessionStateInvalidations.set(sessionId, published);
        for (const [id, required] of viewStateRequirements) {
          if (id !== sourceViewId) required.sessions.set(sessionId, published.bridgeStateRevision);
        }
      }
    },
    publishMaterialLibraryInvalidation: () => {
      const published = broadcastStateChange({ type: "material_library_invalidated" });
      if (published?.type === "material_library_invalidated") latestMaterialLibraryInvalidation = published;
    },
    publishGlobalStateInvalidation: (sourceViewId) => {
      const published = broadcastStateChange({ type: "global_state_invalidated" }, sourceViewId);
      if (published) for (const [id, required] of viewStateRequirements) {
        if (id !== sourceViewId) required.global = published.bridgeStateRevision;
      }
      if (published?.type === "global_state_invalidated") {
        latestGlobalStateInvalidation = published;
      }
    },
    publishOAuthAuthState: (profileId, provider, generation, auth) => {
      const published = broadcastStateChange({
        type: "oauth_auth_changed",
        profileId,
        provider,
        oauthAuthGeneration: generation,
        oauthAuth: {
          status: "pending",
          verificationUrl: auth.verificationUrl,
          ...(auth.userCode === undefined ? {} : { userCode: auth.userCode }),
          ...(auth.authorizationCodeInput === undefined
            ? {}
            : { authorizationCodeInput: true }),
          ...(auth.browserLaunchFailed === undefined
            ? {}
            : { browserLaunchFailed: auth.browserLaunchFailed }),
        },
      });
      if (published?.type === "oauth_auth_changed") {
        latestOAuthAuthChanges.set(`${profileId}\u0000${provider}`, published);
      }
    },
    publishGlobalSettings: (change) => {
      if (latestGlobalSettingsChange !== undefined) {
        const behaviorOrder = compareDefaultFollowUpBehaviorRevisions(
          change.defaultFollowUpBehaviorRevision,
          latestGlobalSettingsChange.defaultFollowUpBehaviorRevision,
        );
        const contextVisibilityOrder = compareContextUsageVisibilityRevisions(
          change.contextUsageVisibilityRevision,
          latestGlobalSettingsChange.contextUsageVisibilityRevision,
        );
        const customInstructionsOrder = compareCustomInstructionsRevisions(
          change.customInstructionsRevision,
          latestGlobalSettingsChange.customInstructionsRevision,
        );
        const sessionTabsOrder = compareSessionTabsRevisions(
          change.sessionTabsRevision,
          latestGlobalSettingsChange.sessionTabsRevision,
        );
        const interfaceModeOrder = compareInterfaceModeRevisions(
          change.interfaceModeRevision,
          latestGlobalSettingsChange.interfaceModeRevision,
        );
        const uiLanguageOrder = compareUiLanguageRevisions(
          change.uiLanguageRevision,
          latestGlobalSettingsChange.uiLanguageRevision,
        );
        const networkProxyOrder = compareNetworkProxyRevisions(
          change.networkProxyRevision,
          latestGlobalSettingsChange.networkProxyRevision,
        );
        const audioOrder = compareNetworkProxyRevisions(
          change.integrationConnections?.revision ?? "0", latestGlobalSettingsChange.integrationConnections?.revision ?? "0",
        );
        if (
          (
            sessionTabsOrder === 0 &&
            (change.sessionTabs.length !== latestGlobalSettingsChange.sessionTabs.length ||
              change.sessionTabs.some((tab, index) => tab !== latestGlobalSettingsChange!.sessionTabs[index]))
          ) ||
          (
            interfaceModeOrder === 0 &&
            change.interfaceMode !== latestGlobalSettingsChange.interfaceMode
          ) ||
          (
            uiLanguageOrder === 0 &&
            change.uiLanguage !== latestGlobalSettingsChange.uiLanguage
          ) ||
          (
            behaviorOrder === 0 &&
            change.defaultFollowUpBehavior !==
              latestGlobalSettingsChange.defaultFollowUpBehavior
          ) ||
          (
            contextVisibilityOrder === 0 &&
            change.showContextUsage !==
              latestGlobalSettingsChange.showContextUsage
          ) ||
          (
            customInstructionsOrder === 0 &&
            change.customInstructions !==
              latestGlobalSettingsChange.customInstructions
          ) ||
          (
            networkProxyOrder === 0 &&
            (
              change.networkProxy.mode !==
                latestGlobalSettingsChange.networkProxy.mode ||
              change.networkProxy.url !==
                latestGlobalSettingsChange.networkProxy.url
            )
          ) ||
          (
            behaviorOrder <= 0 &&
            contextVisibilityOrder <= 0 &&
            customInstructionsOrder <= 0 &&
            networkProxyOrder <= 0 &&
            audioOrder <= 0 &&
            interfaceModeOrder <= 0 &&
            uiLanguageOrder <= 0 &&
            sessionTabsOrder <= 0 &&
            !(
              latestGlobalSettingsFromState &&
              behaviorOrder === 0 &&
              contextVisibilityOrder === 0 &&
              customInstructionsOrder === 0 &&
              networkProxyOrder === 0 &&
              audioOrder === 0 &&
              interfaceModeOrder === 0 &&
              uiLanguageOrder === 0 &&
              sessionTabsOrder === 0
            )
          )
        ) return;
        latestGlobalSettingsChange = {
          ...((audioOrder > 0 ? change.integrationConnections : latestGlobalSettingsChange.integrationConnections)
            ? { integrationConnections: (audioOrder > 0 ? change.integrationConnections : latestGlobalSettingsChange.integrationConnections)! } : {}),
          defaultFollowUpBehavior: behaviorOrder > 0
            ? change.defaultFollowUpBehavior
            : latestGlobalSettingsChange.defaultFollowUpBehavior,
          defaultFollowUpBehaviorRevision: behaviorOrder > 0
            ? change.defaultFollowUpBehaviorRevision
            : latestGlobalSettingsChange.defaultFollowUpBehaviorRevision,
          showContextUsage: contextVisibilityOrder > 0
            ? change.showContextUsage
            : latestGlobalSettingsChange.showContextUsage,
          contextUsageVisibilityRevision: contextVisibilityOrder > 0
            ? change.contextUsageVisibilityRevision
            : latestGlobalSettingsChange.contextUsageVisibilityRevision,
          customInstructions: customInstructionsOrder > 0
            ? change.customInstructions
            : latestGlobalSettingsChange.customInstructions,
          customInstructionsRevision: customInstructionsOrder > 0
            ? change.customInstructionsRevision
            : latestGlobalSettingsChange.customInstructionsRevision,
          sessionTabs: sessionTabsOrder > 0
            ? change.sessionTabs
            : latestGlobalSettingsChange.sessionTabs,
          sessionTabsRevision: sessionTabsOrder > 0
            ? change.sessionTabsRevision
            : latestGlobalSettingsChange.sessionTabsRevision,
          interfaceMode: interfaceModeOrder > 0
            ? change.interfaceMode
            : latestGlobalSettingsChange.interfaceMode,
          interfaceModeRevision: interfaceModeOrder > 0
            ? change.interfaceModeRevision
            : latestGlobalSettingsChange.interfaceModeRevision,
          uiLanguage: uiLanguageOrder > 0
            ? change.uiLanguage
            : latestGlobalSettingsChange.uiLanguage,
          uiLanguageRevision: uiLanguageOrder > 0
            ? change.uiLanguageRevision
            : latestGlobalSettingsChange.uiLanguageRevision,
          networkProxy: networkProxyOrder > 0
            ? change.networkProxy
            : latestGlobalSettingsChange.networkProxy,
          networkProxyRevision: networkProxyOrder > 0
            ? change.networkProxyRevision
            : latestGlobalSettingsChange.networkProxyRevision,
          commandId: change.commandId,
        };
      } else {
        latestGlobalSettingsChange = change;
      }
      latestGlobalSettingsFromState = false;
      broadcastStateChange({
        type: "global_settings_changed",
        ...latestGlobalSettingsChange,
      });
    },
    publishProfileSettingsChange: (change) => {
      const sourceViewId = change.commandId === activeCommandId && activeCommandTerminal
        ? mutationViews.get(activeCommandTerminal) : undefined;
      const published = broadcastStateChange({
        type: "profile_settings_changed",
        commandId: change.commandId,
      }, sourceViewId);
      if (published?.type === "profile_settings_changed") {
        latestProfileSettingsChange = published;
        for (const [id, required] of viewStateRequirements) {
          if (id !== sourceViewId) required.global = published.bridgeStateRevision;
        }
      }
    },
    close: () => {
      if (closePromise) return closePromise;
      closing = true;
      for (const registration of appSandboxRegistrations.values()) registration.dispose();
      appSandboxRegistrations.clear();
      mediaDownloads.clear();
      const mutationTerminals = [...inFlightMutationHandlers];
      const pendingReads = [...readOnlyBuilds.entries()];
      const connectedClients = [...clients.keys()];
      clients.clear();
      sendStopTombstones.clear();
      retainedCommandIds.clear();
      for (const request of pendingRequestBodies) request.destroy();
      pendingRequestBodies.clear();
      pendingCommandConfirmation?.resolve(false);
      resolveAllConfirmations(false);
      for (const activeSend of activeSendsById.values()) {
        const closedError = new SteeringClosedError("Live Smith window closed.");
        activeSend.steering.close(closedError);
        activeSend.controller.abort(closedError);
      }
      for (const controller of activeAttachmentControllers.values()) {
        controller.abort(new Error("Live Smith window closed."));
      }
      activeCommandAbort?.abort(new Error("Live Smith window closed."));
      for (const [, read] of pendingReads) {
        read.controller.abort(new Error("Live Smith window closed."));
      }
      for (const [response] of pendingReads) response.destroy();
      for (const client of connectedClients) client.close();
      eventServer.close();

      closePromise = (async () => {
        const viewCleanup = await Promise.allSettled([options.closeView?.(), ...retiringViews,
          ...[...views.values()].map((view) => { retainView(view); return view.options.closeView?.(); }),
          appSandbox?.then((sandbox) => sandbox.close())]);
        views.clear();
        viewStateRequirements.clear();
        await Promise.allSettled([
          ...mutationTerminals,
          ...pendingReads.map(([, read]) => read.terminal),
        ]);
        await new Promise<void>((resolve, reject) => {
          server.close((error) => {
            if (error) reject(error);
            else resolve();
          });
          server.closeAllConnections();
        });
        const failure = viewCleanup.find(result => result.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
        if (viewRetirementErrors.length) throw viewRetirementErrors[0];
      })();
      return closePromise;
    },
  };
}

function bridgeBaseUrl(server: ReturnType<typeof createServer>): string {
  const address = server.address() as AddressInfo | null;
  if (!address) {
    throw new Error("Chat bridge has not started.");
  }
  return `http://127.0.0.1:${address.port}`;
}

function sendHtml(response: ServerResponse, html: string): void {
  if (response.writableEnded || response.destroyed) return;
  response.writeHead(200, {
    ...sensitiveResponseHeaders,
    "Content-Type": "text/html; charset=utf-8",
  });
  response.end(html);
}

function sendJson(
  response: ServerResponse,
  payload: unknown,
  status = 200,
): void {
  if (response.writableEnded || response.destroyed) return;
  response.writeHead(status, {
    ...sensitiveResponseHeaders,
    "Content-Type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(payload));
}

function safeAttachmentErrorMessage(
  error: unknown,
  commandOutcome: ChatBridgeCommandOutcome | undefined,
): string {
  if (commandOutcome === "unknown") {
    return error instanceof ChatBridgeCommandOutcomeUnknownError
      ? error.message
      : "The attachment changed, but its final state could not be confirmed.";
  }
  if (
    error instanceof ChatBridgeRequestValidationError ||
    error instanceof ChatBridgeRequestTimeoutError ||
    error instanceof ChatBridgeAttachmentValidationError ||
    error instanceof ChatBridgeResourceNotFoundError ||
    error instanceof ChatBridgeConflictError ||
    error instanceof ChatBridgePayloadTooLargeError
  ) {
    return error.message;
  }
  return "The attachment operation could not be completed.";
}

function safeSkillErrorMessage(
  error: unknown,
  commandOutcome: ChatBridgeCommandOutcome | undefined,
): string {
  if (commandOutcome === "unknown") {
    return error instanceof ChatBridgeCommandOutcomeUnknownError
      ? error.message
      : "The Skill catalog changed, but its final state could not be confirmed.";
  }
  if (
    error instanceof ChatBridgeRequestValidationError ||
    error instanceof ChatBridgeRequestTimeoutError ||
    error instanceof ChatBridgeSkillValidationError ||
    error instanceof ChatBridgeResourceNotFoundError ||
    error instanceof ChatBridgeConflictError ||
    error instanceof ChatBridgePayloadTooLargeError
  ) {
    return error.message;
  }
  return "The Skill operation could not be completed.";
}

function safePluginErrorMessage(
  error: unknown,
  commandOutcome: ChatBridgeCommandOutcome | undefined,
): string {
  if (commandOutcome === "unknown") {
    return error instanceof ChatBridgeCommandOutcomeUnknownError
      ? error.message
      : "The Plugin catalog changed, but its final state could not be confirmed.";
  }
  if (
    error instanceof ChatBridgeRequestValidationError ||
    error instanceof ChatBridgeRequestTimeoutError ||
    error instanceof ChatBridgePluginValidationError ||
    error instanceof ChatBridgeResourceNotFoundError ||
    error instanceof ChatBridgeConflictError ||
    error instanceof ChatBridgePayloadTooLargeError
  ) return error.message;
  return "The Plugin operation could not be completed.";
}

function throwIfBridgeAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  throw "reason" in signal ? signal.reason : new Error("Operation was aborted.");
}

function isSessionCommand(input: ChatBridgeCommandInput): boolean {
  return input.kind === "new_session" ||
    input.kind === "compact_session" ||
    input.kind === "select_session" ||
    input.kind === "restore_session" ||
    input.kind === "delete_session" ||
    input.kind === "rename_session" ||
    input.kind === "archive_session" ||
    input.kind === "unarchive_session" ||
    input.kind === "set_session_approval_mode" ||
    input.kind === "set_session_edit_scopes" ||
    input.kind === "set_session_creative_brief" ||
    input.kind === "set_session_model_selection" ||
    input.kind === "load_session_model_capabilities" ||
    input.kind === "load_session_tools" ||
    input.kind === "run_plugin_tool" || input.kind === "run_audio_tool" ||
    input.kind === "export_artifact" || input.kind === "attach_artifact" ||
    input.kind === "open_attachment" || input.kind === "open_tool" || input.kind === "open_score" ||
    input.kind === "import_midi_artifact" ||
    input.kind === "select_artifact" || input.kind === "delete_artifact" ||
    input.kind === "capture_device_parameters" || input.kind === "apply_device_parameters" ||
    input.kind === "restore_device_parameters" || input.kind === "keep_device_parameters" ||
    input.kind === "set_session_skills" || input.kind === "remove_session_skill";
}

function isCommandAllowedDuringSend(input: ChatBridgeCommandInput): boolean {
  return isSessionCommand(input) || input.kind === "save_global_settings";
}
