import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { importScoreDocument } from '../../src/score/document.js';
import { parseMusicXml } from '../../src/score/xml.js';
import { createHostAbortController } from '../../src/runtime/host.js';
import { createSession } from '../../src/storage/sessions.js';
import { createScoreDraft } from '../../src/storage/score-drafts.js';
import {
  deleteLibraryMaterial,
  listLibraryMaterials,
  MATERIAL_LIBRARY_ROOT,
  readLibraryPassageView,
  saveLibraryPassage
} from '../../src/storage/material-library.js';
import { listStoredEntries, readStoredText, writeStoredBytes, writeStoredJson } from '../../src/storage/sqlite.js';
import { passagePreviewXml } from '../score/support/passage-preview.js';

test('the host rejects private fields and unresolved instrument references on reads while keeping clipboard and catalog', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'passage-display-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const session = await createSession(directory, {
    title: 'Phrase',
    projectKey: 'set',
    scope: { kind: 'selection', identity: 'set', label: 'Set' }
  });
  const cue = '<direction><direction-type><words>Solo</words></direction-type><sound tempo="86"/></direction>';
  const source = passagePreviewXml.replace('<note id="r">', cue + '<note id="r">');
  await createScoreDraft(directory, session.id, { id: 'score', document: importScoreDocument(source) });
  const signal = createHostAbortController().signal;
  const item = await saveLibraryPassage(directory, {
    sessionId: session.id,
    projectKey: 'set',
    owner: { kind: 'draft', id: 'score' },
    expectedRevision: 0,
    label: 'Phrase',
    noteIds: ['r', 'h'],
    anchorNoteId: 'r',
    signal,
    assertCurrent() {}
  });
  const entries = await listStoredEntries(directory, MATERIAL_LIBRARY_ROOT);
  const display = entries.find((e) => e.key.endsWith('/notation.xml'))!,
    meta = entries.find((e) => e.key.endsWith('/item.json'))!;
  const original = await readStoredText(directory, display.key),
    record = JSON.parse(await readStoredText(directory, meta.key));
  const valid = await readLibraryPassageView(directory, item.id, signal, 'notation');
  assert.equal(valid.view, 'notation');
  const printed = parseMusicXml(valid.xml);
  assert.equal(printed.getElementsByTagName('words')[0]?.textContent, 'Solo');
  assert.equal(printed.getElementsByTagName('sound').length, 0);
  const ref = /<instrument id="([^"]+)"\/>/u.exec(original)!;
  for (const changed of [
    original.replace('</direction>', '<sound tempo="86"/></direction>'),
    original.replace('<words>', '<words color="url(https://example.org/paint)">'),
    original.replace('</words>', '<secret xmlns="urn:source">private</secret></words>'),
    original.replace('</direction>', '<staff>12</staff></direction>'),
    original.replace('</direction>', '<offset>120</offset></direction>'),
    original.replace('</direction>', '<direction-type><wedge type="crescendo"/></direction-type></direction>'),
    original.replace('</part>', '<direction><direction-type><words>private</words></direction-type></direction></part>'),
    original.replace(ref[0], '<instrument id="missing"/>'),
    original.replace(ref[0], '<instrument id="part-2"/>'),
    original.replace('<rest/>', '<rest/><instrument id="' + ref[1] + '"/>')
  ]) {
    const bytes = Buffer.from(changed);
    record.notation = { version: 1, byteLength: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
    await writeStoredBytes(directory, display.key, bytes);
    await writeStoredJson(directory, meta.key, record);
    await assert.rejects(readLibraryPassageView(directory, item.id, signal, 'notation'));
  }
  assert.equal((await readLibraryPassageView(directory, item.id, signal, 'piano-roll')).view, 'piano-roll');
  assert.deepEqual(
    (await listLibraryMaterials(directory, { offset: 0, signal })).entries.map((e) => e.id),
    [item.id]
  );
  assert.equal(await deleteLibraryMaterial(directory, item.id, () => {}), true);
  assert.deepEqual(await listStoredEntries(directory, MATERIAL_LIBRARY_ROOT), []);
});
