import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import test from 'node:test';
import { listMcpResources, readMcpResource, readMcpResourceBytes, mcpResourceUri, handleMcpFileRequest } from '../../../src/app/mcp/resources.js';
import { createSession } from '../../../src/storage/sessions.js';
import { createMcpServerClient, revokeMcpServerClient } from '../../../src/storage/mcp-server-auth.js';
import { saveScoreArtifact } from '../../../src/storage/score-artifacts.js';
import { importPortableScore, scoreOwnerView } from '../../../src/score/project.js';
import { createScoreOwnerEditor } from '../../../src/score/editor.js';
import { exportScoreMidi } from '../../../src/score/midi-export.js';
import { importScoreDocument } from '../../../src/score/document.js';
import { importMidiScore } from '../../../src/score/midi.js';
import { writeStandardMidi } from '../../../src/attachments/midi-writer.js';
import { annotatedScore } from '../../score/support/musicxml.js';

async function fixture(t: test.TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'score-resources-'));
  const session = await createSession(directory, { title: 'Music', projectKey: 'score-set', scope: { kind: 'selection', identity: 'set', label: 'Set' } });
  const grant = await createMcpServerClient(directory, { name: 'Test editor', projectKey: 'score-set', sessionId: session.id });
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { directory, session, client: grant.client, signal: new AbortController().signal };
}

test('MCP score and original resources preserve their own review text and bytes',async t=>{
  const h=await fixture(t),editor=await createScoreOwnerEditor(importScoreDocument(annotatedScore));
  const changed=await editor.apply([{type:'add-review-comment',text:'Resource note',target:[{kind:'note',noteId:'melody'}]}],0);
  const original=Buffer.from(annotatedScore);
  const saved=await saveScoreArtifact(h.directory,h.session.id,{document:changed.document,label:'Review',source:{kind:'editor'},original:{name:'source.musicxml',mediaType:'application/vnd.recordare.musicxml+xml',bytes:original}});
  const read=(kind:'score'|'score-original')=>readMcpResourceBytes(h.directory,h.client,mcpResourceUri(h.session.id,kind,saved.id),h.signal);
  assert.deepEqual(importPortableScore(importScoreDocument((await read('score')).bytes.toString('utf8'))).reviewComments,changed.document.reviewComments);
  assert.deepEqual((await read('score-original')).bytes,original);
});
test('MCP transfers portable score performance and exact retained original bytes', async t => {
  const h = await fixture(t);
  const bytes = writeStandardMidi({ midiFile: { version: 1, ticksPerQuarterNote: 960, globalEvents: [] }, durationBeats: 4, tracks: [{ name: 'Piano', channel: 1, notes: [{ pitch: 60, startTime: 0.1, duration: 0.9, velocity: 90 }] }] });
  const { document } = await importMidiScore(bytes, { title: 'Input' });
  const artifact = await saveScoreArtifact(h.directory, h.session.id, { document, label: '主题', source: { kind: 'editor' }, original: { name: 'Input.mid', mediaType: 'audio/midi', bytes } });
  const uri = mcpResourceUri(h.session.id, 'score', artifact.id), originalUri = mcpResourceUri(h.session.id, 'score-original', artifact.id);
  const listed = await listMcpResources(h.directory, h.client, h.signal);
  assert.equal(listed.resources.find(value => value.uri === uri)!.mimeType, 'application/vnd.recordare.musicxml+xml');
  assert.equal(listed.resources.find(value => value.uri === originalUri)!.mimeType, 'audio/midi');
  const portable = await readMcpResourceBytes(h.directory, h.client, uri, h.signal);
  const recovered = importPortableScore(importScoreDocument(portable.bytes.toString('utf8')));
  assert.equal(scoreOwnerView(recovered).xml, document.xml); assert.equal(portable.name, '主题.musicxml');
  assert.deepEqual(Buffer.from(await exportScoreMidi(recovered)), Buffer.from(bytes));
  const original = await readMcpResourceBytes(h.directory, h.client, originalUri, h.signal);
  assert.deepEqual(original.bytes, Buffer.from(bytes)); assert.equal(original.name, 'Input.mid');
  const inline = await readMcpResource(h.directory, h.client, uri, 'http://127.0.0.1:1', h.signal);
  assert.ok('blob' in inline.contents[0]!);
  assert.deepEqual(Buffer.from(inline.contents[0]!.blob as string, 'base64'), portable.bytes);
});

