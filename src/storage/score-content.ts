import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { snapshotScoreDocument } from '../score/snapshot.js';
import type { ScoreDocument } from '../score/types.js';

/** The normalized full document is the identity shared by drafts and immutable versions. */
export function serializeScoreDocument(document: ScoreDocument) {
  const saved = snapshotScoreDocument(document);
  const bytes = Buffer.from(JSON.stringify(saved));
  return { document: saved, bytes, sha256: createHash('sha256').update(bytes).digest('hex'), byteLength: bytes.length };
}
