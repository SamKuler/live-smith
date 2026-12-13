import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, scoreDocumentView } from '../../../src/score/document.js';
import { publishedScoreView, scoreOwnerView } from '../../../src/score/project.js';
import { isScoreArtifactPreview } from '../../../src/ui/client/wire-contracts/score-artifacts.js';
import { clarinetScore } from '../../app/score/support/transposing-score.js';

test('score artifact wire reads accept historical previews and strictly validate projected pitch views', () => {
  const owner = importScoreDocument(clarinetScore);
  const wire = { title: 'Clarinet', partCount: 1, measureCount: 1, noteCount: 1, documentRevision: owner.revision };
  const concert = scoreOwnerView(owner, undefined, 'concert');
  const cover = { pageNumber: 1, paper: 'a3', orientation: 'landscape', margins: { top: 5, right: 10, bottom: 15, left: 20 } } as const;
  const print = publishedScoreView({ ...owner, layouts: [{ id: 'full-score', name: 'Full score', frontMatter: {cover:true, blankPages: 1}, pageOverrides: [cover] }] });
  assert.deepEqual(print.frontMatter, { cover: true, blankPages: 1 });
  assert.deepEqual(print.pageOverrides, [cover]);
  assert.equal(isScoreArtifactPreview({ ...wire, document: print }, true), true);
  for (const pageOverrides of [[cover, { ...cover, paper: 'letter' }], [{ ...cover, pageNumber: 0 }],
    [{ ...cover, margins: { ...cover.margins, left: 415 } }], [{ ...cover, staffSize: 7 }]])
    assert.equal(isScoreArtifactPreview({ ...wire, document: { ...print, pageOverrides } }, true), false);
  const spacing = { partId: 'P1', measureIndex: 0, percent: 175 };
  const accepted = (row: unknown) => isScoreArtifactPreview({ ...wire, document: { ...print, measureSpacing: [row] } }, true);
  assert.equal(accepted(spacing), true);
  for (const patch of [{ percent: 0 }, { percent: 150.5 }, { percent: 301 }, { measureIndex: -1 }, { target: {} }])
    assert.equal(accepted({ ...spacing, ...patch }), false);
  for (const frontMatter of [{ cover: 'yes' }, { blankPages: 1.5 }, { blankPages: 9999 }, { cover:true, xml:'extra' }])
    assert.equal(isScoreArtifactPreview({ ...wire, document: { ...print, frontMatter } }, true), false);
  assert.equal(isScoreArtifactPreview({ ...wire, document: scoreDocumentView(owner) }, true), true);
  assert.equal(isScoreArtifactPreview({ ...wire, document: concert }, true), true);
  assert.equal(isScoreArtifactPreview({ ...wire, document: { ...concert, pitchView: 'sounding' } }, true), false);
  assert.equal(isScoreArtifactPreview({ ...wire, document: { ...concert, backing: {} } }, true), false);
  assert.equal(isScoreArtifactPreview({ ...wire, document: { ...concert, revision: wire.documentRevision + 1 } }, true), false);
});
