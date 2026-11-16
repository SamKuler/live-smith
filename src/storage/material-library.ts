import { cloneScoreMaterial, isScoreArtifact, readRetainedScoreMaterial, retainScoreMaterial, scoreArtifactSummary, type ScoreArtifact, type ScoreArtifactSummary } from './score-artifacts.js';
import type { ScoreOwnerDocument } from '../score/project.js';
import { scoreOriginalReferences } from './score-drafts.js';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from "node:util";
import { isArtifactLabel, isArtifactRef, type ArtifactRef } from "../agent/artifact-contracts.js";
import { normalizeSearchQuery, searchTextMatches } from "../app/session/search-contracts.js";
import { throwIfAborted } from "../runtime/host.js";
import { cloneAudioMaterial, isAudioMaterialMedia, retainAudioMaterial, type AudioMaterialMedia } from "./audio-artifacts.js";
import { audioArtifactFileName, openVerifiedStoredStream, readStoredWaveform, type SessionFileExport } from "./file-export.js";
import { createStorageId, isSafeStorageId } from "./id.js";
import {
  isMaterialOrigin, matchesMaterialContent, materialIdentity, type LibraryImportSource, type MaterialOrigin,
} from "./material-reference.js";
import { cloneMidiMaterial, midiArtifactVersion, readRetainedMidiMaterial, retainMidiMaterial, type MidiArtifact, type ParsedMidiArtifact } from "./midi-artifacts.js";
import { isStorageCommitOutcomeUnknownError, withStorageTransaction } from "./persistence.js";
import { listSessions } from "./sessions.js";
import { listStoredChildren, readStoredBytes, readStoredText, removeStoredTree, storedEntry, writeStoredJson } from "./sqlite.js";
import { cloneToolMaterial, listRetainedToolPresets, retainToolMaterial, type ToolArtifact, type ToolPresetSummary } from "./tool-artifacts.js";

export const MATERIAL_LIBRARY_ROOT = "live-smith-material-library";
export const MATERIAL_PAGE_SIZE = 24;
const maxMetadataBytes = 32 * 1024;
const entryIdPattern = /^material_([a-f0-9]{64})_[A-Za-z0-9_-]+$/u;

export type MaterialKind = Exclude<ArtifactRef["kind"], "device-parameters">;
export type MaterialArtifactRef = ArtifactRef & { kind: MaterialKind };

export function isMaterialArtifactRef(value: unknown): value is MaterialArtifactRef {
  return isArtifactRef(value) && value.kind !== "device-parameters";
}

interface MaterialBase {
  id: string;
  label: string;
  version: number;
  savedAt: string;
  origin: MaterialOrigin;
}

export type MaterialSummary = MaterialBase & (
  | { kind: "score"; score: ScoreArtifactSummary }
  | { kind: "midi"; midi: { noteCount: number; durationBeats: number } }
  | { kind: "audio"; audio: Omit<AudioMaterialMedia, "sha256"> }
  | { kind: "tool"; tool: Pick<ToolArtifact, "description" | "inputKind"> & { presetCount: number } }
);

export type MaterialDetail =
  | { entry: MaterialSummary & { kind: "score" }; score: { artifact: ScoreArtifact; document: ScoreOwnerDocument; originals?: import('./score-drafts.js').ScoreOriginalFile[] } }
  | { entry: MaterialSummary & { kind: "midi" }; midi: ParsedMidiArtifact }
  | { entry: MaterialSummary & { kind: "audio" } }
  | { entry: MaterialSummary & { kind: "tool" }; presets: ToolPresetSummary[] };

export interface MaterialPage { entries: MaterialSummary[]; total: number; offset: number; query?: string; kind?: MaterialKind }

type MaterialRecord = MaterialBase & { sourceSessionId: string; sourceArtifactId: string } & (
  | { kind: "score"; artifact: ScoreArtifact }
  | { kind: "midi"; artifact: MidiArtifact }
  | { kind: "audio"; media: AudioMaterialMedia }
  | { kind: "tool"; artifact: ToolArtifact; presetCount: number }
);
type CurrentCheck = () => void;

