import type { Tool } from "@modelcontextprotocol/client";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { cloneJsonValue } from "../model/json-clone.js";
import { MAX_AGENT_PLAN_ACTIONS, validateAgentPlan, type AgentPlan } from "../agent/actions.js";
import { isArtifactLabel, type ArtifactPluginSource, type ArtifactRef } from "../agent/artifact-contracts.js";
import { MAX_AUDIO_ASSET_BYTES } from "../audio-services/contracts.js";
import { throwIfAborted } from "../runtime/host.js";
import { readSessionAudioArtifact, savePluginAudioArtifact, type PluginAudioArtifact } from "../storage/audio-artifacts.js";
import {
  MAX_MIDI_ARTIFACT_BYTES,
  midiPartSelectionHint,
  readMidiArtifact,
  saveMidiArtifactWithSummary,
  type MidiArtifact,
  type MidiPublication,
  type ParsedMidiArtifact,
} from "../storage/midi-artifacts.js";
import { isSafeStorageId } from "../storage/id.js";
import { copyAudioFileSafely } from "../live/audio-attachment-source.js";
import type { PluginArtifactToolContract, PluginToolResult } from "./contracts.js";

export type PluginSavedArtifact = (MidiArtifact & { kind: "midi"; summary: MidiPublication["summary"] }) | (PluginAudioArtifact & { kind: "audio" });

export function pluginMidiArtifact({ artifact, summary }: MidiPublication): PluginSavedArtifact {
  return { ...artifact, kind: "midi", summary };
}

export const LIVE_SMITH_ARTIFACT_META_KEY = "io.github.samkuler/live-smith-artifacts";
const argumentPattern = /^[A-Za-z][A-Za-z0-9_]{0,63}$/u;
const MAX_ARTIFACT_INPUTS = 4;

export const midiArtifactImportActionSchema = {
  type: "object",
  properties: {
    type: { type: "string", enum: ["create_midi_clip_from_artifact"] },
    trackName: { type: "string", minLength: 1 },
    trackRef: { type: "string", pattern: "^[A-Za-z][A-Za-z0-9_-]{0,63}$" },
    laneIndex: { type: "integer", minimum: 0, maximum: 4095 },
    laneName: { type: "string", minLength: 1 },
    startBeat: { type: "number" },
    name: { type: "string", minLength: 1 },
    partId: { type: "string", pattern: "^track-[0-9]+-channel-[0-9]+$",
      description: "Exact source part ID from the save result or list_session_artifacts. Required for a multitrack artifact unless mergeParts is explicitly true." },
    mergeParts: { type: "boolean", description: "Explicitly combine every source part into one Clip on the destination track." },
    artifactRef: {
      type: "string",
      minLength: 1,
      maxLength: 128,
      description: "Exact MIDI artifactRef from the save result or list_session_artifacts.",
    },
  },
  required: ["type", "startBeat", "artifactRef"],
  additionalProperties: false,
};

