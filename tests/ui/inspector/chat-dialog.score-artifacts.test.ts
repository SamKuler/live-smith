import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { URL } from 'node:url';
import { strToU8, zipSync } from 'fflate/browser';
import type { SessionArtifact } from '../../../src/app/session/session-artifacts.js';
import type { MaterialLibraryRequest } from '../../../src/app/session/material-library-contracts.js';
import { importScoreDocument, inspectScoreDocument, scoreDocumentView } from '../../../src/score/document.js';
import type { MaterialSummary } from '../../../src/storage/material-library.js';
import type { ScoreArtifactSummary } from '../../../src/storage/score-artifacts.js';
import { importScoreFile } from '../../../src/score/files.js';
import { appendScoreSource, exportScoreOwnerXml, importPortableScore, projectFromLeaf } from '../../../src/score/project.js';
import { compareScoreVersions, readNativeScoreDiffNote } from '../../../src/score/note-version-diff.js';
import { scoreVersionDiffLeafFixture } from '../../score/support/score-version-diff.js';
import { scoreOwnerView } from '../../../src/score/project.js';
import type { ScoreArtifactDiffRequest, ScoreArtifactDiffLocationRequest } from '../../../src/app/score/artifact-diff.js';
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