export class MaterialLibraryError extends Error {
  constructor(message = "This Library item is unavailable.") { super(message); this.name = "MaterialLibraryError"; }
}

function sourceKey(sessionId: string, ref: MaterialArtifactRef): string {
  return materialIdentity([sessionId, ref.kind, ref.id]);
}

function root(key: string): string { return `${MATERIAL_LIBRARY_ROOT}/${key}`; }
function keys(key: string) {
  const entry = root(key);
  return { meta: `${entry}/item.json`, content: `${entry}/content`, original: `${entry}/original`, presets: `${entry}/presets` };
}

function keyForId(id: string): string {
  const key = isSafeStorageId(id) && entryIdPattern.exec(id)?.[1];
  if (!key) throw new MaterialLibraryError();
  return key;
}

async function readRecord(directory: string, key: string): Promise<MaterialRecord | undefined> {
  const { meta } = keys(key);
  const stored = await storedEntry(directory, meta);
  if (!stored) return undefined;
  if (stored.byteLength < 1 || stored.byteLength > maxMetadataBytes) throw new MaterialLibraryError();
  let record: MaterialRecord;
  try { record = JSON.parse(await readStoredText(directory, meta)); }
  catch { throw new MaterialLibraryError(); }
  if (!record || typeof record !== "object" || keyForId(record.id) !== key || !isArtifactLabel(record.label) ||
      !isMaterialArtifactRef({ kind: record.kind, id: record.sourceArtifactId }) || !isSafeStorageId(record.sourceSessionId) ||
      sourceKey(record.sourceSessionId, { kind: record.kind, id: record.sourceArtifactId }) !== key ||
      !Number.isSafeInteger(record.version) || record.version < 1 || !Number.isFinite(Date.parse(record.savedAt)) ||
      !isMaterialOrigin(record.origin)) throw new MaterialLibraryError();
  const content = record.kind === "audio" ? record.media : record.artifact;
  if (!content || !Number.isSafeInteger(content.byteLength) || content.byteLength < 1 || !/^[0-9a-f]{64}$/u.test(content.sha256) ||
      record.kind === "audio" && !isAudioMaterialMedia(record.media) ||
      record.kind !== "audio" && (record.artifact.id !== record.sourceArtifactId || record.artifact.sessionId !== record.sourceSessionId) ||
      record.kind === "tool" && (!Number.isSafeInteger(record.presetCount) || record.presetCount < 0 ||
        typeof record.artifact.description !== "string" || (record.artifact.inputKind !== "midi" && record.artifact.inputKind !== "none")) ||
      record.kind === "score" && !isScoreArtifact(record.artifact) ||
      record.kind === "midi" && (!Number.isSafeInteger(record.artifact.noteCount) || record.artifact.noteCount < 1 ||
        !Number.isFinite(record.artifact.durationBeats) || record.artifact.durationBeats <= 0)) throw new MaterialLibraryError();
  return record;
}

function summarize(record: MaterialRecord): MaterialSummary {
  const { id, label, version, savedAt, origin, kind } = record;
  const base = { id, label, version, savedAt, origin };
  if (kind === "score") return { ...base, kind, score: scoreArtifactSummary(record.artifact) };
  if (kind === "midi") {
    const { noteCount, durationBeats } = record.artifact;
    return { ...base, kind, midi: { noteCount, durationBeats } };
  }
  if (kind === "audio") {
    const { byteLength, mediaType, durationSeconds, sampleRate, channels } = record.media;
    return { ...base, kind, audio: { byteLength, mediaType, durationSeconds, sampleRate, channels } };
  }
  const { description, inputKind } = record.artifact;
  return { ...base, kind, tool: { description, inputKind, presetCount: record.presetCount } };
}

async function requireSession(directory: string, sessionId: string, projectKey?: string): Promise<void> {
  if (!(await listSessions(directory, projectKey)).some(session => session.id === sessionId && !session.archivedAt)) {
    throw new MaterialLibraryError("Choose an active chat in this Live Set.");
  }
}

