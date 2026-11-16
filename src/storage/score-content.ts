import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { snapshotScoreOwner, type ScoreOwnerDocument } from '../score/project.js';

/** The normalized full document is the identity shared by drafts and immutable versions. */
export function serializeScoreDocument(document: ScoreOwnerDocument) {
  const saved = snapshotScoreOwner(document);
  const bytes = Buffer.from(JSON.stringify(saved));
  return { document: saved, bytes, sha256: createHash('sha256').update(bytes).digest('hex'), byteLength: bytes.length };
}
