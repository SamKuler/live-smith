import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createSession } from '../../../src/storage/sessions.js';
import { saveScoreArtifact } from '../../../src/storage/score-artifacts.js';
import { projectNotation } from '../../../src/score/project-notation.js';
import { URL } from 'node:url';
import { strToU8, zipSync } from 'fflate/browser';
import type { SessionArtifact } from '../../../src/app/session/session-artifacts.js';
import type { MaterialLibraryRequest } from '../../../src/app/session/material-library-contracts.js';
import { importScoreDocument, inspectScoreDocument, scoreDocumentView } from '../../../src/score/document.js';
import type { MaterialSummary } from '../../../src/storage/material-library.js';
import type { ScoreArtifactSummary } from '../../../src/storage/score-artifacts.js';
import { importScoreFile } from '../../../src/score/files.js';
import { createScoreOwnerEditor } from '../../../src/score/editor.js';
import { fragmentTuningProject } from '../../score/support/fragment-tuning.js';
import { appendScoreSource, publishedScoreView, exportScoreOwnerXml, importPortableScore, projectFromLeaf, type ScoreOwnerDocument } from '../../../src/score/project.js';
import { compareScoreVersions, readNativeScoreDiffNote } from '../../../src/score/note-version-diff.js';
import { scoreNotationDiffProjectFixture, scoreRepeatedTextVersions, scoreVersionDiffLeafFixture } from '../../score/support/score-version-diff.js';
import { scoreLayoutView, scoreOwnerView } from '../../../src/score/project.js';
import { readScoreArtifactDiff, readScoreArtifactDiffLocation, type ScoreArtifactDiffRequest, type ScoreArtifactDiffLocationRequest } from '../../../src/app/score/artifact-diff.js';
import { annotatedScore } from '../../score/support/musicxml.js';
import { commandCalls, createDialogHarness, stateFixture, waitForCondition } from '../support/chat-dialog.test-harness.js';
import { installNotationDom } from '../tools/support/notation-dom.js';

const createdAt = '2026-11-13T00:00:00.000Z';
const document = importScoreDocument(annotatedScore);
const index = inspectScoreDocument(document);
const summary: ScoreArtifactSummary = {
  title: index.title, partCount: index.parts.length, measureCount: Math.max(...index.parts.map(part => part.measures.length)),
  noteCount: index.notes.filter(note => note.kind !== 'rest').length, documentRevision: document.revision,
};
const versions = [
  { id: 'score-original', label: 'Guitar theme', number: 1, createdAt },
  { id: 'score-revision', label: 'Guitar variation', number: 2, createdAt, derivedFromId: 'score-original' },
];
const scoreArtifact = (id: string, number: number, groupId = 'score-original'): SessionArtifact => ({
  ref: { kind: 'score', id }, label: versions[number - 1]!.label, createdAt, sourceLabel: 'Score editor',
  version: { groupId, groupLabel: 'Guitar score', number, ...(number === 2 ? { derivedFromId: 'score-original' } : {}) },
  ...(groupId === 'score-original' ? { versions } : {}), score: { ...summary },
});
const original = scoreArtifact('score-original', 1);
const revised = scoreArtifact('score-revision', 2);
const copied = scoreArtifact('score-copied', 1, 'score-copied');
const material: MaterialSummary = {
  id: `material_${'a'.repeat(64)}_snapshot`, kind: 'score', label: 'Library guitar score', version: 2, savedAt: createdAt,
  origin: { sessionId: 'previous-chat', artifactId: revised.ref.id, version: 2, createdAt, sourceLabel: 'Score editor' }, score: summary,
};
const secondMaterial: MaterialSummary = { ...material, id: `material_${'b'.repeat(64)}_snapshot`, label: 'Second score' };
const originalBytes = zipSync({
  'META-INF/container.xml': strToU8('<?xml version="1.0"?><container><rootfiles><rootfile full-path="scores/guitar.musicxml" media-type="application/vnd.recordare.musicxml+xml"/></rootfiles></container>'),
  'scores/guitar.musicxml': strToU8(annotatedScore),
});
const retainedSummary: ScoreArtifactSummary = { ...summary, original: {
  name: '吉他 原谱.MXL', mediaType: 'application/vnd.recordare.musicxml', byteLength: originalBytes.byteLength,
  sha256: createHash('sha256').update(originalBytes).digest('hex'),
} };
type SavedFile = { id: string; name: string; format: string; base64: string };
type DetailRead = { sessionId: string; artifact: { kind: string; id: string }; signal?: AbortSignal | null };

async function setup(language: 'en' | 'zh-CN' = 'en', holdDetail = false, libraryScore = summary, additionalMaterials: MaterialSummary[] = [], sessionScore = summary) {
  const state = stateFixture(); state.openSettingsOnLoad = false; state.settings.uiLanguage = language;
  const files: SavedFile[] = [], reads: DetailRead[] = [], libraryRequests: MaterialLibraryRequest[] = [];
  const steps: string[] = [];
  const held = Promise.withResolvers<void>();
  const h = await createDialogHarness(state, undefined, { beforeParse(window) {
    Object.defineProperty(window, 'webkit', { configurable: true, value: { messageHandlers: {
      scoreFile: { postMessage(value: SavedFile) { files.push(value); } },
    } } });
  } });
  installNotationDom(h.window);
  let ownsCopy = false;
  const catalog = [revised];
  const libraryEntry = { ...material, score: libraryScore };
  const fetch = h.window.fetch;
  const reply = (value: unknown) => ({ ok: true, json: async () => value });
  Object.defineProperty(h.window, 'fetch', { configurable: true, value: async (target: string, init?: RequestInit) => {
    const path = new URL(String(target)).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (path === '/score-musicxml/artifact/' + revised.ref.id) {
      const bytes = Uint8Array.from(Buffer.from(document.xml));
      return { ok: true, headers: new Headers({ 'X-Score-Filename': encodeURIComponent(revised.label + '.musicxml'), 'X-Score-Format': 'musicxml' }), arrayBuffer: async () => bytes.buffer };
    }
    if (path === '/session-artifacts') {
      const artifacts = body.sessionId === 'session-1' ? [...catalog, ...(ownsCopy ? [copied] : [])] : [];
      return reply({ ...body, artifacts, total: artifacts.length, unavailableCount: 0 });
    }
    if (path === '/session-artifact') {
      reads.push({ ...body, signal: init?.signal }); steps.push(`read:${body.artifact.id}`);
      if (holdDetail) await held.promise;
      const artifact = [...catalog, original, revised, ...(ownsCopy ? [copied] : [])].find(entry => entry.ref.id === body.artifact.id);
      assert.ok(artifact, body.artifact.id);
      return reply({ sessionId: body.sessionId, artifact: { ...artifact, score: { ...sessionScore, document: scoreDocumentView(document) } } });
    }
    if (path === '/material-library') {
      const input = body as MaterialLibraryRequest; libraryRequests.push(input);
      const base = { sessionId: input.sessionId };
      switch (input.action) {
        case 'status': return reply(base);
        case 'list': return reply({ ...base, page: { offset: input.offset, ...(input.kind ? { kind: input.kind } : {}),
          ...(input.query ? { query: input.query } : {}), entries: [libraryEntry, ...additionalMaterials], total: 1 + additionalMaterials.length } });
        case 'inspect': return reply({ ...base, detail: { entry: [libraryEntry, ...additionalMaterials].find(entry => entry.id === input.id), score: { ...libraryScore, document: scoreDocumentView(document) } } });
        case 'use': ownsCopy = true; steps.push(`use:${input.id}`); return reply({ ...base, artifact: copied.ref });
        default: assert.fail(`Unexpected Library operation: ${input.action}`);
      }
    }
    if (path === '/command' && body.kind === 'open_score') steps.push(`open:${body.artifactId}`);
    return fetch(target, init);
  } });
  const button = (label: string) => [...h.document.querySelectorAll<HTMLButtonElement>('#artifactLibrary button')]
    .find(node => node.textContent === label && !node.closest('[hidden]'));
  const waitButton = (label: string) => waitForCondition(() => Boolean(button(label) && !button(label)!.disabled), label);
  const click = (label: string) => { const node = button(label); assert.ok(node, label); node.click(); };
  const open = () => { h.click('#artifactsShortcut'); h.click('#openArtifactsButton'); };
  const scoreCommands = () => commandCalls(h).map(call => call.body as Record<string, unknown>).filter(body => body.kind === 'open_score');
  return { h, state, catalog, files, reads, libraryRequests, steps, button, waitButton, click, open, scoreCommands, release: () => held.resolve() };
}

async function waitForPreview(h: Awaited<ReturnType<typeof setup>>['h']) {
  await waitForCondition(() => Boolean(h.document.querySelector('.artifact-score-preview .score-canvas svg [data-note-id="melody"]')),
    'Expected the canonical MusicXML to be engraved');
  const canvas = h.document.querySelector('.artifact-score-preview .score-canvas')!;
  assert.deepEqual([...new Set([...canvas.querySelectorAll<SVGElement>('[data-note-id]')].map(note => note.dataset.noteId))].sort(),
    index.notes.filter(note => note.kind !== 'rest').map(note => note.id).sort());
  return canvas;
}

function installOriginalResponse(h: Awaited<ReturnType<typeof setup>>['h'], pending?: Promise<void>) {
  const requests: Array<{ url: URL; signal: RequestInit['signal'] }> = [];
  const fetch = h.window.fetch;
  Object.defineProperty(h.window, 'fetch', { configurable: true, value: async (target: string, init?: RequestInit) => {
    const url = new URL(String(target));
    if (!url.pathname.startsWith('/score-original/')) return fetch(target, init);
    requests.push({ url, signal: init?.signal });
    await pending;
    return { ok: true, headers: new Headers({ 'X-Score-Filename': encodeURIComponent(retainedSummary.original!.name), 'X-Score-Format': 'mxl' }),
      arrayBuffer: async () => Uint8Array.from(originalBytes).buffer };
  } });
  return requests;
}

test('Session score metadata hydrates exact detail and opens the selected saved version', async () => {
  const s = await setup('en', true); const { h } = s;
  try {
    s.open();
    await waitForCondition(() => s.reads.length === 1, 'Expected a score document detail read');
    assert.deepEqual(s.reads.map(({ sessionId, artifact }) => ({ sessionId, artifact })),
      [{ sessionId: 'session-1', artifact: revised.ref }]);
    assert.equal(h.document.querySelector('.artifact-score-preview'), null);
    s.release();
    const canvas = await waitForPreview(h);
    assert.equal(canvas.querySelector('svg')!.getAttribute('aria-label'), summary.title);
    assert.equal(canvas.querySelector('[data-note-id][role="button"]'), null);
    assert.equal(canvas.querySelector('[data-note-id][aria-pressed]'), null);
    h.document.querySelector('[data-note-id="melody"]')!.dispatchEvent(new h.window.MouseEvent('click', { bubbles: true }));
    assert.deepEqual(s.scoreCommands(), []);
    s.click('Open score editor');
    await waitForCondition(() => s.scoreCommands().length === 1, 'Expected exact current version rather than its group');
    assert.deepEqual(s.scoreCommands(), [{ kind: 'open_score', sessionId: 'session-1', artifactId: revised.ref.id }]);
    await h.settle(); await s.waitButton('Open score editor');

    h.select('.artifact-version-select', original.ref.id);
    await waitForCondition(() => s.reads.length === 2, 'Expected exact selected-version detail');
    await waitForCondition(() => !canvas.isConnected, 'Expected the selected saved version to replace the previous card');
    await s.waitButton('Open score editor');
    await waitForPreview(h);
    s.click('Open score editor');
    await waitForCondition(() => s.scoreCommands().length === 2, 'Expected selected score editor command');
    assert.deepEqual(s.scoreCommands(), [
      { kind: 'open_score', sessionId: 'session-1', artifactId: revised.ref.id },
      { kind: 'open_score', sessionId: 'session-1', artifactId: original.ref.id },
    ]);
    assert.deepEqual(s.reads.map(read => read.artifact.id), [revised.ref.id, original.ref.id]);
    assert.deepEqual(h.errors, []);
  } finally { s.release(); h.close(); }
});