export function pluginArtifactContract(tool: Tool): PluginArtifactToolContract | undefined {
  const raw = tool._meta?.[LIVE_SMITH_ARTIFACT_META_KEY];
  if (raw === undefined) return undefined;
  // Older v1 tools may include a continuation hint; their ordinary artifact I/O remains supported.
  if (!plainRecord(raw) || Object.keys(raw).some((key) => !["version", "inputs", "outputs", "continuation"].includes(key)) ||
      raw.version !== 1 || !Array.isArray(raw.inputs) || !Array.isArray(raw.outputs) ||
      raw.inputs.length > MAX_ARTIFACT_INPUTS || raw.outputs.length !== 1) {
    throw new Error("Plugin artifact contract is invalid.");
  }
  const inputs = raw.inputs.map((entry) => {
    if (!plainRecord(entry) || Object.keys(entry).some((key) => !["argument", "kind"].includes(key)) ||
        typeof entry.argument !== "string" || !argumentPattern.test(entry.argument) || (entry.kind !== "audio" && entry.kind !== "midi")) {
      throw new Error("Plugin artifact input is invalid.");
    }
    return { argument: entry.argument as string, kind: entry.kind as "audio" | "midi" };
  });
  const outputs = raw.outputs.map((entry) => {
    if (!plainRecord(entry) || Object.keys(entry).some((key) => !["argument", "kind", "label", "format"].includes(key)) ||
        typeof entry.argument !== "string" || !argumentPattern.test(entry.argument) ||
        !isArtifactLabel(entry.label) || (entry.kind !== "midi" && entry.kind !== "audio") ||
        entry.kind === "midi" && entry.format !== undefined ||
        entry.kind === "audio" && entry.format !== undefined && entry.format !== "wav" && entry.format !== "mp3") {
      throw new Error("Plugin artifact output is invalid.");
    }
    return entry.kind === "audio"
      ? { argument: entry.argument, kind: "audio" as const, label: entry.label, format: (entry.format ?? "wav") as "wav" | "mp3" }
      : { argument: entry.argument, kind: "midi" as const, label: entry.label };
  });
  const argumentsSet = new Set([...inputs, ...outputs].map((entry) => entry.argument));
  if (argumentsSet.size !== inputs.length + outputs.length) throw new Error("Plugin artifact arguments conflict.");
  return { inputs, outputs };
}

export function modelSchemaForArtifactTool(
  inputSchema: Tool["inputSchema"],
  contract: PluginArtifactToolContract | undefined,
): Record<string, unknown> {
  const schema = cloneJsonValue(inputSchema) as Record<string, unknown>;
  if (!contract) return schema;
  if (!plainRecord(schema.properties)) throw new Error("Plugin artifact tool requires object properties.");
  if (schema.required !== undefined &&
      (!Array.isArray(schema.required) || !schema.required.every((entry) => typeof entry === "string"))) {
    throw new Error("Plugin artifact tool has an invalid required-field list.");
  }
  const properties = { ...schema.properties };
  const required = Array.isArray(schema.required) && schema.required.every((entry) => typeof entry === "string")
    ? new Set(schema.required)
    : new Set<string>();
  for (const input of contract.inputs) {
    if (!Object.hasOwn(properties, input.argument)) throw new Error("Plugin artifact input argument is missing from its schema.");
    properties[input.argument] = {
      type: "string",
      minLength: 1,
      maxLength: 128,
      description: `Opaque Session ${input.kind} artifact reference from Live Smith. This is not a filesystem path.`,
    };
    required.add(input.argument);
  }
  for (const output of contract.outputs) {
    if (!Object.hasOwn(properties, output.argument)) throw new Error("Plugin artifact output argument is missing from its schema.");
    delete properties[output.argument];
    required.delete(output.argument);
  }
  return {
    ...schema,
    properties,
    ...(required.size ? { required: [...required] } : { required: [] }),
  };
}