export async function findLibraryFavorite(directory: string, sessionId: string, artifact: MaterialArtifactRef): Promise<string | undefined> {
  return (await readRecord(directory, sourceKey(sessionId, artifact)))?.id;
}

function midiSourceLabel(artifact: MidiArtifact): string {
  if (artifact.source?.kind === "tool") return "Interactive MIDI tool";
  if (artifact.source?.kind === "mcp") return artifact.source.clientName;
  if (artifact.source?.kind === "model") return "AI-generated MIDI";
  if (artifact.source?.kind === "host") return "Live MIDI source";
  return "Plugin-generated MIDI";
}

export async function saveLibraryMaterial(directory: string, input: {
  sessionId: string; projectKey?: string; artifact: MaterialArtifactRef; label?: string; signal: AbortSignal; assertCurrent: CurrentCheck;
}): Promise<MaterialSummary> {
  const { sessionId, projectKey, artifact: ref, signal, assertCurrent } = input;
  const label = input.label?.trim();
  if (!isMaterialArtifactRef(ref) || !isSafeStorageId(sessionId) || label !== undefined && !isArtifactLabel(label)) throw new MaterialLibraryError();
  const key = sourceKey(sessionId, ref);
  return withStorageTransaction(directory, async transaction => {
    const assertSource = async () => {
      await requireSession(directory, sessionId, projectKey);
      throwIfAborted(signal);
      assertCurrent();
    };
    await assertSource();
    const existing = await readRecord(directory, key);
    const { content, original, presets, meta } = keys(key);
    if (existing) {
      if (existing.kind === 'score') await readRetainedScoreMaterial(directory, { document: content, original }, existing.artifact, signal);
      await assertSource();
      return summarize(existing);
    }
    // An interrupted save may leave references without a published owner.
    await removeStoredTree(directory, root(key));
    const base = { id: createStorageId(`material_${key}`), sourceSessionId: sessionId, sourceArtifactId: ref.id, savedAt: new Date().toISOString() };
    const source = { sessionId, artifactId: ref.id };
    let record: MaterialRecord;
    try {
      if (ref.kind === "score") {
        const artifact = await retainScoreMaterial(transaction, directory, sessionId, ref.id, { document: content, original }, signal);
        const version = artifact.version.number;
        record = { ...base, kind: ref.kind, label: label ?? artifact.label, version, artifact,
          origin: artifact.source.kind === 'library' ? artifact.source.origin : { ...source, version, createdAt: artifact.createdAt,
            sourceLabel: artifact.source.kind === 'mcp' ? artifact.source.clientName : artifact.source.kind === 'model' ? 'AI-generated score' : 'Score editor' } };
      } else if (ref.kind === "midi") {
        const artifact = await retainMidiMaterial(transaction, directory, sessionId, ref.id, content, signal);
        const version = midiArtifactVersion(artifact).number;
        record = { ...base, kind: ref.kind, label: label ?? artifact.label, version, artifact,
          origin: artifact.source?.kind === "library" ? artifact.source.origin :
            { ...source, version, createdAt: artifact.createdAt, sourceLabel: midiSourceLabel(artifact),
              ...(artifact.source?.kind === "tool" ? { toolRun: { toolArtifactId: artifact.source.toolArtifactId, runId: artifact.source.runId } } : {}) } };
      } else if (ref.kind === "audio") {
        const saved = await retainAudioMaterial(transaction, directory, sessionId, ref.id, content, signal);
        const displayName = saved.label.replace(/[\u0000-\u001f\u007f]/gu, " ").slice(0, 120).trim();
        record = { ...base, kind: ref.kind, label: label ?? (displayName || "Audio"), version: saved.version, media: saved.media,
          origin: saved.original?.origin ?? { ...source, version: saved.version, createdAt: saved.createdAt, sourceLabel: saved.sourceLabel,
            ...(saved.jobId ? { audioJobId: saved.jobId } : {}) } };
      } else {
        const { artifact, presetCount } = await retainToolMaterial(transaction, directory, sessionId, ref.id, { definition: content, presets }, signal);
        const version = artifact.version.number;
        record = { ...base, kind: ref.kind, label: label ?? artifact.label, version, artifact, presetCount,
          origin: artifact.librarySource?.origin ?? { ...source, version, createdAt: artifact.createdAt,
            sourceLabel: artifact.actor.kind === "mcp" ? artifact.actor.clientName : "Interactive MIDI tool" } };
      }
      if (!isMaterialOrigin(record.origin)) throw new MaterialLibraryError();
      await assertSource();
      await writeStoredJson(directory, meta, record, { createOnly: true, assertCurrent: () => {
        throwIfAborted(signal);
        assertCurrent();
      } });
    } catch (error) {
      if (!isStorageCommitOutcomeUnknownError(error)) {
        try { if (!await storedEntry(directory, meta)) await removeStoredTree(directory, root(key)); }
        catch { /* Keep unconfirmed references for the next save. */ }
      }
      throw error;
    }
    return summarize(record);
  });
}

