import type {
  AgentAction,
  AgentPlanTarget,
} from "../agent/actions.js";

import type { actionMessages } from "./i18n/action-messages.js";
import { uiMessage, type UiMessage, type UiMessageDescriptor, type UiMessageValues } from "./i18n/ui-message.js";

// Keep authored templates catalogued; raw action values never become message keys.
const m: (source: keyof typeof actionMessages, values?: UiMessageValues) => UiMessageDescriptor = uiMessage;

export interface ActionDiffGroup {
  title: UiMessage;
  rows: UiMessage[];
}

interface TrackRefLabel {
  name?: UiMessage;
  role?: "return" | "main";
  index?: number;
  createdAtStep?: number;
}

type ActionRowPresentation = "details" | "summary";

export function actionDiffGroups(
  actions: AgentAction[],
  targets: Record<string, AgentPlanTarget> = {},
  presentation: ActionRowPresentation = "details",
): ActionDiffGroup[] {
  const groups: ActionDiffGroup[] = [];
  const refLabels = new Map(
    Object.entries(targets).map(([ref, target]) => [ref, planTargetLabel(target)]),
  );

  for (const [index, action] of actions.entries()) {
    const diff = actionDiffRow(action, refLabels, presentation);
    const numberedRow = m("{number}. {description}", { number: index + 1, description: diff.row });
    const currentGroup = groups.at(-1);
    if (currentGroup && typeof currentGroup.title !== "string" && currentGroup.title.source === diff.title) {
      currentGroup.rows.push(numberedRow);
    } else {
      groups.push({ title: m(diff.title), rows: [numberedRow] });
    }
    if (
      (action.type === "create_midi_track" || action.type === "create_audio_track") &&
      action.ref
    ) {
      refLabels.set(
        action.ref,
        { name: action.name ?? m(action.type === "create_midi_track" ? "AI MIDI" : "AI Audio"), createdAtStep: index + 1 },
      );
    }
    if (action.type === "rename_track") {
      for (const [ref, label] of refLabels) {
        const currentName = typeof label.name === "string" ? label.name : label.name?.source;
        const matches = action.trackRef ? ref === action.trackRef
          : !label.role && currentName !== undefined &&
            currentName.trim().toLowerCase() === action.trackName?.trim().toLowerCase();
        if (matches) refLabels.set(ref, { ...label, name: action.newName });
      }
    }
  }

  return groups;
}

function planTargetLabel(target: AgentPlanTarget): TrackRefLabel {
  if (target.trackRole === "return") {
    return {
      role: "return",
      index: target.trackIndex,
      ...(target.trackName ? { name: target.trackName } : {}),
    };
  }
  if (target.trackRole === "main") {
    return { role: "main", ...(target.trackName ? { name: target.trackName } : {}) };
  }
  return { name: target.trackName };
}

