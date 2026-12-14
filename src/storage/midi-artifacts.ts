import { deletedArtifactVersions, isSessionArtifactDeleted, libraryArtifactCopyId, readSessionArtifactDeletions } from "./artifact-deletions.js";
import { isMcpToolActor, type ToolActor } from "../agent/tool-actor.js";
import { openVerifiedStoredStream, type SessionFileExport } from "./file-export.js";
import { allocateArtifactVersion, artifactVersion, isArtifactLabel, isArtifactVersion, type ArtifactPluginSource, type ArtifactVersion } from "../agent/artifact-contracts.js";
import type { NoteDescription } from "@ableton-extensions/sdk";
import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import * as path from "node:path";
import { TextDecoder, isDeepStrictEqual } from "node:util";

import { AttachmentProcessingError } from "../attachments/contracts.js";
import { parseStandardMidi } from "../attachments/midi.js";
import { performanceTempoBpm, type MidiStartTiming } from "../attachments/midi-file-settings.js";
import type { MidiNotationTiming } from "../attachments/midi-notation.js";
import { isSafePluginId } from "../plugins/contracts.js";
import { throwIfAborted } from "../runtime/host.js";
import { isMissingFileError } from "./errors.js";
import { createStorageId, isSafeStorageId, requireSafeStorageId } from "./id.js";
import { isStorageCommitOutcomeUnknownError, requireActiveStorageTransaction, withStorageTransaction, type StorageTransactionContext } from "./persistence.js";
import { isLibraryImportSource, materialIdentity, publishMaterialOwner, retainMaterialReference, type LibraryImportSource } from "./material-reference.js";
import { listStoredChildren, readStoredBytes, storedEntry, storedTreeExists, removeStoredEntry, removeStoredTree, writeStoredBytes, writeStoredJson } from "./sqlite.js";
import { listSessions, persistTransientSessionInTransaction } from "./sessions.js";

export const MAX_MIDI_ARTIFACT_BYTES = 8 * 1024 * 1024;
export const MAX_MIDI_ARTIFACTS_PER_SESSION = 64;
export const MAX_MIDI_SESSION_BYTES = 64 * 1024 * 1024;
export const MAX_MIDI_ARTIFACT_NOTES = 4096;
export const MAX_MIDI_ARTIFACT_TRACKS = 32;
const MAX_MIDI_DURATION_BEATS = 100_000;
const MAX_MIDI_METADATA_BYTES = 4 * 1024;
const MAX_LEGACY_CONTINUATION_BYTES = 64 * 1024;
const metadataKeys = new Set([
  "id", "sessionId", "pluginId", "connectionId", "source", "generationKind", "serverId", "toolName", "label", "byteLength",
  "sha256", "format", "trackCount", "ticksPerQuarterNote", "noteCount",
  "durationBeats", "createdAt", "version",
]);
const hashPattern = /^[a-f0-9]{64}$/u;
const ownerIdPattern = /^[^\u0000-\u001f\u007f]{1,128}$/u;

export type MidiArtifactPluginSource = ArtifactPluginSource;

export type MidiArtifactVersion = ArtifactVersion;

export function midiArtifactVersion(artifact: MidiArtifact): MidiArtifactVersion {
  return artifactVersion(artifact);
}

export type MidiArtifactHostSource =
  | ToolActor
  | LibraryImportSource
  | { kind: "tool"; toolArtifactId: string; runId: string }
  | { kind: "host"; operation: "live-midi-context" | "midi-conditioning-context" };

export type MidiArtifactSource =
  | (MidiArtifactPluginSource & { source?: never })
  | { source: MidiArtifactHostSource; pluginId?: never; connectionId?: never };

export type MidiArtifact = MidiArtifactSource & {
  generationKind?: "continuation";
  id: string;
  sessionId: string;
  serverId: string;
  toolName: string;
  label: string;
  byteLength: number;
  sha256: string;
  format: 0 | 1;
  trackCount: number;
  ticksPerQuarterNote: number;
  noteCount: number;
  durationBeats: number;
  createdAt: string;
  version?: MidiArtifactVersion;
};

export interface ParsedMidiArtifact {
  format: 0 | 1;
  trackCount: number;
  ticksPerQuarterNote: number;
  durationBeats: number;
  notes: NoteDescription[];
  parts: MidiArtifactPart[];
  timing: MidiStartTiming & { tempoEventCount: number; timeSignatureEventCount: number };
  notationTiming: MidiNotationTiming;
}

/** A note-bearing SMF track/channel pair. Identity is independent of names. */
export interface MidiArtifactPart {
  id: string;
  sourceTrackIndex: number;
  sourceTrackName?: string;
  channel: number;
  durationBeats: number;
  notes: NoteDescription[];
}

export type MidiArtifactPartSummary = Omit<MidiArtifactPart, "notes"> & { noteCount: number };