export async function listLibraryMaterials(directory: string, input: {
  offset: number; query?: string; kind?: MaterialKind; signal: AbortSignal;
}): Promise<MaterialPage> {
  const { offset, kind, signal } = input;
  const query = normalizeSearchQuery(input.query ?? "");
  const entries: MaterialSummary[] = [];
  for (const key of await listStoredChildren(directory, MATERIAL_LIBRARY_ROOT)) {
    throwIfAborted(signal);
    if (!/^[a-f0-9]{64}$/u.test(key)) continue;
    const record = await readRecord(directory, key);
    if (!record || kind && record.kind !== kind) continue;
    if (query && ![record.label, record.origin.sourceLabel, `v${record.version}`,
      record.kind === "tool" ? record.artifact.description : ""].some(text => searchTextMatches(text, query))) continue;
    entries.push(summarize(record));
  }
  entries.sort((a, b) => b.savedAt.localeCompare(a.savedAt) || a.id.localeCompare(b.id));
  return { entries: entries.slice(offset, offset + MATERIAL_PAGE_SIZE), total: entries.length, offset, ...(query ? { query } : {}), ...(kind ? { kind } : {}) };
}

async function requireRecord(directory: string, id: string): Promise<MaterialRecord> {
  const record = await readRecord(directory, keyForId(id));
  if (!record || record.id !== id) throw new MaterialLibraryError();
  return record;
}

export async function inspectLibraryMaterial(directory: string, id: string, signal: AbortSignal): Promise<MaterialDetail> {
  const record = await requireRecord(directory, id);
  const entry = summarize(record);
  const { content, original, presets } = keys(keyForId(id));
  let detail: MaterialDetail;
  if (entry.kind === "score" && record.kind === "score") {
    detail = { entry, score: await readRetainedScoreMaterial(directory, { document: content, original }, record.artifact, signal) };
  } else if (entry.kind === "midi" && record.kind === "midi") {
    detail = { entry, midi: await readRetainedMidiMaterial(directory, content, record.artifact, signal) };
  } else if (entry.kind === "tool" && record.kind === "tool") {
    detail = { entry, presets: await listRetainedToolPresets(directory, presets, record.sourceArtifactId, MATERIAL_PAGE_SIZE) };
  } else if (entry.kind === "audio") detail = { entry };
  else throw new MaterialLibraryError();
  await requireRecord(directory, id);
  throwIfAborted(signal);
  return detail;
}

export async function libraryAudioExport(directory: string, id: string, assertAuthorized: () => Promise<void>): Promise<SessionFileExport> {
  const record = await requireRecord(directory, id);
  if (record.kind !== "audio") throw new MaterialLibraryError();
  const { content } = keys(keyForId(id));
  return { fileName: audioArtifactFileName({ id, label: record.label, mediaType: record.media.mediaType }),
    mediaType: record.media.mediaType, byteLength: record.media.byteLength,
    open: (signal, range) => openVerifiedStoredStream({ storageDirectory: directory, key: content, ...record.media, signal,
      ...(range ? { range } : {}), assertCurrent: async () => {
        await assertAuthorized();
        if (!isDeepStrictEqual(await requireRecord(directory, id), record)) throw new MaterialLibraryError();
      } }) };
}

