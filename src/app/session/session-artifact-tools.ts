import { createHash } from "node:crypto";
import { artifactKey } from "../../agent/artifact-contracts.js";
import { matchingMidiNotes, midiNoteFilterSchema, parseMidiNoteFilter, type MidiNoteFilter } from "../../agent/midi-note-query.js";
import { parseToolArguments } from "../../agent/tool-call-parser.js";
import type { ModelTool } from "../../model/provider.js";
import type { Toolset } from "../../plugins/registry.js";
import { createHostAbortController, throwIfAborted } from "../../runtime/host.js";
import { isSafeStorageId } from "../../storage/id.js";
import { MidiArtifactStorageError, readMidiArtifact, midiArtifactSummary, midiToolPartSummary, midiPartSelectionHint } from "../../storage/midi-artifacts.js";
import { midiArtifactView } from "../midi/midi-artifact-tools.js";
import { ARTIFACT_PAGE_SIZE, defaultSessionArtifact, groupSessionArtifacts, readSessionArtifactCatalog, type SessionArtifact } from "./session-artifacts.js";
import { MAX_SEARCH_QUERY_LENGTH, searchTextMatches } from "./search-contracts.js";
import { readDeviceParameterArtifact } from "../../storage/device-parameter-artifacts.js";
import { parameterArtifactView } from "../parameters/parameter-artifacts.js";
import { readScoreArtifact } from "../../storage/score-artifacts.js";
import { scoreArtifactView } from "../score/artifact-tools.js";

const kinds = ["midi", "audio", "score", "device-parameters", "tool"];
const reference = { type: "string", minLength: 1, maxLength: 128 };
const itemOffset = { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const listProperties = {
  artifactRef: reference, groupId: reference, kind: { type: "string", enum: kinds },
  query: { type: "string", maxLength: MAX_SEARCH_QUERY_LENGTH },
  offset: itemOffset, limit: { type: "integer", minimum: 1, maximum: ARTIFACT_PAGE_SIZE },
};
const midiProperties = {
  artifactRef: reference, partId: { type: "string", minLength: 1 }, noteFilter: midiNoteFilterSchema,
  offset: itemOffset, limit: { type: "integer", minimum: 1, maximum: 256 },
};

export const sessionArtifactTools = [{
  type: "function",
  function: {
    name: "list_session_artifacts",
    description: "List saved Session versions, including unconfirmed tool outputs. Use artifactRef for one exact version with MIDI parts and timing, groupId for a work's versions, kind for type and query for a case-insensitive label substring. Filters combine. Pages include artifacts, total and nextOffset when more versions remain. An unfiltered complete list may be a bare array. defaultForWork marks the primary or newest readable version across the work. MIDI bytes are verified on read, audio when consumed. Read details with inspect_midi_artifact, inspect_score_artifact or inspect_device_parameter_artifact. Use create_midi_clip_from_artifact with a listed partId or explicit mergeParts to import MIDI. Parameter snapshots are compared and applied through their Artifact card. Listing does not run a Plugin or change Live.",
    parameters: { type: "object", properties: listProperties, additionalProperties: false },
  },
}, {
  type: "function",
  function: {
    name: "inspect_midi_artifact",
    description: "Read exact notes for one saved MIDI source part using artifactRef and partId from the save result or list_session_artifacts. Time uses quarter-note beats from file start. Apply noteFilter before offset and limit (default 256). total counts matches, part.noteCount counts all notes, and sourceIndexes gives zero-based positions in the original part for filtered notes. Continue with nextOffset and the same filter. Reads this Session only.",
    parameters: { type: "object", properties: midiProperties, required: ["artifactRef", "partId"], additionalProperties: false },
  },
}] satisfies ModelTool[];

type SessionInput = { storageDirectory: string | undefined; sessionId: string; signal?: AbortSignal };

export function createSessionArtifactToolset(input: SessionInput): Toolset {
  return {
    id: "live-smith.artifacts",
    tools: () => sessionArtifactTools,
    async callTool(call) {
      throwIfAborted(input.signal);
      if (call.name !== "list_session_artifacts" && call.name !== "inspect_midi_artifact") return invalidArguments("Unknown Session artifact tool.");
      const inspect = call.name === "inspect_midi_artifact";
      const properties = inspect ? midiProperties : listProperties;
      let args: Record<string, unknown>, filter: MidiNoteFilter | undefined;
      try {
        args = parseToolArguments(call.arguments);
        if (Object.keys(args).some(key => !Object.hasOwn(properties, key))) {
          return invalidArguments(`${call.name} accepts only ${Object.keys(properties).join(", ")}.`);
        }
        if (args.noteFilter !== undefined) filter = parseMidiNoteFilter(args.noteFilter);
      } catch (error) {
        return invalidArguments(error instanceof Error ? error.message : "Provide a JSON object.");
      }
      if ((inspect || args.artifactRef !== undefined) && !isSafeStorageId(args.artifactRef)) {
        return invalidArguments("Use an exact artifactRef from list_session_artifacts in this Session.");
      }
      const offset = args.offset === undefined ? 0 : args.offset;
      const maximum = properties.limit.maximum, limit = args.limit === undefined ? maximum : args.limit;
      if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0) return invalidArguments("offset must be a nonnegative integer.");
      if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > maximum) {
        return invalidArguments(`limit must be an integer from 1 to ${maximum}.`);
      }
      if (inspect) {
        if (typeof args.partId !== "string" || !args.partId.trim()) return invalidArguments("Use a partId from list_session_artifacts with this artifactRef.");
        return inspectMidi(input, args.artifactRef as string, args.partId, offset, limit, filter);
      }
      if (args.kind !== undefined && (typeof args.kind !== "string" || !kinds.includes(args.kind))) {
        return invalidArguments(`Choose kind from ${kinds.join(", ")}.`);
      }
      if (args.groupId !== undefined && !isSafeStorageId(args.groupId)) return invalidArguments("Use version.groupId from a listed Session artifact.");
      if (args.query !== undefined && (typeof args.query !== "string" || args.query.length > MAX_SEARCH_QUERY_LENGTH)) {
        return invalidArguments(`query must be a label substring of up to ${MAX_SEARCH_QUERY_LENGTH} characters.`);
      }
      try {
        return await listVersions(input, args, offset, limit);
      } catch {
        throwIfAborted(input.signal);
        return { content: "The saved artifact catalog for this Session could not be read.", failed: true };
      }
    },
  };
}