export function midiArtifactPartSummaries(parsed: ParsedMidiArtifact): MidiArtifactPartSummary[] {
  return parsed.parts.map(part => midiArtifactPartSummary(part));
}

function midiArtifactPartSummary({ notes, sourceTrackName, ...part }: MidiArtifactPart, includeName = true): MidiArtifactPartSummary {
  return { ...part, ...(includeName && sourceTrackName ? { sourceTrackName: sourceTrackName.slice(0, 120) } : {}), noteCount: notes.length };
}

/** Only direct authors supply names independently of imported files and their private staging paths. */
export function midiToolPartSummary(artifact: MidiArtifact, part: MidiArtifactPart): MidiArtifactPartSummary {
  const author = artifact.source?.kind;
  return midiArtifactPartSummary(part, author === "model" || author === "mcp");
}

export function midiPartSelectionHint(parsed: ParsedMidiArtifact): string {
  const ids = parsed.parts.slice(0, MAX_MIDI_ARTIFACT_TRACKS).map(part => part.id);
  return `Choose a partId from this MIDI version. Available IDs include ${ids.join(", ")}.` +
    (parsed.parts.length > ids.length ? " Use list_session_artifacts with this artifactRef for all parts." : "");
}

export interface MidiArtifactListing {
  artifacts: MidiArtifact[];
  unavailableCount: number;
}

export class MidiArtifactStorageError extends Error {
  constructor(message = "Saved MIDI artifact data is invalid, unavailable, or changed.") {
    super(message);
    this.name = "MidiArtifactStorageError";
  }
}

export function parseMidiArtifact(bytes: Uint8Array, signal?: AbortSignal): ParsedMidiArtifact {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 22 || bytes.byteLength > MAX_MIDI_ARTIFACT_BYTES) {
    throw new MidiArtifactStorageError("MIDI artifacts must be valid Standard MIDI Files of at most 8 MiB.");
  }
  let midi;
  try {
    midi = parseStandardMidi(bytes, { purpose: "artifact", ...(signal ? { signal } : {}) });
  } catch (error) {
    throwIfAborted(signal);
    if (error instanceof AttachmentProcessingError) throw invalidMidi();
    throw error;
  }
  const tickNotes = midi.tracks.flatMap((track) => track.notes.map((note) => ({ ...note, trackIndex: track.index })));
  if (tickNotes.length < 1 || tickNotes.some((note) => note.durationTicks === null || note.durationTicks <= 0)) {
    throw invalidMidi();
  }
  tickNotes.sort((left, right) => left.startTick - right.startTick || left.pitch - right.pitch ||
    left.trackIndex - right.trackIndex || left.velocity - right.velocity);
  const { durationBeats, ticksPerQuarterNote, trackCount } = midi;
  if (!Number.isFinite(durationBeats) || durationBeats <= 0 || durationBeats > MAX_MIDI_DURATION_BEATS) {
    throw invalidMidi();
  }
  const timing: ParsedMidiArtifact["timing"] = { tempoEventCount: 0, timeSignatureEventCount: 0 };
  const timeSignatures: MidiNotationTiming["timeSignatures"] = [];
  let startPeriod: number | undefined;
  for (const track of midi.tracks) {
    for (const event of track.events) {
      if (event.type === "tempo") {
        timing.tempoEventCount++;
        if (track.index === 0 && event.tick === 0) startPeriod = event.microsecondsPerQuarterNote;
      } else if (event.type === "time_signature") {
        timing.timeSignatureEventCount++;
        if (track.index === 0 && event.tick === 0) timing.timeSignature = { numerator: event.numerator, denominator: event.denominator };
        timeSignatures.push({ tick: event.tick, sourceTrackIndex: track.index, numerator: event.numerator, denominatorPower: event.denominatorPower });
      }
    }
  }
  if (startPeriod !== undefined) timing.tempoBpm = performanceTempoBpm(startPeriod);
  timeSignatures.sort((left, right) => left.tick - right.tick || left.sourceTrackIndex - right.sourceTrackIndex);
  return {
    format: midi.format as 0 | 1,
    trackCount,
    ticksPerQuarterNote,
    durationBeats,
    timing,
    notationTiming: { ticksPerQuarterNote, timeSignatures },
    parts: midi.tracks.flatMap((track) => [...new Set(track.notes.map((note) => note.channel))]
      .sort((a, b) => a - b).map((channel) => ({
        id: `track-${track.index}-channel-${channel}`,
        sourceTrackIndex: track.index,
        ...(track.name ? { sourceTrackName: track.name } : {}),
        channel,
        durationBeats: track.durationBeats,
        notes: tickNotes.filter((note) => note.trackIndex === track.index && note.channel === channel)
          .map((note) => ({ pitch: note.pitch, startTime: note.startTick / ticksPerQuarterNote,
            duration: note.durationTicks! / ticksPerQuarterNote, velocity: note.velocity })),
      }))),
    notes: tickNotes.map((note) => ({
      pitch: note.pitch,
      startTime: note.startTick / ticksPerQuarterNote,
      duration: note.durationTicks! / ticksPerQuarterNote,
      velocity: note.velocity,
    })),
  };
}

