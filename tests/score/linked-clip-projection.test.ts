import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import test from 'node:test';
import { createScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { projectLinkedClip } from '../../src/score/linked-clip-projection.js';

test('target part excludes other parts and rejects actual source ID collisions', async () => {
  const source = (await importClipScore([{ pitch: 60, startTime: 0, duration: 1, velocity: 80 }], { title: 'source' })).document;
  const note = inspectScoreDocument(source).notes.find(value => value.kind === 'pitched')!;
  const text = createScoreEditor(source).prepareClipboard([note.id], note.id, 0).text;
  const editor = createScoreEditor(createScoreDocument({ title: 'target', parts: [{ id: 'P1', name: 'A', clef: 'treble' }, { id: 'P2', name: 'B', clef: 'treble' }], measures: 2, meter: { beats: 4, beatType: 4 } }));
  editor.pasteClipboard(text, { partId: 'P1', measureIndex: 0, offset: '0', voice: '1', staff: 1 }, undefined, 0);
  editor.pasteClipboard(text, { partId: 'P2', measureIndex: 0, offset: '0', voice: '1', staff: 1 }, undefined, 1);
  const score = editor.snapshot(); if (score.version !== 2 || score.groups[0]?.kind !== 'clip' || score.groups[1]?.kind !== 'clip') throw new Error('Expected two Clip groups');
  const target = score.groups[0], foreign = score.groups[1];
  assert.equal((await projectLinkedClip(score, target.id, 'P1')).length, 1);
  assert.equal((await projectLinkedClip(score, target.id, 'P2')).length, 1);
  const encoded = `ls-score-ref-v1:${Buffer.from(JSON.stringify([foreign.id, foreign.sources[0]!.id])).toString('base64url')}`;
  const previous = target.sources[0]!.id;
  target.sources[0]!.id = encoded;
  for (const binding of score.bindings) if (binding.source.groupId === target.id && binding.source.sourceId === previous) binding.source.sourceId = encoded;
  target.endpointResiduals[0]!.sourceId = encoded;
  await assert.rejects(projectLinkedClip(score, target.id, 'P2'), /identity conflicts/);
});