function actionDiffRow(
  action: AgentAction,
  refLabels: ReadonlyMap<string, TrackRefLabel>,
  presentation: ActionRowPresentation,
): { title: keyof typeof actionMessages; row: UiMessage } {
  if (presentation === "summary" && (action.type === "set_device_parameter" || action.type === "set_device_parameters")) {
    return { title: "Set Parameters", row: m("Set parameters · {track} · {deviceName}{path} · Parameters: {count}", {
      track: trackLabel(action, refLabels), deviceName: action.deviceName,
      path: pathSuffix(action.devicePath, action.deviceIndex), count: action.type === "set_device_parameters" ? action.values.length : 1,
    }) };
  }
  switch (action.type) {
    case "edit_midi_clip_notes":
      return { title: "MIDI Notes", row: m("Edit bound MIDI Clip · {inserted} inserted · {updated} updated · {deleted} deleted", {
        inserted: action.changes.filter(change => change.type === "insert").length,
        updated: action.changes.filter(change => change.type === "update").length,
        deleted: action.changes.filter(change => change.type === "delete").length,
      }) };

    case "create_midi_track":
      return { title: "Create", row: m('+ MIDI track "{name}"', {
        name: action.name ?? m("AI MIDI"),
      }) };
    case "create_audio_track":
      return { title: "Create", row: m('+ Audio track "{name}"', {
        name: action.name ?? m("AI Audio"),
      }) };
    case "create_scene":
      return { title: "Create", row: m('+ Session View Scene "{name}"{index}', {
        name: action.name ?? m("Scene"),
        index: action.index === undefined ? "" : m(" at position {index}", { index: action.index }),
      }) };
    case "create_cue_point":
      return { title: "Create", row: m('+ Arrangement Cue Point "{name}" at beat {timeBeat}', {
        name: action.name ?? m("Cue Point"), timeBeat: action.timeBeat + 1,
      }) };
    case "create_take_lane":
      return { title: "Create", row: m('+ Take Lane "{name}" on {track}', {
        name: action.name ?? m("Take Lane"), track: trackLabel(action, refLabels),
      }) };
    case "insert_device":
      return { title: "Insert Devices", row: m("+ [{index}] {deviceName} on {track}", {
        index: action.index ?? m("end"), deviceName: action.deviceName, track: trackLabel(action, refLabels),
      }) };
    case "insert_chain_device":
      return { title: "Insert Devices", row: m("+ [{index}] {deviceName} in chain {chainIndex} of {rackName}{path} on {track}", {
        index: action.index ?? m("end"), deviceName: action.deviceName, chainIndex: action.chainIndex,
        rackName: action.rackName, path: pathSuffix(action.rackPath), track: trackLabel(action, refLabels),
      }) };
    case "create_rack_chain":
      return { title: "Rack & Samples", row: m("+ Append empty Chain to {rackName}{path} on {track}", {
        rackName: action.rackName, path: pathSuffix(action.rackPath), track: trackLabel(action, refLabels),
      }) };
    case "set_device_parameter":
      return { title: "Set Parameters", row: m("~ {track} · {deviceName}{path} · {parameterName}: {value}", {
        track: trackLabel(action, refLabels), deviceName: action.deviceName,
        path: pathSuffix(action.devicePath, action.deviceIndex), parameterName: action.parameterName, value: action.value,
      }) };
    case "set_device_parameters":
      return { title: "Set Parameters", row: m("~ {track} · {deviceName}{path}: {values}", {
        track: trackLabel(action, refLabels), deviceName: action.deviceName, path: pathSuffix(action.devicePath, action.deviceIndex),
        values: action.values.map((entry) => `${entry.parameterName} [${entry.parameterIndex}]: ${entry.value}`).join(", "),
      }) };
    case "duplicate_device":
      return { title: "Insert Devices", row: m("+ Duplicate {deviceName}{path} on {track}", {
        deviceName: action.deviceName, path: pathSuffix(action.devicePath, action.deviceIndex), track: trackLabel(action, refLabels),
      }) };
    case "replace_simpler_sample":
      return { title: "Rack & Samples", row: m("~ Replace sample in {simplerName}{path} on {track} from {source}", {
        simplerName: action.simplerName, path: pathSuffix(action.simplerPath),
        track: trackLabel(action, refLabels), source: sourceLabel(action.source),
      }) };
    case "configure_drum_pad":
      return {
        title: "Rack & Samples",
        row: action.mode === "fill_empty_pad"
          ? m("+ Fill empty Drum Rack {rackName}{rackPath} pad {receivingNote} on {track} from {source}", {
            rackName: action.rackName, rackPath: pathSuffix(action.rackPath), receivingNote: action.receivingNote,
            track: trackLabel(action, refLabels), source: sourceLabel(action.source),
          })
          : m("~ Replace sample in Simpler {path} on Drum Rack {rackName}{rackPath} pad {receivingNote} on {track} from {source}", {
            path: pathLabel(action.simplerPath!), rackName: action.rackName, rackPath: pathSuffix(action.rackPath), receivingNote: action.receivingNote,
            track: trackLabel(action, refLabels), source: sourceLabel(action.source),
          }),
      };
    case "create_midi_clip":
      if (action.requireEmpty && action.laneIndex === undefined) {
        return { title: "Write MIDI", row: m('+ Create MIDI clip "{name}" in the empty range on {track} at beat {startBeat} ({noteCount} notes, {durationBeats} beats)', {
          name: action.name ?? m("Untitled"), track: trackLabel(action, refLabels), startBeat: action.startBeat + 1,
          noteCount: action.notes.length, durationBeats: action.durationBeats,
        }) };
      }
      return {
        title: "Write MIDI",
        row: action.laneIndex === undefined
          ? m('± Create or replace MIDI clip "{name}" on {track} at beat {startBeat} ({noteCount} notes, {durationBeats} beats)', {
            name: action.name ?? m("Untitled"), track: trackLabel(action, refLabels), startBeat: action.startBeat + 1,
            noteCount: action.notes.length, durationBeats: action.durationBeats,
          })
          : m('{operation} MIDI clip "{name}" in {lane} on {track} at beat {startBeat} ({noteCount} notes, {durationBeats} beats; empty range required for creation)', {
            operation: m(action.name && !action.requireEmpty ? "± Create or update exact" : "+ Create"), name: action.name ?? m("Untitled"),
            lane: laneLabel(action.laneIndex, action.laneName), track: trackLabel(action, refLabels), startBeat: action.startBeat + 1,
            noteCount: action.notes.length, durationBeats: action.durationBeats,
          }),
      };
    case "create_session_midi_clip":
      return { title: "Write MIDI", row: m('{operation} Session MIDI clip "{name}" in {slot} {slotIndex} on {track} ({noteCount} notes, {durationBeats} beats)', {
        operation: m(action.requireEmpty ? "+ Create" : "± Create or replace"), name: action.name ?? m("Untitled"),
        slot: m(action.requireEmpty ? "empty slot" : "slot"), slotIndex: action.slotIndex,
        track: trackLabel(action, refLabels), noteCount: action.notes.length, durationBeats: action.durationBeats,
      }) };
    case "replace_midi_clip_segment":
      return { title: "Write MIDI", row: m('± Replace MIDI clip "{clipName}" on {track} at beat {startBeat}, relative beats {segmentStartTime}-{segmentEndTime} ({noteCount} notes)', {
        clipName: action.clipName, track: trackLabel(action, refLabels), startBeat: action.startBeat + 1,
        segmentStartTime: action.segmentStartTime + 1, segmentEndTime: action.segmentStartTime + action.segmentDurationBeats + 1,
        noteCount: action.notes.length,
      }) };
    case "transpose_midi_notes":
      return { title: "Transform MIDI", row: m("~ Transpose every note in {clip} on {track} by {semitones} semitones", {
        clip: clipLocation(action), track: trackLabel(action, refLabels), semitones: action.semitones,
      }) };
    case "quantize_midi_notes":
      return { title: "Transform MIDI", row: m("~ Quantize every note start in {clip} on {track} to {gridBeats}-beat grid at {strength} strength", {
        clip: clipLocation(action), track: trackLabel(action, refLabels), gridBeats: action.gridBeats, strength: action.strength,
      }) };
    case "scale_midi_velocity":
      return { title: "Transform MIDI", row: m("~ Scale every note velocity in {clip} on {track} by {factor}", {
        clip: clipLocation(action), track: trackLabel(action, refLabels), factor: action.factor,
      }) };
    case "shift_midi_notes":
      return { title: "Transform MIDI", row: m("~ Shift every note in {clip} on {track} by {offsetBeats} beats", {
        clip: clipLocation(action), track: trackLabel(action, refLabels), offsetBeats: action.offsetBeats,
      }) };
    case "create_arrangement_audio_clip":
      return { title: "Write Audio", row: m('+ {location} audio clip "{name}" on {track} at beat {startBeat}{duration} from {source}{settings}{consequence}', {
        location: action.laneIndex === undefined ? m("Arrangement") : laneLabel(action.laneIndex, action.laneName),
        name: action.name ?? m("Untitled"), track: trackLabel(action, refLabels), startBeat: action.startBeat + 1,
        duration: action.durationBeats ? m(" ({durationBeats} beats)", { durationBeats: action.durationBeats }) : m(" (natural duration)"),
        source: sourceLabel(action.source), settings: audioSettingsLabel(action),
        consequence: action.laneIndex === undefined ? "" : m("; empty lane range required"),
      }) };
    case "create_session_audio_clip":
      return { title: "Write Audio", row: m('± Create or replace Session audio clip "{name}" in slot {slotIndex} on {track} from {source}{settings}; different source/Warp/loop deletes and recreates the slot Clip', {
        name: action.name ?? m("Untitled"), slotIndex: action.slotIndex, track: trackLabel(action, refLabels),
        source: sourceLabel(action.source), settings: audioSettingsLabel(action),
      }) };
    case "set_clip_properties":
      return { title: "Clip Changes", row: m("~ {clip} on {track}{rename}{looping}{muted}{color}", {
        clip: clipLocation(action), track: trackLabel(action, refLabels),
        rename: action.newName ? m(' rename to "{name}"', { name: action.newName }) : "",
        looping: action.looping === undefined ? "" : m(" · Loop: {state}", { state: switchState(action.looping) }),
        muted: action.muted === undefined ? "" : m(" · Mute: {state}", { state: switchState(action.muted) }),
        color: action.color === undefined ? "" : m(" · Color: {color}", { color: action.color }),
      }) };
    case "set_audio_clip_warp":
      return { title: "Clip Changes", row: m("~ {clip} on {track}{warping}{warpMode}", {
        clip: clipLocation(action), track: trackLabel(action, refLabels),
        warping: action.warping === undefined ? "" : m(" · Warp: {state}", { state: switchState(action.warping) }),
        warpMode: action.warpMode ? m(" · Warp mode: {warpMode}", { warpMode: action.warpMode }) : "",
      }) };
    case "set_tempo":
      return { title: "Song", row: m("~ Tempo = {tempo} BPM", { tempo: action.tempo }) };
    case "rename_scene":
      return { title: "Song", row: m('~ Session View Scene {sceneIndex}{name} → "{newName}"', {
        sceneIndex: action.sceneIndex, name: nameSuffix(action.sceneName), newName: action.newName,
      }) };
    case "duplicate_scene":
      return { title: "Song", row: m("+ Duplicate Session View Scene {sceneIndex}{name}", {
        sceneIndex: action.sceneIndex, name: nameSuffix(action.sceneName),
      }) };
    case "rename_cue_point":
      return { title: "Song", row: m('~ Arrangement Cue Point{name} at beat {timeBeat} → "{newName}"', {
        name: nameSuffix(action.cueName), timeBeat: action.timeBeat + 1, newName: action.newName,
      }) };
    case "rename_track":
      return { title: "Track Changes", row: m('~ {track} → "{newName}"', {
        track: trackLabel(action, refLabels), newName: action.newName,
      }) };
    case "duplicate_track":
      return { title: "Track Changes", row: m("+ Duplicate {track}", { track: trackLabel(action, refLabels) }) };
    case "set_track_mute":
      return { title: "Track Changes", row: m(action.mute ? "~ Mute {track}" : "~ Unmute {track}", { track: trackLabel(action, refLabels) }) };
    case "set_track_solo":
      return { title: "Track Changes", row: m(action.solo ? "~ Solo {track}" : "~ Unsolo {track}", { track: trackLabel(action, refLabels) }) };
    case "set_track_arm":
      return { title: "Track Changes", row: m(action.arm ? "~ Arm {track}" : "~ Disarm {track}", { track: trackLabel(action, refLabels) }) };
    case "rename_take_lane":
      return { title: "Track Changes", row: m('~ {lane} on {track} → "{newName}"', {
        lane: laneLabel(action.laneIndex, action.laneName), track: trackLabel(action, refLabels), newName: action.newName,
      }) };
    case "set_track_mixer_parameter":
      return { title: "Set Parameters", row: m("~ {track} mixer {parameter} = {value}", {
        track: trackLabel(action, refLabels),
        parameter: mixerParameterLabel(action), value: action.value,
      }) };
    case "set_chain_mixer_parameter":
      return { title: "Set Parameters", row: m("~ {track} {rackName}{path} chain {chainIndex} mixer {parameter} = {value}", {
        track: trackLabel(action, refLabels), rackName: action.rackName, path: pathSuffix(action.rackPath), chainIndex: action.chainIndex,
        parameter: mixerParameterLabel(action), value: action.value,
      }) };
    case "delete_clip":
      return { title: "Delete", row: m('- Arrangement clip "{name}" on {track} at beat {startBeat}', {
        name: action.clipName ?? m("any name"), track: trackLabel(action, refLabels), startBeat: action.startBeat + 1,
      }) };
    case "delete_session_clip":
      return { title: "Delete", row: m('- Session clip "{name}" in slot {slotIndex} on {track}', {
        name: action.clipName ?? m("any name"), slotIndex: action.slotIndex, track: trackLabel(action, refLabels),
      }) };
    case "clear_arrangement_range":
      return { title: "Delete", row: m("- Clear arrangement on {track} from beat {startBeat} to {endBeat}; boundary clips truncate", {
        track: trackLabel(action, refLabels), startBeat: action.startBeat + 1, endBeat: action.endBeat + 1,
      }) };
    case "delete_track":
      return { title: "Delete", row: m("- {track}", { track: trackLabel(action, refLabels) }) };
    case "delete_device":
      return { title: "Delete", row: m("- Device {deviceName}{path} on {track}", {
        deviceName: action.deviceName, path: pathSuffix(action.devicePath, action.deviceIndex), track: trackLabel(action, refLabels),
      }) };
    case "delete_scene":
      return { title: "Delete", row: m("- Session View Scene {sceneIndex}{name}", {
        sceneIndex: action.sceneIndex, name: nameSuffix(action.sceneName),
      }) };
    case "delete_cue_point":
      return { title: "Delete", row: m("- Arrangement Cue Point{name} at beat {timeBeat}", {
        name: nameSuffix(action.cueName), timeBeat: action.timeBeat + 1,
      }) };
    default:
      return assertNever(action);
  }
}