export interface MidiPublication {
  artifact: MidiArtifact;
  summary: { parts: MidiArtifactPartSummary[]; timing: ParsedMidiArtifact["timing"] };
}

export function midiArtifactSummary(artifact: MidiArtifact, parsed: ParsedMidiArtifact): MidiPublication["summary"] {
  return { parts: parsed.parts.map(part => midiToolPartSummary(artifact, part)), timing: parsed.timing };
}

type MidiArtifactInput = MidiArtifactSource & {
  serverId: string;
  toolName: string;
  label: string;
  bytes: Uint8Array;
  signal: AbortSignal;
  revisionOf?: string;
  groupWith?: string;
};

export async function saveMidiArtifact(
  storageDirectory: string | undefined, sessionId: string, input: MidiArtifactInput,
): Promise<MidiArtifact> {
  return (await saveMidiArtifactWithSummary(storageDirectory, sessionId, input)).artifact;
}

export async function saveMidiArtifactWithSummary(
  storageDirectory: string | undefined, sessionId: string, input: MidiArtifactInput,
): Promise<MidiPublication> {
  return publishMidiArtifact(storageDirectory, sessionId, input);
}

/** A run receipt reserves this identity before publication; retries must match its content. */
export async function publishToolMidiArtifact(
  storageDirectory: string, sessionId: string,
  input: { id: string; toolArtifactId: string; runId: string; label: string; bytes: Uint8Array; signal: AbortSignal; assertCurrent(): void; projectKey?: string },
): Promise<MidiPublication> {
  requireSafeStorageId(input.id, "MIDI artifact ID");
  return publishMidiArtifact(storageDirectory, sessionId, { source: { kind: "tool", toolArtifactId: input.toolArtifactId, runId: input.runId },
    serverId: "host", toolName: "run_interactive_tool", label: input.label, bytes: input.bytes, signal: input.signal }, input.id, input.assertCurrent, input.projectKey);
}

/** Check known capacity before a run receipt accepts a new output. The publisher checks again. */
export async function assertToolMidiPublicationCapacity(
  storageDirectory: string, sessionId: string, outputMidiId: string, byteLength: number,
): Promise<void> {
  requireSafeStorageId(sessionId, "Session ID"); requireSafeStorageId(outputMidiId, "MIDI artifact ID");
  return withStorageTransaction(storageDirectory, async () => {
    await requireSession(storageDirectory, sessionId);
    const directory = await bindSessionDirectory(storageDirectory, sessionId, true);
    const entries = await readArtifacts(directory!);
    if (await isSessionArtifactDeleted(storageDirectory, sessionId, { kind: "midi", id: outputMidiId })) throw new MidiArtifactStorageError("This MIDI artifact was deleted.");
    if (entries.records.some(entry => entry.id === outputMidiId)) return;
    await assertPublicationCapacity(directory!, entries, byteLength, outputMidiId);
  });
}

async function assertPublicationCapacity(
  directory: DirectoryBinding, entries: MidiArtifactListing, byteLength: number, fixedId?: string,
): Promise<void> {
  const addedBytes = fixedId && await storedEntry(directory.storageDirectory, blobPath(directory, fixedId)) ? 0 : byteLength;
  if (entries.artifacts.length + entries.unavailableCount >= MAX_MIDI_ARTIFACTS_PER_SESSION ||
      await storedMidiBytes(directory) + addedBytes > MAX_MIDI_SESSION_BYTES) {
    throw new MidiArtifactStorageError("This Session has reached its MIDI artifact storage limit.");
  }
}

