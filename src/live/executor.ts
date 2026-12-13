import { clipMusicMatches } from "../score/clip-note-values.js";
import { UnconfirmedLiveMutationError } from "../agent/recovery-contract.js";
import { midiClipGeometryKey, midiClipMarkersCoverSection } from "./midi-clip-timing.js";
import { executeScoreClipEdit, type ScoreClipEditOutcome } from "./score-edit.js";
import {
  AudioClip,
  AudioTrack,
  DrumChain,
  DrumRack,
  MidiClip,
  MidiTrack,
  RackDevice,
  Simpler,
  WarpMode,
  type Clip,
  type ClipSlot,
  type Scene,
  type TakeLane,
  type Track,
  type ExtensionContext,
  type NoteDescription,
} from "@ableton-extensions/sdk";

import {
  summarizeAgentAction,
  type AgentAction,
  type AgentPlan,
  type AgentPlanTarget,
  type ObservationTrackSelector,
} from "../agent/actions.js";
import { throwIfAborted } from "../runtime/host.js";
import {
  assertParameterValueInObservedRange,
  findExactParameterMatch,
} from "./parameter-match.js";
import {
  devicePathLabel,
  resolveDevicePath,
  resolveDeviceTarget,
  resolveRackChainTarget,
  resolveRackDeviceTarget,
} from "./device-tree.js";
import {
  assertArrangementRangeAvailable,
  sameHostObject,
  equalsLoose,
  findReusableMidiClip,
  resolveArrangementClip,
  resolveClipLocator,
  resolveCuePoint,
  resolveMidiTrack,
  resolveScene,
  resolveSessionClip,
  resolveTakeLane,
  resolveChainMixerParameter,
  resolveTrackMixerParameter,
  resolveTrack,
  songTrackEntryForTrack,
} from "./resolve.js";
import { resolveSampleSource } from "./sample-source.js";
import type { LiveTarget } from "./target.js";
import { DeviceParameterWriteError, executeParameterWrites, parameterHandleId, type ParameterWriteHooks } from "./device-parameters.js";
import { calculateMidiNoteEdit, midiNotesEqual } from "./midi-transform.js";
import {
  bindAgentPlanTargets,
  liveActionIdentityKeys,
  requireBoundTrack,
  sessionAudioClipCanBeReused,
  sessionMidiClipCanBeReused,
  type AgentPlanBindings,
  type BoundActionObjects,
  type NonRegularTrackIdentity,
} from "./action-bindings.js";

type Api = ExtensionContext<"1.0.0">;

export interface MidiCreationHooks {
  before(actionIndex: number, kind: 'track'|'clip'): Promise<void>;
  /** Synchronous witness immediately before the SDK call for an empty MIDI destination. */
  started?(actionIndex: number, kind: 'track'|'clip'): void;
  created(actionIndex: number, object: MidiTrack<'1.0.0'>|MidiClip<'1.0.0'>): Promise<void>;
}

export interface SceneCreationHooks {
  before(): Promise<void>;
  started(): void;
  created(scene: Scene<"1.0.0">): Promise<void>;
}

export interface AgentPlanExecutionOutcome {
  results: string[];
  mutationCount: number;
  scoreEdits?: ScoreClipEditOutcome[];
}

interface NoMutationActionOutcome {
  result: string;
  mutated: false;
}
interface ScoreEditActionOutcome { result: string; mutated: boolean; scoreEdit: ScoreClipEditOutcome }

export async function executeAgentPlan(
  context: Api,
  plan: AgentPlan,
  target: LiveTarget,
  signal?: AbortSignal,
  initialBindings?: AgentPlanBindings,
): Promise<string[]> {
  return (await executeAgentPlanWithProgress(
    context,
    plan,
    target,
    signal,
    initialBindings,
  )).results;
}

export async function executeAgentPlanWithProgress(
  context: Api,
  plan: AgentPlan,
  target: LiveTarget,
  signal?: AbortSignal,
  initialBindings?: AgentPlanBindings,
  beforeAction?: (actionIndex: number, action: AgentAction) => void,
  parameterWrites?: ParameterWriteHooks,
  createdCue?: (id: bigint) => Promise<void>,
  midiCreation?: MidiCreationHooks,
  sceneCreation?: SceneCreationHooks,
): Promise<AgentPlanExecutionOutcome> {
  const bindings = initialBindings ?? bindAgentPlanTargets(context, plan, target);
  const results: string[] = [];
  const scoreEdits: ScoreClipEditOutcome[] = [];
  let mutationCount = 0;
  const completedActionKeys: string[][] = [];
  const tracks = new Map(bindings.tracks);
  const writtenParameterValues = plan.actions.some((action) => action.type === "set_device_parameters") ? new Map<string, number>() : undefined;

  for (const [actionIndex, action] of plan.actions.entries()) {
    const identityTrack = trackForActionIdentity(
      context,
      action,
      actionIndex,
      target,
      tracks,
      bindings.actionTracks,
    );
    const declaredTarget = planTargetForAction(plan, action);
    const recoveryTrackName = trackNameBeforeAction(
      action,
      identityTrack,
      target,
      declaredTarget,
    );
    const recoveryTrackSelector = declaredTrackSelectorForRecovery(
      declaredTarget,
      recoveryTrackName,
    );
    let currentActionKeys: string[] | undefined;
    try {
      throwIfAborted(signal);
      currentActionKeys = liveActionIdentityKeys(
        action,
        identityTrack,
        [],
        nonRegularIdentityForAction(plan, action),
      );
      beforeAction?.(actionIndex, action);
      const result = await executeAction(
        context,
        action,
        actionIndex,
        target,
        tracks,
        bindings.actionTracks,
        bindings.actionObjects,
        signal,
        () => beforeAction?.(actionIndex, action),
        parameterWrites,
        writtenParameterValues,
        createdCue,
        midiCreation,
        sceneCreation,
      );
      results.push(typeof result === "string" ? result : result.result);
      if (typeof result !== "string" && "scoreEdit" in result) scoreEdits.push(result.scoreEdit);
      if (typeof result === "string" ? true : result.mutated) mutationCount += 1;
      completedActionKeys.push(currentActionKeys);
    } catch (error) {
      const currentIdentityTrack = action.type === "delete_track"
        ? undefined
        : identityTrack ?? trackForActionIdentity(
            context,
            action,
            actionIndex,
            target,
            tracks,
            bindings.actionTracks,
          );
      const failedTrackName = trackNameAfterFailure(
        currentIdentityTrack,
        recoveryTrackName,
      );
      const failedTrackSelector = trackSelectorAfterFailure(
        context,
        currentIdentityTrack,
        declaredTarget,
        recoveryTrackSelector,
      );
      if (error instanceof AgentPlanExecutionError) {
        const completedCurrentActionKeys = error.completedActionKeys.length
          ? error.completedActionKeys
          : error.completedResults.length
            ? [currentActionKeys ?? liveActionIdentityKeys(
              action,
              identityTrack,
              [],
              nonRegularIdentityForAction(plan, action),
            )]
            : [];
        throw new AgentPlanExecutionError(
          [...results, ...error.completedResults],
          error.cause,
          error.failedActionIndex ?? actionIndex,
          error.failedAction ?? action,
          error.failedTrackName ?? failedTrackName,
          [...completedActionKeys, ...completedCurrentActionKeys],
          mutationCount + error.completedMutationCount,
          error.failedTrackSelector !== undefined
            ? error.failedTrackSelector
            : failedTrackSelector,
          results.length + error.completedActionCount,
        );
      }
      throw new AgentPlanExecutionError(
        results,
        error,
        actionIndex,
        action,
        failedTrackName,
        completedActionKeys,
        mutationCount,
        failedTrackSelector,
        results.length,
      );
    }
  }

  return { results, mutationCount, ...(scoreEdits.length ? { scoreEdits } : {}) };
}

export class AgentPlanExecutionError extends Error {
  constructor(
    readonly completedResults: string[],
    readonly cause: unknown,
    readonly failedActionIndex?: number,
    readonly failedAction?: AgentAction,
    readonly failedTrackName?: string,
    readonly completedActionKeys: readonly (readonly string[])[] = [],
    readonly completedMutationCount: number = completedResults.length,
    readonly failedTrackSelector?: ObservationTrackSelector | null,
    readonly completedActionCount: number = 0,
  ) {
    super([
      completedResults.length
        ? `Plan failed after ${completedResults.length} completed operation(s).`
        : "Plan failed before completing any operations.",
      ...completedResults.map((result) => `Completed: ${result}`),
      failedActionIndex !== undefined && failedAction
        ? `Failed action ${failedActionIndex + 1}: ${summarizeAgentAction(failedAction)}`
        : "",
      errorMessage(cause),
    ].filter(Boolean).join(" "));
  }
}