function nameSuffix(name?: UiMessage): UiMessage {
  return name ? m(' "{name}"', { name }) : "";
}

function pathLabel(path: import("../live/device-tree.js").DevicePath): UiMessage {
  return path.nested?.length
    ? m("device {index} → chain/device {positions}", {
      index: path.deviceIndex,
      positions: path.nested.map(segment => `${segment.chainIndex}/${segment.deviceIndex}`).join(" → "),
    })
    : m("device {index}", { index: path.deviceIndex });
}

function pathSuffix(path?: import("../live/device-tree.js").DevicePath, index?: number): UiMessage {
  const location = path ?? (index === undefined ? undefined : { deviceIndex: index });
  return location ? m(" ({path})", { path: pathLabel(location) }) : "";
}

function laneLabel(laneIndex: number, laneName?: string): UiMessage {
  return m("Take Lane {laneIndex}{name}", { laneIndex, name: nameSuffix(laneName) });
}

function sourceLabel(source: import("../agent/action-schema.js").SampleSource): UiMessage {
  switch (source.kind) {
    case "selected":
      return m("selected Live object");
    case "session_audio_attachment":
      return m("Session audio attachment {attachmentId}", { attachmentId: source.attachmentId });
    case "request_audio_attachment":
      return m("current request audio input {number}", { number: source.audioIndex + 1 });
    case "audio_asset":
      return m("processed audio asset {assetRef}", { assetRef: source.assetRef });
    case "arrangement_audio_clip":
      return m("arrangement clip{name} at beat {startBeat} on {trackName}", {
        name: nameSuffix(source.clipName), startBeat: source.startBeat + 1, trackName: source.trackName,
      });
    case "session_audio_clip":
      return m("Session clip{name} in slot {slotIndex} on {trackName}", {
        name: nameSuffix(source.clipName), slotIndex: source.slotIndex, trackName: source.trackName,
      });
    case "simpler":
      return m("Simpler {deviceName}{path} on {trackName}", {
        deviceName: source.deviceName,
        path: pathSuffix(source.devicePath, source.deviceIndex),
        trackName: source.trackName,
      });
  }
}