async function publishMidiArtifact(
  storageDirectory: string | undefined, sessionId: string, input: MidiArtifactInput, fixedId?: string, assertCurrent?: () => void, projectKey?: string,
): Promise<MidiPublication> {
  if (!storageDirectory || !path.isAbsolute(storageDirectory)) throw new MidiArtifactStorageError();
  requireSafeStorageId(sessionId, "Session ID");
  if (!validArtifactSource(input) || !ownerIdPattern.test(input.serverId) ||
      !ownerIdPattern.test(input.toolName) || !isArtifactLabel(input.label) ||
      !(input.bytes instanceof Uint8Array) || input.bytes.byteLength > MAX_MIDI_ARTIFACT_BYTES) {
    throw new MidiArtifactStorageError();
  }
  if ([input.revisionOf, input.groupWith].some((id) => id !== undefined && !isSafeStorageId(id))) throw new MidiArtifactStorageError("Choose an existing MIDI version in this Session.");
  throwIfAborted(input.signal);
  const bytes = new Uint8Array(input.bytes);
  const parsed = parseMidiArtifact(bytes, input.signal);
  const artifact: MidiArtifact = {
    id: fixedId ?? createStorageId("midi"),
    sessionId,
    ...(input.source ? { source: { ...input.source } } : input.pluginId === undefined ? { connectionId: input.connectionId } : { pluginId: input.pluginId }),
    serverId: input.serverId,
    toolName: input.toolName,
    label: input.label,
    byteLength: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    format: parsed.format,
    trackCount: parsed.trackCount,
    ticksPerQuarterNote: parsed.ticksPerQuarterNote,
    noteCount: parsed.notes.length,
    durationBeats: parsed.durationBeats,
    createdAt: new Date().toISOString(),
  };
  const savedArtifact = await withStorageTransaction(storageDirectory, async (transaction) => {
    throwIfAborted(input.signal);
    await requireSession(storageDirectory, sessionId, projectKey);
    assertCurrent?.();
    await persistTransientSessionInTransaction(transaction, storageDirectory, sessionId);
    const directory = await bindSessionDirectory(storageDirectory, sessionId, true);
    const entries = await readArtifacts(directory!);
    if (fixedId) {
      if (await isSessionArtifactDeleted(storageDirectory, sessionId, { kind: "midi", id: fixedId })) throw new MidiArtifactStorageError("This MIDI artifact was deleted.");
      const existing = entries.records.find(entry => entry.id === fixedId);
      const previousBytes = await storedEntry(storageDirectory, blobPath(directory!, fixedId));
      if (existing) {
        if (existing.sha256 !== artifact.sha256 || existing.byteLength !== artifact.byteLength || existing.label !== artifact.label ||
            existing.serverId !== artifact.serverId || existing.toolName !== artifact.toolName || !isDeepStrictEqual(existing.source, artifact.source)) {
          throw new MidiArtifactStorageError("The reserved MIDI identity has different content or provenance.");
        }
        const saved = await readMidiArtifact(storageDirectory, sessionId, fixedId);
        assertCurrent?.();
        return saved.artifact;
      }
      if (previousBytes) {
        const previous = await readStoredBytes(storageDirectory, blobPath(directory!, fixedId));
        if (createHash("sha256").update(previous).digest("hex") !== artifact.sha256) {
          throw new MidiArtifactStorageError("The reserved MIDI identity has different bytes.");
        }
      }
    }
    if (input.source?.kind === "tool" && await isSessionArtifactDeleted(storageDirectory, sessionId, { kind: "tool", id: input.source.toolArtifactId })) {
      throw new MidiArtifactStorageError("This interactive tool was deleted.");
    }
    for (const ref of [input.revisionOf, input.groupWith]) {
      if (ref && !entries.artifacts.some((entry) => entry.id === ref)) {
        throw new MidiArtifactStorageError("The source MIDI version is unavailable in this Session.");
      }
    }
    try { artifact.version = allocateArtifactVersion(artifact.id, [...entries.records, ...await deletedArtifactVersions(storageDirectory, sessionId, "midi")], input); }
    catch (error) { throw new MidiArtifactStorageError(error instanceof Error ? error.message : undefined); }
    await assertPublicationCapacity(directory!, entries, bytes.byteLength, fixedId);
    throwIfAborted(input.signal);
    if (!fixedId || !await storedEntry(storageDirectory, blobPath(directory!, fixedId))) {
      await writeStoredBytes(storageDirectory, blobPath(directory!, artifact.id), bytes, { createOnly: true, storage: "file" });
    }
    try {
      await writeStoredJson(storageDirectory, metadataPath(directory!, artifact.id), artifact, { createOnly: true, assertCurrent: () => {
        throwIfAborted(input.signal);
        assertCurrent?.();
      } });
    } catch (error) {
      if (!isStorageCommitOutcomeUnknownError(error)) {
        await removeStoredEntry(storageDirectory, blobPath(directory!, artifact.id)).catch(() => {});
      }
      throw error;
    }
    return cloneArtifact(artifact);
  });
  return { artifact: savedArtifact, summary: midiArtifactSummary(savedArtifact, parsed) };
}

export async function listMidiArtifacts(
  storageDirectory: string | undefined,
  sessionId: string,
): Promise<MidiArtifact[]> {
  return (await inspectMidiArtifacts(storageDirectory, sessionId)).artifacts;
}

export async function inspectMidiArtifacts(
  storageDirectory: string | undefined,
  sessionId: string,
): Promise<MidiArtifactListing> {
  if (!storageDirectory) return { artifacts: [], unavailableCount: 0 };
  requireSafeStorageId(sessionId, "Session ID");
  return withStorageTransaction(storageDirectory, async () => {
    await requireSession(storageDirectory, sessionId);
    const directory = await bindSessionDirectory(storageDirectory, sessionId);
    if (!directory) return { artifacts: [], unavailableCount: 0 };
    const { artifacts, unavailableCount } = await readArtifacts(directory);
    return { artifacts, unavailableCount };
  });
}

