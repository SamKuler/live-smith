import { listScoreArtifactRecords, removeScoreArtifactFiles } from './score-artifacts.js';
import { artifactKey, artifactVersion, isArtifactRef, type ArtifactRef, type ArtifactVersion } from "../agent/artifact-contracts.js";
import { readSessionArtifactDeletions, recordSessionArtifactDeletions } from "./artifact-deletions.js";
import { listAudioAssetRecords, removeAudioAssetFiles } from "./audio-assets.js";
import { listSavedAudioArtifactRecords, removeSavedAudioArtifactFiles } from "./audio-artifacts.js";
import { listDeviceParameterArtifactRecords, removeDeviceParameterArtifactFiles } from "./device-parameter-artifacts.js";
import { listMidiArtifactRecords, removeMidiArtifactFiles } from "./midi-artifacts.js";
import { StorageCommitOutcomeUnknownError, withStorageTransaction, type StorageTransactionContext } from "./persistence.js";
import { listSessions } from "./sessions.js";
import { withStorageDatabase } from "./sqlite.js";
import { listToolArtifactRecords, removeToolArtifactFiles } from "./tool-artifacts.js";

type DeletionInput = { artifact: ArtifactRef; scope: "version" | "group" };
type VersionRecord = { id: string; version?: ArtifactVersion };

/** The caller holds the Session mutation fence through authorization and catalog refresh. */
export async function deleteStoredSessionArtifacts(directory: string, sessionId: string, input: DeletionInput,
  assertCurrent: () => void): Promise<ArtifactRef[]> {
  if (!isArtifactRef(input.artifact) || !["version", "group"].includes(input.scope)) throw new Error("Choose an artifact to delete.");
  return withStorageTransaction(directory, async transaction => {
    assertCurrent();
    if (!(await listSessions(directory)).some(session => session.id === sessionId && !session.archivedAt)) throw new Error("That Session is not available.");
    const { kind } = input.artifact;
    const previous = await readSessionArtifactDeletions(directory, sessionId);
    let records: VersionRecord[];
    if (kind === "score") records = await listScoreArtifactRecords(directory, sessionId);
    else if (kind === "midi") records = await listMidiArtifactRecords(directory, sessionId);
    else if (kind === "tool") records = await listToolArtifactRecords(directory, sessionId);
    else if (kind === "device-parameters") records = await listDeviceParameterArtifactRecords(directory, sessionId);
    else records = [...await listSavedAudioArtifactRecords(directory, sessionId),
      ...(await listAudioAssetRecords(directory, sessionId)).filter(asset => asset.role !== "source")];
    const selected = records.find(record => record.id === input.artifact.id);
    const deleted = previous.find(entry => artifactKey(entry.artifact) === artifactKey(input.artifact));
    if (!selected && !deleted) throw new Error("That artifact is unavailable in this Session.");
    const groupId = selected ? artifactVersion(selected).groupId : deleted!.version.groupId;
    const matches = (id: string, version: ArtifactVersion) => input.scope === "version" ? id === input.artifact.id : version.groupId === groupId;
    const entries = records.filter(record => matches(record.id, artifactVersion(record)))
      .map(record => ({ artifact: { kind, id: record.id }, version: artifactVersion(record) }));
    const cleanup = [...entries.map(entry => entry.artifact), ...previous.filter(entry => entry.artifact.kind === kind && matches(entry.artifact.id, entry.version)).map(entry => entry.artifact)];
    await recordSessionArtifactDeletions(transaction, directory, sessionId, entries, assertCurrent);
    try {
      await removePendingFiles(transaction, directory, sessionId, cleanup);
    } catch (error) { throw new StorageCommitOutcomeUnknownError(error); }
    return cleanup;
  });
}

async function removeFiles(transaction: StorageTransactionContext, directory: string, sessionId: string, artifact: ArtifactRef): Promise<void> {
  if (artifact.kind === "score") await removeScoreArtifactFiles(transaction, directory, sessionId, artifact.id);
  else if (artifact.kind === "midi") await removeMidiArtifactFiles(transaction, directory, sessionId, artifact.id);
  else if (artifact.kind === "tool") await removeToolArtifactFiles(transaction, directory, sessionId, artifact.id);
  else if (artifact.kind === "device-parameters") await removeDeviceParameterArtifactFiles(transaction, directory, sessionId, artifact.id);
  else if (artifact.id.startsWith("audio_artifact_")) await removeSavedAudioArtifactFiles(transaction, directory, sessionId, artifact.id);
  else await removeAudioAssetFiles(transaction, directory, sessionId, artifact.id);
}

/** Startup retries reference cleanup after an interrupted durable deletion. */
export async function reconcileSessionArtifactDeletions(directory: string | undefined, sessionId: string): Promise<void> {
  if (!directory) return;
  await withStorageTransaction(directory, async transaction => {
    const deleted = await readSessionArtifactDeletions(directory, sessionId);
    await removePendingFiles(transaction, directory, sessionId, deleted.map(entry => entry.artifact));
  });
}

async function removePendingFiles(transaction: StorageTransactionContext, directory: string, sessionId: string,
  artifacts: readonly ArtifactRef[]): Promise<void> {
  if (!artifacts.length) return;
  const remaining = await artifactFilesRemaining(directory, sessionId);
  for (const artifact of artifacts) {
    if (remaining.has(artifactKey(artifact))) await removeFiles(transaction, directory, sessionId, artifact);
  }
}

/** Inspect Session-owned references once; historical run/application records stay outside cleanup. */
async function artifactFilesRemaining(directory: string, sessionId: string): Promise<Set<string>> {
  return withStorageDatabase(directory, database => {
    const remaining = new Set<string>();
    const query = database.prepare("SELECT path FROM entries WHERE preserved=0 AND path>=? AND path<?");
    const roots = [
      ["live-smith-midi", "midi"], ["live-smith-audio", "audio"], ["live-smith-audio-artifacts", "audio"],
      ["live-smith-score-artifacts", "score"], ["live-smith-device-parameters", "device-parameters"], ["live-smith-tool-artifacts", "tool"],
    ] as const;
    for (const [root, kind] of roots) {
      const prefix = `${root}/${sessionId}/`;
      for (const entry of query.iterate(prefix, `${root}/${sessionId}0`)) {
        const relative = String(entry.path).slice(prefix.length);
        let id: string | undefined;
        if (kind === "score") {
          id = /^(?:versions|documents)\/([^/]+)\.json$/u.exec(relative)?.[1] ?? /^originals\/([^/]+)\.bin$/u.exec(relative)?.[1];
        } else if (kind === "tool") {
          id = /^(?:versions|definitions)\/([^/]+)\.json$/u.exec(relative)?.[1] ??
            /^presets\/([^/]+)\//u.exec(relative)?.[1];
        } else if (!relative.includes("/")) {
          const suffix = kind === "midi" ? /\.(?:midi\.json|mid)$/u : kind === "audio" ? /\.(?:artifact\.json|asset\.json|audio)$/u : /\.json$/u;
          if (suffix.test(relative)) id = relative.replace(suffix, "");
        }
        if (id) remaining.add(`${kind}:${id}`);
      }
    }
    return remaining;
  });
}
