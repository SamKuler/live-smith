import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseMidi } from 'midi-file';
import { readScoreArtifactDiff, readScoreArtifactDiffLocation } from '../../../src/app/score/artifact-diff.js';
import { createScoreWindowState } from '../../../src/app/score/window-state.js';
import { prepareScoreClipboard } from '../../../src/score/clipboard-fragment.js';
import { importClipScore } from '../../../src/score/clip-source.js';
import { inspectScoreDocument } from '../../../src/score/document.js';
import { importScoreFile } from '../../../src/score/files.js';
import { projectLinkedClip } from '../../../src/score/linked-clip-projection.js';
import { exportScoreMidi } from '../../../src/score/midi-export.js';
import { compressMusicXml } from '../../../src/score/mxl-export.js';
import { scorePerformanceView } from '../../../src/score/performance-groups.js';
import { exportScoreOwnerXml } from '../../../src/score/project.js';
import { readScoreArtifact } from '../../../src/storage/score-artifacts.js';
import { createSession } from '../../../src/storage/sessions.js';

async function clipPassage(title: string, pitch: number, velocity: number) {
  const { document } = await importClipScore([{ pitch, startTime: 0, duration: 1, velocity, probability: 0.8 }], { title });
  const note = inspectScoreDocument(document).notes.find(note => note.kind === 'pitched')!;
  return prepareScoreClipboard(document, [note.id], note.id).text;
}

test('a transposing grand-staff preset retains its cue, performance and version locations after deletion', async t => {
  const storageDirectory = await mkdtemp(join(tmpdir(), 'preset-cue-'));
  t.after(() => rm(storageDirectory, { recursive: true, force: true }));
  const projectKey = 'set';
  const { id: sessionId } = await createSession(storageDirectory, {
    title: 'Ensemble', projectKey, scope: { kind: 'selection', identity: 'set', label: 'Set' },
  });
  const owner = await createScoreWindowState({ storageDirectory, sessionId, projectKey });
  t.after(() => owner.close());
  const { instrumentReference } = await owner.notationPresets({
    action: 'save', id: 'score-instrument_double', expectedRevision: 0,
    definition: { kind: 'pitched', name: 'B-flat reduction', clefs: ['treble', 'bass'], transpose: { chromatic: -2, diatonic: -1 } },
  });
  assert.ok(instrumentReference);
  const { draft } = await owner.trustedOperate('create', { title: 'Ensemble', measures: 1, meter: { beats: 4, beatType: 4 }, parts: [instrumentReference] });
  const draftId = draft.id;
  const target = { partId: 'P1', measureIndex: 0, offset: '1', staff: 2, voice: '2' };
  await owner.trustedOperate('clipboard_paste', { draftId, expectedRevision: 0, target, text: await clipPassage('Player', 65, 89) });
  const base = (await owner.trustedOperate('publish', { draftId, expectedRevision: 1 })).draft.published!;
  const { document: before } = await readScoreArtifact(storageDirectory, sessionId, base.id);
  assert.ok(before.version !== 3);
  const principalGroup = scorePerformanceView(before).groups[0]!.id;
  const baseline = await projectLinkedClip(before, principalGroup, target.partId);
  assert.deepEqual(baseline.map(n => [n.pitch, n.velocity]), [[65, 89]]);

  const pasted = await owner.trustedOperate('clipboard_paste', { draftId, expectedRevision: 1, target, text: await clipPassage('Flute', 60, 73), cue: {} });
  const cueId = pasted.edit!.selection[0]!;
  const composers = ['Wei', 'Lin'];
  await owner.trustedOperate('edit', { draftId, expectedRevision: 2, edits: [{ type: 'set-document-info', changes: { composers } }] });
  await owner.notationPresets({ action: 'delete', id: instrumentReference.instrumentId, expectedRevision: instrumentReference.instrumentRevision });
  const published = (await owner.trustedOperate('publish', { draftId, expectedRevision: 3 })).draft.published!;
  const { document } = await readScoreArtifact(storageDirectory, sessionId, published.id);
  assert.ok(document.version !== 3);
  const portable = importScoreFile(compressMusicXml(new TextEncoder().encode(exportScoreOwnerXml(document))), 'Ensemble.mxl');
  const view = inspectScoreDocument(portable);
  const cue = view.notes.find(n => n.id === cueId)!;
  assert.deepEqual([cue.cue, cue.pitch, cue.midiPitch, cue.staff, cue.at], [true, { step: 'D', octave: 4 }, 60, 2, '1']);
  assert.notEqual(cue.voice, target.voice);
  const principal = inspectScoreDocument(before).notes.find(n => n.kind === 'pitched')!;
  assert.deepEqual(view.notes.find(n => n.id === principal.id), principal);
  assert.ok(view.annotations.some(a => a.kind === 'words' && a.text === 'Flute' && a.position.voice === cue.voice));
  const linked = await projectLinkedClip(document, principalGroup, target.partId);
  assert.deepEqual(linked.filter(n => !n.muted), baseline);
  assert.deepEqual(linked.filter(n => n.muted).map(n => [n.pitch, n.velocity, n.probability]), [[60, 73, 0.8]]);
  const played = (bytes: Uint8Array) => parseMidi(bytes).tracks.flatMap(track => track.filter(e => 'channel' in e));
  assert.deepEqual(played(await exportScoreMidi(document)), played(await exportScoreMidi(before)));

  const input = { storageDirectory, sessionId, artifactRef: published.id, signal: new AbortController().signal };
  const diff = await readScoreArtifactDiff(input);
  assert.equal(diff.baseArtifactRef, base.id);
  assert.deepEqual(diff.documentInfoChanges, [{ kind: 'work', before: { kind: 'leaf', fields: { composers: [] } }, after: { kind: 'leaf', fields: { composers } } }]);
  assert.deepEqual(diff.counts, { added: 1, modified: 0, removed: 0, incomparable: 0, unchanged: 1 });
  const [row] = diff.rows;
  assert.ok(row?.kind === 'added');
  assert.equal(row.after.noteId, cueId);
  const location = await readScoreArtifactDiffLocation({ ...input, baseArtifactRef: base.id, side: 'after', noteId: row.after.noteId });
  assert.deepEqual(location.note, row.after);
  assert.equal(inspectScoreDocument(location.document).notes.find(n => n.id === row.after.noteId)?.cue, true);
});
