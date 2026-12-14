import { Buffer } from "node:buffer";
import { isArtifactLabel } from "../agent/artifact-contracts.js";
import type { MidiStartTiming } from "../attachments/midi-file-settings.js";
import type { ToolAlgorithmJson } from "../runtime/tool-algorithm-contract.js";
import { parseMidiStartTiming } from "./midi-timing.js";
import { isPlainJsonObject, parseToolParameterSchema, parseToolParameters, snapshotToolJsonObject } from "./parameters.js";

export type JsonObject = { [key: string]: ToolAlgorithmJson };
export type ToolInputKind = "none" | "midi";

export interface ToolDefinition extends MidiStartTiming {
  name: string;
  description: string;
  html: string;
  source: string;
  inputKind: ToolInputKind;
  parametersSchema: JsonObject;
  defaults: JsonObject;
}

/** Exact JSON passed to and returned by the algorithm, without SMF metadata. */
export interface ToolMidiSnapshot {
  durationBeats: number;
  tracks: Array<{
    name: string;
    channel: number;
    notes: Array<{ pitch: number; startTime: number; duration: number; velocity: number }>;
  }>;
}

export const TOOL_DEFINITION_LIMITS = {
  bytes: 1024 * 1024,
  htmlBytes: 512 * 1024,
  sourceBytes: 512 * 1024,
  descriptionBytes: 4096,
} as const;

const definitionKeys = ["name", "description", "html", "source", "inputKind", "parametersSchema", "defaults"];

export function parseToolDefinition(value: unknown): ToolDefinition {
  const error = "Interactive tool definition is invalid or exceeds 1 MiB.";
  const definition = snapshotToolJsonObject(value, TOOL_DEFINITION_LIMITS.bytes, error);
  const timing = parseMidiStartTiming(definition);
  if (!hasExactKeys(definition, [...definitionKeys, ...Object.keys(timing)]) || !isArtifactLabel(definition.name) ||
      !isToolDescription(definition.description) || !isToolInputKind(definition.inputKind)) throw new Error(error);
  if (definition.inputKind === "midi" && Object.keys(timing).length) {
    throw new Error("MIDI transformers inherit the source timing. Set tempoBpm and timeSignature only for inputKind=none.");
  }
  if (!isToolSource(definition.source) || !isToolText(definition.html, TOOL_DEFINITION_LIMITS.htmlBytes)) {
    throw new Error("Interactive tools require HTML and algorithm source of at most 512 KiB each.");
  }
  const parametersSchema = parseToolParameterSchema(definition.parametersSchema);
  return {
    name: definition.name,
    description: definition.description,
    html: definition.html,
    source: definition.source,
    inputKind: definition.inputKind,
    ...timing,
    parametersSchema,
    defaults: parseToolParameters(parametersSchema, definition.defaults),
  };
}

export function isToolInputKind(value: unknown): value is ToolInputKind {
  return value === "none" || value === "midi";
}

export function isToolDescription(value: unknown): value is string {
  return typeof value === "string" && Buffer.byteLength(value) <= TOOL_DEFINITION_LIMITS.descriptionBytes;
}

export function isToolSource(value: unknown): value is string {
  return isToolText(value, TOOL_DEFINITION_LIMITS.sourceBytes);
}

export function isToolSeed(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 0xffffffff;
}

function isToolText(value: unknown, maximumBytes: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && !value.includes("\0") &&
    Buffer.byteLength(value) <= maximumBytes;
}

export function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

/** Storage validates the JSON shape. MIDI timing and range validation belong to authoring. */
export function isToolMidiSnapshot(value: unknown): value is ToolMidiSnapshot {
  return isPlainJsonObject(value) && hasExactKeys(value, ["durationBeats", "tracks"]) &&
    isFiniteNumber(value.durationBeats) && Array.isArray(value.tracks) && value.tracks.every(track =>
      isPlainJsonObject(track) && hasExactKeys(track, ["name", "channel", "notes"]) &&
      typeof track.name === "string" && isFiniteNumber(track.channel) && Array.isArray(track.notes) &&
      track.notes.every(note => isPlainJsonObject(note) && hasExactKeys(note, ["pitch", "startTime", "duration", "velocity"]) &&
        isFiniteNumber(note.pitch) && isFiniteNumber(note.startTime) &&
        isFiniteNumber(note.duration) && isFiniteNumber(note.velocity)));
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}