function audioSettingsLabel(action: {
  isWarped?: boolean;
  loopSettings?: import("../agent/action-schema.js").ClipLoopSettingsInput;
}): UiMessage {
  return m("{warped}{loop}", {
    warped: action.isWarped === undefined ? "" : m(" · Warp: {state}", { state: switchState(action.isWarped) }),
    loop: action.loopSettings
      ? m(" · Loop range: {loopStart}–{loopEnd} · Start/end markers: {startMarker}–{endMarker} · Loop: {state}", {
        loopStart: action.loopSettings.loopStart, loopEnd: action.loopSettings.loopEnd,
        startMarker: action.loopSettings.startMarker, endMarker: action.loopSettings.endMarker,
        state: switchState(action.loopSettings.looping),
      }) : "",
  });
}

function switchState(enabled: boolean): UiMessage {
  return m(enabled ? "on" : "off");
}

function mixerParameterLabel(action: { parameter: "volume" | "panning" | "send"; sendIndex?: number }): UiMessage {
  return action.parameter === "send" ? m("send {index}", { index: action.sendIndex! }) : m(action.parameter);
}

function clipLocation(action: {
  clipName?: string;
  startBeat?: number;
  slotIndex?: number;
}): UiMessage {
  const clip = action.clipName ? m('clip "{name}"', { name: action.clipName }) : m("clip");
  return action.slotIndex === undefined
    ? m("{clip} at arrangement beat {startBeat}", { clip, startBeat: action.startBeat! + 1 })
    : m("{clip} in Session slot {slotIndex}", { clip, slotIndex: action.slotIndex });
}

function trackLabel(
  action: { trackName?: string; trackRef?: string },
  refLabels: ReadonlyMap<string, TrackRefLabel>,
): UiMessage {
  if (action.trackRef) {
    const target = refLabels.get(action.trackRef);
    if (target?.role === "return") {
      return m("Return track {index}{name}", {
        index: target.index!, name: nameSuffix(target.name),
      });
    }
    if (target?.role === "main") {
      return m("Main track{name}", { name: nameSuffix(target.name) });
    }
    if (target?.name) return target.createdAtStep === undefined
      ? m('track "{name}"', { name: target.name })
      : m('track "{name}" (created in step {step})', { name: target.name, step: target.createdAtStep });
    return m("unresolved track ({identifier})", { identifier: action.trackRef });
  }
  return action.trackName ? m('track "{name}"', { name: action.trackName }) : m("target track");
}

function assertNever(value: never): never {
  throw new Error(`Unsupported action diff: ${JSON.stringify(value)}`);
}