async function inspectMidi(input: SessionInput, artifactRef: string, partId: string, offset: number, limit: number, filter?: MidiNoteFilter) {
  let saved;
  try {
    saved = await readMidiArtifact(input.storageDirectory, input.sessionId, artifactRef, input.signal);
  } catch (error) {
    throwIfAborted(input.signal);
    if (error instanceof MidiArtifactStorageError) {
      return invalidArguments("This MIDI artifactRef is unavailable in this Session. Choose a readable MIDI version from list_session_artifacts.");
    }
    return { content: "The saved MIDI file could not be read. Check its availability with list_session_artifacts.", failed: true };
  }
  const { artifact, parsed } = saved;
  const part = parsed.parts.find(entry => entry.id === partId);
  if (!part) return invalidArguments(midiPartSelectionHint(parsed));
  const matches = matchingMidiNotes(part.notes, filter);
  if (offset > matches.length) return invalidArguments(`Use offset 0 to ${matches.length} for the matching notes in this part.`);
  const page = matches.slice(offset, offset + limit);
  return { content: JSON.stringify({ artifactRef: artifact.id, label: artifact.label, part: midiToolPartSummary(artifact, part),
    offset, total: matches.length, notes: page.map(entry => entry.note),
    ...(filter ? { sourceIndexes: page.map(entry => entry.index) } : {}),
    ...(offset + limit < matches.length ? { nextOffset: offset + limit } : {}), timing: parsed.timing }),
    progressKey: JSON.stringify([artifact.id, artifact.sha256, part.id, offset, limit, filter?.startBeat, filter?.endBeat, filter?.minPitch, filter?.maxPitch]) };
}