test('saved score MusicXML export preserves the full canonical document and waits for its native save receipt', async () => {
  const s = await setup('zh-CN'); const { h } = s;
  try {
    s.open(); await waitForPreview(h); await s.waitButton('打开乐谱编辑器');
    const exportButton = h.document.querySelector<HTMLButtonElement>('.artifact-score-preview .score-export > button')!;
    assert.equal(exportButton.textContent, '导出乐谱 ▾');
    exportButton.click();
    const musicXml = [...h.document.querySelectorAll<HTMLButtonElement>('.artifact-score-preview .score-export-menu button')]
      .find(button => button.textContent === 'MusicXML')!;
    musicXml.click();
    await waitForCondition(() => s.files.length === 1, 'Expected a native MusicXML save request');
    assert.equal(s.files[0]!.format, 'musicxml');
    assert.equal(s.files[0]!.name, `${revised.label}.musicxml`);
    assert.equal(Buffer.from(s.files[0]!.base64, 'base64').toString('utf8'), document.xml);
    assert.equal(exportButton.getAttribute('aria-busy'), 'true');
    exportButton.focus(); exportButton.click();
    exportButton.dispatchEvent(new h.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    await h.settle();
    assert.equal(h.document.activeElement, exportButton);
    assert.equal(exportButton.getAttribute('aria-expanded'), 'false'); assert.equal(s.files.length, 1);
    const bridge = (h.window as unknown as { LiveSmithScoreFiles: { receive(value: unknown): void } }).LiveSmithScoreFiles;
    bridge.receive({ id: 'unrelated-save', status: 'saved' }); bridge.receive({ id: 'unrelated-error', status: 'error' }); await h.settle();
    assert.equal(exportButton.getAttribute('aria-busy'), 'true');
    exportButton.click(); await h.settle();
    assert.equal(exportButton.getAttribute('aria-expanded'), 'false'); assert.equal(s.files.length, 1);
    bridge.receive({ id: s.files[0]!.id, status: 'saved' });
    await waitForCondition(() => exportButton.getAttribute('aria-busy') === 'false', 'Expected the matching native save receipt');
    exportButton.click(); assert.equal(exportButton.getAttribute('aria-expanded'), 'true'); musicXml.click();
    await waitForCondition(() => s.files.length === 2, 'Expected export to be usable after the matching receipt');
    bridge.receive({ id: s.files[1]!.id, status: 'cancelled' });
    await waitForCondition(() => exportButton.getAttribute('aria-busy') === 'false', 'Expected the second export to settle');
    assert.equal(h.document.querySelector('.artifact-score-preview [role="alert"]')!.hasAttribute('hidden'), true);
    assert.deepEqual(s.scoreCommands(), []);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test('Library score inspection stays read-only and editing opens its exact Session-owned copy', async () => {
  const s = await setup('zh-CN'); const { h } = s;
  try {
    s.open(); await s.waitButton('打开乐谱编辑器'); await waitForPreview(h);
    s.click('素材库'); await s.waitButton('在此对话中编辑'); await waitForPreview(h);
    assert.deepEqual(s.libraryRequests.filter(request => request.action === 'inspect'),
      [{ action: 'inspect', sessionId: 'session-1', id: material.id }]);
    assert.deepEqual(s.reads.map(read => read.artifact.id), [revised.ref.id]);
    assert.equal(s.libraryRequests.some(request => request.action === 'use'), false);
    assert.deepEqual(s.scoreCommands(), []);
    h.click('[data-artifact-kind="score"]');
    await waitForCondition(() => s.libraryRequests.some(request => request.action === 'list' && request.kind === 'score'),
      'Expected the score Library filter');
    await s.waitButton('在此对话中编辑');
    const edit = s.button('在此对话中编辑')!;
    edit.click(); edit.click();
    await waitForCondition(() => s.scoreCommands().length === 1, 'Expected the copied score to open');
    assert.deepEqual(s.libraryRequests.filter(request => request.action === 'use'),
      [{ action: 'use', sessionId: 'session-1', id: material.id }]);
    assert.deepEqual(s.reads.map(read => read.artifact.id), [revised.ref.id, copied.ref.id]);
    assert.deepEqual(s.steps.slice(-3), [`use:${material.id}`, `read:${copied.ref.id}`, `open:${copied.ref.id}`]);
    assert.deepEqual(s.scoreCommands(), [{ kind: 'open_score', sessionId: 'session-1', artifactId: copied.ref.id }]);
    await s.waitButton('打开乐谱编辑器'); await waitForPreview(h);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

for (const stage of ['copy', 'detail'] as const) for (const navigation of ['selection', 'scope', 'selection-return'] as const)
test(`Library copy waiting on ${stage} preserves a newer ${navigation} and reports its saved copy`, async () => {
  const s = await setup('en', false, summary, [secondMaterial]), { h } = s;
  const started = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
  const fetch = h.window.fetch;
  Object.defineProperty(h.window, 'fetch', { configurable: true, value: async (target: string, init?: RequestInit) => {
    const path = new URL(String(target)).pathname, body = init?.body ? JSON.parse(String(init.body)) : {};
    if (stage === 'copy' && path === '/material-library' && body.action === 'use' ||
        stage === 'detail' && path === '/session-artifact' && body.artifact?.id === copied.ref.id) {
      const response = await fetch(target, init); started.resolve(); await held.promise; return response;
    }
    return fetch(target, init);
  } });
  try {
    s.open(); await s.waitButton('Open score editor');
    s.click('Material Library'); await s.waitButton('Edit in this chat');
    s.click('Edit in this chat'); await started.promise;
    if (navigation !== 'scope') {
      h.document.querySelector<HTMLButtonElement>(`[aria-label="${secondMaterial.label} · v2"]`)!.click();
      await waitForCondition(() => h.document.querySelector('.artifact-detail-heading h2')?.textContent === secondMaterial.label,
        'Expected the new Library selection');
      if (navigation === 'selection-return') {
        h.document.querySelector<HTMLButtonElement>(`[aria-label="${material.label} · v2"]`)!.click();
        await waitForCondition(() => h.document.querySelector('.artifact-detail-heading h2')?.textContent === material.label,
          'Expected a fresh view of the original Library selection');
      }
    } else s.click('This chat');
    held.resolve();
    await waitForCondition(() => h.document.getElementById('status')!.textContent?.includes(`Added “${material.label}”`),
      'Expected completion for the saved source copy');
    assert.deepEqual(s.scoreCommands(), []);
    assert.equal(s.libraryRequests.filter(request => request.action === 'use').length, 1);
    assert.deepEqual(s.libraryRequests.find(request => request.action === 'use'), { action: 'use', sessionId: 'session-1', id: material.id });
    if (navigation !== 'scope') {
      await s.waitButton('Edit in this chat');
      assert.equal(h.document.querySelector('.artifact-detail-heading h2')?.textContent,
        navigation === 'selection' ? secondMaterial.label : material.label);
      s.click('This chat');
    }
    await s.waitButton('Open score editor');
    await waitForCondition(() => Boolean(h.document.querySelector('[data-artifact-key="score:score-copied"]')), 'Expected the retained chat copy');
    h.document.querySelector<HTMLButtonElement>('[data-artifact-key="score:score-copied"]')!.click();
    await s.waitButton('Open score editor'); s.click('Open score editor');
    await waitForCondition(() => s.scoreCommands().length === 1, 'Expected the retained copy to remain explicitly openable');
    assert.deepEqual(s.scoreCommands(), [{ kind: 'open_score', sessionId: 'session-1', artifactId: copied.ref.id }]);
    assert.deepEqual(h.errors, []);
  } finally { held.resolve(); h.close(); }
});

test('Library original-file export saves retained MXL bytes through the authenticated source and native receipt', async () => {
  const s = await setup('zh-CN', false, retainedSummary); const { h } = s;
  const requests = installOriginalResponse(h);
  try {
    s.open(); await s.waitButton('打开乐谱编辑器');
    s.click('素材库'); await s.waitButton('在此对话中编辑'); await waitForPreview(h);
    const exportButton = h.document.querySelector<HTMLButtonElement>('.artifact-score-preview .score-export > button')!;
    exportButton.click(); s.click('原始文件');
    await waitForCondition(() => s.files.length === 1, 'Expected the retained original file in the native save request');
    assert.equal(requests.length, 1);
    assert.equal(requests[0]!.url.origin, 'http://bridge.test');
    assert.equal(requests[0]!.url.pathname, `/score-original/library/${material.id}`);
    assert.deepEqual([...requests[0]!.url.searchParams], [['token', 'test-token'], ['sessionId', 'session-1']]);
    assert.equal(requests[0]!.signal?.aborted, false);
    assert.equal(s.files[0]!.format, 'mxl');
    assert.equal(s.files[0]!.name, retainedSummary.original!.name);
    assert.deepEqual(Buffer.from(s.files[0]!.base64, 'base64'), Buffer.from(originalBytes));
    assert.equal(exportButton.getAttribute('aria-busy'), 'true');
    exportButton.focus(); exportButton.click();
    exportButton.dispatchEvent(new h.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    await h.settle();
    assert.equal(h.document.activeElement, exportButton);
    assert.equal(exportButton.getAttribute('aria-expanded'), 'false'); assert.equal(requests.length, 1); assert.equal(s.files.length, 1);
    const bridge = (h.window as unknown as { LiveSmithScoreFiles: { receive(value: unknown): void } }).LiveSmithScoreFiles;
    bridge.receive({ id: 'unrelated-original', status: 'error' }); await h.settle();
    assert.equal(exportButton.getAttribute('aria-busy'), 'true'); exportButton.click(); await h.settle();
    assert.equal(exportButton.getAttribute('aria-expanded'), 'false'); assert.equal(requests.length, 1); assert.equal(s.files.length, 1);
    bridge.receive({ id: s.files[0]!.id, status: 'saved' });
    await waitForCondition(() => exportButton.getAttribute('aria-busy') === 'false', 'Expected original-file save receipt to release the export action');
    exportButton.click(); assert.equal(exportButton.getAttribute('aria-expanded'), 'true'); s.click('原始文件');
    await waitForCondition(() => s.files.length === 2, 'Expected original export to be usable after its receipt');
    assert.equal(requests.length, 2); bridge.receive({ id: s.files[1]!.id, status: 'cancelled' });
    await waitForCondition(() => exportButton.getAttribute('aria-busy') === 'false', 'Expected the second original export to settle');
    assert.equal(s.libraryRequests.some(request => request.action === 'use'), false);
    assert.deepEqual(s.reads.map(read => read.artifact.id), [revised.ref.id]);
    assert.deepEqual(s.scoreCommands(), []);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test('switching from Library preview aborts a retained-original read and discards its late binary response', async () => {
  const s = await setup('en', false, retainedSummary); const { h } = s;
  const held = Promise.withResolvers<void>(), requests = installOriginalResponse(h, held.promise);
  try {
    s.open(); await s.waitButton('Open score editor');
    s.click('Material Library'); await s.waitButton('Edit in this chat');
    const preview = await waitForPreview(h);
    h.click('.artifact-score-preview .score-export > button'); s.click('Original file');
    await waitForCondition(() => requests.length === 1, 'Expected the pending retained-original read');
    assert.equal(requests[0]!.signal?.aborted, false);
    s.click('This chat'); await s.waitButton('Open score editor');
    assert.equal(preview.isConnected, false);
    assert.equal(requests[0]!.signal?.aborted, true);
    held.resolve(); await h.settle(); await waitForPreview(h);
    assert.deepEqual(s.files, []);
    assert.equal(h.document.querySelector('.artifact-score-preview [role="alert"]')!.hasAttribute('hidden'), true);
    assert.equal(s.libraryRequests.some(request => request.action === 'use'), false);
    assert.deepEqual(s.scoreCommands(), []);
    assert.deepEqual(h.errors, []);
  } finally { held.resolve(); h.close(); }
});

test('late score detail from the previous Session cannot restore its preview or editor action', async () => {
  const s = await setup('en', true); const { h } = s;
  try {
    s.open(); await waitForCondition(() => s.reads.length === 1, 'Expected pending score detail');
    h.click('.session-entry[data-session-id="session-2"] .session-row'); await h.settle();
    assert.equal(h.document.querySelector('[data-session-id="session-2"] .session-row')!.getAttribute('aria-pressed'), 'true');
    assert.equal(s.reads[0]!.signal?.aborted, true);
    s.release(); await h.settle();
    assert.equal(h.document.querySelector('.artifact-score-preview'), null);
    assert.equal(s.button('Open score editor'), undefined);
    assert.deepEqual(s.scoreCommands(), []);
    assert.deepEqual(h.errors, []);
  } finally { s.release(); h.close(); }
});

test('MusicXML download shows the localized size diagnostic in the saved-score preview', async () => {
  const s = await setup('zh-CN'), { h } = s;
  try {
    const fetch = h.window.fetch;
    Object.defineProperty(h.window, 'fetch', { configurable: true, value: async (target: string, init?: RequestInit) => {
      if (new URL(String(target)).pathname.startsWith('/score-musicxml/'))
        return { ok: false, json: async () => ({ error: { source: 'The portable MusicXML file exceeds the 32 MiB import limit.', values: {} } }) };
      return fetch(target, init);
    } });
    s.open(); await waitForPreview(h);
    h.document.querySelector<HTMLButtonElement>('.artifact-score-preview .score-export > button')!.click();
    [...h.document.querySelectorAll<HTMLButtonElement>('.artifact-score-preview .score-export-menu button')].find(button => button.textContent === 'MusicXML')!.click();
    await waitForCondition(() => h.document.querySelector('.artifact-score-preview [role=alert]')?.textContent === '导出的 MusicXML 超过了 32 MiB 的导入上限。', 'Expected the specific localized portable export diagnostic');
    assert.equal(s.files.length, 0);
  } finally { s.release(); h.close(); }
});


for (const library of [false, true]) test(`MXL ${library ? 'Library' : 'artifact'} export packages the portable owner instead of its display-only preview`, async () => {
  const s = await setup('en'), { h } = s, project = appendScoreSource(document, document);
  const xml = exportScoreOwnerXml(project), requests: string[] = [];
  try {
    const fetch = h.window.fetch;
    Object.defineProperty(h.window, 'fetch', { configurable: true, value: async (target: string, init?: RequestInit) => {
      const url = new URL(String(target));
      if (!url.pathname.startsWith('/score-musicxml/')) return fetch(target, init);
      requests.push(url.pathname);
      const bytes = Uint8Array.from(Buffer.from(xml));
      return { ok: true, headers: new Headers({ 'X-Score-Filename': 'Portable.musicxml', 'X-Score-Format': 'musicxml' }), arrayBuffer: async () => bytes.buffer };
    } });
    s.open(); await s.waitButton('Open score editor');
    if (library) { s.click('Material Library'); await s.waitButton('Edit in this chat'); }
    await waitForPreview(h);
    h.document.querySelector<HTMLButtonElement>('.artifact-score-preview .score-export > button')!.click();
    [...h.document.querySelectorAll<HTMLButtonElement>('.artifact-score-preview .score-export-menu button')].find(button => button.textContent === 'MXL')!.click();
    await waitForCondition(() => s.files.length === 1, 'Expected a compressed score save request');
    assert.equal(requests.length, 1); assert.ok(requests[0]!.includes(library ? '/library/' : '/artifact/'));
    const file = s.files[0]!; assert.equal(file.format, 'mxl'); assert.ok(file.name.endsWith('.mxl'));
    const reopened = importPortableScore(importScoreFile(Buffer.from(file.base64, 'base64'), file.name));
    assert.equal(reopened.version, 3); assert.deepEqual(reopened, importPortableScore(importScoreDocument(xml)));
    (h.window as unknown as { LiveSmithScoreFiles: { receive(value: unknown): void } }).LiveSmithScoreFiles.receive({ id: file.id, status: 'saved' });
    assert.deepEqual(h.errors, []);
  } finally { s.release(); h.close(); }
});

async function installScoreDifferences(s: Awaited<ReturnType<typeof setup>>) {
  const leaf = scoreVersionDiffLeafFixture();
  const extra = Array.from({ length: 8 }, (_, i) => `<note id="solo-${i}"${i === 0 ? ' print-object="no"' : ''}><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration></note>`).join('');
  const before = importScoreDocument(leaf.before.xml.replace('</measure>', extra + '</measure>')
    .replace('<work-title>Trio</work-title>', '<work-title>Original Trio</work-title>'));
  const documents = new Map([[original.ref.id, before], [revised.ref.id, leaf.after]]);
  const pages: ScoreArtifactDiffRequest[] = [];
  const locations: { request: ScoreArtifactDiffLocationRequest; signal: RequestInit['signal']; finish(): void }[] = [];
  let failOffset: number | undefined;
  const fetch = s.h.window.fetch;
  Object.defineProperty(s.h.window, 'fetch', { configurable: true, value: async (target: string, init?: RequestInit) => {
    const path = new URL(String(target)).pathname;
    if (!path.startsWith('/score-artifact-diff')) return fetch(target, init);
    const request = JSON.parse(String(init?.body));
    const artifactRef = request.artifactRef, baseArtifactRef = request.baseArtifactRef ?? original.ref.id;
    const from = documents.get(baseArtifactRef)!, to = documents.get(artifactRef)!;
    const pair = { sessionId: request.sessionId, artifactRef, baseArtifactRef,
      version: versions.find(value => value.id === artifactRef)!.number, baseVersion: versions.find(value => value.id === baseArtifactRef)!.number };
    if (path === '/score-artifact-diff') {
      pages.push(request);
      if (failOffset !== undefined && request.offset === failOffset) { failOffset = undefined; return { ok: false, json: async () => ({ error: 'Version differences are unavailable.' }) }; }
      return { ok: true, json: async () => ({ ...pair, ...await compareScoreVersions(from, to, request) }) };
    }
    const owner = request.side === 'before' ? from : to;
    const held = Promise.withResolvers<void>();
    locations.push({ request, signal: init?.signal, finish: held.resolve });
    await held.promise;
    return { ok: true, json: async () => ({ ...pair, side: request.side, note: readNativeScoreDiffNote(owner, request.sourceId, request.noteId), document: scoreOwnerView(owner) }) };
  } });
  return { pages, locations, fail(offset: number) { failOffset = offset; } };
}

for(const duringRead of ['close','move-focus','filter'] as const)test('published comment navigation preserves '+duringRead+' while its source loads',async()=>{
  const {owner,sourceId}=fragmentTuningProject(),editor=await createScoreOwnerEditor(owner);
  await editor.apply([{type:'add-review-comment',text:'Outside the crop',target:[{kind:'point',position:{partId:'P',staff:1,measureIndex:0,offset:'0'}}]}],0,{sourceId});
  const full=publishedScoreView(editor.snapshot()),native=publishedScoreView(editor.snapshot(),sourceId),s=await setup(),{h}=s;
  const gate=Promise.withResolvers<void>(),started=Promise.withResolvers<void>(),fetch=h.window.fetch;
  let signal:AbortSignal|null|undefined;
  Object.defineProperty(h.window,'fetch',{configurable:true,value:async(url:string,init?:RequestInit)=>{
    const result=await fetch(url,init);
    if(new URL(String(url)).pathname!=='/session-artifact')return result;
    const q=JSON.parse(String(init?.body)),data=await result.json();
    if(q.sourceId){signal=init?.signal;started.resolve();await gate.promise;}
    data.artifact.score.document=q.sourceId?native:full;data.artifact.score.documentRevision=full.revision;
    return {ok:true,json:async()=>data};
  }});
  const button=(parent:Element,name:string)=>[...parent.querySelectorAll<HTMLButtonElement>('button')].find(b=>(b.getAttribute('aria-label')??b.textContent)===name&&!b.closest('[hidden]'))!;
  try {
    s.open();await waitForCondition(()=>Boolean(h.document.querySelector('.artifact-score-preview')),'Expected the cropped score preview');
    const preview=h.document.querySelector('.artifact-score-preview')!;
    button(preview,'Review comments…').click();const panel=preview.querySelector<HTMLElement>('.score-review-comments')!;
    assert.ok(panel.querySelector('textarea')!.closest('[hidden]'));
    assert.equal(panel.querySelector('.score-review-reading')!.textContent,'Outside the crop');
    for(const unavailable of ['Save comment','Use current selection','Delete comment'])assert.equal(button(panel,unavailable),undefined);
    button(panel,'Show location').click();await started.promise;
    if(duringRead==='close'){
      button(panel,'Close').click();assert.equal(signal?.aborted,true);gate.resolve();await h.settle();
      assert.equal(panel.hidden,true);assert.equal(button(preview,'Return to score preview'),undefined);
    }else if(duringRead==='filter'){
      const filter=panel.querySelector<HTMLSelectElement>('[name=review-filter]')!;
      filter.focus();filter.value='resolved';filter.dispatchEvent(new h.window.Event('change',{bubbles:true}));
      assert.equal(signal?.aborted,true);gate.resolve();await h.settle();
      assert.equal(filter.value,'resolved');assert.equal(h.document.activeElement,filter);
      assert.equal(panel.querySelector('[role=status]')!.textContent,'No resolved comments');assert.equal(button(preview,'Return to score preview'),undefined);
    }else{
      const other=s.button('Open score editor')!;other.focus();gate.resolve();
      await waitForCondition(()=>!!button(preview,'Return to score preview'),'Expected the selected source');
      await h.settle();assert.equal(h.document.activeElement,other);
      assert.match(panel.querySelector('[role=status]')!.textContent!,/Guitar/);
    }
  }finally{gate.resolve();h.close();}
});

for (const language of ['en', 'zh-CN'] as const) test('saved review differences distinguish attachments at the same address and show offsets and ranges in '+language, async t => {
  const s=await setup(language),{h}=s;
  t.after(()=>h.close());
  const storageDirectory=await mkdtemp(join(tmpdir(),'live-smith-review-difference-'));
  t.after(()=>rm(storageDirectory,{recursive:true,force:true}));
  const {id:sessionId}=await createSession(storageDirectory,{title:'Guitar',projectKey:'set',scope:{kind:'selection',identity:'set',label:'Set'}});
  const sourceId='score-source', nativeHead='head-2efa1924', otherHead='head-4bdeda81';
  const owner=projectFromLeaf(importScoreDocument(annotatedScore.replace('id="melody"','id="'+nativeHead+'"').replace('id="chord"','id="'+otherHead+'"')),{currentSourceId:sourceId});
  owner.occurrences.push({...owner.occurrences[0]!,id:'second-excerpt',at:'8',sourceStart:'1/2',sourceEnd:'4'});
  const editor=await createScoreOwnerEditor(owner);
  const sourceComments=await editor.apply([
    {type:'add-review-comment',text:'Chord member',target:[{kind:'note',noteId:nativeHead}]},
    {type:'add-review-comment',text:'Bass attack',target:[{kind:'note',noteId:'bass'}]},
    {type:'add-review-comment',text:'Softly',target:[{kind:'note',noteId:nativeHead}]},
  ],0,{sourceId});
  const [chordId,bassId,textId]=sourceComments.createdCommentIds!;
  const notation=projectNotation(owner);
  const old=await editor.apply([
    {type:'add-review-comment',text:'Downbeat',target:[{kind:'note',noteId:notation.displayId(owner.occurrences[0]!.id,nativeHead)!}]},
    {type:'add-review-comment',text:'Repeat entry',target:[{kind:'note',noteId:notation.displayId('second-excerpt','bass')!}]},
  ],sourceComments.document.revision);
  const [downbeatId,repeatId]=old.createdCommentIds!;
  const downbeat=publishedScoreView(old.document).reviewCommentViews!.find(c=>c.id===downbeatId)!.markers[0]!.position;
  const point={partId:'P1',staff:1,measureIndex:0,offset:'0'};
  await editor.apply([
    {type:'update-review-comment',commentId:chordId!,target:[{kind:'note',noteId:otherHead}]},
    {type:'update-review-comment',commentId:textId!,text:'Very softly'},
    {type:'add-review-comment',text:'Phrase length',target:[{kind:'range',start:point,end:{...point,offset:'3'}}]},
  ],old.document.revision,{sourceId});
  const replaced=await editor.apply([
    {type:'remove-occurrence',occurrenceId:'second-excerpt'},
    {type:'place-occurrence',sourceId,at:'8',sourceStart:'1/2',sourceEnd:'4'},
  ],editor.snapshot().revision);
  assert.equal(replaced.document.version,3);
  const excerptHead=projectNotation(replaced.document).displayId(replaced.document.occurrences[1]!.id,'bass')!;
  const current=await editor.apply([
    {type:'update-review-comment',commentId:downbeatId!,target:[{kind:'point',position:downbeat}]},
    {type:'update-review-comment',commentId:repeatId!,target:[{kind:'note',noteId:excerptHead}]},
    {type:'update-review-comment',commentId:bassId!,target:[{kind:'note',noteId:excerptHead}]},
  ],replaced.document.revision);
  const before=await saveScoreArtifact(storageDirectory,sessionId,{id:original.ref.id,document:old.document,label:'Original',source:{kind:'editor'}});
  await saveScoreArtifact(storageDirectory,sessionId,{id:revised.ref.id,revisionOf:before.id,document:current.document,label:'Revision',source:{kind:'editor'}});
  const fetch=h.window.fetch,locations:{side:string;commentId:string;noteId:string|undefined}[]=[];
  Object.defineProperty(h.window,'fetch',{configurable:true,value:async(url:string,init?:RequestInit)=>{
    const path=new URL(String(url)).pathname;
    const request=JSON.parse(String(init?.body??'{}'));
    const input:ScoreArtifactDiffRequest & {storageDirectory:string;signal:AbortSignal}={...request,storageDirectory,sessionId,signal:init?.signal??new AbortController().signal};
    const reply=(data:object)=>({ok:true,json:async()=>({...data,sessionId:'session-1'})});
    if(path==='/score-artifact-diff')return reply(await readScoreArtifactDiff(input));
    if(path==='/score-artifact-diff-location'){
      const target: ScoreArtifactDiffLocationRequest['target'] = request.target;
      assert.equal(target?.kind, 'review-comment');
      const result = await readScoreArtifactDiffLocation({ ...input, side: request.side, target });
      locations.push({side:result.side,commentId:result.comment.id,noteId:result.comment.markers[0]?.noteId});
      return reply(result);
    }
    const result=await fetch(url,init);
    if(path!=='/session-artifact')return result;
    const data=await result.json();data.artifact.score.document=publishedScoreView(current.document);
    data.artifact.score.documentRevision=current.document.revision;
    return reply(data);
  }});
  s.open();await waitForCondition(()=>!!h.document.querySelector('.artifact-score-preview'),'Expected the saved score');
  h.click('.artifact-diff > summary');h.select('[name=score-difference-scope]','review-comments');
  const sides=(name:string)=>[...h.document.querySelectorAll('.artifact-diff-content .artifact-score-info-side')].filter(side=>side.querySelector('p')?.textContent===name);
  await waitForCondition(()=>sides('Bass attack').length===2,'Expected both saved versions');
  const addresses=(name:string)=>sides(name).map(side=>side.querySelector('li')!.textContent!);
  const zh=language==='zh-CN', chord=addresses('Chord member'), bass=addresses('Bass attack');
  assert.equal(chord[1],chord[0]+' · '+(zh?'挂接音符已改变':'Attached note changed'));
  const beat=addresses('Downbeat'), occurrence=addresses('Repeat entry');
  assert.equal(beat[1],beat[0]+' · '+(zh?'已改挂至谱表拍位':'Reattached to a staff position'));
  assert.equal(occurrence[1],occurrence[0]+' · '+(zh?'挂接的出现项已改变':'Attached occurrence changed'));
  const [sameTarget]=addresses('Softly');
  assert.ok(sameTarget);
  assert.deepEqual(addresses('Very softly'),[sameTarget]);
  for(const label of [...chord,...bass,...beat,...occurrence])assert.doesNotMatch(label,/head-(?:2efa1924|4bdeda81)|second-excerpt|occurrence_|Note offset 0|音头内偏移 0/);
  assert.match(bass[0]!,zh?/所有出现项/:/All occurrences/);
  assert.match(bass[1]!,zh?/出现项 2/:/Occurrence 2/);
  assert.match(bass[1]!,zh?/音头内偏移 1\/2 拍$/:/Note offset 1\/2 \(quarter notes\)$/);
  assert.match(addresses('Phrase length')[0]!,zh?/时长 3 拍/:/Length 3 beats/);
  const preview=h.document.querySelector<HTMLElement>('.artifact-score-preview')!;
  for(const side of sides('Bass attack')){
    const trigger=side.querySelector('button')!;trigger.focus();trigger.click();
    const panel=preview.querySelector<HTMLElement>('.score-review-comments')!;
    await waitForCondition(()=>!panel.hidden&&panel.querySelector('.score-review-reading')?.textContent==='Bass attack','Expected saved comment location');
    const location=panel.querySelector('[role=status]')!.textContent!;
    assert.match(location,/Guitar/);assert.doesNotMatch(location,/occurrence_|second-excerpt/);
    assert.deepEqual([...preview.querySelectorAll('h3')].filter(h=>!h.closest('[hidden]')).map(h=>h.textContent),[zh?'审阅备注':'Review comments']);
    const back=[...preview.querySelectorAll('button')].find(b=>b.textContent===(zh?'返回乐谱预览':'Return to score preview'))!;
    back.click();assert.equal(h.document.activeElement,trigger);
  }
  assert.deepEqual(locations.map(l=>[l.side,l.commentId]),[['before',bassId],['after',bassId]]);
  assert.ok(locations[0]!.noteId && locations[1]!.noteId);assert.notEqual(locations[0]!.noteId,locations[1]!.noteId);
});

test('review comment comparison displays both texts and opens the requested historic position',async()=>{
  const s=await setup(),{h}=s;
  const p={partId:'P1',staff:1,measureIndex:0,offset:'0'},last={...p,partName:'Guitar'};
  const old={id:'comment_1',text:'BEFORE <i>',resolution:'open',anchors:[{kind:'note',noteId:'melody',offset:'0',last}]};
  const current={...old,text:'AFTER <b>',resolution:'resolved'},fetch=h.window.fetch,requests:unknown[]=[];
  const historical={id:old.id,text:old.text,resolution:'open',markers:[{position:p,noteId:'melody'}],segments:1,detached:0,last,sourceIds:[],related:true};
  const second={...historical,id:'comment_2',text:'Another comment'};
  const gate=Promise.withResolvers<void>(),started=Promise.withResolvers<void>();
  let held:RequestInit['signal'];
  Object.defineProperty(h.window,'fetch',{configurable:true,value:async(url:string,init?:RequestInit)=>{
    const path=new URL(String(url)).pathname;
    if(path==='/session-artifact') {
      const response=await fetch(url,init),data=await response.json();
      data.artifact.score.document.reviewCommentViews=[{...historical,text:current.text,resolution:current.resolution},second];
      return {ok:true,json:async()=>data};
    }
    if(!path.startsWith('/score-artifact-diff'))return fetch(url,init);
    const req=JSON.parse(String(init!.body));requests.push(req);
    const pair={sessionId:'session-1',artifactRef:revised.ref.id,baseArtifactRef:original.ref.id,version:2,baseVersion:1};
    if(path==='/score-artifact-diff-location'){
      if(!held){held=init?.signal;started.resolve();await gate.promise;}
      return {ok:true,json:async()=>({...pair,side:'before',target:req.target,comment:historical,document:{...scoreDocumentView(document),reviewCommentViews:[historical]}})};
    }
    if(req.scope!=='review-comments')return {ok:true,json:async()=>({...pair,...await compareScoreVersions(document,document,{limit:8})})};
    return {ok:true,json:async()=>({...pair,scope:'review-comments',offset:0,limit:8,total:1,counts:{added:0,removed:0,modified:1,unchanged:0},rows:[{kind:'modified',before:old,after:current}]})};
  }});
  try{
    s.open();await waitForPreview(h);h.click('.artifact-diff > summary');
    const scope=h.document.querySelector<HTMLSelectElement>('[name="score-difference-scope"]')!;
    scope.value='review-comments';scope.dispatchEvent(new h.window.Event('change',{bubbles:true}));
    await waitForCondition(()=>h.document.querySelector('.artifact-diff-content')?.textContent?.includes(current.text)===true,'Expected changed comment');
    const b=[...h.document.querySelectorAll<HTMLButtonElement>('.artifact-diff-content button')].find(b=>b.textContent==='Show baseline location')!;b.click();await started.promise;
    const preview=h.document.querySelector('.artifact-score-preview')!;
    [...preview.querySelectorAll('button')].find(button=>button.textContent==='Review comments…')!.click();
    const select=preview.querySelector<HTMLSelectElement>('[name=review-comment]')!;select.value=second.id;select.dispatchEvent(new h.window.Event('change',{bubbles:true}));
    assert.equal(held?.aborted,true);gate.resolve();await h.settle();
    assert.equal(preview.querySelector('.score-review-reading')!.textContent,second.text);
    assert.equal([...preview.querySelectorAll('button')].some(button=>button.textContent==='Return to score preview'&&!button.hidden),false);
    const filter=preview.querySelector<HTMLSelectElement>('[name=review-filter]')!;
    filter.value='resolved';filter.dispatchEvent(new h.window.Event('change',{bubbles:true}));
    assert.equal(select.options.length,1);assert.equal(preview.querySelector('.score-review-reading')!.textContent,current.text);
    const sides=h.document.querySelectorAll('.artifact-diff-content .artifact-score-info-side');
    assert.equal(sides[0]!.querySelector('.field-hint')!.textContent,'Open');assert.equal(sides[1]!.querySelector('.field-hint')!.textContent,'Resolved');
    b.click();
    await waitForCondition(()=>h.document.querySelector('.artifact-score-preview .score-review-reading')?.textContent===old.text,'Expected the baseline comment');
    assert.deepEqual(requests.at(-1),{...{sessionId:'session-1',artifactRef:revised.ref.id,baseArtifactRef:original.ref.id},side:'before',target:{kind:'review-comment',commentId:old.id}});
    assert.equal(h.document.querySelector('.artifact-diff-content i'),null);assert.equal(filter.value,'all');assert.match(preview.querySelector('.score-review-location')!.textContent!,/^Open/);
  }finally{h.close();}
});

test('score differences page exact note fields and retain the last readable page on retry and reverse comparison', async () => {
  const s = await setup(), { h } = s, reads = await installScoreDifferences(s);
  try {
    s.open(); await waitForPreview(h);
    assert.equal(reads.pages.length, 0);
    h.click('.artifact-diff > summary');
    await waitForCondition(() => h.document.querySelectorAll('.artifact-score-change').length === 8, 'Expected first page of score changes');
    assert.deepEqual(reads.pages.at(0), { sessionId: 'session-1', artifactRef: revised.ref.id, limit: 8 });
    assert.match(h.document.querySelector('.artifact-score-change')!.textContent!, /C4 → D4/);
    const information = h.document.querySelector('.artifact-score-info');
    assert.ok(information);
    const values = () => [...h.document.querySelectorAll('.artifact-score-info-value')].map(value => value.textContent);
    assert.deepEqual(values(), ['Original Trio', 'Trio']);
    reads.fail(8); s.click('Next page'); await s.waitButton('Retry differences');
    assert.equal(h.document.querySelectorAll('.artifact-score-change').length, 8);
    s.click('Retry differences'); await s.waitButton('Previous page');
    assert.equal(h.document.querySelectorAll('.artifact-score-change').length, 1);
    assert.equal(h.document.querySelector('.artifact-score-info'), information);
    assert.deepEqual(values(), ['Original Trio', 'Trio']);
    assert.deepEqual(reads.pages.slice(1).map(read => [read.offset, read.baseArtifactRef]), [[8, original.ref.id], [8, original.ref.id]]);
    s.click('Previous page');
    await waitForCondition(() => h.document.querySelectorAll('.artifact-score-change').length === 8, 'Expected previous note page');
    assert.equal(h.document.querySelector('.artifact-score-info'), information);
    h.select('.artifact-version-select', original.ref.id);
    await waitForCondition(() => !h.document.querySelector<HTMLDetailsElement>('.artifact-diff')?.open && !!h.document.querySelector('.artifact-score-preview'), 'Expected a new comparison');
    h.click('.artifact-diff > summary');
    await waitForCondition(() => h.document.querySelector('.artifact-diff-overview')?.textContent === 'Baseline v2 → current v1', 'Expected the reverse version pair');
    assert.match(h.document.querySelector('.artifact-score-change')!.textContent!, /D4 → C4/);
    assert.deepEqual(values(), ['Trio', 'Original Trio']);
    assert.deepEqual(reads.pages.at(-1), { sessionId: 'session-1', artifactRef: original.ref.id, baseArtifactRef: revised.ref.id, limit: 8 });
    assert.deepEqual(s.scoreCommands(), []); assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test('score locations reject late reads, retain the displayed native side on locale refresh and restore the exact exports', async () => {
  const s = await setup('en', false, summary, [], retainedSummary), { h } = s, reads = await installScoreDifferences(s);
  const originals = installOriginalResponse(h);
  try {
    s.open(); const canvas = await waitForPreview(h);
    h.document.documentElement.style.setProperty('--color-accent', '#ff9900');
    h.click('.artifact-diff > summary');
    const rows = '.artifact-score-change';
    await waitForCondition(() => !!h.document.querySelector(rows), 'Expected note locations');
    const [base, target] = h.document.querySelector(rows)!.querySelectorAll('button');
    base!.focus(); base!.click(); target!.focus(); target!.click();
    await waitForCondition(() => reads.locations.length === 2, 'Expected the two side reads');
    assert.equal(reads.locations[0]!.signal?.aborted, true);
    assert.deepEqual(reads.locations[1]!.request, { sessionId: 'session-1', artifactRef: revised.ref.id, baseArtifactRef: original.ref.id, side: 'after', noteId: 'melody' });
    reads.locations[1]!.finish(); reads.locations[0]!.finish();
    await s.waitButton('Return to score preview');
    await waitForCondition(() => !!canvas.querySelector('[data-note-id="melody"]') && !canvas.querySelector('[data-note-id="solo-0"]') &&
      !!canvas.querySelector('[style*="fill:"]'), 'Expected the current native note to be highlighted');
    assert.equal(h.document.querySelector<HTMLElement>('.artifact-score-preview .score-export')!.hidden, true);
    assert.equal(h.document.querySelectorAll('.artifact-score-preview .score-canvas').length, 1);
    const scroller = h.document.querySelector<HTMLElement>('.artifact-score-preview .score-canvas-scroll')!;
    const head = canvas.querySelector<SVGElement>('[data-note-id="melody"]')!;
    const color = head.style.fill;
    assert.ok(color); assert.equal(scroller.getAttribute('aria-label'), 'Score'); scroller.scrollTop = 28;
    h.emitServerEvent({ type: 'global_settings_changed', defaultFollowUpBehavior: s.state.settings.defaultFollowUpBehavior,
      defaultFollowUpBehaviorRevision: s.state.settings.defaultFollowUpBehaviorRevision, showContextUsage: s.state.settings.showContextUsage,
      contextUsageVisibilityRevision: s.state.settings.contextUsageVisibilityRevision, uiLanguage: 'zh-CN', uiLanguageRevision: '1', commandId: 'peer-language' });
    await s.waitButton('返回乐谱预览');
    assert.equal(scroller.getAttribute('aria-label'), '乐谱'); assert.equal(scroller.scrollTop, 28);
    assert.equal(canvas.querySelector('[data-note-id="melody"]'), head);
    assert.equal(head.style.fill, color);
    assert.match(h.document.querySelector('.artifact-score-preview-heading h3')!.textContent!, /当前 v2/);
    assert.equal(reads.locations.length, 2);
    s.click('返回乐谱预览'); assert.equal(h.document.activeElement, target);
    await waitForCondition(() => !!canvas.querySelector('[data-note-id="bass"]'), 'Expected canonical score engraving');
    h.click('.artifact-score-preview .score-export > button'); s.click('MusicXML');
    await waitForCondition(() => s.files.length === 1, 'Expected canonical score export after returning');
    assert.equal(Buffer.from(s.files[0]!.base64, 'base64').toString('utf8'), document.xml);
    (h.window as unknown as { LiveSmithScoreFiles: { receive(value: unknown): void } }).LiveSmithScoreFiles.receive({ id: s.files[0]!.id, status: 'saved' });
    const exportButton = h.document.querySelector<HTMLButtonElement>('.artifact-score-preview .score-export > button')!;
    await waitForCondition(() => exportButton.getAttribute('aria-busy') === 'false', 'Expected portable save receipt');
    exportButton.click(); s.click('原始文件');
    await waitForCondition(() => s.files.length === 2, 'Expected canonical original file after returning');
    assert.deepEqual(originals.map(read => read.url.pathname), ['/score-original/artifact/' + revised.ref.id]);
    assert.deepEqual(Buffer.from(s.files[1]!.base64, 'base64'), Buffer.from(originalBytes));
    (h.window as unknown as { LiveSmithScoreFiles: { receive(value: unknown): void } }).LiveSmithScoreFiles.receive({ id: s.files[1]!.id, status: 'saved' });
    assert.deepEqual(s.scoreCommands(), []); assert.deepEqual(h.errors, []);
  } finally { reads.locations.forEach(read => read.finish()); h.close(); }
});

for (const action of ['collapse', 'version', 'session', 'deletion', 'last sibling'] as const)
test(`changing ${action} cancels a pending native location`, async () => {
  const s = await setup(), { h } = s, reads = await installScoreDifferences(s);
  try {
    if (action === 'last sibling') s.catalog[0] = original;
    s.open(); await waitForPreview(h); h.click('.artifact-diff > summary');
    await waitForCondition(() => !!h.document.querySelector('.artifact-score-change button'), 'Expected score changes');
    h.click('.artifact-score-change button');
    await waitForCondition(() => reads.locations.length === 1, 'Expected a pending native source');
    if (action === 'collapse') h.click('.artifact-diff > summary');
    else if (action === 'version') h.select('.artifact-version-select', original.ref.id);
    else if (action === 'session') h.click('.session-entry[data-session-id="session-2"] .session-row');
    else {
      h.setServerState({ ...s.state, deletedArtifacts: [action === 'last sibling' ? revised.ref : original.ref] });
      h.emitServerEvent({ type: 'session_state_invalidated', sessionId: s.state.activeSessionId });
    }
    await waitForCondition(() => reads.locations[0]!.signal?.aborted === true, 'Expected location cancellation');
    reads.locations[0]!.finish(); await h.settle();
    assert.equal(s.button('Return to score preview'), undefined);
    if (action === 'last sibling') {
      const base = h.document.querySelector<HTMLSelectElement>('.artifact-diff-baseline select')!;
      assert.equal(base.value, revised.ref.id); assert.equal(base.selectedOptions[0]!.disabled, true);
      assert.equal(h.document.querySelector<HTMLSelectElement>('.artifact-version-select')!.value, original.ref.id);
      assert.equal(h.document.querySelector('.artifact-score-change'), null); assert.equal(reads.pages.length, 1);
    }
    assert.deepEqual(s.scoreCommands(), []); assert.deepEqual(h.errors, []);
  } finally { reads.locations.forEach(read => read.finish()); h.close(); }
});

test('viewing an unengraved source note reveals its measure and leaves adjacent sounding notes unselected', async () => {
  const s = await setup(), { h } = s, reads = await installScoreDifferences(s);
  try {
    s.open(); const canvas = await waitForPreview(h);
    h.document.documentElement.style.setProperty('--color-accent', '#ff9900');
    h.click('.artifact-diff > summary');
    await waitForCondition(() => h.document.querySelectorAll('.artifact-score-change').length === 8, 'Expected first note page');
    const button = h.document.querySelectorAll('.artifact-score-change')[1]!.querySelector('button')!;
    button.click(); await waitForCondition(() => reads.locations.length === 1, 'Expected a native read for the removed note');
    assert.equal(reads.locations[0]!.request.noteId, 'solo-0'); reads.locations[0]!.finish();
    await waitForCondition(() => h.document.querySelector('.artifact-score-preview [role=status]:not([hidden])')?.textContent?.includes('Showing the measure') === true,
      'Expected explicit measure-only location');
    assert.equal(canvas.querySelector('[data-note-id="solo-0"]'), null);
    assert.ok(canvas.querySelector('[data-note-id="solo-1"]'));
    assert.equal([...canvas.querySelectorAll<SVGElement>('[data-note-id] path')].some(path => path.style.fill === '#ff9900'), false);
    h.click('.artifact-diff > summary'); await waitForCondition(() => !s.button('Return to score preview'), 'Expected canonical preview after collapse');
    assert.deepEqual(h.errors, []);
  } finally { reads.locations.forEach(read => read.finish()); h.close(); }
});

test('score comparison presents native concert pitch when the common written spelling is outside the octave range', async () => {
  const s = await setup(), { h } = s;
  try {
    const { before } = scoreVersionDiffLeafFixture();
    const xml = before.xml.replace('<part-list>', '<defaults><concert-score/></defaults><part-list>')
      .replace('</attributes>', '<for-part><part-transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></part-transpose></for-part></attributes>')
      .replace('<step>C</step><octave>4</octave>', '<step>B</step><octave>9</octave>');
    const result = await compareScoreVersions(importScoreDocument(xml), importScoreDocument(xml.replace('<octave>9', '<alter>-1</alter><octave>9')));
    const fetch = h.window.fetch;
    Object.defineProperty(h.window, 'fetch', { configurable: true, value: (url: string, init?: RequestInit) =>
      new URL(String(url)).pathname === '/score-artifact-diff' ? Promise.resolve({ ok: true, json: async () => ({
        ...result, sessionId: 'session-1', artifactRef: revised.ref.id, baseArtifactRef: original.ref.id, version: 2, baseVersion: 1,
      }) }) : fetch(url, init) });
    s.open(); await waitForPreview(h); h.click('.artifact-diff > summary');
    await waitForCondition(() => h.document.querySelector('.artifact-score-change')?.textContent?.includes('Concert pitch · B9 → B♭9') === true, 'Expected comparable native concert values');
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test('a moved note distinguishes two same-name parts that held the same slot in successive versions', async () => {
  const s = await setup(), { h } = s;
  try {
    const leaf = scoreVersionDiffLeafFixture().before;
    const duo = leaf.xml.replace('</part-list>', '<score-part id="P2"><part-name>Flute</part-name></score-part></part-list>')
      .replace('</score-partwise>', '<part id="P2"><measure number="A"><attributes><divisions>3</divisions></attributes><note><rest/><duration>1</duration></note></measure></part></score-partwise>');
    const after = duo.replaceAll('id="P1"', 'id="TEMP"').replaceAll('id="P2"', 'id="P1"').replaceAll('id="TEMP"', 'id="P2"');
    const result = await compareScoreVersions(importScoreDocument(duo), importScoreDocument(after));
    const fetch = h.window.fetch;
    Object.defineProperty(h.window, 'fetch', { configurable: true, value: (url: string, init?: RequestInit) =>
      new URL(String(url)).pathname === '/score-artifact-diff' ? Promise.resolve({ ok: true, json: async () => ({
        ...result, sessionId: 'session-1', artifactRef: revised.ref.id, baseArtifactRef: original.ref.id, version: 2, baseVersion: 1,
      }) }) : fetch(url, init) });
    s.open(); await waitForPreview(h); h.click('.artifact-diff > summary');
    await waitForCondition(() => !!h.document.querySelector('.artifact-score-change-fields span'), 'Expected the note position change');
    const field = h.document.querySelector('.artifact-score-change-fields span')!.textContent!;
    const [from, to] = field.split(' → ');
    assert.match(from!, /Flute \(P1\)/); assert.match(to!, /Flute \(P2\)/);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test('metadata-only comparison preserves authored text and clears the selected comparison when it closes or changes', async () => {
  const s = await setup(), { h } = s, { before: leaf } = scoreVersionDiffLeafFixture();
  const sibling = { id: 'score-alternative', label: 'Alternate score', number: 3, createdAt };
  s.catalog[0] = { ...revised, versions: [...versions, sibling] };
  const title = 'First line\n\n  Second & final line';
  const authors = ['Ari', 'Nora\n  Bell', 'Ari'];
  const base = importScoreDocument(leaf.xml.replace('<work-title>Trio</work-title>', `<work-title>${title.replace('&', '&amp;')}</work-title>`)
    .replace('<part-list>', '<identification>' + authors.map(name => `<creator type="composer">${name}</creator>`).join('') + '</identification><part-list>'));
  const current = importScoreDocument(leaf.xml.replace('<work-title>Trio</work-title>', '<work-title/>'));
  const project = { ...projectFromLeaf(leaf), title: 'Alternate project' };
  const pending = Promise.withResolvers<void>();
  const altSignals: (AbortSignal | null | undefined)[] = [];
  const fetch = h.window.fetch;
  let locations = 0;
  Object.defineProperty(h.window, 'fetch', { configurable: true, value: async (target: string, init?: RequestInit) => {
    const path = new URL(String(target)).pathname;
    if (path === '/score-artifact-diff-location') locations++;
    if (path !== '/score-artifact-diff') return fetch(target, init);
    const request = JSON.parse(String(init?.body)) as ScoreArtifactDiffRequest;
    const alternative = request.baseArtifactRef === sibling.id;
    if (alternative) {
      altSignals.push(init?.signal);
      if (altSignals.length === 1) await pending.promise;
    }
    const result = await compareScoreVersions(alternative ? project : base, current);
    const changes = alternative && altSignals.length === 2
      ? [{ kind: 'work', before: { kind: 'project', fields: { composers: 'Wrong wire type' } }, after: { kind: 'leaf', fields: { composers: [] } } }]
      : result.documentInfoChanges;
    return { ok: true, json: async () => ({ ...result, documentInfoChanges: changes, sessionId: request.sessionId,
      artifactRef: request.artifactRef, baseArtifactRef: alternative ? sibling.id : original.ref.id, version: 2, baseVersion: alternative ? 3 : 1 }) };
  } });
  const info = () => h.document.querySelector('.artifact-score-info');
  const values = () => [...h.document.querySelectorAll('.artifact-score-info-value')].map(node => node.textContent);
  try {
    s.open(); await waitForPreview(h); h.click('.artifact-diff > summary');
    await waitForCondition(() => !!info(), 'Expected the metadata-only comparison');
    assert.deepEqual(values(), [title, authors.join(''), 'No value', 'No value']);
    assert.deepEqual([...info()!.querySelectorAll('li')].map(person => person.textContent), authors);
    assert.match(h.document.querySelector('.artifact-diff-content')!.textContent!, /No changes in notated pitch, duration, or position\./u);
    assert.equal(h.document.querySelectorAll('.artifact-score-change').length, 0);

    h.select('.artifact-diff-baseline select', sibling.id);
    await waitForCondition(() => altSignals.length === 1, 'Expected the sibling comparison request');
    assert.equal(info(), null);
    h.click('.artifact-diff > summary');
    await waitForCondition(() => altSignals[0]?.aborted === true, 'Expected the closed comparison to cancel its read');
    pending.resolve(); await h.settle();
    assert.equal(info(), null);

    h.click('.artifact-diff > summary'); await s.waitButton('Retry differences');
    assert.equal(info(), null);
    s.click('Retry differences');
    await waitForCondition(() => info()?.textContent?.includes('Alternate project') ?? false, 'Expected the selected comparison after retry');
    assert.deepEqual([...info()!.querySelectorAll('.artifact-score-info-side-heading')].map(node => node.textContent),
      ['Baseline v3 · Project', 'Current v2 · Score', 'Baseline v3 · Source 1 · Trio']);
    assert.match(info()!.textContent!, /Source only in the baseline version/u);
    assert.equal(info()!.textContent!.includes(project.sources[0]!.id), false);

    const installed = info();
    h.emitServerEvent({ type: 'global_settings_changed', defaultFollowUpBehavior: s.state.settings.defaultFollowUpBehavior,
      defaultFollowUpBehaviorRevision: s.state.settings.defaultFollowUpBehaviorRevision, showContextUsage: s.state.settings.showContextUsage,
      contextUsageVisibilityRevision: s.state.settings.contextUsageVisibilityRevision, uiLanguage: 'zh-CN', uiLanguageRevision: '1', commandId: 'metadata-language' });
    await waitForCondition(() => info()?.textContent?.includes('仅基准版本有此来源') ?? false, 'Expected the metadata labels to follow the language');
    assert.equal(info(), installed);
    assert.deepEqual(values(), ['Alternate project', '未填写', 'Trio']);
    assert.equal(altSignals.length, 3);
    assert.equal(locations, 0);
    assert.deepEqual(h.errors, []);

    h.click('.artifact-diff > summary');
    await waitForCondition(() => !info(), 'Expected the loaded comparison to clear on close');
  } finally { pending.resolve(); h.close(); }
});

for (const [locale, title, emptyLabel] of [['en', 'Empty', 'No value'], ['zh-CN', '空', '未填写']] as const) {
  test(`score comparison distinguishes an authored "${title}" from an absent value after reversing direction`, async () => {
    const s = await setup(locale), { h } = s, { before: leaf } = scoreVersionDiffLeafFixture();
    const titled = importScoreDocument(leaf.xml.replace('<work-title>Trio</work-title>', `<work-title>${title}</work-title>`));
    const cleared = importScoreDocument(leaf.xml.replace('<work-title>Trio</work-title>', '<work-title/>'));
    const forward = await compareScoreVersions(titled, cleared);
    const reverse = await compareScoreVersions(cleared, titled);
    const fetch = h.window.fetch;
    Object.defineProperty(h.window, 'fetch', { configurable: true, value: (url: string, init?: RequestInit) => {
      if (new URL(String(url)).pathname !== '/score-artifact-diff') return fetch(url, init);
      const request = JSON.parse(String(init?.body)) as ScoreArtifactDiffRequest;
      const reversed = request.artifactRef === original.ref.id;
      return Promise.resolve({ ok: true, json: async () => ({
        ...(reversed ? reverse : forward), sessionId: request.sessionId, artifactRef: request.artifactRef,
        baseArtifactRef: reversed ? revised.ref.id : original.ref.id,
        version: reversed ? 1 : 2, baseVersion: reversed ? 2 : 1,
      }) });
    } });
    function assertValues(reversed: boolean) {
      const [before, after] = [...h.document.querySelectorAll('.artifact-score-info-value')];
      assert.ok(before && after);
      const [authored, empty] = reversed ? [after, before] : [before, after];
      assert.equal(authored.textContent, title);
      assert.equal(authored.querySelector('[role=note]'), null);
      const marker = empty.querySelector('[role=note]');
      assert.ok(marker);
      assert.equal(marker.textContent, emptyLabel);
      assert.equal(marker.closest('[hidden],[aria-hidden=true]'), null);
    }
    try {
      s.open(); await waitForPreview(h); h.click('.artifact-diff > summary');
      await waitForCondition(() => h.document.querySelectorAll('.artifact-score-info-value').length === 2, 'Expected the title difference');
      assertValues(false);
      h.select('.artifact-version-select', original.ref.id);
      await waitForCondition(() => !h.document.querySelector<HTMLDetailsElement>('.artifact-diff')?.open &&
        !!h.document.querySelector('.artifact-score-preview'), 'Expected the selected score to change');
      h.click('.artifact-diff > summary');
      await waitForCondition(() => h.document.querySelectorAll('.artifact-score-info-value').length === 2, 'Expected the reversed difference');
      assertValues(true);
      assert.deepEqual(h.errors, []);
    } finally { h.close(); }
  });
}

async function installNotationDifferences(t: test.TestContext, s: Awaited<ReturnType<typeof setup>>,
  endpoints?: { before: ScoreOwnerDocument; after: ScoreOwnerDocument },
) {
  const storageDirectory = await mkdtemp(join(tmpdir(), 'live-smith-dialog-notation-diff-'));
  const reads: Promise<unknown>[] = [];
  const release = new Set<() => void>();
  let disposed = false;
  t.after(async () => {
    disposed = true;
    for (const finish of release) finish();
    await Promise.allSettled(reads);
    await rm(storageDirectory, { recursive: true, force: true });
  });
  const { id: sessionId } = await createSession(storageDirectory, { title: 'Trio', projectKey: 'set',
    scope: { kind: 'selection', identity: 'set', label: 'Set' } });
  const fixture = endpoints ?? await scoreNotationDiffProjectFixture();
  const save = (document: ScoreOwnerDocument, revisionOf?: string) => saveScoreArtifact(storageDirectory, sessionId,
    { document, label: 'Trio', source: { kind: 'editor' }, ...(revisionOf ? { revisionOf } : {}) });
  const before = await save(fixture.before), after = await save(fixture.after, before.id);
  const alternate = await save(fixture.before, after.id);
  const alternateRef = 'score-alternate';
  const artifacts = new Map([[original.ref.id, before], [revised.ref.id, after], [alternateRef, alternate]]);
  s.catalog[0] = { ...revised, versions: [...versions, { id: alternateRef, label: 'Other revision', number: 3, createdAt }] };
  const pages: { request: ScoreArtifactDiffRequest; signal: RequestInit['signal'] }[] = [];
  const locations: { request: ScoreArtifactDiffLocationRequest; signal: RequestInit['signal'];
    document: ReturnType<typeof scoreDocumentView>; finish(alter?: (result: Awaited<ReturnType<typeof readScoreArtifactDiffLocation>>) => unknown): void }[] = [];
  let failOffset: number | undefined;
  let pendingPage: ReturnType<typeof Promise.withResolvers<void>> | undefined;
  const fetch = s.h.window.fetch;
  Object.defineProperty(s.h.window, 'fetch', { configurable: true, value: (target: string, init?: RequestInit) => {
    const path = new URL(String(target)).pathname;
    if (!path.startsWith('/score-artifact-diff')) return fetch(target, init);
    const pending = respond(path, init);
    reads.push(pending);
    return pending;
  } });
  async function respond(path: string, init?: RequestInit) {
    const request = JSON.parse(String(init?.body));
    const baseArtifactRef = request.baseArtifactRef ?? original.ref.id;
    const pair = { sessionId: request.sessionId, artifactRef: request.artifactRef, baseArtifactRef };
    const ids = { storageDirectory, sessionId, artifactRef: artifacts.get(pair.artifactRef)!.id,
      baseArtifactRef: artifacts.get(pair.baseArtifactRef)!.id, signal: new AbortController().signal };
    if (path === '/score-artifact-diff') {
      pages.push({ request, signal: init?.signal });
      if (failOffset !== undefined && request.offset === failOffset) {
        failOffset = undefined;
        return { ok: false, json: async () => ({ error: 'Version differences are unavailable.' }) };
      }
      const delay = pendingPage; pendingPage = undefined; if (delay) await delay.promise;
      const result = await readScoreArtifactDiff({ ...request, ...ids });
      return { ok: true, json: async () => ({ ...result, ...pair }) };
    }
    const result = { ...await readScoreArtifactDiffLocation({ ...request, ...ids }), ...pair };
    const held = Promise.withResolvers<unknown>();
    if (disposed) return { ok: true, json: async () => result };
    release.add(() => held.resolve(result));
    locations.push({ request, signal: init?.signal, document: result.document,
      finish(alter) { held.resolve(alter ? alter(result) : result); } });
    const response = await held.promise;
    return { ok: true, json: async () => response };
  }
  return { alternateRef, pages, locations, fail(offset: number) { failOffset = offset; },
    holdPage() { const held = Promise.withResolvers<void>(); pendingPage = held; release.add(held.resolve); return held.resolve; } };
}

const notationScope = '.artifact-diff-scope select';

test('historical comment lists navigate between cropped sources on the selected version side', async t => {
  const voice = (name: string) => {
    const { before } = scoreVersionDiffLeafFixture();
    const xml = before.xml.replace('<part-name>Flute</part-name>', '<part-name>' + name + '</part-name>')
      .replace('id="melody"', 'id="' + name + 'Entry"')
      .replace('</measure>', '</measure><measure number="2"><note id="' + name +
        'End"><pitch><step>D</step><octave>4</octave></pitch><duration>12</duration><voice>1</voice></note></measure>');
    return importScoreDocument(xml);
  };
  const owner = appendScoreSource(voice('Alto'), voice('Bass'));
  for (const visit of owner.occurrences) Object.assign(visit, { sourceStart: '0', sourceEnd: '1/3' });
  const editor = await createScoreOwnerEditor(owner), ids: string[] = [];
  for (const [i, name] of ['Alto', 'Bass'].entries()) {
    const added = await editor.apply([{ type: 'add-review-comment', text: name + ' baseline', target: [{ kind: 'note', noteId: name + 'End' }] }],
      editor.snapshot().revision, { sourceId: owner.sources[i]!.id });
    ids.push(added.createdCommentIds![0]!);
  }
  const before = editor.snapshot();
  await editor.apply(ids.map((commentId, i) => ({ type: 'update-review-comment', commentId, text: ['Alto', 'Bass'][i] + ' current' })), before.revision);
  const after = editor.snapshot(), s = await setup(), { h } = s;
  let replyAfterClose: (() => void) | undefined;
  t.after(async () => {
    h.close();
    replyAfterClose?.();
    await new Promise(resolve => setImmediate(resolve));
  });
  const full = publishedScoreView(after), fetch = h.window.fetch;
  Object.defineProperty(h.window, 'fetch', { configurable: true, value: async (url: string, init?: RequestInit) => {
    const response = await fetch(url, init);
    if (new URL(String(url)).pathname !== '/session-artifact') return response;
    const data = await response.json();
    return { ok: true, json: async () => ({ ...data, artifact: { ...data.artifact, score: { ...data.artifact.score, document: full, documentRevision: full.revision } } }) };
  } });
  const read = await installNotationDifferences(t, s, { before, after });
  s.open();
  const cardHead = inspectScoreDocument(full).notes.find(n => n.kind === 'pitched')!.id;
  const hasHead = (id: string) => !!h.document.querySelector('.artifact-score-preview [data-note-id="' + id + '"]');
  await waitForCondition(() => hasHead(cardHead), 'Expected the saved project');
  const scroll = h.document.querySelector('.artifact-score-preview .score-canvas')!.parentElement!;
  scroll.scrollTop = 41;
  h.click('.artifact-diff > summary'); h.select(notationScope, 'review-comments');
  await s.waitButton('Show baseline location');
  const panel = h.document.querySelector<HTMLElement>('.artifact-score-preview .score-review-comments')!;
  async function pending(target: string, side: 'before' | 'after', start: () => void) {
    const index = read.locations.length;
    start();
    await waitForCondition(() => read.locations.length > index, 'Expected the selected comment to request its version');
    const location = read.locations[index]!;
    assert.deepEqual(location.request, { sessionId: 'session-1', artifactRef: revised.ref.id, baseArtifactRef: original.ref.id,
      side, target: { kind: 'review-comment', commentId: target } });
    return location;
  }
  const baseline = [...h.document.querySelectorAll('.artifact-score-info-side')]
    .find(row => row.querySelector('p')?.textContent === 'Alto baseline')!.querySelector('button')!;
  const locationStatus = h.document.querySelector<HTMLElement>('.artifact-score-note-page [role=status]')!;
  let excerpt: HTMLFormElement | undefined;
  for (const reply of ['location', 'invalid'] as const) {
    baseline.focus();
    const earlier = await pending(ids[0]!, 'before', () => baseline.click());
    assert.equal(locationStatus.hidden, false);
    if (excerpt) assert.equal(excerpt.isConnected, false);
    h.click('.artifact-score-preview .score-export > button');
    assert.equal(earlier.signal?.aborted, false);
    s.click('Export measure range…');
    excerpt = h.document.querySelector<HTMLFormElement>('.artifact-score-preview .score-excerpt-form')!;
    const format = excerpt.elements.namedItem('excerpt-format') as HTMLSelectElement;
    format.value = 'svg'; format.focus();
    assert.equal(earlier.signal?.aborted, true);
    earlier.finish(reply === 'location' ? undefined : () => ({}));
    await h.settle();
    assert.equal(hasHead(cardHead), true);
    assert.equal(excerpt.isConnected, true);
    assert.equal(format.value, 'svg');
    assert.equal(h.document.activeElement, format);
    assert.equal(locationStatus.hidden, true);
  }
  for (const [side, exit] of [['before', 'return'], ['after', 'scope'], ['before', 'baseline']] as const) {
    if (exit === 'baseline') {
      h.select(notationScope, 'review-comments');
      await s.waitButton('Show baseline location');
    }
    const version = side === 'before' ? 'baseline' : 'current';
    const row = [...h.document.querySelectorAll('.artifact-score-info-side')].find(n => n.querySelector('p')?.textContent === 'Alto ' + version)!;
    const trigger = row.querySelector('button')!;
    trigger.focus();
    const location = await pending(ids[0]!, side, () => trigger.click());
    assert.equal(excerpt!.isConnected, false);
    location.finish();
    await waitForCondition(() => hasHead('AltoEnd') && !panel.hidden, 'Expected the Alto source');
    const choose = (id: string) => h.select('.score-review-comments [name=review-comment]', id);
    const bass = await pending(ids[1]!, side, () => choose(ids[1]!));
    assert.match(panel.querySelector('[role=status]')!.textContent!, /^Open · Bass · /);
    bass.finish();
    await waitForCondition(() => hasHead('BassEnd') && !hasHead('AltoEnd'), 'Expected the selected Bass source');
    assert.equal(panel.querySelector('.score-review-reading')?.textContent, 'Bass ' + version);
    assert.ok(panel.querySelector('textarea')!.closest('[hidden]'));
    const late = await pending(ids[0]!, side, () => choose(ids[0]!));
    if (exit === 'return') {
      s.click('Return to score preview');
      assert.equal(h.document.activeElement, trigger);
    } else if (exit === 'scope') h.select(notationScope, 'notated-notes');
    else h.select('.artifact-diff-baseline select', read.alternateRef);
    assert.equal(late.signal?.aborted, true);
    if (exit === 'baseline') replyAfterClose = () => late.finish();
    else late.finish();
    await waitForCondition(() => hasHead(cardHead) && !hasHead('AltoEnd') && scroll.style.visibility === '', 'Expected the saved project to return');
    assert.equal(scroll.scrollTop, 41);
    assert.equal(panel.hidden, true);
  }
});

const notationSelector = '.artifact-score-change';
const notationScopeValue = 'markings-tempo-layouts';
function notationRow(h: Awaited<ReturnType<typeof setup>>['h'], text: RegExp) {
  return [...h.document.querySelectorAll(notationSelector)].find(row => text.test(row.textContent!));
}

test('the score comparison scope keeps readable pages, version-specific previews and the original export', async t => {
  const pair = await scoreNotationDiffProjectFixture();
  const s = await setup(), { h } = s, read = await installNotationDifferences(t, s, pair);
  try {
    s.open(); const canvas = await waitForPreview(h); h.click('.artifact-diff > summary');
    await waitForCondition(() => h.document.querySelector('.artifact-score-note-page')?.textContent?.includes('No changes in notated pitch') === true,
      'Expected the initial note scope');
    assert.equal(h.document.querySelectorAll(notationScope).length, 1);
    assert.equal(h.document.querySelector<HTMLSelectElement>(notationScope)!.value, 'notated-notes');
    h.select(notationScope, notationScopeValue);
    await waitForCondition(() => h.document.querySelectorAll(notationSelector).length === 8, 'Expected first notation page');
    const info = h.document.querySelector('.artifact-score-info');
    assert.ok(info?.textContent?.includes('Final Trio'));
    const words = notationRow(h, /A & <B>/u);
    assert.ok(words);
    assert.ok(words.textContent?.includes('  A & <B>   →   C & <D>  '));
    assert.equal(words.querySelector('b, d'), null);
    assert.equal(words.querySelector('strong')?.textContent, 'Modified · Text marking');
    assert.match(words.textContent!, /Source 1 · Trio \/ Part 1 · Flute · m\. A \(#1\) · beat 1 → Source 1 · Source <final> \/ Part 1 · Flute · m\. A \(#2\) · beat 1 1\/3/u);
    assert.doesNotMatch(words.textContent!, /staff|voice|Source beat/u);
    assert.match(notationRow(h, /Modified · Lyrics/u)!.textContent!, /staff 1 · voice 1/u);
    const [before, after] = words.querySelectorAll('button');
    const scroll = canvas.parentElement!;
    scroll.scrollTop = 29;
    for (const [button, side, title, index] of [[before, 'before', 'Trio', 'A (#1)'], [after, 'after', 'Source <final>', 'A (#2)']] as const) {
      const attempt = read.locations.length + 1;
      button!.focus(); button!.click();
      await waitForCondition(() => read.locations.length >= attempt, 'Expected exact source request');
      const location = read.locations.at(-1)!;
      assert.deepEqual([location.request.side, location.request.target?.kind, location.request.target?.kind === 'annotation' && location.request.target.sourceId],
        [side, 'annotation', pair.sourceId]);
      assert.equal(location.request.baseArtifactRef, original.ref.id);
      location.finish();
      await waitForCondition(() => h.document.querySelector('.artifact-score-preview [role=status]:not([hidden])')?.textContent ===
        'Showing the measure with this marking.', 'Expected native measure-only preview');
      const heading = h.document.querySelector('.artifact-score-preview-heading')!;
      assert.equal(heading.querySelector('h3')?.textContent, side === 'before' ? 'Baseline v1 · Text marking' : 'Current v2 · Text marking');
      const context = heading.querySelector('.field-hint:not([hidden])')!;
      assert.ok(context.textContent?.includes(title));
      assert.ok(context.textContent?.includes(index));
      assert.doesNotMatch(context.textContent!, /staff|voice|Source beat/u);
      assert.equal(h.document.querySelector<HTMLElement>('.artifact-score-preview .score-export')!.hidden, true);
      s.click('Return to score preview'); assert.equal(h.document.activeElement, button);
      await waitForCondition(() => !!canvas.querySelector('[data-note-id="bass"]') && scroll.style.visibility === '', 'Expected the restored score');
      await waitForPreview(h);
      assert.equal(scroll.scrollTop, 29);
    }
    read.fail(8); s.click('Next page'); await s.waitButton('Retry differences');
    assert.equal(h.document.querySelectorAll(notationSelector).length, 8);
    s.click('Retry differences');
    await waitForCondition(() => h.document.querySelector('.artifact-score-note-page .artifact-page-controls')?.textContent?.includes('9–16') === true, 'Expected page after retry');
    assert.equal(h.document.querySelector('.artifact-score-info'), info);
    assert.deepEqual(read.pages.slice(-2).map(({ request }) => [request.scope, request.offset, request.baseArtifactRef]),
      [[notationScopeValue, 8, original.ref.id], [notationScopeValue, 8, original.ref.id]]);
    await waitForCondition(() => !!notationRow(h, /Page break →/u), 'Expected the saved break changes on the second page');
    const breakRow = notationRow(h, /Page break →/u)!;
    const layoutButton = breakRow.querySelector('button')!;
    layoutButton.click();
    await waitForCondition(() => read.locations.length === 3, 'Expected baseline layout request');
    const layout = read.locations[2]!;
    assert.deepEqual(layout.request.target, { kind: 'layout', layoutId: 'reading',
      boundary: { kind: 'break', partId: pair.partId, measureIndex: 1 } });
    assert.equal(layout.document.xml, scoreLayoutView(pair.before, 'reading').xml);
    layout.finish();
    await waitForCondition(() => canvas.classList.contains('score-page-view') && canvas.querySelectorAll('svg').length > 0,
      'Expected the saved layout to use the pagination path');
    assert.ok(h.document.querySelector('.artifact-score-preview-heading h3')!.textContent?.includes('Reading & <part>'));
    h.emitServerEvent({ type: 'global_settings_changed', defaultFollowUpBehavior: s.state.settings.defaultFollowUpBehavior,
      defaultFollowUpBehaviorRevision: s.state.settings.defaultFollowUpBehaviorRevision, showContextUsage: s.state.settings.showContextUsage,
      contextUsageVisibilityRevision: s.state.settings.contextUsageVisibilityRevision, uiLanguage: 'zh-CN', uiLanguageRevision: '1', commandId: 'notation-language' });
    await s.waitButton('返回乐谱预览');
    assert.ok(h.document.querySelector('.artifact-score-preview-heading h3')!.textContent?.includes('Reading & <part>'));
    assert.ok(h.document.querySelector(notationScope)?.textContent?.includes('标注、速度与布局'));
    s.click('返回乐谱预览');
    await waitForCondition(() => !!canvas.querySelector('[data-note-id="bass"]') && scroll.style.visibility === '', 'Expected the restored score');
    await waitForPreview(h);
    h.click('.artifact-score-preview .score-export > button'); s.click('MusicXML');
    await waitForCondition(() => s.files.length === 1, 'Expected the original score export');
    assert.equal(Buffer.from(s.files[0]!.base64, 'base64').toString('utf8'), document.xml);
    h.select('.artifact-version-select', original.ref.id);
    await waitForCondition(() => !!h.document.querySelector('.artifact-score-preview') && !h.document.querySelector<HTMLDetailsElement>('.artifact-diff')?.open,
      'Expected the reversed version');
    h.click('.artifact-diff > summary'); h.select(notationScope, notationScopeValue);
    await waitForCondition(() => !!notationRow(h, /C & <D>.*→.*A & <B>/u), 'Expected reversed marking values');
    assert.equal(notationRow(h, /C & <D>.*→.*A & <B>/u)?.querySelector('b, d'), null);
    s.catalog[0] = original;
    h.setServerState({ ...s.state, deletedArtifacts: [revised.ref] });
    h.emitServerEvent({ type: 'session_state_invalidated', sessionId: s.state.activeSessionId });
    await waitForCondition(() => h.document.querySelector<HTMLSelectElement>('.artifact-diff-baseline select')?.selectedOptions[0]?.disabled === true,
      'Expected the removed baseline to stay selected and unavailable');
    assert.equal(h.document.querySelector(notationSelector), null);
    assert.deepEqual(s.scoreCommands(), []); assert.deepEqual(h.calls.filter(call => call.path === '/send'), []); assert.deepEqual(h.errors, []);
  } finally { read.locations.forEach(location => location.finish()); h.close(); }
});

for (const change of ['scope', 'baseline', 'collapse', 'version'] as const) {
  test(`changing comparison ${change} discards a late notation preview`, async t => {
    const s = await setup(), { h } = s, read = await installNotationDifferences(t, s);
    let releasePage: (() => void) | undefined;
    try {
      s.open(); await waitForPreview(h); h.click('.artifact-diff > summary'); h.select(notationScope, notationScopeValue);
      await waitForCondition(() => !!notationRow(h, /A & <B>/u), 'Expected a notation location');
      const button = notationRow(h, /A & <B>/u)!.querySelector('button')!;
      if (change === 'scope') {
        button.click();
        await waitForCondition(() => read.locations.length === 1, 'Expected a native location read');
        read.locations[0]!.finish(result => {
          assert.ok('target' in result && result.target.kind === 'annotation');
          return { ...result, target: { ...result.target, ordinal: result.target.ordinal + 1 } };
        });
        await waitForCondition(() => h.document.querySelector('.artifact-score-note-page [role=status]')?.textContent ===
          'This location is unavailable in the selected score version.', 'Expected the location for a different annotation to be rejected');
        assert.equal(s.button('Return to score preview'), undefined);
      }
      const nextLocation = read.locations.length;
      button.click();
      await waitForCondition(() => read.locations.length === nextLocation + 1, 'Expected a pending notation location');
      const location = read.locations[nextLocation]!;
      releasePage = read.holdPage(); s.click('Next page');
      await waitForCondition(() => read.pages.some(({ request }) => request.offset === 8), 'Expected a pending notation page');
      // The last readable page remains interactive while the next page is pending.
      button.click();
      await waitForCondition(() => read.locations.length === nextLocation + 2, 'Expected another pending notation location');
      assert.equal(location.signal?.aborted, true);
      const active = read.locations[nextLocation + 1]!;
      if (change === 'scope') h.select(notationScope, 'notated-notes');
      else if (change === 'baseline') h.select('.artifact-diff-baseline select', read.alternateRef);
      else if (change === 'collapse') h.click('.artifact-diff > summary');
      else h.select('.artifact-version-select', original.ref.id);
      await waitForCondition(() => active.signal?.aborted === true && read.pages.find(({ request }) => request.offset === 8)?.signal?.aborted === true,
        'Expected the pending location and page to be cancelled');
      location.finish(); active.finish(); releasePage(); await h.settle();
      assert.equal(s.button('Return to score preview'), undefined);
      assert.equal(h.document.querySelector('.artifact-score-note-page .artifact-page-controls')?.textContent?.includes('9–16') === true, false);
      if (change === 'baseline') assert.equal(h.document.querySelector<HTMLSelectElement>(notationScope)!.value, notationScopeValue);
      assert.deepEqual(s.scoreCommands(), []); assert.deepEqual(h.calls.filter(call => call.path === '/send'), []); assert.deepEqual(h.errors, []);
    } finally { releasePage?.(); read.locations.forEach(location => location.finish()); h.close(); }
  });
}

test('a chord offset compares in staff spaces and opens the matching saved measure', async t => {
  const source = scoreVersionDiffLeafFixture().before;
  const before = importScoreDocument(source.xml.replace('<note id="melody">', `
    <harmony id="chord" relative-x="5"><root><root-step>G</root-step></root><kind>dominant</kind></harmony>
    <note id="melody">`));
  const editor = await createScoreOwnerEditor(before);
  const { document: after } = await editor.apply([{ type: 'update-annotation', annotationId: 'chord',
    change: { kind: 'harmony', chordIndex: 0, relativeX: 0, relativeY: -12.5 } }], before.revision);
  const s = await setup('zh-CN'), { h } = s;
  const read = await installNotationDifferences(t, s, { before, after });
  try {
    s.open(); await waitForPreview(h);
    h.click('.artifact-diff > summary'); h.select(notationScope, notationScopeValue);
    await waitForCondition(() => !!notationRow(h, /和弦符号/u), 'Expected a chord comparison');
    const row = notationRow(h, /和弦符号/u)!;
    assert.match(row.textContent!, /G7 · 向右（谱间） 0\.5 → G7 · 向右（谱间） 0 · 向上（谱间） -1\.25/u);
    row.querySelector<HTMLButtonElement>('button[aria-label="查看当前版本 v2"]')!.click();
    await waitForCondition(() => read.locations.length === 1, 'Expected the chord location');
    const { request, finish } = read.locations[0]!;
    assert.equal(request.side, 'after');
    assert.deepEqual(request.target, { kind: 'annotation', annotationKind: 'harmony', ordinal: 0 });
    finish();
    await waitForCondition(() => h.document.querySelector('.artifact-score-preview-heading h3')?.textContent === '当前 v2 · 和弦符号',
      'Expected the chosen chord preview');
    assert.deepEqual(h.errors, []);
  } finally { read.locations.forEach(location => location.finish()); h.close(); }
});

test('a saved figured bass row opens the version containing its attached note', async t => {
  const { before } = scoreVersionDiffLeafFixture();
  const after = importScoreDocument(before.xml.replace('<note id="melody">', `<figured-bass id="continuo" parentheses="yes" print-object="no">
    <figure><prefix>sharp</prefix><figure-number>6</figure-number></figure><figure/><figure><figure-number>4</figure-number></figure>
    <duration>1</duration></figured-bass><note id="melody">`));
  const s = await setup(), { h } = s;
  const read = await installNotationDifferences(t, s, { before, after });
  try {
    s.open(); const canvas = await waitForPreview(h);
    h.click('.artifact-diff > summary'); h.select(notationScope, notationScopeValue);
    await waitForCondition(() => !!notationRow(h, /Figured bass/u), 'Expected a figured bass comparison');
    const row = notationRow(h, /Figured bass/u)!;
    assert.match(row.textContent!, /\(#6 — 4\) · Length 1\/3 beats · Hidden · Note melody/u);
    assert.equal(row.querySelector('button[aria-label="View baseline version v1"]'), null);
    row.querySelector<HTMLButtonElement>('button[aria-label="View current version v2"]')!.click();
    await waitForCondition(() => read.locations.length === 1, 'Expected the saved marking location');
    const { request, finish } = read.locations[0]!;
    assert.equal(request.side, 'after');
    assert.deepEqual(request.target, { kind: 'annotation', annotationKind: 'figured-bass', ordinal: 0 });
    finish();
    await waitForCondition(() => !!canvas.querySelector('[data-note-id="melody"]'), 'Expected the attached note in the saved measure');
    assert.deepEqual(h.errors, []);
  } finally { read.locations.forEach(location => location.finish()); h.close(); }
});

test('saved page changes reveal the physical music sheet or report when that side lacks the sheet', async t => {
  const source = scoreVersionDiffLeafFixture().before;
  const editor = await createScoreOwnerEditor(source);
  const layout = { id: 'desk', name: 'Desk' };
  await editor.apply([{ type: 'set-layout', layout }], source.revision);
  const before = editor.snapshot();
  const sheet = { pageNumber: 3, paper: 'a3', orientation: 'landscape', margins: { top: 4, right: 7, bottom: 8, left: 11 } } as const;
  await editor.apply([{ type: 'set-layout', layout: { ...layout, frontMatter: { cover: true, blankPages: 1 }, pageOverrides: [sheet] } }], before.revision);
  const s = await setup(), { h } = s;
  const read = await installNotationDifferences(t, s, { before, after: editor.snapshot() });
  const revealed: SVGSVGElement[] = [];
  Object.defineProperty(h.window.SVGSVGElement.prototype, 'scrollIntoView', { value(this: SVGSVGElement) { revealed.push(this); } });
  try {
    s.open(); const canvas = await waitForPreview(h);
    h.click('.artifact-diff > summary'); h.select(notationScope, notationScopeValue);
    await waitForCondition(() => !!notationRow(h, /Desk · Page 3/u), 'Expected the override for the music sheet');
    const row = notationRow(h, /Desk · Page 3/u)!;
    assert.match(row.textContent!, /Use layout defaults → A3 · Landscape .*Left margin \(mm\) 11/u);
    for (const [index, side] of ['before', 'after'].entries()) {
      row.querySelectorAll('button')[index]!.click();
      await waitForCondition(() => read.locations.length === index + 1, 'Expected the selected saved layout');
      const location = read.locations[index]!;
      assert.deepEqual([location.request.side, location.request.target], [side, { kind: 'layout', layoutId: 'desk' }]);
      location.finish();
      if (side === 'before') {
        await waitForCondition(() => !!h.document.querySelector('.artifact-score-preview [role=status]:not([hidden])')?.textContent?.includes('unavailable'),
          'Expected the short layout to report the missing third sheet');
        assert.equal(revealed.length, 0);
      } else {
        await waitForCondition(() => revealed.length === 1, 'Expected the changed sheet to scroll into view');
        assert.equal(revealed[0], canvas.querySelector('[data-note-id="melody"]')!.closest('svg'));
      }
      s.click('Return to score preview');
      await waitForCondition(() => !!canvas.querySelector('[data-note-id="bass"]'), 'Expected the original score');
    }
    assert.deepEqual(h.errors, []);
  } finally { read.locations.forEach(location => location.finish()); h.close(); }
});

test('a barline toggle opens the local meter on each saved side', async t => {
  const source = scoreVersionDiffLeafFixture().before;
  const editor = await createScoreOwnerEditor(source);
  const meter = { type: 'set-time-signature' as const, scope: 'staff' as const, partId: 'P1', staff: 1,
    measureIndex: 0, offset: '0', groups: [{ beats: 3, beatType: 4 }] };
  await editor.apply([meter], source.revision);
  const before = editor.snapshot();
  await editor.apply([{ ...meter, independentBarlines: true }], before.revision);
  const s = await setup(), { h } = s;
  const read = await installNotationDifferences(t, s, { before, after: editor.snapshot() });
  try {
    s.open(); const canvas = await waitForPreview(h);
    h.click('.artifact-diff > summary'); h.select(notationScope, notationScopeValue);
    await waitForCondition(() => !!notationRow(h, /Independent barlines/u), 'Expected a local meter comparison');
    const row = notationRow(h, /Independent barlines/u)!;
    assert.match(row.textContent!, /3\/4 · Independent barlines Off → 3\/4 · Independent barlines On/u);
    for (const [index, side] of ['before', 'after'].entries()) {
      row.querySelectorAll('button')[index]!.click();
      await waitForCondition(() => read.locations.length === index + 1, 'Expected a staff meter read');
      const location = read.locations[index]!;
      assert.equal(location.request.side, side);
      const local = inspectScoreDocument(location.document).declarations.find(d => d.kind === 'time-signature' && d.staff === 1);
      assert.ok(local?.kind === 'time-signature' && local.value);
      assert.equal(!!local.value.independentBarlines, side === 'after');
      location.finish();
      await waitForCondition(() => !!h.document.querySelector('.artifact-score-preview [role=status]:not([hidden])') &&
        !!h.document.querySelector('.artifact-score-preview-heading')?.textContent?.includes('staff 1'), 'Expected the saved meter location');
      s.click('Return to score preview');
      await waitForCondition(() => !!canvas.querySelector('[data-note-id="bass"]'), 'Expected the original score');
    }
    assert.deepEqual(h.errors, []);
  } finally { read.locations.forEach(location => location.finish()); h.close(); }
});

test('measure spacing previews open the saved side and its exact measure in the selected same-name part', async t => {
  const source = scoreVersionDiffLeafFixture().before;
  const editor = await createScoreOwnerEditor(source);
  const layout = {id:'desk2',name:'Desk',partIds:['P1']};
  const spacing = (percent:number) => ({partId:'P1',measureIndex:0,percent});
  await editor.apply([
    {type:'set-layout',layout:{id:'desk1',name:'Desk'}},
    {type:'set-layout',layout:{...layout,measureSpacing:[spacing(100)]}},
  ],0);
  const before = editor.snapshot();
  await editor.apply([{type:'set-layout',layout:{...layout,measureSpacing:[spacing(175)]}}],1);
  const s = await setup(), { h } = s;
  const read = await installNotationDifferences(t,s,{before,after:editor.snapshot()});
  try {
    s.open(); const canvas = await waitForPreview(h);
    h.click('.artifact-diff > summary'); h.select(notationScope,notationScopeValue);
    await waitForCondition(() => !!notationRow(h,/100%.*175%/u),'Expected both saved spacing percentages');
    const row = notationRow(h,/100%.*175%/u)!;
    assert.match(row.querySelector('strong')!.textContent!,/Measure spacing · Layout 2 · Desk/u);
    for (const [i,side,percent] of [[0,'before',100],[1,'after',175]] as const) {
      row.querySelectorAll('button')[i]!.click();
      await waitForCondition(()=>read.locations.length===i+1,'Expected the selected spacing boundary');
      const location = read.locations[i]!;
      assert.equal(location.request.side,side);
      assert.deepEqual(location.request.target,{kind:'layout',layoutId:'desk2',boundary:{kind:'measure-spacing',partId:'P1',measureIndex:0}});
      assert.deepEqual(location.document.measureSpacing,[spacing(percent)]);
      location.finish();
      await waitForCondition(()=>canvas.classList.contains('score-page-view') && !!canvas.querySelector('[data-note-id="melody"]'),
        'Expected the saved layout preview');
      s.click('Return to score preview');
      await waitForCondition(()=>!!canvas.querySelector('[data-note-id="bass"]'),'Expected the original preview');
    }
    assert.deepEqual(h.errors,[]);
  } finally { read.locations.forEach(location=>location.finish()); h.close(); }
});

test('a deleted hidden marking shows the missing text on that side and still opens its saved layout', async t => {
  const versions = await scoreRepeatedTextVersions();
  const s = await setup(), { h } = s;
  const read = await installNotationDifferences(t, s, { before: versions.edited, after: versions.deleted });
  try {
    s.open();
    const canvas = await waitForPreview(h);
    h.click('.artifact-diff > summary'); h.select(notationScope, notationScopeValue);
    await waitForCondition(() => !!notationRow(h, /Text visibility/u), 'Expected the layout visibility row for the deleted marking');
    const row = notationRow(h, /Text visibility/u)!;
    assert.match(row.textContent!, /Dolente · Hidden → This version has no matching text\./u);
    assert.equal(row.textContent!.match(/Dolente/gu)?.length, 1);
    const current = row.querySelector<HTMLButtonElement>('button[aria-label="View current version v2"]')!;
    current.focus(); current.click();
    await waitForCondition(() => read.locations.length === 1, 'Expected a saved layout request on the side with no matching text');
    const location = read.locations[0]!;
    assert.deepEqual([location.request.side, location.request.target], ['after', { kind: 'layout', layoutId: versions.layoutId }]);
    assert.equal(location.document.xml, scoreLayoutView(versions.deleted, versions.layoutId).xml);
    location.finish();
    await waitForCondition(() => canvas.classList.contains('score-page-view'), 'Expected paginated display of the current layout');
    h.emitServerEvent({ type: 'global_settings_changed', defaultFollowUpBehavior: s.state.settings.defaultFollowUpBehavior,
      defaultFollowUpBehaviorRevision: s.state.settings.defaultFollowUpBehaviorRevision, showContextUsage: s.state.settings.showContextUsage,
      contextUsageVisibilityRevision: s.state.settings.contextUsageVisibilityRevision, uiLanguage: 'zh-CN', uiLanguageRevision: '1', commandId: 'missing-text-language' });
    await s.waitButton('返回乐谱预览');
    assert.match(row.textContent!, /Dolente · 隐藏 → 此版本无此文字。/u);
    s.click('返回乐谱预览');
    assert.equal(h.document.activeElement, current);
    assert.deepEqual(s.scoreCommands(), []); assert.deepEqual(h.calls.filter(call => call.path === '/send'), []); assert.deepEqual(h.errors, []);
  } finally { read.locations.forEach(location => location.finish()); h.close(); }
});

test('notation comparison and preview distinguish same-name parts and explicit scope during language refresh', async t => {
  const leaf = scoreVersionDiffLeafFixture().before;
  const xml = leaf.xml.replace('</divisions>', '</divisions><staves>2</staves>')
    .replace('<note id="melody">', '<direction><direction-type><words id="cue">Cue</words></direction-type>' +
      '<voice>2</voice><staff>2</staff></direction><note id="melody">');
  const pair = { before: importScoreDocument(xml),
    after: importScoreDocument(xml.replaceAll('id="P1"', 'id="P2"').replace('<voice>2</voice><staff>2</staff>', '<voice>3</voice>')) };
  const s = await setup(), { h } = s;
  const read = await installNotationDifferences(t, s, pair);
  try {
    s.open(); await waitForPreview(h);
    h.click('.artifact-diff > summary'); h.select(notationScope, notationScopeValue);
    await waitForCondition(() => !!notationRow(h, /Flute \(P2\)/u), 'Expected the same-name part to be distinguished');
    const row = notationRow(h, /Flute \(P2\)/u)!;
    assert.match(row.textContent!, /Flute \(P1\).*beat 1 · staff 2 · voice 2 →.*Flute \(P2\).*beat 1 · voice 3/u);
    assert.doesNotMatch(row.textContent!, /Unspecified|Source beat/u);
    const current = row.querySelectorAll('button')[1]!;
    current.focus(); current.click();
    await waitForCondition(() => read.locations.length === 1, 'Expected the current annotation location request');
    assert.equal(read.locations[0]!.request.side, 'after');
    assert.deepEqual(inspectScoreDocument(read.locations[0]!.document).parts.map(part => part.id), ['P2']);
    read.locations[0]!.finish();
    await waitForCondition(() => h.document.querySelector('.artifact-score-preview-heading .field-hint:not([hidden])')?.textContent?.includes('Flute (P2)') === true,
      'Expected the current annotation context');
    const heading = h.document.querySelector('.artifact-score-preview-heading')!;
    const context = heading.querySelector('.field-hint')!;
    assert.match(context.textContent!, /Flute \(P2\).*voice 3/u);
    assert.doesNotMatch(context.textContent!, /staff |Unspecified|Source beat/u);
    h.emitServerEvent({ type: 'global_settings_changed', defaultFollowUpBehavior: s.state.settings.defaultFollowUpBehavior,
      defaultFollowUpBehaviorRevision: s.state.settings.defaultFollowUpBehaviorRevision, showContextUsage: s.state.settings.showContextUsage,
      contextUsageVisibilityRevision: s.state.settings.contextUsageVisibilityRevision, uiLanguage: 'zh-CN', uiLanguageRevision: '1', commandId: 'notation-scope-language' });
    await s.waitButton('返回乐谱预览');
    assert.equal(heading.querySelector('h3')?.textContent, '当前 v2 · 文字标注');
    assert.match(context.textContent!, /Flute \(P2\).*小节 A · 第 1 拍 · 声部 3/u);
    assert.match(row.textContent!, /Flute \(P1\).*谱表 2 · 声部 2 →.*Flute \(P2\).*声部 3/u);
    assert.doesNotMatch(context.textContent!, /未指定|来源第/u);
    s.click('返回乐谱预览');
    assert.equal(h.document.activeElement, current);
    assert.equal(heading.querySelector('h3')?.textContent, '乐谱预览');
    assert.equal(heading.querySelector('.field-hint:not([hidden])'), null);
    assert.deepEqual(h.errors, []);
  } finally { read.locations.forEach(location => location.finish()); h.close(); }
});

test('notation comparison retains exact source beats when the local measure and beat stay the same', async t => {
  const leaf = scoreVersionDiffLeafFixture().before;
  const xml = leaf.xml.replace('</measure>', '</measure><measure number="A"><direction><direction-type>' +
    '<words id="cue">Entrance</words></direction-type></direction><note id="next"><rest/><duration>1</duration></note></measure>');
  const pair = { before: importScoreDocument(xml), after: importScoreDocument(xml.replace('<duration>1</duration>', '<duration>2</duration>')) };
  const s = await setup(), { h } = s;
  const read = await installNotationDifferences(t, s, pair);
  try {
    s.open(); await waitForPreview(h);
    h.click('.artifact-diff > summary'); h.select(notationScope, notationScopeValue);
    await waitForCondition(() => !!notationRow(h, /Source beat 1 2\/3/u), 'Expected the absolute source beat change');
    assert.match(notationRow(h, /Source beat 1 2\/3/u)!.textContent!,
      /m\. A \(#2\) · beat 1 · Source beat 1 1\/3 →.*m\. A \(#2\) · beat 1 · Source beat 1 2\/3/u);
    assert.deepEqual(h.errors, []);
  } finally { read.locations.forEach(location => location.finish()); h.close(); }
});

test('an inserted measure distinguishes unchanged printed labels in both directions and both saved previews', async t => {
  const { before: seed } = scoreVersionDiffLeafFixture();
  const before = importScoreDocument(seed.xml.replace('<note id="melody">',
    '<direction><direction-type><words id="entrance">Enter</words></direction-type></direction><note id="melody">'));
  const editor = await createScoreOwnerEditor(before);
  const { document: after } = await editor.apply([
    { type: 'insert-measures', partId: 'P1', staff: 1, beforeMeasureIndex: 0, count: 1, durationBeats: '1' },
  ], before.revision);
  const s = await setup(), { h } = s;
  const read = await installNotationDifferences(t, s, { before, after });
  try {
    s.open();
    let canvas = await waitForPreview(h);
    for (const reverse of [false, true]) {
      if (reverse) {
        h.select('.artifact-version-select', original.ref.id);
        await waitForCondition(() => !canvas.isConnected &&
          h.document.querySelector<HTMLSelectElement>('.artifact-diff-baseline select')?.value === revised.ref.id,
        'Expected the reversed saved pair');
        canvas = await waitForPreview(h);
      }
      h.click('.artifact-diff > summary'); h.select(notationScope, notationScopeValue);
      await waitForCondition(() => !!notationRow(h, /Modified · Text marking/u), 'Expected the saved marking change');
      const row = notationRow(h, /Modified · Text marking/u)!;
      const indices = reverse ? [1, 0] : [0, 1];
      const labels = indices.map(index => 'Part 1 · Flute · m. A (#' + (index + 1) + ') · beat 1');
      assert.equal(row.querySelector('span')?.textContent, 'Position · ' + labels.join(' → '));
      const buttons = row.querySelectorAll('button');
      for (const [buttonIndex, side] of ['before', 'after'].entries()) {
        const button = buttons[buttonIndex]!, next = read.locations.length + 1;
        button.focus(); button.click();
        await waitForCondition(() => read.locations.length === next, 'Expected the saved marking location');
        const location = read.locations.at(-1)!;
        assert.equal(location.request.side, side);
        const mark = inspectScoreDocument(location.document).annotations.find(mark => mark.id === 'entrance');
        assert.deepEqual([mark?.position.measureIndex, mark?.at], [indices[buttonIndex], String(indices[buttonIndex])]);
        location.finish(result => {
          assert.ok('position' in result);
          assert.deepEqual([result.position?.measureIndex, result.position?.offset], [indices[buttonIndex], '0']);
          return result;
        });
        const context = () => h.document.querySelector('.artifact-score-preview-heading .field-hint:not([hidden])')?.textContent;
        await waitForCondition(() => context() === 'Trio · ' + labels[buttonIndex], 'Expected the printed label and actual ordinal');
        let back = 'Return to score preview';
        if (reverse && side === 'after') {
          h.emitServerEvent({ type: 'global_settings_changed', defaultFollowUpBehavior: s.state.settings.defaultFollowUpBehavior,
            defaultFollowUpBehaviorRevision: s.state.settings.defaultFollowUpBehaviorRevision, showContextUsage: s.state.settings.showContextUsage,
            contextUsageVisibilityRevision: s.state.settings.contextUsageVisibilityRevision, uiLanguage: 'zh-CN', uiLanguageRevision: '1',
            commandId: 'notation-ordinal-language' });
          back = '返回乐谱预览';
          await s.waitButton(back);
          assert.match(row.textContent!, /小节 A \(#2\) · 第 1 拍 →.*小节 A \(#1\) · 第 1 拍/u);
          assert.match(context()!, /小节 A \(#1\) · 第 1 拍/u);
        }
        s.click(back);
        assert.equal(h.document.activeElement, button);
        await waitForCondition(() => !!canvas.querySelector('[data-note-id="bass"]'), 'Expected the canonical preview to be restored');
        await waitForPreview(h);
      }
    }
    assert.deepEqual(h.errors, []);
  } finally { read.locations.forEach(location => location.finish()); h.close(); }
});

test('changing from markings to review comments keeps the chosen version and cancels the old location', async t => {
  const { before, edited } = await scoreRepeatedTextVersions();
  const editor = await createScoreOwnerEditor(edited);
  const { document: after } = await editor.apply([
    { type: 'add-review-comment', text: 'Check the phrasing', target: [{ kind: 'note', noteId: 'melody' }] },
  ], edited.revision);
  const s = await setup(), { h } = s;
  const read = await installNotationDifferences(t, s, { before, after });
  try {
    s.open(); await waitForPreview(h); h.click('.artifact-diff > summary');
    h.select(notationScope, notationScopeValue);
    await waitForCondition(() => !!notationRow(h, /Modified · Text marking/u), 'Expected the changed marking');
    notationRow(h, /Modified · Text marking/u)!.querySelector('button')!.click();
    await waitForCondition(() => read.locations.length === 1, 'Expected the marking location');
    const marking = read.locations[0]!;
    h.select(notationScope, 'review-comments');
    await s.waitButton('Show current location');
    const current = s.button('Show current location')!;
    current.focus(); current.click();
    await waitForCondition(() => read.locations.length === 2, 'Expected the review location');
    const comment = read.locations[1]!;
    assert.equal(marking.signal?.aborted, true);
    assert.deepEqual([comment.request.side, comment.request.baseArtifactRef, comment.request.target?.kind],
      ['after', original.ref.id, 'review-comment']);
    comment.finish();
    const text = () => h.document.querySelector('.artifact-score-preview .score-review-reading')?.textContent;
    await waitForCondition(() => text() === 'Check the phrasing', 'Expected the selected review');
    marking.finish(); await h.settle();
    assert.equal(text(), 'Check the phrasing');
    s.click('Return to score preview');
    assert.equal(h.document.activeElement, current);
    h.select(notationScope, 'notated-notes');
    await waitForCondition(() => !!h.document.querySelector('.artifact-score-note-page')?.textContent?.includes('No changes in notated pitch'),
      'Expected the unchanged notes from the same versions');
  } finally { h.close(); }
});

for(const library of [false,true])for(const language of ['en','zh-CN'] as const)test('read-only review filters in '+(library?'Library':'saved score')+' use '+language,async()=>{
  const editor=await createScoreOwnerEditor(document);
  const added=await editor.apply([
    {type:'add-review-comment',text:'Await cue',target:[{kind:'note',noteId:'chord'}]},
    {type:'add-review-comment',text:'Agreed entrance',target:[{kind:'note',noteId:'next'}]},
  ],0);
  await editor.apply([{type:'update-review-comment',commentId:added.createdCommentIds![1]!,resolution:'resolved'}],1);
  const full=publishedScoreView(editor.snapshot()),s=await setup(language,false,{...summary,documentRevision:editor.snapshot().revision},[],{...summary,documentRevision:editor.snapshot().revision}),{h}=s,fetch=h.window.fetch;
  Object.defineProperty(h.window,'fetch',{configurable:true,value:async(url:string,init?:RequestInit)=>{
    const response=await fetch(url,init),path=new URL(String(url)).pathname;
    if(path!=='/session-artifact'&&path!=='/material-library')return response;
    const value=await response.json(),score=path==='/session-artifact'?value.artifact?.score:value.detail?.score;
    if(score){score.document=full;score.documentRevision=full.revision;}
    return {ok:true,json:async()=>value};
  }});
  try{
    s.open();await waitForPreview(h);
    if(library){s.click(language==='en'?'Material Library':'素材库');await s.waitButton(language==='en'?'Edit in this chat':'在此对话中编辑');await waitForPreview(h);}
    s.click(language==='en'?'Review comments…':'审阅备注…');
    const panel=h.document.querySelector<HTMLElement>('.score-review-comments')!,filter=panel.querySelector<HTMLSelectElement>('[name=review-filter]')!,list=panel.querySelector<HTMLSelectElement>('[name=review-comment]')!;
    assert.deepEqual([...filter.options].map(o=>o.textContent),language==='en'?['All','Open','Resolved']:['全部','待处理','已处理']);
    assert.equal(filter.disabled,false);filter.value='resolved';filter.dispatchEvent(new h.window.Event('change',{bubbles:true}));
    assert.equal(list.options.length,1);assert.equal(panel.querySelector('.score-review-reading')!.textContent,'Agreed entrance');
    assert.match(panel.querySelector('[role=status]')!.textContent!,language==='en'?/^Resolved/:/^已处理/);
    for(const action of ['Mark as resolved','Reopen comment','Save comment','Delete comment'])assert.equal([...panel.querySelectorAll<HTMLElement>('[data-icon-label],[data-label]')].some(control=>(control.dataset.iconLabel??control.dataset.label)===action&&!control.closest('[hidden]')),false);
    filter.value='open';filter.dispatchEvent(new h.window.Event('change',{bubbles:true}));
    assert.equal(list.value,added.createdCommentIds![0]);assert.equal(panel.querySelector('.score-review-reading')!.textContent,'Await cue');
    assert.equal(s.libraryRequests.some(r=>r.action==='use'),false);assert.deepEqual(s.scoreCommands(),[]);assert.deepEqual(h.errors,[]);
  }finally{h.close();}
});

test('a full score cover change opens the actual pages on each side of a saved version comparison', async t => {
  const desk = {id:'desk',name:'Full score'};
  const before = { ...importScoreDocument(annotatedScore), layouts:[desk] };
  const after = { ...before, revision: 1, layouts: [
    {id:'full-score',name:'Full score',frontMatter:{cover:true as const,blankPages:1}},
    {...desk,frontMatter:{cover:true as const}},
  ] };
  const s = await setup(), { h } = s, read = await installNotationDifferences(t, s, { before, after });
  try {
    s.open();
    const canvas = await waitForPreview(h);
    h.click('.artifact-diff > summary'); h.select(notationScope, notationScopeValue);
    await waitForCondition(() => !!notationRow(h, /Cover page/u), 'Expected the full-score cover change');
    const matches = [...h.document.querySelectorAll(notationSelector)].filter(row => row.textContent?.includes('Cover page'));
    assert.equal(matches.length, 2);
    const headings = matches.map(row => row.querySelector('strong')!.textContent);
    assert.notEqual(headings[0], headings[1]);
    const buttons = matches[0]!.querySelectorAll('button');
    let musicPageCount = 0;
    for (const [i, side] of ['before','after'].entries()) {
      buttons[i]!.click();
      await waitForCondition(() => read.locations.length === i+1, 'Expected a full-score read');
      const location = read.locations[i]!;
      assert.deepEqual([location.request.side,location.request.target], [side,{kind:'layout',layoutId:'full-score'}]);
      location.finish();
      await waitForCondition(() => canvas.classList.contains('score-page-view') &&
        canvas.parentElement!.style.visibility === '' && !!canvas.querySelector('[data-note-id]'),
      'Expected the saved pages to finish engraving');
      const pages = canvas.querySelectorAll(':scope > div > svg');
      if (!i) musicPageCount = pages.length;
      assert.equal(pages.length, musicPageCount + 2 * i);
      assert.ok(pages[2 * i]!.querySelector('[data-note-id]'));
      if (i) {
        assert.ok(pages[0]!.querySelector('text'));
        assert.equal(pages[1]!.children.length, 0);
      }
      s.click('Return to score preview');
      await waitForPreview(h);
    }
    assert.deepEqual(s.scoreCommands(), []);
    assert.deepEqual(h.errors, []);
  } finally { read.locations.forEach(location => location.finish()); h.close(); }
});
