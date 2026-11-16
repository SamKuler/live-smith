import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { annotatedScore } from './support/musicxml.js';

test('adding an independent source preserves the two original node identities across a project edit and undo', async () => {
  const leaf = importScoreDocument(annotatedScore);
  const editor = await createScoreOwnerEditor(leaf);
  await assert.rejects(editor.append(leaf, 0, async () => { throw Error('save failed'); }), /save failed/);
  assert.deepEqual(editor.snapshot(), leaf);
  assert.equal(editor.canUndo, false);
  await editor.append(leaf, 0, async () => {});
  const project = editor.snapshot();
  if (project.version !== 3) assert.fail('Expected a score project');
  const [first, second] = project.sources;
  assert.equal(project.occurrences.length, 2);
  assert.equal(inspectScoreDocument(editor.documentView()).parts.length, 2);
  await editor.apply([{ type: 'set-pitch', noteId: 'melody', pitch: { step: 'F', octave: 4 } }], 1, { sourceId: second!.id });
  const pitch = (id: string) => inspectScoreDocument(editor.documentView(id)).notes.find(note => note.id === 'melody')!.midiPitch;
  assert.deepEqual([pitch(first!.id), pitch(second!.id)], [64, 65]);
  await editor.undo(2);
  assert.deepEqual([pitch(first!.id), pitch(second!.id)], [64, 64]);
  assert.deepEqual(await editor.undo(3), { ...leaf, revision: 4 });
  await editor.redo(4);
  assert.deepEqual(editor.snapshot(), { ...project, revision: 5 });
});

test('a durable append excludes edits at its reserved revision until storage settles', async () => {
  const leaf = importScoreDocument(annotatedScore), editor = await createScoreOwnerEditor(leaf);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const adding = editor.append(leaf, 0, async () => { entered.resolve(); await release.promise; });
  await entered.promise;
  await assert.rejects(editor.apply([{ type: 'set-pitch', noteId: 'melody', pitch: { step: 'F', octave: 4 } }], 0), /revision/);
  release.resolve(); await adding;
  assert.equal(editor.snapshot().revision, 1);
  assert.equal(editor.snapshot().version, 3);
});

test('portable scores retain clean projects on reformatting and preserve notation from an external editor', async () => {
  const { exportScoreOwnerXml, importPortableScore, scoreOwnerView } = await import('../../src/score/project.js');
  const leaf = importScoreDocument(annotatedScore), editor = await createScoreOwnerEditor(leaf);
  await editor.append(leaf, 0, async () => {});
  const project = editor.snapshot(), portable = exportScoreOwnerXml(project);
  assert.equal(importPortableScore(importScoreDocument(portable.replaceAll('><', '>\n  <'))).version, 3);
  const { parseMusicXml, serializeMusicXml, child } = await import('../../src/score/xml.js');
  const body = parseMusicXml(portable), notes = Array.from(body.getElementsByTagName('note'));
  const note = notes.filter(note => note.getAttribute('id')?.endsWith('-melody'))[1]!;
  child(child(note, 'pitch')!, 'step')!.textContent = 'F';
  const changed = importPortableScore(importScoreDocument(serializeMusicXml(body)));
  assert.equal(inspectScoreDocument(scoreOwnerView(changed)).notes.find(n => n.id === note.getAttribute('id'))?.midiPitch, 65);
  body.getElementsByTagName('part-name')[1]!.textContent = 'External arrangement';
  const fallback = importPortableScore(importScoreDocument(serializeMusicXml(body)));
  assert.equal(inspectScoreDocument(scoreOwnerView(fallback)).parts[1]!.name, 'External arrangement');
  const reopened = importPortableScore(importScoreDocument(exportScoreOwnerXml(fallback)));
  assert.deepEqual(scoreOwnerView(reopened), scoreOwnerView(fallback));
  const field = Array.from(body.getElementsByTagName('miscellaneous-field')).find(node => node.getAttribute('name') === 'Live Smith score project v3')!;
  field.textContent = '{bad';
  assert.equal(inspectScoreDocument(scoreOwnerView(importPortableScore(importScoreDocument(serializeMusicXml(body))))).parts[1]!.name, 'External arrangement');
});

test('portable encoding round-trips a combined score whose duplicate source text exceeds the file import budget', async () => {
  const { Buffer } = await import('node:buffer');
  const { appendScoreSource, exportScoreOwnerXml, importPortableScore } = await import('../../src/score/project.js');
  const { importScoreFile, MAX_SCORE_FILE_BYTES } = await import('../../src/score/files.js');
  const text = 'a'.repeat(9 * 1024 * 1024);
  const leaf = importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Voice</part-name></score-part></part-list><part id="P"><measure number="1"><direction><direction-type><words>' + text + '</words></direction-type></direction><note><rest/><duration>1</duration></note></measure></part></score-partwise>');
  const project = appendScoreSource(leaf, leaf), bytes = Buffer.from(exportScoreOwnerXml(project));
  assert.ok(bytes.length < MAX_SCORE_FILE_BYTES);
  const roundtrip = importPortableScore(importScoreFile(bytes, 'Two.musicxml'));
  if (roundtrip.version !== 3) assert.fail('Expected the original two-source project');
  assert.deepEqual(roundtrip.sources.map(source => source.document.xml), project.sources.map(source => source.document.xml));
});
