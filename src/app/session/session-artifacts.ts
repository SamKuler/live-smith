import { listToolArtifacts, readToolArtifact } from "../../storage/tool-artifacts.js";
import { isSessionArtifactDeleted } from "../../storage/artifact-deletions.js";
import { MAX_MIDI_ARTIFACT_OVERVIEW_NOTES, artifactKey, artifactVersion, isArtifactRef, pendingArtifactParentFromEvents, primaryArtifactsFromEvents, type ArtifactRef, type ArtifactSelection, type ArtifactVersion, type ArtifactVersionSummary } from "../../agent/artifact-contracts.js";
import { listScoreArtifacts, readScoreArtifact, scoreArtifactSummary, type ScoreArtifactSummary } from "../../storage/score-artifacts.js";
import { publishedScoreView } from "../../score/project.js";
import type { ScoreDocumentView } from "../../score/types.js";
import { audioOutputDescriptor } from "../../audio-services/audio-output.js";
import type { MidiPreviewNote } from "../../agent/action-preview.js";
import { readAudioSessionState } from "../../storage/audio-assets.js";
import { listSavedAudioArtifacts, readSessionAudioArtifact } from "../../storage/audio-artifacts.js";
import { appendSessionEvent, loadSessionEvents, type SessionEvent } from "../../storage/events.js";
import { MAX_MIDI_ARTIFACT_NOTES, inspectMidiArtifacts, readMidiArtifact, midiArtifactPartSummaries, midiArtifactVersion, type MidiArtifactPartSummary, type ParsedMidiArtifact } from "../../storage/midi-artifacts.js";
import { listSessions } from "../../storage/sessions.js";
import { throwIfAborted } from "../../runtime/host.js";
import { normalizeSearchQuery, searchTextMatches } from "./search-contracts.js";
import { uiCatalogs } from "../../ui/i18n/messages.js";
import { listDeviceParameterApplications, listDeviceParameterArtifacts, readDeviceParameterArtifact } from "../../storage/device-parameter-artifacts.js";
import type { DeviceParameterSnapshot } from "../../agent/device-parameter-contracts.js";
import type { MidiNotationTiming } from "../../attachments/midi-notation.js";