test('large score resources use authenticated download metadata and the HTTP path returns the complete file', async t => {
  const h = await fixture(t), source = annotatedScore.replace('<part-list>', `<!--${'x'.repeat(520 * 1024)}--><part-list>`);
  const document = importScoreDocument(source);
  const artifact = await saveScoreArtifact(h.directory, h.session.id, { document, label: 'Long score', source: { kind: 'editor' } });
  const server = createServer((request, response) => {
    void handleMcpFileRequest(h.directory, h.client, request, response, h.signal).then(handled => { if (!handled) response.writeHead(404).end(); });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`, uri = mcpResourceUri(h.session.id, 'score', artifact.id);
  await assert.rejects(readMcpResourceBytes(h.directory, h.client, uri, h.signal), /inline response limit/);
  const response = await readMcpResource(h.directory, h.client, uri, base, h.signal);
  assert.ok('text' in response.contents[0]!);
  const metadata = JSON.parse(response.contents[0]!.text as string);
  assert.equal(metadata.byteLength, Buffer.byteLength(document.xml));
  const download = await fetch(metadata.downloadUrl);
  assert.equal(download.status, 200); assert.equal(await download.text(), document.xml);
});

test('score resources retain Session boundaries, cancellation and client revocation', async t => {
  const h = await fixture(t);
  const artifact = await saveScoreArtifact(h.directory, h.session.id, { document: importScoreDocument(annotatedScore), label: 'Theme', source: { kind: 'editor' } });
  const uri = mcpResourceUri(h.session.id, 'score', artifact.id);
  await assert.rejects(readMcpResourceBytes(h.directory, h.client, mcpResourceUri('foreign', 'score', artifact.id), h.signal), /unavailable/);
  await assert.rejects(readMcpResourceBytes(h.directory, h.client, mcpResourceUri(h.session.id, 'score-original', artifact.id), h.signal), /original/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(readMcpResourceBytes(h.directory, h.client, uri, controller.signal), { name: 'AbortError' });
  await revokeMcpServerClient(h.directory, h.client.id, h.client.generation);
  await assert.rejects(listMcpResources(h.directory, h.client, h.signal));
  await assert.rejects(readMcpResourceBytes(h.directory, h.client, uri, h.signal));
});

test('MCP enumerates each retained file of a project created without a primary original and scopes downloads to its owner', async t => {
  const h = await fixture(t), { createScoreWindowState } = await import('../../../src/app/score/window-state.js');
  const window = await createScoreWindowState({ storageDirectory: h.directory, sessionId: h.session.id, projectKey: 'score-set' });
  t.after(() => window.close());
  const draftId = window.snapshot().draft.id, first = Buffer.from(annotatedScore), second = Buffer.from(annotatedScore.replace('Test composer', 'Songwriter'));
  const v1 = await window.importFile('parts.xml', first, { draftId, expectedRevision: 0 });
  const initial = (await window.operate('publish', { draftId, expectedRevision: v1.workspace.document.revision })).draft.published!.id;
  const v2 = await window.importFile('parts.xml', second, { draftId, expectedRevision: 1 });
  const latest = (await window.operate('publish', { draftId, expectedRevision: v2.workspace.document.revision })).draft.published!.id;
  const original = mcpResourceUri(h.session.id, 'score-original', latest);
  const resources = (await listMcpResources(h.directory, h.client, h.signal)).resources.filter(row => row.uri.startsWith(original + '/'));
  assert.equal(resources.length, 2);
  for (const [i, row] of resources.entries()) assert.deepEqual((await readMcpResourceBytes(h.directory, h.client, row.uri, h.signal)).bytes, i ? second : first);
  await assert.rejects(readMcpResourceBytes(h.directory, h.client, original + '/missing', h.signal));
  await assert.rejects(readMcpResourceBytes(h.directory, h.client, resources[1]!.uri.replace(latest, initial), h.signal));
  await assert.rejects(readMcpResourceBytes(h.directory, h.client, resources[0]!.uri.replace('/score-original/', '/score/'), h.signal));
});
