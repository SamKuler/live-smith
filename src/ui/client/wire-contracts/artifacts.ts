import { MAX_AUDIO_ASSET_BYTES, MAX_AUDIO_ASSET_DURATION_SECONDS } from "../../../audio-services/contracts.js";
import { isMidiNotationTiming } from "../../../attachments/midi-notation.js";
import { isArtifactRef, isArtifactVersion, MAX_MIDI_ARTIFACT_OVERVIEW_NOTES } from "../../../agent/artifact-contracts.js";
import type { MidiPartPreview, SessionArtifact, SessionArtifactDetail, SessionArtifacts } from "../../../app/session/session-artifacts.js";
import { MAX_SEARCH_QUERY_LENGTH, normalizeSearchQuery } from "../../../app/session/search-contracts.js";
import { isDeviceParameterSnapshot, isDeviceParameterTarget, MAX_DEVICE_PARAMETERS } from "../../../agent/device-parameter-contracts.js";
import { isScoreArtifactPreview } from "./score-artifacts.js";
// Mirrors MAX_MIDI_ARTIFACT_NOTES in storage/midi-artifacts.ts, which requires Node.
const MAX_SOURCE_NOTES = 4096;
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max;
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const previewNote = (value: unknown): value is MidiPartPreview["notes"][number] => record(value) && text(value.partId, 64) &&
  finite(value.pitch) && value.pitch <= 127 && finite(value.startTime) && finite(value.duration);
export function isMidiPartPreview(value: unknown): value is MidiPartPreview {
  return record(value) && typeof value.sessionId === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(value.sessionId) &&
    isArtifactRef({ kind: "midi", id: value.artifactRef }) && text(value.partId, 64) && value.partId.length > 0 &&
    Array.isArray(value.notes) && value.notes.length <= MAX_SOURCE_NOTES &&
    value.notes.every((note) => previewNote(note) && note.partId === value.partId) &&
    value.omittedNoteCount === 0;
}
export function isSessionArtifactDetail(value: unknown): value is SessionArtifactDetail {
  if (!record(value) || !text(value.sessionId, 128) || !isSessionArtifact(value.artifact, MAX_SOURCE_NOTES)) return false;
  if (value.artifact.ref.kind === "score") return isScoreArtifactPreview(value.artifact.score, true);
  return value.artifact.ref.kind === "device-parameters" ? value.artifact.deviceParameters?.parameters !== undefined : value.artifact.ref.kind !== "midi" || value.artifact.midi!.omittedNoteCount === 0;
}
export function isSessionArtifacts(value: unknown): value is SessionArtifacts {
  return record(value) && text(value.sessionId, 128) && Array.isArray(value.artifacts) && value.artifacts.length <= 24 &&
    (value.kind === undefined || typeof value.kind === "string" && ["audio", "midi", "device-parameters", "tool", "score"].includes(value.kind)) &&
    (value.query === undefined || text(value.query, MAX_SEARCH_QUERY_LENGTH) && value.query.length > 0 && normalizeSearchQuery(value.query) === value.query) &&
    finite(value.total) && finite(value.offset) && finite(value.unavailableCount) &&
    (value.continuation === undefined || isArtifactRef(value.continuation)) && value.artifacts.every((artifact) => isSessionArtifact(artifact, MAX_MIDI_ARTIFACT_OVERVIEW_NOTES));
}
function isSessionArtifact(artifact: unknown, maximumMidiNotes: number): artifact is SessionArtifact {
  if (!record(artifact) || !isArtifactRef(artifact.ref)) return false;
  const ref = artifact.ref;
  const primary = artifact.primary;
  return text(artifact.label, 512) &&
    text(artifact.createdAt, 64) && text(artifact.sourceLabel, 512) &&
    (artifact.version === undefined || record(artifact.version) &&
      isArtifactVersion({ groupId: artifact.version.groupId, number: artifact.version.number,
        ...(artifact.version.derivedFromId === undefined ? {} : { derivedFromId: artifact.version.derivedFromId }) }, ref.id) &&
      text(artifact.version.groupLabel, 512)) &&
    (artifact.versions === undefined || Array.isArray(artifact.versions) && artifact.versions.length > 0 &&
      artifact.versions.every((version) => record(version) && isArtifactRef({ kind: ref.kind, id: version.id }) && text(version.label, 512) &&
        Number.isSafeInteger(version.number) && Number(version.number) > 0 && text(version.createdAt, 64) &&
        (version.derivedFromId === undefined || isArtifactRef({ kind: ref.kind, id: version.derivedFromId })))) &&
    (primary === undefined || isArtifactRef(primary) && primary.kind === ref.kind &&
      (Array.isArray(artifact.versions) ? artifact.versions.some((version) => record(version) && version.id === primary.id)
        : primary.id === ref.id)) &&
    (artifact.parent === undefined || isArtifactRef(artifact.parent)) &&
    (artifact.history === undefined || Array.isArray(artifact.history) && artifact.history.every((entry) => record(entry) &&
      text(entry.id, 128) && text(entry.createdAt, 64) && Number.isFinite(Date.parse(entry.createdAt)) && isArtifactRef(entry.artifact) && entry.artifact.kind === ref.kind &&
      (Array.isArray(artifact.versions) ? artifact.versions.some((version) => record(version) && version.id === (entry.artifact as { id: string }).id) : entry.artifact.id === ref.id) &&
      typeof entry.action === "string" && ["parameters", "import"].includes(entry.action) &&
      typeof entry.status === "string" && ["applying", "applied", "restoring", "restored", "partial", "kept", "cancelled", "failed", "unknown"].includes(entry.status) &&
      (entry.target === undefined || text(entry.target, 1024)))) &&
    (artifact.generation === undefined || record(artifact.generation) && text(artifact.generation.toolName, 256) &&
      text(artifact.generation.callEventId, 128) && text(artifact.generation.resultEventId, 128) &&
      (artifact.generation.requestEventId === undefined || text(artifact.generation.requestEventId, 128)) &&
      text(artifact.generation.parameters, 4000) && typeof artifact.generation.parametersTruncated === "boolean") &&
    (artifact.toolRun === undefined || record(artifact.toolRun) && isArtifactRef({ kind: "tool", id: artifact.toolRun.toolArtifactId }) && text(artifact.toolRun.runId, 128) && (artifact.toolRun.name === undefined || text(artifact.toolRun.name, 160)) && (artifact.toolRun.version === undefined || Number.isInteger(artifact.toolRun.version) && Number(artifact.toolRun.version) > 0)) &&
    (ref.kind === "score" ? isScoreArtifactPreview(artifact.score)
      : ref.kind === "tool" ? record(artifact.tool) && text(artifact.tool.description, 4096) && ["none", "midi"].includes(String(artifact.tool.inputKind))
      : ref.kind === "device-parameters" ? record(artifact.deviceParameters) && isDeviceParameterTarget(artifact.deviceParameters.target) &&
      ["captured", "model", "mcp"].includes(String(artifact.deviceParameters.source)) && Number.isSafeInteger(artifact.deviceParameters.parameterCount) &&
      Number(artifact.deviceParameters.parameterCount) > 0 && Number(artifact.deviceParameters.parameterCount) <= MAX_DEVICE_PARAMETERS &&
      (artifact.deviceParameters.parameters === undefined || isDeviceParameterSnapshot({ target: artifact.deviceParameters.target, parameters: artifact.deviceParameters.parameters }) &&
        (artifact.deviceParameters.parameters as unknown[]).length === artifact.deviceParameters.parameterCount)
      : ref.kind === "audio" ? isArtifactAudioMetadata(artifact.audio) : isArtifactMidiPreview(artifact.midi, maximumMidiNotes));
}