export const ARTIFACT_PAGE_SIZE = 24;
export interface ArtifactOperationRecord {
  id: string;
  createdAt: string;
  artifact: ArtifactRef;
  action: "parameters" | "import";
  status: "applying" | "applied" | "restoring" | "restored" | "partial" | "kept" | "cancelled" | "failed" | "unknown";
  target?: string;
}
export interface ArtifactGeneration {
  toolName: string;
  callEventId: string;
  resultEventId: string;
  requestEventId?: string;
  parameters: string;
  parametersTruncated: boolean;
}
export interface SessionArtifact {
  ref: ArtifactRef;
  label: string;
  createdAt: string;
  sourceLabel: string;
  generation?: ArtifactGeneration;
  parent?: ArtifactRef;
  version?: ArtifactVersion & { groupLabel: string };
  versions?: ArtifactVersionSummary[];
  primary?: ArtifactRef;
  history?: ArtifactOperationRecord[];
  audio?: { byteLength: number; durationSeconds: number; mediaType: "audio/wav" | "audio/mpeg"; sampleRate: number; channels: number; jobId?: string };
  midi?: { durationBeats: number; noteCount: number; parts: MidiArtifactPartSummary[];
    notes: (MidiPreviewNote & { partId: string })[]; omittedNoteCount: number; notationTiming?: MidiNotationTiming };
  tool?: { description: string; inputKind: "none" | "midi" };
  score?: ScoreArtifactSummary & { document?: ScoreDocumentView; originals?: import("../../storage/score-drafts.js").ScoreOriginalFile[] };
  toolRun?: { toolArtifactId: string; runId: string; name?: string; version?: number };
  deviceParameters?: { parameterCount: number; target: DeviceParameterSnapshot["target"]; source: "captured" | "model" | "mcp"; parameters?: DeviceParameterSnapshot["parameters"] };
}
export interface SessionArtifactDetail { sessionId: string; artifact: SessionArtifact }
export interface SessionArtifacts {
  sessionId: string;
  query?: string;
  kind?: ArtifactRef["kind"];
  artifacts: SessionArtifact[];
  total: number;
  offset: number;
  unavailableCount: number;
  continuation?: ArtifactRef;
}
export interface MidiPartPreview {
  sessionId: string;
  artifactRef: string;
  partId: string;
  notes: (MidiPreviewNote & { partId: string })[];
  omittedNoteCount: number;
}
type SessionInput = { storageDirectory: string | undefined; sessionId: string; projectKey?: string; signal: AbortSignal };
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** Correlation comes from owned output IDs and the original persisted call, never current settings. */
export function artifactGenerationsFromEvents(events: readonly SessionEvent[]): Map<string, { generation: ArtifactGeneration; parent?: ArtifactRef; startedAt: string; endedAt: string }> {
  type PendingCall = { event: SessionEvent; ambiguous: boolean };
  const calls = new Map<string, PendingCall[]>();
  const enclosingCallIds = new Set(events.flatMap((event) => event.kind === "tool_call" && event.requestEventId ? [event.requestEventId] : []));
  const retainCalls = (keep: (entry: PendingCall) => boolean) => {
    for (const [name, entries] of calls) {
      const active = entries.filter(keep);
      if (active.length) calls.set(name, active);
      else calls.delete(name);
    }
  };
  const generations = new Map<string, { generation: ArtifactGeneration; parent?: ArtifactRef; startedAt: string; endedAt: string }>();
  for (const event of events) {
    // Initial requests are serialized; steering keeps the current request open.
    if (event.kind === "user" && !event.steeringReceipt) calls.clear();
    // Errors end leaf calls; enclosing workflows still own their terminal result.
    if (event.kind === "error") retainCalls((entry) => entry.ambiguous || enclosingCallIds.has(entry.event.id));
    if (event.kind === "tool_call" && event.name) {
      const pending = calls.get(event.name) ?? [];
      for (const entry of pending) entry.ambiguous = true;
      pending.push({ event, ambiguous: pending.length > 0 }); calls.set(event.name, pending);
    }
    if (event.kind !== "tool_result" || !event.name) continue;
    const pending = calls.get(event.name);
    const paired = pending?.shift();
    if (!pending?.length) calls.delete(event.name);
    if (!paired || paired.ambiguous) continue;
    const call = paired.event;
    // An enclosing result closes unfinished child calls even on failure or Stop.
    retainCalls((entry) => entry.event.requestEventId !== call.id);
    let result: unknown;
    try { result = JSON.parse(event.content); } catch { continue; }
    if (!record(result) || result.isError === true || result.status === "failed") continue;
    const meta = record(result._meta) ? result._meta["io.github.samkuler/live-smith-artifacts"] : undefined;
    const entries = record(meta) && meta.version === 1 ? meta.artifacts : result.artifacts;
    const refs = Array.isArray(entries) ? entries.flatMap((entry) => record(entry) && isArtifactRef({ kind: entry.kind, id: entry.artifactRef })
      ? [`${entry.kind}:${entry.artifactRef}`] : []) : [];
    if (typeof result.id === "string" && typeof result.createdAt === "string" && call.createdAt <= result.createdAt) refs.push(`job:${result.id}`);
    for (const ref of refs) {
      if (generations.has(ref)) continue;
      generations.set(ref, { startedAt: call.createdAt, endedAt: event.createdAt,
        generation: { toolName: call.name!, callEventId: call.id, resultEventId: event.id,
        ...(call.requestEventId ? { requestEventId: call.requestEventId } : {}),
        parameters: call.content.slice(0, 4000), parametersTruncated: call.content.length > 4000 },
      ...(call.parentCandidate ? { parent: { ...call.parentCandidate } } : {}) });
    }
  }
  return generations;
}

async function requireSession(input: SessionInput): Promise<void> {
  const session = (await listSessions(input.storageDirectory, input.projectKey)).find((entry) => entry.id === input.sessionId && !entry.archivedAt);
  if (!session) throw new Error("That Session is not available in this Live Set.");
  throwIfAborted(input.signal);
}

export async function assertSessionArtifact(input: SessionInput & { artifact: ArtifactRef }): Promise<void> {
  await requireSession(input);
  if (input.artifact.kind === "midi") await readMidiArtifact(input.storageDirectory, input.sessionId, input.artifact.id, input.signal);
  else if (input.artifact.kind === "score") await readScoreArtifact(input.storageDirectory, input.sessionId, input.artifact.id, input.signal);
  else if (input.artifact.kind === "tool") await readToolArtifact(input.storageDirectory, input.sessionId, input.artifact.id);
  else if (input.artifact.kind === "device-parameters") await readDeviceParameterArtifact(input.storageDirectory, input.sessionId, input.artifact.id);
  else {
    const read = await readSessionAudioArtifact(input.storageDirectory, input.sessionId, input.artifact.id, input.signal);
    if ("role" in read.asset && read.asset.role === "source") throw new Error("Choose a saved audio result.");
  }
}