function trackForActionIdentity(
  context: Api,
  action: AgentAction,
  actionIndex: number,
  target: LiveTarget,
  tracks: ReadonlyMap<string, Track<"1.0.0">>,
  actionTracks: ReadonlyMap<number, Track<"1.0.0">>,
): Track<"1.0.0"> | undefined {
  try {
    if (
      (action.type === "create_midi_track" || action.type === "create_audio_track") &&
      action.ref
    ) {
      return tracks.get(action.ref) ?? actionTracks.get(actionIndex);
    }
    if ("trackRef" in action && action.trackRef) {
      return tracks.get(action.trackRef);
    }
    const boundTrack = actionTracks.get(actionIndex);
    if (boundTrack) return boundTrack;
    if ("trackName" in action) {
      return resolveTrack(context, action.trackName, target, false);
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function trackNameBeforeAction(
  action: AgentAction,
  track: Track<"1.0.0"> | undefined,
  target: LiveTarget,
  declaredTarget: AgentPlanTarget | undefined,
): string | undefined {
  if ("trackName" in action && action.trackName) return action.trackName;
  if (declaredTarget?.trackName) return declaredTarget.trackName;
  try {
    return track?.name ?? target.track?.name;
  } catch {
    return undefined;
  }
}

function declaredTrackSelectorForRecovery(
  declaredTarget: AgentPlanTarget | undefined,
  trackName: string | undefined,
): ObservationTrackSelector | undefined {
  if (declaredTarget) return { ...declaredTarget };
  return trackName ? { trackName } : undefined;
}

function trackNameAfterFailure(
  track: Track<"1.0.0"> | undefined,
  fallback: string | undefined,
): string | undefined {
  try {
    return track?.name ?? fallback;
  } catch {
    return fallback;
  }
}

function trackSelectorAfterFailure(
  context: Api,
  track: Track<"1.0.0"> | undefined,
  declaredTarget: AgentPlanTarget | undefined,
  fallback: ObservationTrackSelector | null | undefined,
): ObservationTrackSelector | null | undefined {
  try {
    const current = trackSelectorForTrack(context, track, declaredTarget);
    return current === undefined ? fallback : current;
  } catch {
    return fallback;
  }
}

function trackSelectorForTrack(
  context: Api,
  track: Track<"1.0.0"> | undefined,
  declaredTarget: AgentPlanTarget | undefined,
): ObservationTrackSelector | null | undefined {
  if (!track) return declaredTarget?.trackRole ? null : undefined;
  const entry = songTrackEntryForTrack(context.application.song, track);
  if (declaredTarget?.trackRole === "return") {
    if (entry?.role !== "return" || entry.index !== declaredTarget.trackIndex) {
      return null;
    }
    return {
      trackRole: "return",
      trackIndex: declaredTarget.trackIndex,
      trackName: track.name,
    };
  }
  if (declaredTarget?.trackRole === "main") {
    if (entry?.role !== "main") return null;
    return {
      trackRole: "main",
      trackName: track.name,
    };
  }
  if (entry?.role === "return") {
    return {
      trackRole: "return",
      trackIndex: entry.index,
      trackName: track.name,
    };
  }
  if (entry?.role === "main") return { trackRole: "main", trackName: track.name };
  return { trackName: track.name };
}

function planTargetForAction(
  plan: AgentPlan,
  action: AgentAction,
): AgentPlanTarget | undefined {
  return "trackRef" in action && action.trackRef
    ? plan.targets?.[action.trackRef]
    : undefined;
}

function nonRegularIdentityForAction(
  plan: AgentPlan,
  action: AgentAction,
): NonRegularTrackIdentity | undefined {
  const target = planTargetForAction(plan, action);
  if (target?.trackRole === "return") {
    return { role: "return" };
  }
  return target?.trackRole === "main" ? { role: "main" } : undefined;
}

async function executeAction(
  context: Api,
  action: AgentAction,
  actionIndex: number,
  target: LiveTarget,
  tracks: Map<string, Track<"1.0.0">>,
  actionTracks: ReadonlyMap<number, Track<"1.0.0">>,
  actionObjects: ReadonlyMap<number, BoundActionObjects>,
  signal?: AbortSignal,
  assertActionCurrent?: () => void,
  parameterWrites?: ParameterWriteHooks,
  writtenParameterValues?: Map<string, number>,
  createdCue?: (id: bigint) => Promise<void>,
  midiCreation?: MidiCreationHooks,
  sceneCreation?: SceneCreationHooks,
): Promise<string | NoMutationActionOutcome | ScoreEditActionOutcome> {
  const bound = actionObjects.get(actionIndex);
  switch (action.type) {
    case "edit_midi_clip_notes": {
      const scoreEdit = executeScoreClipEdit(context, action, bound?.scoreEdit, signal, assertActionCurrent);
      return { result: `${scoreEdit.mutated ? "Edited" : "Kept"} MIDI Clip "${scoreEdit.snapshot.clipName}" on track "${scoreEdit.snapshot.trackName}" (${action.changes.length} note changes).`, mutated: scoreEdit.mutated, scoreEdit };
    }
    case "create_midi_track": {
      if (midiCreation) { await midiCreation.before(actionIndex, "track"); throwIfAborted(signal); assertActionCurrent?.(); }
      const track = await context.application.song.createMidiTrack();
      if (midiCreation) { await midiCreation.created(actionIndex, track); throwIfAborted(signal); assertActionCurrent?.(); }
      if (action.ref) tracks.set(action.ref, track);
      const createdName = safeObjectName(track, "unnamed MIDI track");
      if (action.name) {
        try {
          track.name = action.name;
        } catch (error) {
          throw new AgentPlanExecutionError(
            [`Created MIDI track "${createdName}" without applying requested name "${action.name}".`],
            error,
          );
        }
      }
      return `Created MIDI track "${safeObjectName(track, createdName)}".`;
    }
    case "create_audio_track": {
      const track = await context.application.song.createAudioTrack();
      if (action.ref) tracks.set(action.ref, track);
      const createdName = safeObjectName(track, "unnamed audio track");
      if (action.name) {
        try {
          track.name = action.name;
        } catch (error) {
          throw new AgentPlanExecutionError(
            [`Created audio track "${createdName}" without applying requested name "${action.name}".`],
            error,
          );
        }
      }
      return `Created audio track "${safeObjectName(track, createdName)}".`;
    }
    case "create_scene": {
      if (sceneCreation) {
        await sceneCreation.before();
        throwIfAborted(signal);
        assertActionCurrent?.();
      }
      const song = context.application.song;
      sceneCreation?.started();
      const scene = await song.createScene(action.index ?? -1);
      if (sceneCreation) {
        try {
          await sceneCreation.created(scene);
          throwIfAborted(signal);
          assertActionCurrent?.();
        } catch (error) {
          throw new AgentPlanExecutionError([`Created scene "${safeObjectName(scene, "unnamed scene")}".`], error);
        }
      }
      const createdName = safeObjectName(scene, "unnamed scene");
      if (action.name) {
        try {
          scene.name = action.name;
        } catch (error) {
          throw new AgentPlanExecutionError(
            [`Created scene "${createdName}" without applying requested name "${action.name}".`],
            error,
          );
        }
      }
      return `Created scene "${safeObjectName(scene, createdName)}".`;
    }
    case "rename_scene": {
      const scene = bound?.scene ?? resolveScene(
        context.application.song,
        action.sceneIndex,
        action.sceneName,
      );
      const oldName = scene.name;
      if (oldName === action.newName) {
        return noMutation(
          `Kept Session View Scene ${action.sceneIndex} named "${oldName}" because it already matches.`,
        );
      }
      scene.name = action.newName;
      return `Renamed Scene ${action.sceneIndex} from "${oldName}" to "${scene.name}".`;
    }
    case "duplicate_scene": {
      const scene = bound?.scene ?? resolveScene(
        context.application.song,
        action.sceneIndex,
        action.sceneName,
      );
      const duplicate = await context.application.song.duplicateScene(scene);
      return `Duplicated Scene ${action.sceneIndex} "${scene.name}" as "${duplicate.name}".`;
    }
    case "delete_scene": {
      const scene = bound?.scene ?? resolveScene(
        context.application.song,
        action.sceneIndex,
        action.sceneName,
      );
      const name = scene.name;
      await context.application.song.deleteScene(scene);
      return `Deleted Scene ${action.sceneIndex} "${name}".`;
    }
    case "create_cue_point": {
      const cuePoint = await context.application.song.createCuePoint(action.timeBeat);
      if (createdCue) {
        await createdCue(cuePoint.handle.id);
        throwIfAborted(signal);
        assertActionCurrent?.();
      }
      const createdName = safeObjectName(cuePoint, "unnamed Cue Point");
      if (action.name) {
        try {
          cuePoint.name = action.name;
        } catch (error) {
          throw new AgentPlanExecutionError(
            [
              `Created Cue Point "${createdName}" at beat ${action.timeBeat} without applying requested name "${action.name}".`,
            ],
            error,
          );
        }
      }
      return `Created Cue Point "${safeObjectName(cuePoint, createdName)}" at beat ${action.timeBeat}.`;
    }
    case "rename_cue_point": {
      const cuePoint = bound?.cuePoint ?? resolveCuePoint(
        context.application.song,
        action.timeBeat,
        action.cueName,
      );
      const oldName = cuePoint.name;
      if (oldName === action.newName) {
        return noMutation(
          `Kept Cue Point "${oldName}" at beat ${action.timeBeat} because it already matches.`,
        );
      }
      cuePoint.name = action.newName;
      return `Renamed Cue Point "${oldName}" at beat ${action.timeBeat} to "${cuePoint.name}".`;
    }
    case "delete_cue_point": {
      const cuePoint = bound?.cuePoint ?? resolveCuePoint(
        context.application.song,
        action.timeBeat,
        action.cueName,
      );
      const name = cuePoint.name;
      await context.application.song.deleteCuePoint(cuePoint);
      return `Deleted Cue Point "${name}" at beat ${action.timeBeat}.`;
    }
    case "create_midi_clip": {
      const track = midiTrackForAction(
        context,
        action,
        actionIndex,
        target,
        tracks,
        actionTracks,
      );
      const lane = action.laneIndex === undefined
        ? undefined
        : bound?.takeLane ?? resolveTakeLane(
            track,
            action.laneIndex,
            action.laneName,
          );
      const location = arrangementClipLocation(track, lane, action.laneIndex);
      if (action.requireEmpty) {
        return createMidiClipInEmptyRange(
          context, track, lane, action, actionIndex, location, signal, assertActionCurrent, midiCreation,
        );
      }
      if (action.name) {
        const existing = bound?.clip instanceof MidiClip
          ? bound.clip
          : findReusableMidiClip(
              lane?.clips ?? track.arrangementClips,
              action.name,
              action.startBeat,
              action.durationBeats,
            );
        if (existing) {
          if (midiNotesEqual(existing.notes, action.notes)) {
            return noMutation(
              `Kept existing MIDI clip "${existing.name}" ${location} because its notes already match.`,
            );
          }
          existing.notes = action.notes;
          return `Updated existing MIDI clip "${existing.name}" ${location} with ${action.notes.length} notes.`;
        }
      }
      if (midiCreation) { await midiCreation.before(actionIndex, "clip"); throwIfAborted(signal); assertActionCurrent?.(); }
      const clip = await (lane ?? track).createMidiClip(
        action.startBeat,
        action.durationBeats,
      );
      if (midiCreation) { await midiCreation.created(actionIndex, clip); throwIfAborted(signal); assertActionCurrent?.(); }
      const createdName = safeObjectName(clip, "unnamed MIDI clip");
      if (action.name) {
        try {
          clip.name = action.name;
        } catch (error) {
          throw new AgentPlanExecutionError(
            [createdMidiClipResult(createdName, location, action.startBeat, action.durationBeats, `without applying requested name "${action.name}"`)],
            error,
          );
        }
      }
      const configuredName = safeObjectName(clip, createdName);
      const hasReusableName = action.name !== undefined &&
        equalsLoose(configuredName, action.name);
      try {
        clip.notes = action.notes;
      } catch (error) {
        throw new AgentPlanExecutionError(
          [createdMidiClipResult(configuredName, location, action.startBeat, action.durationBeats, "without applying requested notes")],
          error,
          undefined,
          undefined,
          undefined,
          hasReusableName
            ? [["live-action-step:retryable-named-midi-create"]]
            : [],
          action.name ? 2 : 1,
        );
      }
      return `Created MIDI clip "${configuredName}" ${location} with ${action.notes.length} notes.`;
    }
    case "create_session_midi_clip": {
      const track = midiTrackForAction(
        context,
        action,
        actionIndex,
        target,
        tracks,
        actionTracks,
      );
      const slot = bound?.slot ?? requireSessionSlot(track, action.slotIndex);
      return createSessionMidiClip(
        track,
        slot,
        action,
        actionIndex,
        signal,
        assertActionCurrent,
        midiCreation,
      );
    }
    case "replace_midi_clip_segment": {
      const track = midiTrackForAction(
        context,
        action,
        actionIndex,
        target,
        tracks,
        actionTracks,
      );
      const resolvedClip = bound?.clip ?? resolveArrangementClip(
        track,
        action.startBeat,
        action.clipName,
      );
      if (!(resolvedClip instanceof MidiClip)) {
        throw new Error(
          `Clip "${resolvedClip.name}" on track "${track.name}" is not a MIDI clip.`,
        );
      }
      const segmentEnd = action.segmentStartTime + action.segmentDurationBeats;
      const edited = calculateMidiNoteEdit(resolvedClip, action);
      if (!edited.changed) {
        return noMutation(
          `Kept source beats ${action.segmentStartTime}-${segmentEnd} in MIDI clip "${resolvedClip.name}" on track "${track.name}" because the resulting notes already match.`,
        );
      }
      resolvedClip.notes = edited.notes;
      return `Replaced source beats ${action.segmentStartTime}-${segmentEnd} in MIDI clip "${resolvedClip.name}" on track "${track.name}": removed ${edited.removedNoteCount} notes, added ${action.notes.length}, final ${edited.notes.length} notes.`;
    }
    case "transpose_midi_notes":
    case "quantize_midi_notes":
    case "scale_midi_velocity":
    case "shift_midi_notes": {
      const track = midiTrackForAction(
        context,
        action,
        actionIndex,
        target,
        tracks,
        actionTracks,
      );
      const clip = bound?.clip
        ? requireBoundMidiClipAtLocator(track, action, bound.clip)
        : resolveClipLocator(track, action);
      if (!(clip instanceof MidiClip)) {
        throw new Error(
          `Clip "${clip.name}" on track "${track.name}" is not a MIDI clip.`,
        );
      }
      const edited = calculateMidiNoteEdit(clip, action);
      if (!edited.changed) {
        return noMutation(
          `Kept MIDI clip "${clip.name}" on track "${track.name}" because the transform produced no note changes.`,
        );
      }
      clip.notes = edited.notes;
      return `${midiTransformResult(action)} in MIDI clip "${clip.name}" on track "${track.name}" (${edited.notes.length} notes).`;
    }
    case "insert_device": {
      const track = trackForAction(context, action, actionIndex, target, tracks, actionTracks);
      const index = action.index ?? track.devices.length;
      const device = await track.insertDevice(action.deviceName, index);
      return `Inserted "${device.name}" on track "${track.name}".`;
    }
    case "insert_chain_device": {
      const track = trackForAction(context, action, actionIndex, target, tracks, actionTracks);
      const current = bound?.deviceTarget && bound.chain
        ? { rackTarget: bound.deviceTarget, chain: bound.chain }
        : resolveRackChainTarget(
            track,
            target,
            action.rackName,
            action.rackPath,
            action.chainIndex,
          );
      if (!(current.rackTarget.device instanceof RackDevice)) {
        throw new Error(`Device "${current.rackTarget.device.name}" is not a Rack device.`);
      }
      const chain = current.chain;
      const index = action.index ?? chain.devices.length;
      if (index > chain.devices.length) {
        throw new Error(
          `Chain ${action.chainIndex} in Rack "${current.rackTarget.device.name}" has ${chain.devices.length} devices; insertion index ${index} is out of range.`,
        );
      }
      const device = await chain.insertDevice(action.deviceName, index);
      return `Inserted "${device.name}" in chain ${action.chainIndex} of Rack "${current.rackTarget.device.name}" on track "${track.name}".`;
    }
    case "create_rack_chain": {
      const track = trackForAction(context, action, actionIndex, target, tracks, actionTracks);
      const resolved = bound?.deviceTarget ?? resolveRackDeviceTarget(
        track,
        target,
        action.rackName,
        action.rackPath,
      );
      if (!(resolved.device instanceof RackDevice)) {
        throw new Error(`Device "${resolved.device.name}" is not a Rack device.`);
      }
      if (resolved.device instanceof DrumRack) {
        throw new Error(
          `Rack "${resolved.device.name}" is a Drum Rack. Use configure_drum_pad so the receiving note and partial completion are explicit.`,
        );
      }
      const trackName = track.name;
      const rackName = resolved.device.name;
      const chainIndex = resolved.device.chains.length;
      await resolved.device.insertChain(chainIndex);
      return `Appended an empty Chain ${chainIndex} to Rack "${rackName}" on track "${trackName}".`;
    }
    case "set_device_parameters": {
      const track = trackForAction(context, action, actionIndex, target, tracks, actionTracks);
      const resolved = bound?.deviceTarget ?? resolveDeviceTarget(track, target, action.deviceName, action.devicePath, action.deviceIndex);
      const deviceId = parameterHandleId(resolved.device);
      const expected = bound?.parameterValues?.map((parameter) => {
        const value = writtenParameterValues?.get(JSON.stringify([deviceId, parameter.handleId]));
        return value === undefined ? parameter : { ...parameter, value };
      });
      try {
        const outcome = await executeParameterWrites(resolved.device, action.values, { ...parameterWrites, ...(signal ? { signal } : {}),
          ...(expected ? { expected } : {}), afterWrite: async (index, value) => {
            const parameter = resolved.device.parameters[action.values[index]!.parameterIndex]!;
            writtenParameterValues?.set(JSON.stringify([deviceId, parameterHandleId(parameter)]), value);
            await parameterWrites?.afterWrite?.(index, value);
          }, assertCurrent: () => {
          assertActionCurrent?.();
          if (!songTrackEntryForTrack(context.application.song, track) ||
              parameterHandleId(resolveDeviceTarget(track, target, action.deviceName, resolved.path).device) !== deviceId) throw new Error("The parameter destination changed during application.");
        } });
        return outcome.mutationCount ? outcome.results.join(" ") : noMutation(`Kept ${action.values.length} parameters on "${resolved.device.name}" because they already match.`);
      } catch (error) {
        if (error instanceof DeviceParameterWriteError) throw new AgentPlanExecutionError(error.completed, error.cause,
          actionIndex, action, track.name, [], error.writesStarted, undefined, 0);
        throw error;
      }
    }
    case "set_device_parameter": {
      const track = trackForAction(context, action, actionIndex, target, tracks, actionTracks);
      const resolved = bound?.deviceTarget ?? resolveDeviceTarget(
        track,
        target,
        action.deviceName,
        action.devicePath,
        action.deviceIndex,
      );
      const device = resolved.device;
      const parameter = findExactParameterMatch(action.parameterName, device.parameters);
      if (!parameter) {
        const available = device.parameters.map((item) => item.name).join(", ");
        throw new Error(
          `Could not find parameter "${action.parameterName}" on device "${device.name}". Available parameters: ${available}`,
        );
      }
      assertParameterValueInObservedRange(
        action.value,
        parameter,
        `on device "${device.name}"`,
      );
      if (sameNumericValue(await parameter.getValue(), action.value)) {
        return noMutation(
          `Kept "${parameter.name}" on "${device.name}" at ${devicePathLabel(resolved.path)} in track "${track.name}" at ${action.value} because it already matches.`,
        );
      }
      await parameter.setValue(action.value);
      if (writtenParameterValues) {
        try {
          const value = await parameter.getValue();
          if (!Number.isFinite(value)) throw new Error("The parameter readback is unavailable.");
          writtenParameterValues.set(JSON.stringify([parameterHandleId(device), parameterHandleId(parameter)]), value);
        } catch (error) {
          throw new AgentPlanExecutionError([`Wrote "${parameter.name}" on "${device.name}"; its resulting value could not be verified.`], error,
            actionIndex, action, track.name, [], 1, undefined, 0);
        }
      }
      return `Set "${parameter.name}" on "${device.name}" at ${devicePathLabel(resolved.path)} in track "${track.name}" to ${action.value}.`;
    }
    case "duplicate_device": {
      const track = trackForAction(context, action, actionIndex, target, tracks, actionTracks);
      const resolved = bound?.deviceTarget ?? resolveDeviceTarget(
        track,
        target,
        action.deviceName,
        action.devicePath,
        action.deviceIndex,
      );
      const duplicate = await resolved.parent.duplicateDevice(resolved.device);
      return `Duplicated device "${resolved.device.name}" at ${devicePathLabel(resolved.path)} in track "${track.name}" as "${duplicate.name}".`;
    }
    case "delete_device": {
      const track = trackForAction(context, action, actionIndex, target, tracks, actionTracks);
      const resolved = bound?.deviceTarget ?? resolveDeviceTarget(
        track,
        target,
        action.deviceName,
        action.devicePath,
        action.deviceIndex,
      );
      const name = resolved.device.name;
      await resolved.parent.deleteDevice(resolved.device);
      return `Deleted device "${name}" at ${devicePathLabel(resolved.path)} from track "${track.name}".`;
    }
    case "replace_simpler_sample": {
      const track = trackForAction(context, action, actionIndex, target, tracks, actionTracks);
      const resolved = bound?.deviceTarget ?? resolveDeviceTarget(
        track,
        target,
        action.simplerName,
        action.simplerPath,
      );
      if (!(resolved.device instanceof Simpler)) {
        throw new Error(`Device "${resolved.device.name}" is not Simpler.`);
      }
      const simpler = resolved.device;
      const source = bound?.sampleSource ?? resolveSampleSource(context, action.source, target);
      if (simpler.sample?.filePath === source.filePath) {
        return noMutation(
          `Reused sample "${source.label}" in Simpler "${simpler.name}" on track "${track.name}".`,
        );
      }
      try {
        await simpler.replaceSample(source.filePath);
      } catch (error) {
        throw sanitizeSampleError(error, source.filePath);
      }
      return `Loaded sample "${source.label}" into Simpler "${simpler.name}" on track "${track.name}".`;
    }
    case "configure_drum_pad": {
      const track = trackForAction(context, action, actionIndex, target, tracks, actionTracks);
      const resolved = bound?.deviceTarget ?? resolveDeviceTarget(
        track,
        target,
        action.rackName,
        action.rackPath,
      );
      if (!(resolved.device instanceof DrumRack)) {
        throw new Error(`Device "${resolved.device.name}" is not a Drum Rack.`);
      }
      const rack = resolved.device;
      const source = bound?.sampleSource ?? resolveSampleSource(context, action.source, target);
      return configureDrumPad(
        track,
        rack,
        action.receivingNote,
        source.filePath,
        source.label,
        action.mode,
        action.simplerPath,
        bound?.secondaryDeviceTarget,
      );
    }
    case "create_arrangement_audio_clip": {
      const track = audioTrackForAction(
        context,
        action,
        actionIndex,
        target,
        tracks,
        actionTracks,
      );
      const source = bound?.sampleSource ?? resolveSampleSource(context, action.source, target);
      const lane = action.laneIndex === undefined
        ? undefined
        : bound?.takeLane ?? resolveTakeLane(
            track,
            action.laneIndex,
            action.laneName,
          );
      const location = arrangementClipLocation(track, lane, action.laneIndex);
      let clip: AudioClip<"1.0.0">;
      try {
        clip = await (lane ?? track).createAudioClip({
          filePath: source.filePath,
          startTime: action.startBeat,
          ...(action.durationBeats === undefined
            ? {}
            : { duration: action.durationBeats }),
          ...(action.isWarped === undefined ? {} : { isWarped: action.isWarped }),
          ...(action.loopSettings === undefined
            ? {}
            : { loopSettings: action.loopSettings }),
        });
      } catch (error) {
        throw sanitizeSampleError(error, source.filePath);
      }
      const createdName = safeObjectName(clip, "unnamed audio clip");
      if (action.name) {
        try {
          clip.name = action.name;
        } catch (error) {
          throw new AgentPlanExecutionError(
            [
              `Created ${lane ? "Take Lane" : "arrangement"} audio clip "${createdName}" ${location} at beat ${action.startBeat} without applying requested name "${action.name}".`,
            ],
            error,
          );
        }
      }
      return `Created ${lane ? "Take Lane" : "arrangement"} audio clip "${safeObjectName(clip, createdName)}" from "${source.label}" ${location} at beat ${action.startBeat}.`;
    }
    case "create_session_audio_clip": {
      const track = audioTrackForAction(
        context,
        action,
        actionIndex,
        target,
        tracks,
        actionTracks,
      );
      const slot = bound?.slot ?? requireSessionSlot(track, action.slotIndex);
      const source = bound?.sampleSource ?? resolveSampleSource(context, action.source, target);
      return createSessionAudioClip(
        track,
        slot,
        action.slotIndex,
        source.filePath,
        source.label,
        action.name,
        action.isWarped,
        action.loopSettings,
      );
    }
    case "set_tempo": {
      if (sameNumericValue(context.application.song.tempo, action.tempo)) {
        return noMutation(`Kept tempo at ${action.tempo} BPM because it already matches.`);
      }
      context.application.song.tempo = action.tempo;
      return `Set tempo to ${action.tempo} BPM.`;
    }
    case "rename_track": {
      const track = trackForAction(context, action, actionIndex, target, tracks, actionTracks);
      const oldName = track.name;
      if (oldName === action.newName) {
        return noMutation(
          `Kept track "${oldName}" named "${action.newName}" because it already matches.`,
        );
      }
      track.name = action.newName;
      return `Renamed track "${oldName}" to "${track.name}".`;
    }
    case "delete_track": {
      const track = trackForAction(context, action, actionIndex, target, tracks, actionTracks);
      const name = track.name;
      await context.application.song.deleteTrack(track);
      return `Deleted track "${name}".`;
    }
    case "duplicate_track": {
      const track = trackForAction(context, action, actionIndex, target, tracks, actionTracks);
      const duplicatedTrack = await context.application.song.duplicateTrack(track);
      return `Duplicated track "${track.name}" → "${duplicatedTrack.name}".`;
    }
    case "set_track_mute": {
      const track = trackForAction(context, action, actionIndex, target, tracks, actionTracks);
      if (track.mute === action.mute) {
        return noMutation(
          `Kept track "${track.name}" ${action.mute ? "muted" : "unmuted"} because it already matches.`,
        );
      }
      track.mute = action.mute;
      return `${action.mute ? "Muted" : "Unmuted"} track "${track.name}".`;
    }
    case "set_track_solo": {
      const track = trackForAction(context, action, actionIndex, target, tracks, actionTracks);
      if (track.solo === action.solo) {
        return noMutation(
          `Kept track "${track.name}" ${action.solo ? "soloed" : "unsoloed"} because it already matches.`,
        );
      }
      track.solo = action.solo;
      return `${action.solo ? "Soloed" : "Unsoloed"} track "${track.name}".`;
    }
    case "set_track_arm": {
      const track = trackForAction(context, action, actionIndex, target, tracks, actionTracks);
      if (track.arm === action.arm) {
        return noMutation(
          `Kept track "${track.name}" ${action.arm ? "armed" : "disarmed"} because it already matches.`,
        );
      }
      track.arm = action.arm;
      return `${action.arm ? "Armed" : "Disarmed"} track "${track.name}".`;
    }
    case "set_track_mixer_parameter": {
      const track = trackForAction(context, action, actionIndex, target, tracks, actionTracks);
      const parameter = bound?.mixerParameter ?? resolveTrackMixerParameter(
        track,
        action.parameter,
        action.sendIndex,
      );
      assertParameterValueInObservedRange(
        action.value,
        parameter,
        `on track "${track.name}"`,
      );
      if (sameNumericValue(await parameter.getValue(), action.value)) {
        return noMutation(
          `Kept mixer parameter "${parameter.name}" on track "${track.name}" at ${action.value} because it already matches.`,
        );
      }
      await parameter.setValue(action.value);
      return `Set mixer parameter "${parameter.name}" on track "${track.name}" to ${action.value}.`;
    }
    case "set_chain_mixer_parameter": {
      const track = trackForAction(context, action, actionIndex, target, tracks, actionTracks);
      const current = bound?.deviceTarget && bound.chain
        ? { rackTarget: bound.deviceTarget, chain: bound.chain }
        : resolveRackChainTarget(
            track,
            target,
            action.rackName,
            action.rackPath,
            action.chainIndex,
          );
      const parameter = bound?.mixerParameter ?? resolveChainMixerParameter(
        current.chain,
        action.parameter,
        action.sendIndex,
      );
      assertParameterValueInObservedRange(
        action.value,
        parameter,
        `in Chain ${action.chainIndex} of Rack "${current.rackTarget.device.name}"`,
      );
      if (sameNumericValue(await parameter.getValue(), action.value)) {
        return noMutation(
          `Kept Chain ${action.chainIndex} mixer parameter "${parameter.name}" in Rack "${current.rackTarget.device.name}" on track "${track.name}" at ${action.value} because it already matches.`,
        );
      }
      await parameter.setValue(action.value);
      return `Set Chain ${action.chainIndex} mixer parameter "${parameter.name}" in Rack "${current.rackTarget.device.name}" on track "${track.name}" to ${action.value}.`;
    }
    case "create_take_lane": {
      const track = trackForAction(context, action, actionIndex, target, tracks, actionTracks);
      const lane = await track.createTakeLane();
      const createdName = safeObjectName(lane, "unnamed Take Lane");
      if (action.name) {
        try {
          lane.name = action.name;
        } catch (error) {
          throw new AgentPlanExecutionError(
            [
              `Created Take Lane "${createdName}" on track "${track.name}" without applying requested name "${action.name}".`,
            ],
            error,
          );
        }
      }
      return `Created Take Lane "${safeObjectName(lane, createdName)}" on track "${track.name}".`;
    }
    case "rename_take_lane": {
      const track = trackForAction(context, action, actionIndex, target, tracks, actionTracks);
      const lane = bound?.takeLane ?? resolveTakeLane(
        track,
        action.laneIndex,
        action.laneName,
      );
      const oldName = lane.name;
      if (oldName === action.newName) {
        return noMutation(
          `Kept Take Lane ${action.laneIndex} named "${oldName}" on track "${track.name}" because it already matches.`,
        );
      }
      lane.name = action.newName;
      return `Renamed Take Lane ${action.laneIndex} from "${oldName}" to "${lane.name}" on track "${track.name}".`;
    }
    case "set_clip_properties": {
      const track = trackForAction(context, action, actionIndex, target, tracks, actionTracks);
      const clip = bound?.clip ?? resolveClipLocator(track, action);
      return setClipProperties(track, clip, action);
    }
    case "set_audio_clip_warp": {
      const track = trackForAction(context, action, actionIndex, target, tracks, actionTracks);
      const clip = bound?.clip ?? resolveClipLocator(track, action);
      if (!(clip instanceof AudioClip)) {
        throw new Error(`Clip "${clip.name}" on track "${track.name}" is not an audio clip.`);
      }
      return setAudioClipWarp(track, clip, action);
    }
    case "clear_arrangement_range": {
      const track = trackForAction(context, action, actionIndex, target, tracks, actionTracks);
      if (!track.arrangementClips.some((clip) =>
        clip.startTime < action.endBeat &&
        clip.startTime + clip.duration > action.startBeat
      )) {
        return noMutation(
          `Kept arrangement beats ${action.startBeat}-${action.endBeat} clear on track "${track.name}" because no Clip overlaps that range.`,
        );
      }
      await track.clearClipsInRange(action.startBeat, action.endBeat);
      return `Cleared arrangement clips on track "${track.name}" from beat ${action.startBeat} to ${action.endBeat}; boundary-crossing clips were truncated.`;
    }
    case "delete_clip": {
      const track = trackForAction(context, action, actionIndex, target, tracks, actionTracks);
      const clip = bound?.clip ?? resolveArrangementClip(
        track,
        action.startBeat,
        action.clipName,
      );
      const name = clip.name;
      await track.deleteClip(clip);
      return `Deleted clip "${name}" from track "${track.name}".`;
    }
    case "delete_session_clip": {
      const track = trackForAction(context, action, actionIndex, target, tracks, actionTracks);
      const clip = bound?.clip ?? resolveSessionClip(
        track,
        action.slotIndex,
        action.clipName,
      );
      const name = clip.name;
      const slot = bound?.slot ?? requireSessionSlot(track, action.slotIndex);
      if (bound?.clip && !sameHostObject(slot.clip, bound.clip)) {
        throw new Error(
          `Session slot ${action.slotIndex} changed earlier in this plan; refusing to delete a different Clip than the one confirmed.`,
        );
      }
      await slot.deleteClip();
      return `Deleted Session clip "${name}" from slot ${action.slotIndex} on track "${track.name}".`;
    }
  }
}

function midiTransformResult(
  action: Extract<AgentAction, {
    type:
      | "transpose_midi_notes"
      | "quantize_midi_notes"
      | "scale_midi_velocity"
      | "shift_midi_notes";
  }>,
): string {
  switch (action.type) {
    case "transpose_midi_notes":
      return `Transposed every note by ${action.semitones} semitones`;
    case "quantize_midi_notes":
      return `Quantized every note start to a ${action.gridBeats}-beat grid at ${action.strength} strength`;
    case "scale_midi_velocity":
      return `Scaled every note velocity by ${action.factor}`;
    case "shift_midi_notes":
      return `Shifted every note by ${action.offsetBeats} beats`;
  }
}

async function createMidiClipInEmptyRange(
  context: Api, track: MidiTrack<"1.0.0">, boundLane: TakeLane<"1.0.0"> | undefined,
  action: Extract<AgentAction, { type: "create_midi_clip" }>, actionIndex: number, location: string,
  signal?: AbortSignal, assertActionCurrent?: () => void, hooks?: MidiCreationHooks,
): Promise<string> {
  const { startBeat, durationBeats, laneIndex, laneName, name, notes } = action;
  const boundSong = context.application.song;
  function destination(allowed?: MidiClip<"1.0.0">) {
    throwIfAborted(signal);
    assertActionCurrent?.();
    const song = context.application.song;
    const current = song.tracks.find(candidate => sameHostObject(candidate, track));
    if (!sameHostObject(song, boundSong) || !(current instanceof MidiTrack)) {
      throw new Error(`The MIDI track ${location} changed. Inspect the current Arrangement.`);
    }
    const lane = laneIndex === undefined ? undefined : resolveTakeLane(current, laneIndex, laneName);
    if (boundLane && (!sameHostObject(lane, boundLane) || !sameHostObject(lane?.parent, current))) {
      throw new Error(`The bound Take Lane ${location} changed. Inspect the current Take Lanes.`);
    }
    const clips = lane?.clips ?? current.arrangementClips;
    assertArrangementRangeAvailable(clips, startBeat, durationBeats,
      lane ?? current, allowed);
    return { container: lane ?? current, clips };
  }

  if (hooks) {
    destination();
    await hooks.before(actionIndex, "clip");
  }
  const { container } = destination();
  hooks?.started?.(actionIndex, "clip");
  let created: MidiClip<"1.0.0">;
  try {
    created = await container.createMidiClip(startBeat, durationBeats);
    if (!(created instanceof MidiClip)) throw new Error("The SDK returned no MIDI clip.");
  } catch (error) {
    throw new UnconfirmedLiveMutationError(`Live could not confirm MIDI clip creation ${location} at beat ${startBeat}. ${errorMessage(error)}`, { cause: error });
  }

  const completed = [`Created MIDI clip ${location} at beat ${startBeat} for ${durationBeats} beats.`];
  try {
    let initialName: string, initialGeometry: string;
    try {
      initialName = created.name;
      initialGeometry = midiClipGeometryKey(created);
      if (created.startTime !== startBeat || created.endTime !== startBeat + durationBeats ||
          !midiClipMarkersCoverSection(created, durationBeats) || created.notes.length) {
        throw new Error(`The returned MIDI clip ${location} has unexpected timing or content. Inspect the created clip.`);
      }
    } finally {
      if (hooks) await hooks.created(actionIndex, created);
    }
    function currentClip(expectedName: string, expectedNotes: readonly NoteDescription[]) {
      const { container: parent, clips } = destination(created);
      const current = clips.find(clip => sameHostObject(clip, created));
      if (!(current instanceof MidiClip) || !sameHostObject(current.parent, parent) ||
          current.name !== expectedName || midiClipGeometryKey(current) !== initialGeometry ||
          !clipMusicMatches(current.notes, expectedNotes)) {
        throw new Error(`The created MIDI clip ${location} changed. Inspect its location, timing, name, and notes.`);
      }
      return current;
    }
    if (name) {
      currentClip(initialName, []).name = name;
      completed.push(`Sent the name "${name}" to MIDI clip ${location}.`);
    }
    const expectedName = name ?? initialName;
    currentClip(expectedName, []).notes = notes;
    completed.push(`Sent ${notes.length} notes to MIDI clip "${expectedName}" ${location}.`);
    currentClip(expectedName, notes);
    return `Created MIDI clip "${expectedName}" ${location} with ${notes.length} notes.`;
  } catch (error) {
    throw new AgentPlanExecutionError(completed, error);
  }
}

async function createSessionMidiClip(
  track: MidiTrack<"1.0.0">,
  slot: ClipSlot<"1.0.0">,
  action: Extract<AgentAction, { type: "create_session_midi_clip" }>,
  actionIndex: number,
  signal?: AbortSignal,
  assertActionCurrent?: () => void,
  midiCreation?: MidiCreationHooks,
): Promise<string | NoMutationActionOutcome> {
  const { slotIndex, durationBeats, notes, name, requireEmpty } = action;
  const completedResults: string[] = [];
  const completedKeys: string[][] = [];
  try {
    const clip = requireEmpty ? null : slot.clip;
    if (sessionMidiClipCanBeReused(clip, durationBeats)) {
      let changed = false;
      if (name && clip.name !== name) {
        clip.name = name;
        changed = true;
        completedResults.push(`Renamed Session MIDI clip in slot ${slotIndex} to "${name}".`);
        completedKeys.push([clipStepKey(track, slotIndex, "rename")]);
      }
      if (!midiNotesEqual(clip.notes, notes)) {
        clip.notes = notes;
        changed = true;
      }
      if (!changed) {
        return noMutation(
          `Kept Session MIDI clip "${clip.name}" in slot ${slotIndex} on track "${track.name}" because its requested name, duration, and notes already match.`,
        );
      }
      return `Updated Session MIDI clip "${clip.name}" in slot ${slotIndex} on track "${track.name}" with ${notes.length} notes.`;
    }
    if (clip) {
      const deletedName = clip.name;
      await slot.deleteClip();
      completedResults.push(
        `Deleted existing Session clip "${deletedName}" from slot ${slotIndex} on track "${track.name}".`,
      );
      completedKeys.push([clipStepKey(track, slotIndex, "delete-existing")]);
    }
    const location = `slot ${slotIndex} on track "${safeObjectName(track, "unnamed MIDI track")}"`;
    const creationKey = clipStepKey(track, slotIndex, "create-midi");
    const renameKey = clipStepKey(track, slotIndex, "rename");
    let destination = slot;
    if (requireEmpty) {
      if (midiCreation) {
        requireSessionMidiDestination(track, slot, slotIndex, location);
        await midiCreation.before(actionIndex, "clip");
        throwIfAborted(signal);
        assertActionCurrent?.();
      }
      destination = requireSessionMidiDestination(track, slot, slotIndex, location);
      midiCreation?.started?.(actionIndex, "clip");
    }
    const created = await destination.createMidiClip(durationBeats);
    completedResults.push(`Created Session MIDI clip in ${location}.`);
    completedKeys.push([creationKey]);
    if (requireEmpty && midiCreation) await midiCreation.created(actionIndex, created);

    const assertCreatedClipCurrent = () => {
      throwIfAborted(signal);
      assertActionCurrent?.();
      requireSessionMidiDestination(track, slot, slotIndex, location, created);
    };
    if (name) {
      if (requireEmpty) assertCreatedClipCurrent();
      created.name = name;
      completedResults.push(`Renamed Session MIDI clip in slot ${slotIndex} to "${name}".`);
      completedKeys.push([renameKey]);
    }
    if (requireEmpty) assertCreatedClipCurrent();
    created.notes = notes;
    return `Created Session MIDI clip "${created.name}" in ${location} with ${notes.length} notes.`;
  } catch (error) {
    if (!completedResults.length) throw error;
    throw new AgentPlanExecutionError(
      completedResults,
      error,
      undefined,
      undefined,
      undefined,
      completedKeys,
    );
  }
}

async function createSessionAudioClip(
  track: AudioTrack<"1.0.0">,
  slot: ClipSlot<"1.0.0">,
  slotIndex: number,
  filePath: string,
  sampleLabel: string,
  name?: string,
  isWarped?: boolean,
  loopSettings?: import("../agent/action-schema.js").ClipLoopSettingsInput,
): Promise<string | NoMutationActionOutcome> {
  const completedResults: string[] = [];
  const completedKeys: string[][] = [];
  try {
    const existing = slot.clip;
    if (sessionAudioClipCanBeReused(
      existing,
      filePath,
      isWarped,
      loopSettings,
    )) {
      if (name && existing.name !== name) {
        existing.name = name;
        completedResults.push(
          `Renamed Session audio clip in slot ${slotIndex} to "${name}".`,
        );
        completedKeys.push([clipStepKey(track, slotIndex, "rename")]);
      }
      return completedResults.length
        ? `Updated Session audio clip "${existing.name}" in slot ${slotIndex} on track "${track.name}" from "${sampleLabel}".`
        : noMutation(
            `Reused Session audio clip "${existing.name}" in slot ${slotIndex} on track "${track.name}" from "${sampleLabel}" because all requested settings already match.`,
          );
    }
    if (existing) {
      const deletedName = existing.name;
      await slot.deleteClip();
      completedResults.push(
        `Deleted existing Session clip "${deletedName}" from slot ${slotIndex} on track "${track.name}".`,
      );
      completedKeys.push([clipStepKey(track, slotIndex, "delete-existing")]);
    }
    let clip: AudioClip<"1.0.0">;
    try {
      clip = await slot.createAudioClip({
        filePath,
        ...(isWarped === undefined ? {} : { isWarped }),
        ...(loopSettings === undefined ? {} : { loopSettings }),
      });
    } catch (error) {
      throw sanitizeSampleError(error, filePath);
    }
    completedResults.push(
      `Created Session audio clip in slot ${slotIndex} on track "${track.name}".`,
    );
    completedKeys.push([clipStepKey(track, slotIndex, "create-audio")]);
    if (name) clip.name = name;
    return `Created Session audio clip "${clip.name}" in slot ${slotIndex} on track "${track.name}" from "${sampleLabel}".`;
  } catch (error) {
    if (!completedResults.length) throw error;
    throw new AgentPlanExecutionError(
      completedResults,
      error,
      undefined,
      undefined,
      undefined,
      completedKeys,
    );
  }
}

function setClipProperties(
  track: Track<"1.0.0">,
  clip: Clip<"1.0.0">,
  action: Extract<AgentAction, { type: "set_clip_properties" }>,
): string | NoMutationActionOutcome {
  const completedResults: string[] = [];
  const completedKeys: string[][] = [];
  const location = action.slotIndex === undefined
    ? `arrangement beat ${action.startBeat}`
    : `Session slot ${action.slotIndex}`;
  try {
    if (action.newName !== undefined && clip.name !== action.newName) {
      clip.name = action.newName;
      completedResults.push(`Renamed clip at ${location} to "${action.newName}".`);
      completedKeys.push([clipStepKey(track, location, "rename")]);
    }
    if (action.looping !== undefined && clip.looping !== action.looping) {
      clip.looping = action.looping;
      completedResults.push(`Set looping ${action.looping ? "on" : "off"} for clip "${clip.name}".`);
      completedKeys.push([clipStepKey(track, location, "looping")]);
    }
    if (action.muted !== undefined && clip.muted !== action.muted) {
      clip.muted = action.muted;
      completedResults.push(`${action.muted ? "Muted" : "Unmuted"} clip "${clip.name}".`);
      completedKeys.push([clipStepKey(track, location, "muted")]);
    }
    if (action.color !== undefined && clip.color !== action.color) {
      clip.color = action.color;
      completedResults.push(`Set color ${action.color} for clip "${clip.name}".`);
      completedKeys.push([clipStepKey(track, location, "color")]);
    }
  } catch (error) {
    if (!completedResults.length) throw error;
    throw new AgentPlanExecutionError(
      completedResults,
      error,
      undefined,
      undefined,
      undefined,
      completedKeys,
    );
  }
  if (!completedResults.length) {
    return noMutation(
      `Kept clip "${clip.name}" at ${location} on track "${track.name}" because all requested properties already match.`,
    );
  }
  return `Updated clip "${clip.name}" at ${location} on track "${track.name}".`;
}

function setAudioClipWarp(
  track: Track<"1.0.0">,
  clip: AudioClip<"1.0.0">,
  action: Extract<AgentAction, { type: "set_audio_clip_warp" }>,
): string | NoMutationActionOutcome {
  const completedResults: string[] = [];
  const completedKeys: string[][] = [];
  try {
    if (action.warping !== undefined && clip.warping !== action.warping) {
      clip.warping = action.warping;
      completedResults.push(`Set warping ${action.warping ? "on" : "off"} for audio clip "${clip.name}".`);
      completedKeys.push([clipStepKey(track, clip.name, "warping")]);
    }
    const requestedWarpMode = action.warpMode === undefined
      ? undefined
      : warpMode(action.warpMode);
    if (requestedWarpMode !== undefined && clip.warpMode !== requestedWarpMode) {
      clip.warpMode = requestedWarpMode;
      completedResults.push(`Set Warp mode ${action.warpMode} for audio clip "${clip.name}".`);
      completedKeys.push([clipStepKey(track, clip.name, "warp-mode")]);
    }
  } catch (error) {
    if (!completedResults.length) throw error;
    throw new AgentPlanExecutionError(
      completedResults,
      error,
      undefined,
      undefined,
      undefined,
      completedKeys,
    );
  }
  if (!completedResults.length) {
    return noMutation(
      `Kept Warp settings for audio clip "${clip.name}" on track "${track.name}" because they already match.`,
    );
  }
  return `Updated Warp settings for audio clip "${clip.name}" on track "${track.name}".`;
}

function warpMode(value: Extract<AgentAction, { type: "set_audio_clip_warp" }>["warpMode"]): WarpMode {
  switch (value) {
    case "beats": return WarpMode.Beats;
    case "tones": return WarpMode.Tones;
    case "texture": return WarpMode.Texture;
    case "repitch": return WarpMode.Repitch;
    case "complex": return WarpMode.Complex;
    case "complex_pro": return WarpMode.ComplexPro;
    case undefined:
      throw new Error("Warp mode is required.");
  }
}

function clipStepKey(
  track: Track<"1.0.0">,
  location: number | string,
  step: string,
): string {
  return `live-action-step:clip:${objectHandleKey(track, "track")}:${location}:${step}`;
}

function requireSessionSlot(
  track: Track<"1.0.0">,
  slotIndex: number,
): ClipSlot<"1.0.0"> {
  const slot = track.clipSlots[slotIndex];
  if (!slot) {
    throw new Error(
      `Could not find Session slot ${slotIndex} on track "${track.name}".`,
    );
  }
  return slot;
}

function requireSessionMidiDestination(
  track: MidiTrack<"1.0.0">,
  boundSlot: ClipSlot<"1.0.0">,
  slotIndex: number,
  location: string,
  expectedClip?: MidiClip<"1.0.0">,
): ClipSlot<"1.0.0"> {
  const slot = requireSessionSlot(track, slotIndex);
  if (!sameHostObject(slot, boundSlot)) {
    throw new Error(
      `Session ${location} changed from the bound destination. Inspect the current Session slots and try again.`,
    );
  }
  const occupant = slot.clip;
  if (!expectedClip && occupant) {
    throw new Error(
      `Session ${location} must be empty (requireEmpty: true). Inspect the current Session slots and choose an empty destination.`,
    );
  }
  if (expectedClip && !sameHostObject(occupant, expectedClip)) {
    throw new Error(
      `Session ${location} changed after creating the MIDI clip. Inspect the current Session slot and try again.`,
    );
  }
  return slot;
}

async function configureDrumPad(
  track: Track<"1.0.0">,
  rack: DrumRack<"1.0.0">,
  receivingNote: number,
  filePath: string,
  sampleLabel: string,
  mode: Extract<AgentAction, { type: "configure_drum_pad" }>["mode"],
  simplerPath?: Extract<AgentAction, { type: "configure_drum_pad" }>["simplerPath"],
  boundSimpler?: import("./device-tree.js").ResolvedDeviceTarget,
): Promise<string | NoMutationActionOutcome> {
  const matches = rack.chains.filter((chain) => chain.receivingNote === receivingNote);
  if (matches.length > 1) {
    throw new Error(
      `Drum Rack "${rack.name}" has ${matches.length} chains receiving MIDI note ${receivingNote}; resolve the duplicate pads in Live first.`,
    );
  }

  let chain = matches[0];
  if (mode === "replace_existing_simpler") {
    if (!chain) {
      throw new Error(
        `Drum Rack "${rack.name}" has no pad receiving MIDI note ${receivingNote}. Use mode fill_empty_pad to create it.`,
      );
    }
    if (!simplerPath) {
      throw new Error("replace_existing_simpler requires an exact simplerPath.");
    }
    const resolved = boundSimpler ?? resolveDevicePath(track, simplerPath);
    if (!(resolved.device instanceof Simpler)) {
      throw new Error(
        `Device at ${devicePathLabel(simplerPath)} is "${resolved.device.name}", not Simpler.`,
      );
    }
    if (resolved.parent !== chain) {
      throw new Error(
        `Simpler at ${devicePathLabel(simplerPath)} is not directly on Drum Rack pad ${receivingNote}.`,
      );
    }
    if (resolved.device.sample?.filePath === filePath) {
      return noMutation(
        `Kept the existing sample "${sampleLabel}" on Drum Rack pad ${receivingNote} on track "${track.name}".`,
      );
    }
    try {
      await resolved.device.replaceSample(filePath);
    } catch (error) {
      throw sanitizeSampleError(error, filePath);
    }
    return `Replaced the sample in Simpler at ${devicePathLabel(simplerPath)} on Drum Rack pad ${receivingNote} on track "${track.name}" with "${sampleLabel}".`;
  }

  if (chain?.devices.length) {
    throw new Error(
      `Drum Rack pad ${receivingNote} is not empty; it contains ${chain.devices.map((device) => `"${device.name}"`).join(", ")}. Inspect the pad and use mode replace_existing_simpler with an exact simplerPath, or compose primitive device actions.`,
    );
  }

  const completedResults: string[] = [];
  const completedKeys: string[][] = [];
  try {
    if (!chain) {
      const inserted = await rack.insertChain(rack.chains.length);
      completedResults.push(
        `Inserted a new chain in Drum Rack "${rack.name}" on track "${track.name}".`,
      );
      completedKeys.push([
        drumPadStepKey(track, rack, receivingNote, "insert-chain"),
      ]);
      if (!(inserted instanceof DrumChain)) {
        throw new Error("The Drum Rack returned a chain that is not a DrumChain.");
      }
      chain = inserted;
      chain.receivingNote = receivingNote;
      completedResults.push(
        `Assigned MIDI note ${receivingNote} to the new Drum Rack chain.`,
      );
      completedKeys.push([
        drumPadStepKey(track, rack, receivingNote, "assign-note"),
      ]);
    }

    const inserted = await chain.insertDevice("Simpler", 0);
    completedResults.push(
      `Inserted Simpler on Drum Rack pad ${receivingNote}.`,
    );
    completedKeys.push([
      drumPadStepKey(track, rack, receivingNote, "insert-simpler"),
    ]);
    if (!(inserted instanceof Simpler)) {
      throw new Error("Live inserted a device that is not Simpler.");
    }

    try {
      await inserted.replaceSample(filePath);
    } catch (error) {
      throw sanitizeSampleError(error, filePath);
    }
    return `Filled empty Drum Rack pad ${receivingNote} on track "${track.name}" with sample "${sampleLabel}".`;
  } catch (error) {
    if (!completedResults.length) throw error;
    throw new AgentPlanExecutionError(
      completedResults,
      error,
      undefined,
      undefined,
      undefined,
      completedKeys,
    );
  }
}

function drumPadStepKey(
  track: Track<"1.0.0">,
  rack: DrumRack<"1.0.0">,
  receivingNote: number,
  step: string,
): string {
  return [
    "live-action-step:drum-pad",
    objectHandleKey(track, track.name),
    objectHandleKey(rack, rack.name),
    receivingNote,
    step,
  ].join(":");
}

function objectHandleKey(
  object: { handle?: { id?: unknown } },
  fallback: string,
): string {
  const id = object.handle?.id;
  return id === undefined || id === null ? fallback.trim().toLowerCase() : String(id);
}

function requireBoundMidiClipAtLocator(
  track: Track<"1.0.0">,
  action: Extract<AgentAction, {
    type:
      | "transpose_midi_notes"
      | "quantize_midi_notes"
      | "scale_midi_velocity"
      | "shift_midi_notes";
  }>,
  bound: Clip<"1.0.0">,
): Clip<"1.0.0"> {
  if (action.slotIndex !== undefined) {
    if (!sameHostObject(track.clipSlots[action.slotIndex]?.clip, bound)) {
      throw changedMidiClip();
    }
    return bound;
  }
  if (action.startBeat !== undefined) {
    const current = track.arrangementClips.find((clip) =>
      sameHostObject(clip, bound)
    );
    if (
      !current ||
      Math.abs(current.startTime - action.startBeat) >= 0.0001
    ) {
      throw changedMidiClip();
    }
    return bound;
  }
  const remainsOnTrack = track.arrangementClips.some((clip) =>
    sameHostObject(clip, bound)
  ) || track.clipSlots.some((slot) => sameHostObject(slot.clip, bound));
  if (!remainsOnTrack) throw changedMidiClip();
  return bound;
}

function changedMidiClip(): Error {
  return new Error(
    "MIDI Clip at the requested locator changed earlier in this plan. Inspect the current Clip and apply the transform in a later stage.",
  );
}

function sanitizeSampleError(_error: unknown, _filePath: string): Error {
  return new Error(
    "Live could not complete the requested audio-sample operation; the beta SDK did not expose a safe cause.",
  );
}

function noMutation(result: string): NoMutationActionOutcome {
  return { result, mutated: false };
}

function sameNumericValue(left: number, right: number): boolean {
  return Math.abs(left - right) < 1e-7;
}

function trackForAction(
  context: Api,
  action: { trackName?: string; trackRef?: string },
  actionIndex: number,
  target: LiveTarget,
  tracks: ReadonlyMap<string, Track<"1.0.0">>,
  actionTracks: ReadonlyMap<number, Track<"1.0.0">>,
): Track<"1.0.0"> {
  if (action.trackRef) return requireBoundTrack(action.trackRef, tracks);
  return actionTracks.get(actionIndex) ?? resolveTrack(context, action.trackName, target);
}

function midiTrackForAction(
  context: Api,
  action: { trackName?: string; trackRef?: string },
  actionIndex: number,
  target: LiveTarget,
  tracks: ReadonlyMap<string, Track<"1.0.0">>,
  actionTracks: ReadonlyMap<number, Track<"1.0.0">>,
): MidiTrack<"1.0.0"> {
  const track = action.trackRef
    ? requireBoundTrack(action.trackRef, tracks)
    : actionTracks.get(actionIndex) ?? resolveMidiTrack(context, action.trackName, target);
  if (track instanceof MidiTrack) return track;
  throw new Error(
    `${action.trackRef ? `Track ref "${action.trackRef}"` : `Track "${track.name}"`} points to a non-MIDI track.`,
  );
}

function audioTrackForAction(
  context: Api,
  action: { trackName?: string; trackRef?: string },
  actionIndex: number,
  target: LiveTarget,
  tracks: ReadonlyMap<string, Track<"1.0.0">>,
  actionTracks: ReadonlyMap<number, Track<"1.0.0">>,
): AudioTrack<"1.0.0"> {
  const track = action.trackRef
    ? requireBoundTrack(action.trackRef, tracks)
    : actionTracks.get(actionIndex) ?? resolveTrack(context, action.trackName, target);
  if (track instanceof AudioTrack) return track;
  throw new Error(
    `${action.trackRef ? `Track ref "${action.trackRef}"` : `Track "${track.name}"`} points to a non-audio track.`,
  );
}

function createdMidiClipResult(
  clipName: string,
  location: string,
  startBeat: number,
  durationBeats: number,
  detail: string,
): string {
  return `Created MIDI clip "${clipName}" ${location} at beat ${startBeat} for ${durationBeats} beats ${detail}.`;
}

function arrangementClipLocation(
  track: Track<"1.0.0">,
  lane: TakeLane<"1.0.0"> | undefined,
  laneIndex: number | undefined,
): string {
  return lane
    ? `in Take Lane ${laneIndex} "${safeObjectName(lane, "unnamed Take Lane")}" on track "${track.name}"`
    : `on track "${track.name}"`;
}

function safeObjectName(value: { readonly name: string }, fallback: string): string {
  try {
    return value.name || fallback;
  } catch {
    return fallback;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