export function isArtifactAudioMetadata(value: unknown): value is NonNullable<SessionArtifact["audio"]> {
  return record(value) && finite(value.durationSeconds) && value.durationSeconds > 0 && value.durationSeconds <= MAX_AUDIO_ASSET_DURATION_SECONDS &&
      finite(value.byteLength) && Number.isSafeInteger(value.byteLength) && value.byteLength > 0 && value.byteLength <= MAX_AUDIO_ASSET_BYTES &&
      Number.isInteger(value.sampleRate) && (value.mediaType === "audio/mpeg"
        ? [16_000, 22_050, 24_000, 32_000, 44_100, 48_000].includes(Number(value.sampleRate))
        : Number(value.sampleRate) >= 8_000 && Number(value.sampleRate) <= 192_000) &&
      Number.isInteger(value.channels) && Number(value.channels) >= 1 && Number(value.channels) <= (value.mediaType === "audio/mpeg" ? 2 : 8) &&
      (value.jobId === undefined || text(value.jobId, 128)) &&
      ["audio/wav", "audio/mpeg"].includes(value.mediaType as string);
}

export function isArtifactMidiPreview(value: unknown, maximumMidiNotes = MAX_SOURCE_NOTES): value is NonNullable<SessionArtifact["midi"]> {
  return record(value) && finite(value.durationBeats) && value.durationBeats > 0 && finite(value.noteCount) &&
        (value.notationTiming === undefined || isMidiNotationTiming(value.notationTiming)) &&
        Number.isSafeInteger(value.noteCount) && value.noteCount <= MAX_SOURCE_NOTES &&
        finite(value.omittedNoteCount) && Number.isSafeInteger(value.omittedNoteCount) && Array.isArray(value.parts) && value.parts.length <= 512 &&
        value.parts.every((part) => record(part) && text(part.id, 64) && finite(part.sourceTrackIndex) && finite(part.channel) &&
          finite(part.durationBeats) && finite(part.noteCount) && (part.sourceTrackName === undefined || text(part.sourceTrackName, 120))) &&
        Array.isArray(value.notes) && value.notes.length <= maximumMidiNotes &&
        value.noteCount === value.notes.length + value.omittedNoteCount && value.notes.every((note) => previewNote(note) &&
          (value as { parts: { id: string }[] }).parts.some((part) => part.id === note.partId));
}