export async function readSessionMidiPartPreview(input: SessionInput & { artifactRef: string; partId: string }): Promise<MidiPartPreview> {
  await requireSession(input);
  const { parsed } = await readMidiArtifact(input.storageDirectory, input.sessionId, input.artifactRef, input.signal);
  const part = parsed.parts.find((entry) => entry.id === input.partId);
  if (!part) throw new Error("Choose a source part from this Session MIDI artifact.");
  throwIfAborted(input.signal);
  return { sessionId: input.sessionId, artifactRef: input.artifactRef, partId: part.id,
    notes: part.notes.map((note) => ({ ...note, partId: part.id })),
    omittedNoteCount: 0 };
}

export async function selectSessionArtifact(input: SessionInput & { selection: ArtifactSelection }): Promise<void> {
  const selection = input.selection;
  if (selection.action === "prefer") throw new Error("Choose a source or primary version.");
  await requireSession(input);
  if (selection.candidate) await assertSessionArtifact({ ...input, artifact: selection.candidate });
  if (selection.action === "primary") {
    const catalog = await readSessionArtifactCatalog(input);
    const members = catalog.artifacts.filter((artifact) => artifactGroupKey(artifact) === artifactKey(selection.group));
    if (!members.length || selection.candidate && !members.some((artifact) => artifactKey(artifact.ref) === artifactKey(selection.candidate!))) {
      throw new Error("Choose a version from this Session work.");
    }
  }
  await appendSessionEvent(input.storageDirectory, input.sessionId, { kind: "candidate",
    content: selection.action === "primary"
      ? selection.candidate ? "Primary version selected." : "Primary version cleared."
      : selection.candidate ? "Source selected for the next request." : "Next-request source cleared.",
    candidateSelection: selection });
}

function artifactGroupKey(artifact: SessionArtifact): string {
  return artifactKey({ kind: artifact.ref.kind, id: artifact.version?.groupId ?? artifact.ref.id });
}