async function listVersions(input: SessionInput, args: Record<string, unknown>, offset: number, limit: number) {
  const catalog = await readSessionArtifactCatalog({ ...input,
    signal: input.signal ?? createHostAbortController().signal, includeHostMidi: true, deferPrimaryValidation: true });
  const groups = groupSessionArtifacts(catalog.artifacts);
  const matches = groups.flat().filter(artifact =>
    (args.kind === undefined || artifact.ref.kind === args.kind) &&
    (args.artifactRef === undefined || artifact.ref.id === args.artifactRef) &&
    (args.groupId === undefined || artifact.version?.groupId === args.groupId) &&
    (args.query === undefined || searchTextMatches(artifact.label, args.query as string)));
  const total = matches.length;
  if (offset > total) return invalidArguments(`Use offset 0 to ${total} for these Session artifact filters.`);
  const page = new Set(matches.slice(offset, offset + limit));
  let unavailableCount = catalog.unavailableCount;
  const views = new Map<SessionArtifact, object>();
  const revisions: string[] = [];
  for (const group of groups) {
    if (!group.some(artifact => page.has(artifact))) continue;
    // Resolve the default across the work even when its primary lies outside this page.
    const preferred = defaultSessionArtifact(group)!;
    let selected: SessionArtifact | undefined;
    for (const artifact of [preferred, ...group.filter(entry => entry !== preferred)]) {
      if (selected && !page.has(artifact)) continue;
      throwIfAborted(input.signal);
      try {
        const { view, revision } = await readView(input, artifact);
        selected ??= artifact;
        if (!page.has(artifact)) continue;
        const primary = selected.primary && artifactKey(selected.primary) === artifactKey(selected.ref) ? selected.primary : undefined;
        views.set(artifact, { ...view, defaultForWork: selected === artifact, ...(primary ? { primary } : {}) });
        revisions.push(revision);
      } catch { throwIfAborted(input.signal); unavailableCount++; }
    }
  }
  const artifacts = [...page].filter(entry => views.has(entry)).map(entry => views.get(entry)!);
  const nextOffset = offset + page.size;
  const paged = Object.keys(args).length > 0 || nextOffset < total;
  const content = JSON.stringify(!paged && !unavailableCount ? artifacts : {
    artifacts, ...(paged ? { total, offset } : {}), ...(nextOffset < total ? { nextOffset } : {}),
    ...(unavailableCount ? { unavailableCount, warning: "One or more saved artifacts are unavailable. Their metadata was preserved." } : {}),
  });
  return { content, progressKey: createHash("sha256").update(JSON.stringify(revisions)).update(content).digest("hex") };
}

async function readView(input: SessionInput, artifact: SessionArtifact) {
  const { storageDirectory, sessionId, signal } = input;
  const { id, kind } = artifact.ref;
  if (kind === "device-parameters") {
    const saved = await readDeviceParameterArtifact(storageDirectory, sessionId, id);
    return { revision: saved.id, view: parameterArtifactView(saved) };
  }
  if (kind === "score") {
    const { artifact: saved } = await readScoreArtifact(storageDirectory, sessionId, id, signal);
    return { revision: saved.sha256, view: scoreArtifactView(saved) };
  }
  if (kind === "midi") {
    const { artifact: saved, parsed } = await readMidiArtifact(storageDirectory, sessionId, id, signal);
    return { revision: saved.sha256, view: midiArtifactView(saved, midiArtifactSummary(saved, parsed)) };
  }
  const { groupLabel: _groupLabel, ...version } = artifact.version!;
  const summary = { kind, artifactRef: id, label: artifact.label, createdAt: artifact.createdAt, version };
  return { revision: id, view: kind === "tool" ? { ...summary, ...artifact.tool } :
    { ...summary, mediaType: artifact.audio!.mediaType, durationSeconds: artifact.audio!.durationSeconds } };
}

function invalidArguments(content: string) {
  return { content, failed: true, invalidArguments: true };
}