export async function callPluginToolWithArtifacts(input: ArtifactPluginSource & {
  contract: PluginArtifactToolContract;
  argumentsValue: unknown;
  storageDirectory: string | undefined;
  temporaryDirectory: string | undefined;
  sessionId: string;
  serverId: string;
  toolName: string;
  signal: AbortSignal;
  forbiddenPaths?: readonly string[];
  revisionOf?: ArtifactRef;
  call(argumentsValue: Record<string, unknown>): Promise<PluginToolResult>;
}): Promise<{ result: PluginToolResult; artifacts: PluginSavedArtifact[] }> {
  if (!plainRecord(input.argumentsValue)) throw new Error("Plugin tool arguments must be an object.");
  const temporaryRoot = input.temporaryDirectory ?? input.storageDirectory;
  if (!temporaryRoot || !path.isAbsolute(temporaryRoot)) throw new Error("Plugin artifact staging is unavailable.");
  const argumentsValue = cloneJsonValue(input.argumentsValue) as Record<string, unknown>;
  for (const output of input.contract.outputs) {
    if (Object.hasOwn(argumentsValue, output.argument)) throw new Error("Plugin output paths are host-owned.");
  }
  let stagingDirectory: string | undefined;
  try {
    stagingDirectory = await fs.mkdtemp(path.join(temporaryRoot, "live-smith-plugin-call-"));
    await fs.chmod(stagingDirectory, 0o700);
    const inputDirectory = path.join(stagingDirectory, "input");
    const outputDirectory = path.join(stagingDirectory, "output");
    await fs.mkdir(inputDirectory, { mode: 0o700 });
    await fs.mkdir(outputDirectory, { mode: 0o700 });
    const directorySnapshots = await Promise.all([stagingDirectory, outputDirectory].map(async (directory) => {
      const info = await fs.lstat(directory);
      return { directory, dev: info.dev, ino: info.ino };
    }));
    for (const [index, descriptor] of input.contract.inputs.entries()) {
      const artifactRef = argumentsValue[descriptor.argument];
      if (typeof artifactRef !== "string") throw new Error("Plugin artifact input reference is invalid.");
      const file = descriptor.kind === "midi"
        ? await readMidiArtifact(input.storageDirectory, input.sessionId, artifactRef, input.signal)
        : await readSessionAudioArtifact(input.storageDirectory, input.sessionId, artifactRef, input.signal);
      const bytes = file.bytes;
      const extension = "asset" in file ? file.asset.mediaType === "audio/mpeg" ? "mp3" : "wav" : "mid";
      const target = path.join(inputDirectory, `${index + 1}.${extension}`);
      await fs.writeFile(target, bytes, { flag: "wx", mode: 0o400 });
      argumentsValue[descriptor.argument] = target;
    }
    const output = input.contract.outputs[0]!;
    const outputName = output.kind === "midi" ? "1.mid" : `1.${output.format}`;
    const outputPath = path.join(outputDirectory, outputName);
    argumentsValue[output.argument] = outputPath;
    throwIfAborted(input.signal);
    const result = await input.call(argumentsValue);
    throwIfAborted(input.signal);
    const assertStaging = async () => {
      for (const snapshot of directorySnapshots) {
        const actual = await fs.lstat(snapshot.directory);
        if (!actual.isDirectory() || actual.isSymbolicLink() || actual.dev !== snapshot.dev || actual.ino !== snapshot.ino) {
          throw new Error("Plugin artifact staging changed during execution.");
        }
      }
    };
    await assertStaging();
    const realStaging = await fs.realpath(stagingDirectory);
    assertPluginResultHasNoPrivatePaths(result, [
      stagingDirectory,
      realStaging,
      ...(input.forbiddenPaths ?? []),
    ]);
    if (result.isError) return { result, artifacts: [] };
    const entries = await fs.readdir(outputDirectory);
    if (entries.length !== 1 || entries[0] !== outputName) throw new Error("Plugin produced undeclared artifact output.");
    const bytes = await readRegularOutput(outputPath, output.kind === "midi" ? MAX_MIDI_ARTIFACT_BYTES : MAX_AUDIO_ASSET_BYTES, input.signal);
    await assertStaging();
    if (output.kind === "audio") {
      const artifact = await savePluginAudioArtifact(input.storageDirectory, input.sessionId, {
        ...(input.pluginId === undefined ? { connectionId: input.connectionId } : { pluginId: input.pluginId }),
        serverId: input.serverId, toolName: input.toolName, label: output.label, format: output.format,
        ...(input.revisionOf ? { revisionOf: input.revisionOf } : {}), bytes, signal: input.signal,
      });
      return { result, artifacts: [{ ...artifact, kind: "audio" }] };
    }
    const publication = await saveMidiArtifactWithSummary(input.storageDirectory, input.sessionId, {
      ...(input.pluginId === undefined ? { connectionId: input.connectionId } : { pluginId: input.pluginId }),
      serverId: input.serverId,
      toolName: input.toolName,
      label: output.label,
      ...(input.revisionOf?.kind === "midi" ? { revisionOf: input.revisionOf.id } : {}),
      bytes,
      signal: input.signal,
    });
    return { result, artifacts: [pluginMidiArtifact(publication)] };
  } finally {
    if (stagingDirectory) await fs.rm(stagingDirectory, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function materializeMidiArtifactActionPlan(input: {
  argumentsJson: string;
  storageDirectory: string | undefined;
  sessionId: string;
  signal: AbortSignal;
}): Promise<AgentPlan> {
  let value: unknown;
  try { value = JSON.parse(input.argumentsJson || "{}"); }
  catch { throw new Error("Invalid JSON arguments for tool call."); }
  if (!plainRecord(value) || !Array.isArray(value.actions) || value.actions.length > MAX_AGENT_PLAN_ACTIONS) {
    return validateAgentPlan(value);
  }
  const actions: unknown[] = [];
  const sources = new Map<string, ParsedMidiArtifact>();
  for (const [index, raw] of value.actions.entries()) {
    if (!plainRecord(raw) || raw.type !== "create_midi_clip_from_artifact") {
      actions.push(raw);
      continue;
    }
    throwIfAborted(input.signal);
    const prefix = `Action ${index + 1}:`;
    const fields = midiArtifactImportActionSchema.properties;
    if (Object.keys(raw).some(key => !Object.hasOwn(fields, key))) {
      throw new Error(`${prefix} create_midi_clip_from_artifact accepts only ${Object.keys(fields).join(", ")}.`);
    }
    const { type: _type, artifactRef, partId, mergeParts, ...clip } = raw;
    if (!isSafeStorageId(artifactRef)) throw new Error(`${prefix} use an exact MIDI artifactRef from this Session.`);
    if (mergeParts !== undefined && typeof mergeParts !== "boolean" ||
        partId !== undefined && (typeof partId !== "string" || mergeParts === true)) {
      throw new Error(`${prefix} supply a partId or set mergeParts to true to combine all parts.`);
    }
    let parsed = sources.get(artifactRef);
    if (!parsed) {
      try {
        ({ parsed } = await readMidiArtifact(input.storageDirectory, input.sessionId, artifactRef, input.signal));
      } catch (error) {
        throwIfAborted(input.signal);
        throw new Error(`${prefix} could not read this Session's MIDI file. Check its artifactRef with list_session_artifacts.`, { cause: error });
      }
      sources.set(artifactRef, parsed);
    }
    const source = mergeParts === true ? parsed : partId === undefined
      ? parsed.parts.length === 1 ? parsed.parts[0] : undefined
      : parsed.parts.find(part => part.id === partId);
    if (!source) throw new Error(`${prefix} ${midiPartSelectionHint(parsed)} To combine every part, set mergeParts to true.`);
    actions.push({ ...clip, type: "create_midi_clip", notes: source.notes,
      durationBeats: partId === undefined ? parsed.durationBeats : source.durationBeats });
  }
  return validateAgentPlan({ ...value, actions });
}

async function readRegularOutput(target: string, maximumBytes: number, signal: AbortSignal): Promise<Uint8Array> {
  throwIfAborted(signal);
  const before = await fs.lstat(target);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size < 1 ||
      before.size > maximumBytes) throw new Error("Plugin artifact output is not a bounded regular file.");
  return copyAudioFileSafely(target, signal, maximumBytes);
}

export function assertPluginResultHasNoPrivatePaths(
  value: unknown,
  paths: readonly string[],
): void {
  const candidates = [...new Set(paths.filter((entry) => entry && path.isAbsolute(entry)))];
  const pending = [value];
  while (pending.length) {
    const current = pending.pop();
    if (typeof current === "string" && candidates.some((candidate) => current.includes(candidate))) {
      throw new Error("Plugin result contains a private filesystem path.");
    }
    if (Array.isArray(current)) pending.push(...current);
    else if (plainRecord(current)) pending.push(...Object.values(current));
  }
}

function plainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype;
}