export async function readSessionArtifactCatalog(input: SessionInput & { includeHostMidi?: boolean; deferPrimaryValidation?: boolean }): Promise<{
  artifacts: SessionArtifact[]; unavailableCount: number; continuation?: ArtifactRef;
}> {
  await requireSession(input);
  const [listing, audio, pluginAudio, events, parameters, applications, tools, scores] = await Promise.all([
    inspectMidiArtifacts(input.storageDirectory, input.sessionId), input.storageDirectory
      ? readAudioSessionState(input.storageDirectory, input.sessionId) : Promise.resolve({ jobs: [], assets: [] }),
    listSavedAudioArtifacts(input.storageDirectory, input.sessionId),
    loadSessionEvents(input.storageDirectory, input.sessionId),
    listDeviceParameterArtifacts(input.storageDirectory, input.sessionId),
    listDeviceParameterApplications(input.storageDirectory, input.sessionId),
    listToolArtifacts(input.storageDirectory, input.sessionId),
    listScoreArtifacts(input.storageDirectory, input.sessionId),
  ]);
  const { jobs, assets } = audio;
  const generations = artifactGenerationsFromEvents(events);
  const generationAt = (key: string, createdAt: string) => {
    const source = generations.get(key);
    if (!source || createdAt < source.startedAt || createdAt > source.endedAt) return {};
    return { generation: source.generation, ...(source.parent ? { parent: source.parent } : {}) };
  };
  const selectedContinuation = pendingArtifactParentFromEvents(events);
  const continuation = selectedContinuation && !await isSessionArtifactDeleted(input.storageDirectory, input.sessionId, selectedContinuation)
    ? selectedContinuation : undefined;
  const jobMap = new Map(jobs.map((job) => [job.id, job]));
  const summaries: SessionArtifact[] = [
    ...scores.artifacts.map((artifact): SessionArtifact => ({ ref: { kind: "score", id: artifact.id }, label: artifact.label,
      createdAt: artifact.createdAt, sourceLabel: artifact.source.kind === "library" ? "Material Library" : artifact.source.kind === "mcp" ? artifact.source.clientName : artifact.source.kind === "model" ? "AI-generated score" : "Score editor",
      ...generationAt(`score:${artifact.id}`, artifact.createdAt),
      version: { ...artifact.version, groupLabel: artifact.label }, score: scoreArtifactSummary(artifact) })),
    ...tools.map((artifact): SessionArtifact => ({ ref: { kind: "tool", id: artifact.id }, label: artifact.label,
      createdAt: artifact.createdAt, sourceLabel: artifact.librarySource ? "Material Library" : artifact.actor.kind === "mcp" ? artifact.actor.clientName : "Interactive MIDI tool",
      version: { ...artifact.version, groupLabel: artifact.label },
      tool: { description: artifact.description, inputKind: artifact.inputKind } })),
    ...parameters.map((artifact): SessionArtifact => ({ ref: { kind: "device-parameters", id: artifact.id }, label: artifact.label,
      createdAt: artifact.createdAt, sourceLabel: artifact.source.kind === "mcp" ? artifact.source.clientName : artifact.source.kind === "captured" ? "Captured device parameters" : "AI-proposed device parameters",
      ...generationAt(`device-parameters:${artifact.id}`, artifact.createdAt),
      version: { ...artifact.version, groupLabel: artifact.label },
      deviceParameters: { parameterCount: artifact.parameters.length, target: artifact.target, source: artifact.source.kind } })),
    ...listing.artifacts.filter((artifact) => input.includeHostMidi || artifact.source?.kind !== "host").map((artifact): SessionArtifact => ({ ref: { kind: "midi", id: artifact.id }, label: artifact.label,
      createdAt: artifact.createdAt, sourceLabel: artifact.source?.kind === "library" ? "Material Library" : artifact.source?.kind === "tool" ? "Interactive MIDI tool" : artifact.source?.kind === "mcp" ? artifact.source.clientName : artifact.source?.kind === "model" ? "AI-generated MIDI" : artifact.source?.kind === "host" ? "Live MIDI source" : "Plugin-generated MIDI",
      ...generationAt(`midi:${artifact.id}`, artifact.createdAt),
      ...(artifact.source?.kind === "tool" ? { parent: { kind: "tool" as const, id: artifact.source.toolArtifactId }, toolRun: { toolArtifactId: artifact.source.toolArtifactId, runId: artifact.source.runId, ...(() => { const tool = tools.find(tool => artifact.source?.kind === "tool" && tool.id === artifact.source.toolArtifactId); return tool ? { name: tool.label, version: tool.version.number } : {}; })() } } : {}),
      version: { ...midiArtifactVersion(artifact), groupLabel: listing.artifacts.find((entry) => entry.id === midiArtifactVersion(artifact).groupId)?.label ?? artifact.label } })),
    ...assets.filter((asset) => asset.role !== "source" && jobMap.get(asset.jobId)?.outputAssets.some((output) => output.id === asset.id)).map((asset): SessionArtifact => {
      const job = jobMap.get(asset.jobId)!;
      return { ref: { kind: "audio", id: asset.id }, label: `${job.title || asset.label} · ${audioOutputDescriptor(asset.role)!.label}`, createdAt: job.createdAt,
        sourceLabel: [job.provider, job.modelId, job.operation].filter(Boolean).join(" · "),
        ...generationAt(`job:${job.id}`, job.createdAt),
        ...(job.artifactSource ? { parent: { ...job.artifactSource } } : {}),
        version: { ...artifactVersion(asset), groupLabel: job.title || asset.label },
        audio: { byteLength: asset.byteLength, durationSeconds: asset.durationSeconds, mediaType: asset.mediaType, sampleRate: asset.sampleRate, channels: asset.channels, jobId: job.id } };
    }),
    ...pluginAudio.map((artifact): SessionArtifact => ({ ref: { kind: "audio", id: artifact.id }, label: artifact.label,
      createdAt: artifact.createdAt, sourceLabel: "source" in artifact ? "Material Library" : "Plugin-generated audio",
      ...generationAt(`audio:${artifact.id}`, artifact.createdAt),
      ...("sourceArtifact" in artifact && artifact.sourceArtifact ? { parent: artifact.sourceArtifact } : {}),
      version: { ...artifact.version, groupLabel: artifact.label },
      audio: { byteLength: artifact.byteLength, durationSeconds: artifact.durationSeconds, mediaType: artifact.mediaType, sampleRate: artifact.sampleRate, channels: artifact.channels } })),
  ].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || artifactKey(a.ref).localeCompare(artifactKey(b.ref)));
  const artifacts = summaries;
  const groups = new Map<string, SessionArtifact[]>();
  for (const artifact of artifacts) {
    const key = artifactGroupKey(artifact);
    const group = groups.get(key) ?? [];
    group.push(artifact); groups.set(key, group);
  }
  const selectedPrimaries = primaryArtifactsFromEvents(events);
  const operations: ArtifactOperationRecord[] = applications.map((application) => ({
    id: application.id, createdAt: application.createdAt, artifact: { kind: "device-parameters", id: application.artifactId },
    action: "parameters", status: application.status,
    target: `${application.target.trackName} · ${application.target.deviceName}`,
  }));
  const outcomes = new Map(events.filter((event) => event.kind === "apply_result" && event.applyOperation)
    .map((event) => [event.applyOperation!.id, event]));
  for (const event of events) {
    if (event.kind !== "apply_requested" || !event.applyOperation) continue;
    const operation = event.applyOperation;
    const refs = [...operation.artifacts ?? []];
    for (const action of operation.plan?.actions ?? []) {
      if ("source" in action && action.source?.kind === "audio_asset") refs.push({ kind: "audio", id: action.source.assetRef });
    }
    const outcome = outcomes.get(operation.id);
    for (const ref of new Map(refs.map((ref) => [artifactKey(ref), ref])).values()) {
      if (ref.kind === "device-parameters") continue;
      operations.push({ id: operation.id, artifact: ref, action: "import", createdAt: outcome?.createdAt ?? event.createdAt,
        status: outcome?.applyOperation?.status as ArtifactOperationRecord["status"] ?? "unknown" });
    }
  }
  for (const [key, group] of groups) {
    const members = new Set(group.map((artifact) => artifactKey(artifact.ref)));
    const history = operations.filter((operation) => members.has(artifactKey(operation.artifact)))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    for (const artifact of group) artifact.history = history;
    const versioned = group.filter((artifact) => artifact.version);
    const versions = versioned.map((artifact): ArtifactVersionSummary => ({ id: artifact.ref.id,
      label: artifact.label, number: artifact.version!.number, createdAt: artifact.createdAt,
      ...(artifact.version!.derivedFromId ? { derivedFromId: artifact.version!.derivedFromId } : {}) }))
      .sort((a, b) => a.number - b.number || a.id.localeCompare(b.id));
    const groupLabel = versions[0]?.label;
    for (const artifact of versioned) {
      artifact.versions = versions;
      artifact.version!.groupLabel = groupLabel!;
    }
    const primary = selectedPrimaries.get(key);
    if (!primary || !group.some((artifact) => artifactKey(artifact.ref) === artifactKey(primary))) continue;
    if (!input.deferPrimaryValidation && (primary.kind === "midi" || primary.kind === "score")) {
      try { await assertSessionArtifact({ ...input, artifact: primary }); }
      catch { throwIfAborted(input.signal); continue; }
    }
    for (const artifact of group) artifact.primary = { ...primary };
  }
  await requireSession(input);
  return { artifacts, unavailableCount: listing.unavailableCount + scores.unavailableCount, ...(continuation ? { continuation } : {}) };
}

