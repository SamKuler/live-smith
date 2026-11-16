import assert from 'node:assert/strict';
import { openScoreArtifactDraft, readScoreArtifact } from '../../../src/storage/score-artifacts.js';
import { readScoreDraft } from '../../../src/storage/score-drafts.js';
import type { ScoreOwnerDocument } from '../../../src/score/project.js';

function leaf<D extends { document: ScoreOwnerDocument }>(saved: D) {
  if (saved.document.version === 3) assert.fail('Expected a single-source score');
  return { ...saved, document: saved.document };
}

export const readLeafDraft = async (...args: Parameters<typeof readScoreDraft>) => leaf(await readScoreDraft(...args));
export const readLeafArtifact = async (...args: Parameters<typeof readScoreArtifact>) => leaf(await readScoreArtifact(...args));
export const openLeafArtifactDraft = async (...args: Parameters<typeof openScoreArtifactDraft>) => leaf(await openScoreArtifactDraft(...args));