/** Read-only content check usable within a caller's storage snapshot transaction. */
export async function hasSessionMidiContent(storageDirectory: string | undefined, sessionId: string): Promise<boolean> {
  requireSafeStorageId(sessionId, "Session ID");
  if (!storageDirectory) return false;
  const directory = await bindSessionDirectory(storageDirectory, sessionId);
  if (!directory) return false;
  const entries = await readArtifacts(directory);
  return entries.artifacts.length > 0 || entries.unavailableCount > 0 || entries.hasLegacyContinuation;
}

export async function readMidiArtifact(
  storageDirectory: string | undefined,
  sessionId: string,
  artifactId: string,
  signal?: AbortSignal,
): Promise<{ artifact: MidiArtifact; bytes: Uint8Array; parsed: ParsedMidiArtifact }> {
  if (!storageDirectory) throw new MidiArtifactStorageError();
  requireSafeStorageId(sessionId, "Session ID");
  requireSafeStorageId(artifactId, "MIDI artifact ID");
  throwIfAborted(signal);
  await requireSession(storageDirectory, sessionId);
  const directory = await bindSessionDirectory(storageDirectory, sessionId);
  if (!directory) throw new MidiArtifactStorageError("The MIDI artifact does not exist in this Session.");
  const artifact = await readMetadata(directory, artifactId);
  if (!artifact || artifact.sessionId !== sessionId) throw new MidiArtifactStorageError();
  const bytes = await readPrivateFile(directory.storageDirectory, blobPath(directory, artifactId), artifact.byteLength, signal);
  if (bytes.byteLength !== artifact.byteLength || createHash("sha256").update(bytes).digest("hex") !== artifact.sha256) {
    throw new MidiArtifactStorageError();
  }
  const parsed = parseMidiArtifact(bytes, signal);
  assertMidiMetadata(parsed, artifact);
  if (JSON.stringify(await readMetadata(directory, artifactId)) !== JSON.stringify(artifact)) {
    throw new MidiArtifactStorageError();
  }
  return { artifact: cloneArtifact(artifact), bytes, parsed };
}

function assertMidiMetadata(parsed: ParsedMidiArtifact, artifact: MidiArtifact): void {
  if (parsed.format !== artifact.format || parsed.trackCount !== artifact.trackCount ||
      parsed.ticksPerQuarterNote !== artifact.ticksPerQuarterNote || parsed.notes.length !== artifact.noteCount ||
      parsed.durationBeats !== artifact.durationBeats) throw new MidiArtifactStorageError();
}

export async function retainMidiMaterial(
  transaction: StorageTransactionContext, storageDirectory: string, sessionId: string, id: string, targetKey: string, signal: AbortSignal,
): Promise<MidiArtifact> {
  requireActiveStorageTransaction(transaction, storageDirectory);
  const { artifact } = await readMidiArtifact(storageDirectory, sessionId, id, signal);
  const directory = (await bindSessionDirectory(storageDirectory, sessionId))!;
  await retainMaterialReference(storageDirectory, blobPath(directory, id), targetKey, artifact, signal, async () => {
    if (!isDeepStrictEqual(await readMetadata(directory, id), artifact)) throw new MidiArtifactStorageError();
  });
  return artifact;
}

export async function readRetainedMidiMaterial(
  directory: string, key: string, source: MidiArtifact, signal: AbortSignal,
): Promise<ParsedMidiArtifact> {
  const artifact = decodeArtifact(source);
  const bytes = await readPrivateFile(directory, key, artifact.byteLength, signal);
  if (bytes.length !== artifact.byteLength || createHash("sha256").update(bytes).digest("hex") !== artifact.sha256) {
    throw new MidiArtifactStorageError();
  }
  const parsed = parseMidiArtifact(bytes, signal);
  assertMidiMetadata(parsed, artifact);
  return parsed;
}