async function hydrateMidiArtifact(input: SessionInput, artifact: SessionArtifact, maximumNotes = MAX_MIDI_ARTIFACT_OVERVIEW_NOTES): Promise<SessionArtifact> {
  const { parsed } = await readMidiArtifact(input.storageDirectory, input.sessionId, artifact.ref.id, input.signal);
  const midi = midiArtifactPreview(parsed, maximumNotes);
  if (maximumNotes === MAX_MIDI_ARTIFACT_OVERVIEW_NOTES) delete midi.notationTiming;
  return { ...artifact, midi };
}

export function midiArtifactPreview(parsed: ParsedMidiArtifact, maximumNotes: number): NonNullable<SessionArtifact["midi"]> {
  return { durationBeats: parsed.durationBeats, noteCount: parsed.notes.length,
    notationTiming: parsed.notationTiming,
    parts: midiArtifactPartSummaries(parsed), notes: parsed.parts.flatMap((part) => part.notes.map((note) => ({ ...note, partId: part.id })))
      .sort((a, b) => a.startTime - b.startTime || a.pitch - b.pitch || a.partId.localeCompare(b.partId)).slice(0, maximumNotes),
    omittedNoteCount: Math.max(0, parsed.notes.length - maximumNotes) };
}

export function groupSessionArtifacts(artifacts: readonly SessionArtifact[]): SessionArtifact[][] {
  const groups = new Map<string, SessionArtifact[]>();
  for (const artifact of artifacts) {
    const key = artifactGroupKey(artifact);
    const group = groups.get(key) ?? [];
    group.push(artifact); groups.set(key, group);
  }
  return [...groups.values()].map((group) => group.sort((a, b) => (b.version?.number ?? 0) - (a.version?.number ?? 0)))
    .sort((a, b) => b[0]!.createdAt.localeCompare(a[0]!.createdAt) || artifactKey(a[0]!.ref).localeCompare(artifactKey(b[0]!.ref)));
}

