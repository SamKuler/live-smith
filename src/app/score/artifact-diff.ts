import { throwIfAborted } from '../../runtime/host.js';
import {
  compareScoreNoteVersions, readNativeScoreDiffNote, type ScoreDiffNote, type ScoreNoteVersionDiff,
} from '../../score/note-version-diff.js';
import { scoreOwnerView } from '../../score/project.js';
import type { ScoreDocumentView } from '../../score/types.js';
import { readScoreArtifact, ScoreArtifactStorageError } from '../../storage/score-artifacts.js';

interface ScoreArtifactVersionPair {
  sessionId: string;
  artifactRef: string;
  baseArtifactRef: string;
  version: number;
  baseVersion: number;
}

export interface ScoreArtifactDiff extends ScoreNoteVersionDiff, ScoreArtifactVersionPair {}

export interface ScoreArtifactDiffLocation extends ScoreArtifactVersionPair {
  side: 'before' | 'after';
  note: ScoreDiffNote;
  document: ScoreDocumentView;
}

interface ScoreArtifactPairRequest {
  sessionId: string;
  artifactRef: string;
  baseArtifactRef?: string;
}

export interface ScoreArtifactDiffRequest extends ScoreArtifactPairRequest {
  offset?: number;
  limit?: number;
}

export interface ScoreArtifactDiffLocationRequest extends ScoreArtifactPairRequest {
  side: ScoreArtifactDiffLocation['side'];
  sourceId?: string;
  noteId: string;
}

interface ScoreArtifactReadContext {
  storageDirectory: string | undefined;
  signal: AbortSignal;
}

/** The caller owns active Session admission. Storage validates both immutable versions. */
async function readPair(input: ScoreArtifactPairRequest & ScoreArtifactReadContext) {
  const { storageDirectory, sessionId, artifactRef, signal } = input;
  throwIfAborted(signal);
  const read = (ref: string) => readScoreArtifact(storageDirectory, sessionId, ref, signal).catch((error: unknown) => {
    throwIfAborted(signal);
    // Filesystem errors can include the private backing path in their message.
    if (error instanceof Error && 'path' in error) throw new ScoreArtifactStorageError();
    throw error;
  });
  const after = await read(artifactRef);
  const version = after.artifact.version;
  const baseArtifactRef = input.baseArtifactRef ?? version.derivedFromId;
  if (!baseArtifactRef) throw new Error('This score version has no source version to compare.');
  if (baseArtifactRef === after.artifact.id) throw new Error('Choose a different score version to compare.');
  const before = await read(baseArtifactRef);
  throwIfAborted(signal);
  const baseVersion = before.artifact.version;
  if (baseVersion.groupId !== version.groupId || (input.baseArtifactRef === undefined && baseVersion.number >= version.number)) {
    throw new Error('Choose a score version from the same work.');
  }
  // Saving a revision keeps the score group, and source promotion preserves its starting score in slot zero.
  const pair: ScoreArtifactVersionPair = { sessionId, artifactRef: after.artifact.id,
    baseArtifactRef: before.artifact.id, version: version.number, baseVersion: baseVersion.number };
  return { pair, before: before.document, after: after.document };
}

export async function readScoreArtifactDiff(input: ScoreArtifactDiffRequest & ScoreArtifactReadContext): Promise<ScoreArtifactDiff> {
  const { pair, before, after } = await readPair(input);
  const { offset, limit, signal } = input;
  const diff = await compareScoreNoteVersions(before, after, {
    ...(offset === undefined ? {} : { offset }),
    ...(limit === undefined ? {} : { limit }),
    signal,
  });
  throwIfAborted(signal);
  return { ...pair, ...diff };
}

export async function readScoreArtifactDiffLocation(
  input: ScoreArtifactDiffLocationRequest & ScoreArtifactReadContext,
): Promise<ScoreArtifactDiffLocation> {
  const { pair, before, after } = await readPair(input);
  const { side, sourceId, noteId, signal } = input;
  const owner = side === 'before' ? before : after;
  const note = readNativeScoreDiffNote(owner, sourceId, noteId);
  if (!note) throw new Error('This note is unavailable in the selected score version.');
  const document = scoreOwnerView(owner, sourceId);
  throwIfAborted(signal);
  return { ...pair, side, note, document };
}