export async function cloneMidiMaterial(
  transaction: StorageTransactionContext, storageDirectory: string, sessionId: string,
  input: { artifact: MidiArtifact; source: LibraryImportSource; label: string; key: string; signal: AbortSignal; assertCurrent(): Promise<void>; assertPublicationCurrent(): void },
): Promise<MidiArtifact> {
  requireActiveStorageTransaction(transaction, storageDirectory);
  const id = await libraryArtifactCopyId(storageDirectory, sessionId, { kind: "midi", id: `midi_${materialIdentity([sessionId, input.source.entryId])}` });
  const directory = (await bindSessionDirectory(storageDirectory, sessionId, true))!;
  const existing = await readMetadata(directory, id);
  if (existing) {
    if (!isDeepStrictEqual(existing.source, input.source) || existing.sha256 !== input.artifact.sha256 ||
        existing.label !== input.label || existing.sessionId !== sessionId || midiArtifactVersion(existing).number !== 1) throw new MidiArtifactStorageError();
    await input.assertCurrent();
    return (await readMidiArtifact(storageDirectory, sessionId, id, input.signal)).artifact;
  }
  const { format, trackCount, ticksPerQuarterNote, noteCount, durationBeats, byteLength, sha256 } = decodeArtifact(input.artifact);
  const entries = await readArtifacts(directory);
  await assertPublicationCapacity(directory, entries, byteLength, id);
  const artifact: MidiArtifact = { id, sessionId, label: input.label, source: input.source,
    serverId: "host", toolName: "use_library_material", format, trackCount, ticksPerQuarterNote, noteCount, durationBeats,
    byteLength, sha256, createdAt: new Date().toISOString(), version: allocateArtifactVersion(id, [], {}) };
  await persistTransientSessionInTransaction(transaction, storageDirectory, sessionId);
  const targetKey = blobPath(directory, id);
  await publishMaterialOwner(storageDirectory, metadataPath(directory, id), artifact, async () => {
    await retainMaterialReference(storageDirectory, input.key, targetKey, artifact, input.signal, input.assertCurrent);
    await input.assertCurrent();
  }, () => removeStoredEntry(storageDirectory, targetKey), input.assertPublicationCurrent);
  return cloneArtifact(artifact);
}