/** Groups are ordered newest first; an available explicit primary overrides that default. */
export function defaultSessionArtifact(group: readonly SessionArtifact[]): SessionArtifact | undefined {
  const primary = group[0]?.primary;
  return primary ? group.find((artifact) => artifactKey(artifact.ref) === artifactKey(primary)) ?? group[0] : group[0];
}

export async function listSessionArtifacts(input: SessionInput & { offset?: number; query?: string; kind?: ArtifactRef["kind"] }): Promise<SessionArtifacts> {
  const catalog = await readSessionArtifactCatalog(input);
  const query = normalizeSearchQuery(input.query ?? "");
  const summaries = groupSessionArtifacts(catalog.artifacts.filter((artifact) => !input.kind || artifact.ref.kind === input.kind)).map((group) => {
    if (!query) return group;
    const matches = group.filter((artifact) => [artifact.label, artifact.sourceLabel, artifact.version ? `v${artifact.version.number}` : "",
      artifact.deviceParameters?.target.trackName ?? "", artifact.deviceParameters?.target.deviceName ?? "",
      ...Object.values(uiCatalogs).map((catalog) => catalog[artifact.sourceLabel] ?? "")]
      .some((text) => searchTextMatches(text, query)));
    return matches.length ? matches : group.some((artifact) => searchTextMatches(artifact.version?.groupLabel ?? "", query)) ? group : [];
  }).filter((group) => group.length > 0);
  const offset = input.offset ?? 0;
  const artifacts: SessionArtifact[] = [];
  let unavailableCount = catalog.unavailableCount;
  for (const group of summaries.slice(offset, offset + ARTIFACT_PAGE_SIZE)) {
    const selected = defaultSessionArtifact(group)!;
    const ordered = [selected, ...group.filter((artifact) => artifact !== selected)];
    for (const artifact of ordered) {
      throwIfAborted(input.signal);
      if (artifact.ref.kind === "score") {
        try { await assertSessionArtifact({ ...input, artifact: artifact.ref }); artifacts.push(artifact); break; }
        catch { throwIfAborted(input.signal); unavailableCount += 1; continue; }
      }
      if (artifact.ref.kind !== "midi") { artifacts.push(artifact); break; }
      try { artifacts.push(await hydrateMidiArtifact(input, artifact)); break; }
      catch { throwIfAborted(input.signal); unavailableCount += 1; }
    }
  }
  await requireSession(input);
  return { sessionId: input.sessionId, artifacts, total: summaries.length, offset, unavailableCount,
    ...(query ? { query } : {}),
    ...(input.kind ? { kind: input.kind } : {}),
    ...(catalog.continuation ? { continuation: catalog.continuation } : {}) };
}

export async function readSessionArtifact(input: SessionInput & { artifact: ArtifactRef;sourceId?:string }): Promise<SessionArtifactDetail> {
  const catalog = await readSessionArtifactCatalog(input);
  let artifact = catalog.artifacts.find((entry) => artifactKey(entry.ref) === artifactKey(input.artifact));
  if (!artifact) throw new Error("That saved artifact is not available in this Session.");
  if (artifact.ref.kind === "midi") artifact = await hydrateMidiArtifact(input, artifact, MAX_MIDI_ARTIFACT_NOTES);
  if (artifact.ref.kind === "score") {
    const saved = await readScoreArtifact(input.storageDirectory, input.sessionId, artifact.ref.id, input.signal);
    artifact = { ...artifact, score: { ...scoreArtifactSummary(saved.artifact), ...(saved.originals ? { originals: saved.originals } : {}), document: publishedScoreView(saved.document,input.sourceId) } };
  }
  if (artifact.ref.kind === "device-parameters") {
    const saved = await readDeviceParameterArtifact(input.storageDirectory, input.sessionId, artifact.ref.id);
    artifact = { ...artifact, deviceParameters: { parameterCount: saved.parameters.length, target: saved.target, source: saved.source.kind, parameters: saved.parameters } };
  }
  await requireSession(input);
  return { sessionId: input.sessionId, artifact };
}
