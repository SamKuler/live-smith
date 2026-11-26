import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, scoreDocumentView } from '../../../src/score/document.js';
import { scoreOwnerView } from '../../../src/score/project.js';
import { isScoreArtifactPreview } from '../../../src/ui/client/wire-contracts/score-artifacts.js';
import { clarinetScore } from '../../app/score/support/transposing-score.js';

test('score artifact wire reads accept historical previews and strictly validate projected pitch views', () => {
  const owner = importScoreDocument(clarinetScore);
  const wire = { title: 'Clarinet', partCount: 1, measureCount: 1, noteCount: 1, documentRevision: owner.revision };
  const concert = scoreOwnerView(owner, undefined, 'concert');
  assert.equal(isScoreArtifactPreview({ ...wire, document: scoreDocumentView(owner) }, true), true);
  assert.equal(isScoreArtifactPreview({ ...wire, document: concert }, true), true);
  assert.equal(isScoreArtifactPreview({ ...wire, document: { ...concert, pitchView: 'sounding' } }, true), false);
  assert.equal(isScoreArtifactPreview({ ...wire, document: { ...concert, backing: {} } }, true), false);
  assert.equal(isScoreArtifactPreview({ ...wire, document: { ...concert, revision: wire.documentRevision + 1 } }, true), false);
});
