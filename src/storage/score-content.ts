import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { child, childText, parseMusicXml } from '../score/xml.js';
import { snapshotScoreOwner, type ScoreOwnerDocument } from '../score/project.js';

/** The normalized full document is the identity shared by drafts and immutable versions. */
export function serializeScoreDocument(document: ScoreOwnerDocument) {
  const saved = snapshotScoreOwner(document);
  const bytes = Buffer.from(JSON.stringify(saved));
  return { document: saved, bytes, sha256: createHash('sha256').update(bytes).digest('hex'), byteLength: bytes.length };
}

export function scoreSummaryTitle(title: string): string {
  return Array.from(title.replace(/[\u0000-\u001f\u007f\s]+/gu, ' ').trim()).slice(0, 256).join('');
}

/** Early leaf summaries omitted a movement or print title when the standard title lookup missed it. */
export function matchesLegacyLeafTitle(document: ScoreOwnerDocument, storedTitle: string): boolean {
  if (document.version === 3 || storedTitle !== '') return false;
  const root = parseMusicXml(document.xml, true).documentElement!, work = child(root, 'work');
  return scoreSummaryTitle((work ? childText(work, 'work-title') : childText(root, 'movement-title')) ?? '') === storedTitle;
}