export async function libraryAudioWaveform(directory: string, id: string, signal: AbortSignal) {
  const record = await requireRecord(directory, id);
  if (record.kind !== "audio") throw new MaterialLibraryError();
  if (record.media.mediaType !== "audio/wav") return undefined;
  return readStoredWaveform({ storageDirectory: directory, key: keys(keyForId(id)).content, ...record.media, signal,
    assertCurrent: async () => {
      if (!isDeepStrictEqual(await requireRecord(directory, id), record)) throw new MaterialLibraryError();
    } });
}

export async function deleteLibraryMaterial(directory: string, id: string, assertCurrent: CurrentCheck): Promise<boolean> {
  const key = keyForId(id);
  return withStorageTransaction(directory, async () => {
    const current = await readRecord(directory, key);
    assertCurrent();
    if (!current || current.id !== id) return false;
    await removeStoredTree(directory, root(key), assertCurrent);
    return true;
  });
}

export async function cloneLibraryMaterial(directory: string, input: {
  id: string; sessionId: string; projectKey?: string; signal: AbortSignal; assertCurrent: CurrentCheck;
}): Promise<MaterialArtifactRef> {
  const { id, sessionId, projectKey, signal } = input;
  const { content, original, presets } = keys(keyForId(id));
  return withStorageTransaction(directory, async transaction => {
    const record = await requireRecord(directory, id);
    const identity = record.kind === "audio" ? record.media : record.artifact;
    const assertCurrent = async () => {
      await requireSession(directory, sessionId, projectKey);
      if (!isDeepStrictEqual(await requireRecord(directory, id), record) ||
          !matchesMaterialContent(await storedEntry(directory, content), identity)) throw new MaterialLibraryError();
      throwIfAborted(signal);
      input.assertCurrent();
    };
    await assertCurrent();
    const source: LibraryImportSource = { kind: "library", entryId: id, origin: record.origin };
    const common = { source, label: record.label, key: content, signal, assertCurrent, assertPublicationCurrent: () => {
      throwIfAborted(signal);
      input.assertCurrent();
    } };
    const copied = record.kind === "score"
      ? await cloneScoreMaterial(transaction, directory, sessionId, { ...common, artifact: record.artifact, keys: { document: content, original } })
      : record.kind === "midi"
      ? await cloneMidiMaterial(transaction, directory, sessionId, { ...common, artifact: record.artifact })
      : record.kind === "audio"
        ? await cloneAudioMaterial(transaction, directory, sessionId, { ...common, media: record.media })
        : await cloneToolMaterial(transaction, directory, sessionId, { ...common, artifact: record.artifact,
          presetCount: record.presetCount, keys: { definition: content, presets } });
    return { kind: record.kind, id: copied.id };
  });
}

/** Original recovery is independent of the saved document body and source Session. */
export async function libraryScoreOriginal(directory: string, id: string, signal: AbortSignal, fileId = 'original'): Promise<{ metadata: import('./score-drafts.js').ScoreOriginalMetadata; bytes: Buffer } | undefined> {
  const record = await requireRecord(directory, id);
  if (record.kind !== 'score') throw new MaterialLibraryError();
  const file = (await scoreOriginalReferences(directory, keys(keyForId(id)).original, record.artifact)).find(item => item.id === fileId);
  if (!file) return undefined;
  const { key, metadata } = file;
  throwIfAborted(signal);
  if (!matchesMaterialContent(await storedEntry(directory, key), metadata)) throw new MaterialLibraryError();
  const bytes = await readStoredBytes(directory, key);
  if (bytes.length !== metadata.byteLength || createHash('sha256').update(bytes).digest('hex') !== metadata.sha256 ||
      !isDeepStrictEqual(await requireRecord(directory, id), record)) throw new MaterialLibraryError();
  throwIfAborted(signal);
  return { metadata, bytes };
}