export function midiArtifactFileName(artifact: MidiArtifact): string {
  const label = Buffer.from(artifact.label, "utf8").toString("utf8").normalize("NFC")
    .replace(/[\\/:*?"<>|\p{Cc}]/gu, " ").replace(/\s+/gu, " ").trim();
  const name = [...label].slice(0, 30).join("") || "MIDI";
  return `${name}-v${midiArtifactVersion(artifact).number}-${artifact.id.slice(-8)}.mid`;
}


export async function midiArtifactExport(storageDirectory: string, sessionId: string, artifactId: string): Promise<SessionFileExport> {
  requireSafeStorageId(sessionId, "Session ID"); requireSafeStorageId(artifactId, "MIDI artifact ID");
  await requireSession(storageDirectory, sessionId);
  const directory = await bindSessionDirectory(storageDirectory, sessionId);
  if (!directory) throw new MidiArtifactStorageError();
  const artifact = await readMetadata(directory, artifactId);
  if (!artifact || artifact.sessionId !== sessionId) throw new MidiArtifactStorageError();
  return { fileName: midiArtifactFileName(artifact), mediaType: "audio/midi", byteLength: artifact.byteLength,
    open: (signal, range) => openVerifiedStoredStream({ storageDirectory, ...(range ? { range } : {}), key: blobPath(directory, artifactId), byteLength: artifact.byteLength, sha256: artifact.sha256, signal,
      assertCurrent: async () => { if (JSON.stringify(await readMetadata(directory, artifactId)) !== JSON.stringify(artifact)) throw new MidiArtifactStorageError(); } }),
  };
}

/** Metadata snapshot for version allocation and deletion under the owning storage queue. */
export async function listMidiArtifactRecords(storageDirectory: string, sessionId: string): Promise<MidiArtifact[]> {
  await requireSession(storageDirectory, sessionId);
  const directory = await bindSessionDirectory(storageDirectory, sessionId);
  return directory ? (await readArtifacts(directory)).records : [];
}

export async function removeMidiArtifactFiles(transaction: StorageTransactionContext, storageDirectory: string, sessionId: string, id: string): Promise<void> {
  requireActiveStorageTransaction(transaction, storageDirectory);
  requireSafeStorageId(id, "MIDI artifact ID");
  const directory = await bindSessionDirectory(storageDirectory, sessionId);
  if (!directory) return;
  await removeStoredEntry(storageDirectory, blobPath(directory, id));
  await removeStoredEntry(storageDirectory, metadataPath(directory, id));
}

export async function deleteSessionMidiArtifacts(
  storageDirectory: string | undefined,
  sessionId: string,
): Promise<void> {
  requireSafeStorageId(sessionId, "Session ID");
  if (!storageDirectory) return;
  await withStorageTransaction(storageDirectory, async () => {
    const directory = await bindSessionDirectory(storageDirectory, sessionId);
    if (!directory) return;
    await removeStoredTree(storageDirectory, directory.path);
  });
}

export async function listSessionMidiArtifactDirectoryIds(storageDirectory: string | undefined): Promise<string[]> {
  if (!storageDirectory) return [];
  const ids = await listStoredChildren(storageDirectory, artifactRoot(storageDirectory));
  if (ids.some(id => !isSafeStorageId(id))) throw new MidiArtifactStorageError();
  return ids;
}

interface DirectoryBinding { storageDirectory: string; path: string }

async function bindSessionDirectory(
  storageDirectory: string, sessionId: string, create = false,
): Promise<DirectoryBinding | undefined> {
  const target = path.join(artifactRoot(storageDirectory), sessionId);
  if (!create && !await storedTreeExists(storageDirectory, target)) return undefined;
  return { storageDirectory, path: target };
}

async function readArtifacts(directory: DirectoryBinding): Promise<MidiArtifactListing & {
  records: MidiArtifact[];
  hasLegacyContinuation: boolean;
}> {
  const entries = await listStoredChildren(directory.storageDirectory, directory.path);
  const deleted = new Set((await readSessionArtifactDeletions(directory.storageDirectory, path.basename(directory.path))).filter(entry => entry.artifact.kind === "midi").map(entry => entry.artifact.id));
  const metadataIds = entries.filter((name) => name.endsWith(".midi.json")).map((name) => name.slice(0, -10));
  const artifacts: MidiArtifact[] = [];
  const records: MidiArtifact[] = [];
  let unavailableCount = 0;
  let hasLegacyContinuation = false;
  for (const id of metadataIds) {
    if (deleted.has(id)) continue;
    if (!isSafeStorageId(id)) throw new MidiArtifactStorageError();
    const artifact = await readMetadata(directory, id, deleted);
    if (!artifact) throw new MidiArtifactStorageError();
    records.push(artifact);
    const blob = await storedEntry(directory.storageDirectory, blobPath(directory, id));
    if (!blob) { unavailableCount += 1; continue; }
    if (blob.byteLength !== artifact.byteLength) throw new MidiArtifactStorageError();
    artifacts.push(artifact);
  }
  for (const name of entries) {
    if (name.endsWith(".mid") && !metadataIds.includes(name.slice(0, -4))) {
      const id = name.slice(0, -4);
      if (!isSafeStorageId(id)) throw new MidiArtifactStorageError();
      const info = await storedEntry(directory.storageDirectory, blobPath(directory, id));
      if (!info || info.byteLength < 1 ||
          info.byteLength > MAX_MIDI_ARTIFACT_BYTES) {
        throw new MidiArtifactStorageError();
      }
      continue;
    }
    if (name === "continuation.json" || /^\.continuation\.json\.tmp_[A-Za-z0-9_-]+$/u.test(name)) {
      const info = await storedEntry(directory.storageDirectory, path.join(directory.path, name));
      if (!info || info.byteLength < 1 ||
          info.byteLength > MAX_LEGACY_CONTINUATION_BYTES) {
        throw new MidiArtifactStorageError();
      }
      // A committed legacy file still makes this Session nonempty.
      if (name === "continuation.json") hasLegacyContinuation = true;
      continue;
    }
    if (!name.endsWith(".mid") && !name.endsWith(".midi.json") && !validAtomicTemporary(name)) {
      throw new MidiArtifactStorageError();
    }
    if (validAtomicTemporary(name)) {
      const info = await storedEntry(directory.storageDirectory, path.join(directory.path, name));
      if (!info || info.byteLength < 0 ||
          info.byteLength > (name.includes(".midi.json.") ? MAX_MIDI_METADATA_BYTES : MAX_MIDI_ARTIFACT_BYTES)) {
        throw new MidiArtifactStorageError();
      }
    }
  }
  return { artifacts: artifacts.sort((left, right) =>
    left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id)),
    unavailableCount, records, hasLegacyContinuation };
}

async function storedMidiBytes(directory: DirectoryBinding): Promise<number> {
  let total = 0;
  for (const name of await listStoredChildren(directory.storageDirectory, directory.path)) {
    if (!name.endsWith(".mid") && !(validAtomicTemporary(name) && name.includes(".mid."))) continue;
    const info = await storedEntry(directory.storageDirectory, path.join(directory.path, name));
    if (!info || info.byteLength < 0 ||
        info.byteLength > MAX_MIDI_ARTIFACT_BYTES) throw new MidiArtifactStorageError();
    total += info.byteLength;
  }
  return total;
}

async function readMetadata(directory: DirectoryBinding, id: string, deleted?: ReadonlySet<string>): Promise<MidiArtifact | undefined> {
  if (deleted ? deleted.has(id) : await isSessionArtifactDeleted(directory.storageDirectory, path.basename(directory.path), { kind: "midi", id })) return undefined;
  let bytes: Uint8Array;
  try { bytes = await readPrivateFile(directory.storageDirectory, metadataPath(directory, id), MAX_MIDI_METADATA_BYTES); }
  catch (error) { if (isMissingFileError(error)) return undefined; throw error; }
  try {
    const artifact = decodeArtifact(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    if (artifact.id !== id) throw new MidiArtifactStorageError();
    return artifact;
  } catch (error) {
    if (error instanceof MidiArtifactStorageError) throw error;
    throw new MidiArtifactStorageError();
  }
}

function decodeArtifact(value: unknown): MidiArtifact {
  if (!plainRecord(value) || Object.keys(value).some((key) => !metadataKeys.has(key)) ||
      !isSafeStorageId(value.id) || !isSafeStorageId(value.sessionId) || !validArtifactSource(value) ||
      value.generationKind !== undefined && value.generationKind !== "continuation" ||
      typeof value.serverId !== "string" || !ownerIdPattern.test(value.serverId) ||
      typeof value.toolName !== "string" || !ownerIdPattern.test(value.toolName) ||
      !isArtifactLabel(value.label) || !Number.isInteger(value.byteLength) || (value.byteLength as number) < 22 ||
      (value.byteLength as number) > MAX_MIDI_ARTIFACT_BYTES || typeof value.sha256 !== "string" ||
      !hashPattern.test(value.sha256) || (value.format !== 0 && value.format !== 1) ||
      !Number.isInteger(value.trackCount) || (value.trackCount as number) < 1 || (value.trackCount as number) > MAX_MIDI_ARTIFACT_TRACKS ||
      !Number.isInteger(value.ticksPerQuarterNote) || (value.ticksPerQuarterNote as number) < 1 ||
      (value.ticksPerQuarterNote as number) > 0x7fff || !Number.isInteger(value.noteCount) ||
      (value.noteCount as number) < 1 || (value.noteCount as number) > MAX_MIDI_ARTIFACT_NOTES ||
      typeof value.durationBeats !== "number" || !Number.isFinite(value.durationBeats) || value.durationBeats <= 0 ||
      value.durationBeats > MAX_MIDI_DURATION_BEATS || typeof value.createdAt !== "string" ||
      !Number.isFinite(Date.parse(value.createdAt))) throw new MidiArtifactStorageError();
  if (value.version !== undefined && !isArtifactVersion(value.version, value.id as string)) throw new MidiArtifactStorageError();
  return cloneArtifact(value as unknown as MidiArtifact);
}

function validArtifactSource(value: { pluginId?: unknown; connectionId?: unknown; source?: unknown }): boolean {
  if (value.source !== undefined) {
    if (value.pluginId !== undefined || value.connectionId !== undefined || !plainRecord(value.source)) return false;
    const source = value.source;
    if (source.kind === "library") return isLibraryImportSource(source);
    if (source.kind === "tool") return Object.keys(source).length === 3 && isSafeStorageId(source.toolArtifactId) && isSafeStorageId(source.runId);
    return source.kind === "host"
      ? Object.keys(source).length === 2 && ["live-midi-context", "midi-conditioning-context"].includes(String(source.operation))
      : isMcpToolActor(source) || source.kind === "model" && Object.keys(source).length === 3 && isSafeStorageId(source.profileId) &&
        typeof source.model === "string" && source.model.trim().length > 0 &&
        !/[\u0000-\u001f\u007f]/u.test(source.model) && Buffer.byteLength(source.model, "utf8") <= 1024;
  }
  return value.pluginId === undefined
    ? isSafeStorageId(value.connectionId)
    : isSafePluginId(value.pluginId) && value.connectionId === undefined;
}

async function readPrivateFile(storageDirectory: string, target: string, maximumBytes: number, signal?: AbortSignal): Promise<Uint8Array> {
  throwIfAborted(signal);
  const entry = await storedEntry(storageDirectory, target);
  if (entry && (entry.byteLength < 1 || entry.byteLength > maximumBytes)) throw new MidiArtifactStorageError();
  const bytes = await readStoredBytes(storageDirectory, target);
  throwIfAborted(signal);
  if (!entry || bytes.length !== entry.byteLength || (await storedEntry(storageDirectory, target))?.revision !== entry.revision) throw new MidiArtifactStorageError();
  return new Uint8Array(bytes);
}

async function requireSession(storageDirectory: string, sessionId: string, projectKey?: string): Promise<void> {
  if (!(await listSessions(storageDirectory, projectKey)).some((session) => session.id === sessionId && (projectKey === undefined || !session.archivedAt))) {
    throw new MidiArtifactStorageError("The owning Session does not exist.");
  }
}

function artifactRoot(storageDirectory: string): string { return path.resolve(storageDirectory, "live-smith-midi"); }
function metadataPath(directory: DirectoryBinding, id: string): string { return path.join(directory.path, `${id}.midi.json`); }
function blobPath(directory: DirectoryBinding, id: string): string { return path.join(directory.path, `${id}.mid`); }
function plainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype;
}
function cloneArtifact(artifact: MidiArtifact): MidiArtifact {
  const copy = artifact.source ? { ...artifact, source: { ...artifact.source } } : { ...artifact };
  if (artifact.version) copy.version = { ...artifact.version };
  return copy;
}
function validAtomicTemporary(value: string): boolean {
  const match = /^\.(.+)\.(midi\.json|mid)\.(tmp_.+)$/u.exec(value);
  return Boolean(match && isSafeStorageId(match[1]) && isSafeStorageId(match[3]));
}
function invalidMidi(): MidiArtifactStorageError {
  return new MidiArtifactStorageError("MIDI artifact is not a supported bounded Standard MIDI File.");
}
