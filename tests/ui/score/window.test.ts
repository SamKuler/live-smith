import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { Buffer } from 'node:buffer';
import { TextEncoder, TextDecoder } from 'node:util';
import { build } from 'esbuild';
import { JSDOM, VirtualConsole } from 'jsdom';
import { createScoreDocument, importScoreDocument, inspectScoreDocument, scoreDocumentView } from '../../../src/score/document.js';
import { createScoreOwnerEditor,createScoreEditor } from '../../../src/score/editor.js';
import { scorePrintView } from '../../../src/score/export-contracts.js';
import { importScoreFile } from '../../../src/score/files.js';
import { compressMusicXml } from '../../../src/score/mxl-export.js';
import { appendScoreSource, exportScoreExcerptView, exportScoreOwnerXml, scoreLayoutView, scoreOwnerView, type ScoreOwnerDocument } from '../../../src/score/project.js';
import { scoreWorkspaceState } from '../../../src/score/workspace-state.js';
import type { ScorePitchView } from '../../../src/score/types.js';
import type { ScoreWindowCommandResult, ScoreWindowSnapshot } from '../../../src/ui/score-state.js';
import type { renderScoreDocument } from '../../../src/ui/score-document.js';
import type { MeasureExcerpt } from '../../../src/score/measure-excerpt.js';
import { createMusicXmlScoreFile } from '../../../src/ui/client/notation/export.js';
import { annotatedScore } from '../../score/support/musicxml.js';
import { installNotationDom } from '../tools/support/notation-dom.js';

const client = (await build({ entryPoints: ['src/ui/client/score-window.ts'], bundle: true, platform: 'browser', format: 'iife', minify: true, write: false })).outputFiles[0]!.text;
const [i18n, host] = await Promise.all(['src/ui/client/i18n.script.html', 'src/ui/client/host-adapter.script.html'].map(path => readFile(path, 'utf8')));
const shell = (await build({ entryPoints: ['src/ui/score-document.ts'], bundle: true, platform: 'node', format: 'iife', globalName: 'Document', write: false, define: {
  __LIVE_SMITH_TOOL_I18N_SCRIPT__: JSON.stringify(i18n), __LIVE_SMITH_TOOL_HOST_SCRIPT__: JSON.stringify(host),
  __LIVE_SMITH_CHAT_STYLES__: '""', __LIVE_SMITH_SCORE_STYLES__: '""', __LIVE_SMITH_SCORE_WINDOW_SCRIPT__: JSON.stringify(client),
} })).outputFiles[0]!.text;
const render = new Function(`${shell};return Document.renderScoreDocument;`)() as typeof renderScoreDocument;
const wait = async (condition: () => boolean) => {
  const deadline = Date.now() + 7000;
  while (!condition()) { if (Date.now() > deadline) assert.fail('Score window did not reach the expected state'); await new Promise(resolve => setTimeout(resolve, 5)); }
};
type Request = { id: string; instanceId: string; method: string; params: Record<string, unknown> };

async function harness(t: test.TestContext, trackPositioning = false, trustedKeyboard = false) {
  const requests: Request[] = [], native: Array<{ method: string; params: unknown[] }> = [], files: Array<{ id: string; base64: string; name: string }> = [], errors: Error[] = [];
  const console = new VirtualConsole(); console.on('jsdomError', error => errors.push(error));
  let socket!: { open(): void; receive(value: unknown): void; disconnect(): void; readyState: number };
  let fetchCall: { url: string; options: RequestInit } | undefined, importReply: unknown;
  let exportReply: { ok: boolean; bytes?: Uint8Array; error?: unknown } = { ok: true, bytes: new Uint8Array() };
  let exportWait: Promise<void> | undefined;
  let notationWait: Promise<void> | undefined, exportOwner: () => ScoreOwnerDocument = () => editor.snapshot();
  const observers: Array<{ targets: Set<Element>; active: boolean }> = [];
  const dom = new JSDOM(render({ token: 'token</script>', instanceId: 'instance', sessionId: 'session', native: true }), {
    url: 'http://127.0.0.1:43123/score', runScripts: 'dangerously', virtualConsole: console,
    beforeParse(window) {
      if (trustedKeyboard) {
        const add = window.EventTarget.prototype.addEventListener;
        window.EventTarget.prototype.addEventListener = function (type, listener, options) {
          if (type !== 'keydown' || typeof listener !== 'function') return add.call(this, type, listener, options);
          return add.call(this, type, event => listener.call(this, new Proxy(event, { get(target, key) { if (key === 'isTrusted') return true; const value = Reflect.get(target, key, target); return typeof value === 'function' ? value.bind(target) : value; } })), options);
        };
      }
      if (trackPositioning) Object.defineProperty(window, 'ResizeObserver', { value: class {
        record = { targets: new Set<Element>(), active: true };
        constructor() { observers.push(this.record); }
        observe(target: Element) { this.record.targets.add(target); }
        unobserve(_target: Element) {}
        disconnect() { this.record.active = false; }
      } });
      Object.assign(window, { TextEncoder, TextDecoder, fetch: async (url: string, options: RequestInit) => {
        fetchCall = { url, options };
        const path = new URL(url, window.location.href).pathname;
        if (path === '/export/view' || path === '/export/musicxml' || path === '/export/mxl') {
          const request = JSON.parse(String(options.body)) as { layoutId?: string; pitchView?: ScorePitchView; sourceId?:string;excerpt?:MeasureExcerpt };
          const { layoutId, pitchView, excerpt } = request;
          await notationWait; options.signal?.throwIfAborted();
          const owner = exportOwner();
          if (path === '/export/view') {
            const view = excerpt ? exportScoreExcerptView(owner, excerpt, request) : scoreLayoutView(owner, layoutId, pitchView);
            return { ok: true, json: async () => scorePrintView(view) };
          }
          const bytes = new TextEncoder().encode(exportScoreOwnerXml(owner, layoutId, pitchView));
          return { ok: true, arrayBuffer: async () => path === '/export/mxl' ? compressMusicXml(bytes).buffer : bytes.buffer };
        }
        if (path === '/export/midi') {
          await exportWait;
          options.signal?.throwIfAborted();
          return { ok: exportReply.ok, arrayBuffer: async () => Uint8Array.from(exportReply.bytes ?? []).buffer, json: async () => exportReply.error };
        }
        return { ok: true, json: async () => importReply };
      } });
      Object.defineProperty(window, 'webkit', { value: { messageHandlers: {
        live: { postMessage(value: { method: string; params: unknown[] }) { native.push(value); } },
        scoreFile: { postMessage(value: { id: string; base64: string; name: string }) { files.push(value); } },
      } } });
      window.WebSocket = class extends window.EventTarget {
        readyState = 0;
        constructor(url: string) { super(); assert.equal(new URL(url).searchParams.get('token'), 'token</script>'); socket = this; }
        send(value: string) { requests.push(JSON.parse(value)); }
        open() { this.readyState = 1; this.dispatchEvent(new window.Event('open')); }
        receive(value: unknown) { this.dispatchEvent(new window.MessageEvent('message', { data: JSON.stringify(value) })); }
        disconnect() { this.readyState = 3; this.dispatchEvent(new window.Event('close')); }
        close() { this.readyState = 3; }
      } as unknown as typeof window.WebSocket;
    },
  });
  installNotationDom(dom.window);
  t.after(() => { dom.window.dispatchEvent(new dom.window.Event('pagehide')); dom.window.close(); assert.deepEqual(errors, []); });
  let sequence = 0;
  const editor = await createScoreEditor(importScoreDocument(annotatedScore));
  const state = (overrides: Partial<ScoreWindowSnapshot> = {}): ScoreWindowSnapshot => ({
    sequence: ++sequence, sessionId: 'session', draft: { id: 'first', sessionId: 'session', title: 'Theme & variation 🎵', revision: editor.snapshot().revision, updatedAt: '2026-11-13T00:00:00Z' },
    drafts: [{ id: 'first', sessionId: 'session', title: 'Theme & variation 🎵', revision: editor.snapshot().revision, updatedAt: '2026-11-13T00:00:00Z' },
      { id: 'second', sessionId: 'session', title: 'Another score', revision: 0, updatedAt: '2026-11-13T00:00:00Z' }],
    workspace: scoreWorkspaceState(editor), saveState: 'saved', uiLanguage: 'en', shortcutPreferences: { revision: 0, config: { version: 1, overrides: {} } }, ...overrides,
  });
  let consumed = 0;
  const next = async (method: string) => { await wait(() => requests.length > consumed); const request = requests[consumed++]!; assert.equal(request.method, method); assert.equal(request.instanceId, 'instance'); return request; };
  const reply = (request: Request, result: ScoreWindowCommandResult | import('../../../src/ui/score-state.js').ScoreTrackFormReply | import('../../../src/ui/score-state.js').ScoreLaneFormReply = state()) => socket.receive({ id: request.id, result });
  const button = (label: string) => {
    if (label === 'Apply annotation' || label === 'Cancel annotation') return dom.window.document.querySelector<HTMLButtonElement>(`[data-score-action="${label === 'Apply annotation' ? 'apply-annotation' : 'cancel-annotation'}"]`)!;
    const matches = [...dom.window.document.querySelectorAll<HTMLButtonElement>(`button[data-text="${label}"],button[data-label="${label}"],button[data-icon-label="${label}"]`)];
    return matches.find(node => node.getAttribute('role') === 'menuitem') ?? matches.find(node => !node.closest('[hidden]')) ?? matches[0] ?? dom.window.document.querySelector<HTMLElement>(`button > span[data-label="${label}"]`)!.closest('button')!;
  };
  const field = <T extends HTMLElement>(name: string) => dom.window.document.querySelector<T>(`[name="${name}"]`)!;
  const note = async (id: string) => { await wait(() => Boolean(dom.window.document.querySelector(`[data-note-id="${id}"]`))); return dom.window.document.querySelector<HTMLElement>(`[data-note-id="${id}"]`)!; };
  const clickNote = async (id: string) => {
    (await note(id)).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    const mode = field<HTMLSelectElement>('note-input-mode'); mode.value = 'pitched'; mode.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  };
  const close = () => (dom.window as unknown as { LiveSmithUI: { requestClose(): Promise<void> } }).LiveSmithUI.requestClose();
  const beforeUnload = () => { const event = new dom.window.Event('beforeunload', { cancelable: true }); dom.window.dispatchEvent(event); return event.defaultPrevented; };
  const exportMenu = () => dom.window.document.querySelector<HTMLElement>('[role=menu][aria-label="Export score"], [role=menu][aria-label="导出乐谱"]')!;
  function chooseExport(format: string) {
    if (button('File').getAttribute('aria-expanded') !== 'true') button('File').click();
    button('Export score').click();
    assert.equal(exportMenu().hidden, false);
    [...exportMenu().querySelectorAll<HTMLButtonElement>('button')].find(control => control.textContent === format)!.click();
  }
  socket.open(); reply(await next('state')); await note('melody');
  return { dom, socket, requests, native, files, editor, state, next, reply, button, field, note, clickNote, close, beforeUnload, observers, exportMenu, chooseExport,
    importResult(value: unknown) { importReply = value; }, uploadCall: () => fetchCall,
    notationResult(owner: () => ScoreOwnerDocument, wait?: Promise<void>) { exportOwner = owner; notationWait = wait; },
    midiResult(value: typeof exportReply, wait?: Promise<void>) { exportReply = value; exportWait = wait; },
  };
}

test('trusted score document starts with canonical notes, sends selected edits and undo, and follows locale', async t => {
  const h = await harness(t);
  assert.equal(h.dom.window.document.title, 'Theme & variation 🎵 — Live Smith'); assert.equal(h.beforeUnload(), false);
  await h.clickNote('melody');
  await wait(() => !h.field<HTMLSelectElement>('pitch').disabled);
  h.field<HTMLSelectElement>('pitch').value = 'F'; h.field('pitch').dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  h.dom.window.document.querySelector<HTMLFormElement>('.score-note-properties')!.dispatchEvent(new h.dom.window.Event('submit', { bubbles: true, cancelable: true }));
  const edit = await h.next('edit'); assert.equal(edit.params.expectedRevision, 0); assert.equal(edit.params.draftId, 'first'); assert.equal(edit.params.pitchView, 'written'); assert.equal(h.beforeUnload(), true);
  await h.editor.apply(edit.params.edits as Parameters<typeof h.editor.apply>[0], 0); h.reply(edit);
  await wait(() => !h.button('Undo').disabled); h.button('Undo').click();
  const undo = await h.next('history'); assert.equal(undo.params.direction, 'undo'); assert.equal(undo.params.expectedRevision, 1);
  await h.editor.undo(1); h.reply(undo, h.state({ uiLanguage: 'zh-CN' }));
  await wait(() => h.button('File').textContent?.startsWith('文件') === true);
  assert.equal(h.dom.window.document.documentElement.lang, 'zh-CN'); assert.equal(h.button('New score').textContent, '新建乐谱');
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.id === 'melody')!.midiPitch, 64);
  assert.ok(h.native.some(message => message.method === 'update_menu_labels'));
});

test('command search shortcut opens from a rendered glyph and Escape restores its focus', async t => {
  const h = await harness(t);
  const { window } = h.dom;
  const { document } = window;
  await h.clickNote('bass');
  const glyph = document.querySelector<SVGElement>('svg [data-note-id=bass]')!;
  assert.ok(glyph instanceof window.SVGElement);
  assert.equal(document.activeElement, glyph);
  const input = document.querySelector<HTMLInputElement>('[role=combobox][aria-label="Find command…"]')!;
  for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
    const open = new window.KeyboardEvent('keydown', { key: 'P', ...modifier, shiftKey: true, bubbles: true, cancelable: true });
    assert.equal(glyph.dispatchEvent(open), false);
    assert.equal(document.activeElement, input);
    const escape = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    assert.equal(input.dispatchEvent(escape), false);
    assert.equal(document.activeElement, glyph);
  }
});

test('command search matches the current English menu alias and localized title when selection changes', async t => {
  const h = await harness(t);
  const { window } = h.dom;
  const { document } = window;
  h.socket.receive({ state: h.state({ uiLanguage: 'zh-CN' }) });
  await h.clickNote('bass');
  const find = document.querySelector<HTMLButtonElement>('[data-score-command=findCommands]')!;
  (find.closest('[role=menu]')!.previousElementSibling as HTMLButtonElement).click();
  find.click();
  const input = document.querySelector<HTMLInputElement>('[role=combobox][aria-label="查找命令…"]')!;
  const titles = () => [...input.closest('[role=dialog]')!.querySelectorAll('[role=option]')].map(row => row.firstElementChild?.textContent);
  function type(value: string) {
    input.value = value;
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  }
  type('删除音符');
  assert.deepEqual(titles(), ['删除音符']);
  type('Delete note');
  assert.deepEqual(titles(), ['删除音符']);

  const marking = [...document.querySelectorAll<SVGElement>('[data-annotation-ids]')].find(glyph => glyph.textContent?.includes('let ring'));
  assert.ok(marking);
  marking.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await wait(() => titles().length === 0);
  assert.equal(document.activeElement, input);
  type('Delete annotation');
  assert.deepEqual(titles(), ['删除标注']);
  type('删除标注');
  assert.deepEqual(titles(), ['删除标注']);
  type('Delete');
  assert.ok(titles().includes('删除标注'));
});

test('command search uses the standalone File and Live menus, retaining their focus and host state', async t => {
  const h = await harness(t);
  const { document } = h.dom.window;
  const find = document.querySelector<HTMLButtonElement>('[data-score-command=findCommands]')!;
  const help = find.closest('[role=menu]')!.previousElementSibling as HTMLButtonElement;
  const search = document.querySelector<HTMLElement>('[role=dialog][aria-label="Find command…"]')!;
  const input = search.querySelector<HTMLInputElement>('[role=combobox]')!;
  function type(value: string) {
    input.value = value; input.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  }
  const option = () => search.querySelector<HTMLElement>('[role=option]');
  const live = { status: 'offline' as const, linked: false, canChoose: true, canSetTempo: true, setTempo: 96 };
  help.click(); find.click(); type('Live tempo');
  assert.equal(option(), null);
  h.socket.receive({ state: h.state({ live }) });
  await wait(() => !!option());
  const previousOption = option()!;
  assert.equal(previousOption.getAttribute('aria-disabled'), 'false');
  h.socket.receive({ state: h.state() });
  previousOption.click();
  assert.equal(h.field('live-tempo').closest('[hidden]') !== null, true);
  await wait(() => !option());
  h.socket.receive({ state: h.state({ live }) });
  await wait(() => !!option());
  option()!.click();
  assert.equal(search.hidden, true);
  assert.equal(document.activeElement, h.field('live-tempo'));
  assert.equal(h.field<HTMLInputElement>('live-tempo').value, '96');

  help.click(); find.click(); type('File export score');
  option()!.click();
  const exportMenu = h.exportMenu();
  assert.equal(exportMenu.hidden, false);
  assert.equal(document.activeElement?.parentElement, exportMenu);
  assert.equal(search.hidden, true);
  exportMenu.querySelector<HTMLButtonElement>('button')!.click();
  await wait(() => h.files.length === 1);
  (h.dom.window as unknown as { LiveSmithScoreFiles: { receive(value: unknown): void } }).LiveSmithScoreFiles.receive({ id: h.files[0]!.id, status: 'saved' });
});

test('project timing promotes a standalone score and keeps glyph editing, deletion and undo on its project owner', async t => {
  const h = await harness(t);
  const editor = await createScoreOwnerEditor(createScoreDocument({ title: 'Timing', parts: [{ id: 'P1', name: 'Piano', presetId: 'treble-staff' }], measures: 3, meter: { beats: 4, beatType: 4 } }));
  const state = () => h.state({ workspace: scoreWorkspaceState(editor) });
  h.socket.receive({ state: state() });
  await wait(() => !h.button('Project tempo…').disabled);
  h.button('Project tempo…').click();
  h.field<HTMLInputElement>('project-timing-bpm').value = '90';
  const gradual = h.field<HTMLInputElement>('project-timing-gradual'); gradual.checked = true; gradual.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  h.field<HTMLInputElement>('project-timing-end').value = '4'; h.field<HTMLInputElement>('project-timing-end-bpm').value = '120';
  h.button('Apply annotation').click();
  const request = await h.next('edit');
  const result = await editor.apply(request.params.edits as Parameters<typeof editor.apply>[0], 0);
  const timingId = result.projectTimingSelection!;
  assert.equal(editor.snapshot().version, 3); assert.ok(timingId);
  h.reply(request, { ...state(), edit: { selection: [], projectTimingSelection: timingId } });
  await wait(() => h.button('Apply annotation')?.disabled === false && h.field<HTMLInputElement>('project-timing-bpm')?.value === '90');
  h.button('Cancel annotation').click();
  const glyphIds = new Set(Object.entries(editor.timingGlyphs ?? {}).filter(([, id]) => id === timingId).map(([glyph]) => glyph));
  await wait(() => [...h.dom.window.document.querySelectorAll<SVGElement>('[data-annotation-ids]')].some(node => JSON.parse(node.dataset.annotationIds!).some((id: string) => glyphIds.has(id))));
  const glyph = [...h.dom.window.document.querySelectorAll<SVGElement>('[data-annotation-ids]')].find(node => JSON.parse(node.dataset.annotationIds!).some((id: string) => glyphIds.has(id)))!;
  glyph.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true }));
  assert.equal(h.field<HTMLInputElement>('project-timing-bpm').value, '90');
  h.field<HTMLInputElement>('project-timing-bpm').value = '80'; h.button('Apply annotation').click();
  const update = await h.next('edit');
  const updated = await editor.apply(update.params.edits as Parameters<typeof editor.apply>[0], editor.snapshot().revision);
  assert.equal(updated.projectTimingSelection, timingId);
  h.reply(update, { ...state(), edit: { selection: [], projectTimingSelection: timingId } });
  await wait(() => !h.button('Delete symbol').disabled);
  h.button('Delete symbol').click();
  const remove = await h.next('edit');
  assert.deepEqual(remove.params.edits, [{ type: 'remove-project-timing', eventId: timingId }]);
  await editor.apply(remove.params.edits as Parameters<typeof editor.apply>[0], editor.snapshot().revision);
  h.reply(remove, { ...state(), edit: { selection: [] } });
  await wait(() => !h.button('Undo').disabled); h.button('Undo').click();
  const undo = await h.next('history'); await editor.undo(editor.snapshot().revision); h.reply(undo, state());
  await wait(() => h.dom.window.document.querySelector<HTMLButtonElement>(`[data-timing-id="${timingId}"]`)?.disabled === false);
  h.dom.window.document.querySelector<HTMLButtonElement>(`[data-timing-id="${timingId}"]`)!.click();
  assert.equal(h.field<HTMLInputElement>('project-timing-bpm').value, '80');
  assert.equal(h.field<HTMLInputElement>('project-timing-end-bpm').value, '120');
  h.button('Cancel annotation').click();
  h.button('Sidebar').click();
  const symbol = (id: string) => h.dom.window.document.querySelector<HTMLButtonElement>(`[data-symbol-id="${id}"]`);
  const category = (id: string) => h.dom.window.document.querySelector<HTMLButtonElement>(`[data-symbol-category="${id}"]`)!;
  category('tempo').click(); symbol('tempo-accelerando')!.click();
  category('recent').click(); assert.ok(symbol('tempo-accelerando'));
  h.button('Project').click();
  const sourceId = editor.projectSources![0]!.id, source = h.field<HTMLSelectElement>('score-source');
  source.value = sourceId; source.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  const read = await h.next('source_view'); assert.equal(read.params.sourceId, sourceId);
  const local = scoreWorkspaceState(editor, sourceId); assert.equal(local.timing, undefined);
  h.reply(read, { ...state(), workspace: local });
  await wait(() => h.button('Project tempo…').hidden);
  assert.equal(h.button('Project time signature…').hidden, true);
  await wait(() => h.dom.window.document.querySelector('[data-timing-id]') === null);
  h.button('Symbols').click();
  assert.equal(category('recent').hidden, true);
  assert.equal(symbol('tempo-accelerando'), null);
  category('tempo').click();
  assert.equal(symbol('tempo-accelerando'), null); assert.equal(symbol('tempo-ritardando'), null);
  assert.ok(symbol('tempo-metronome'));
  const search = h.field<HTMLInputElement>('score-symbol-search');
  search.value = 'Accelerando'; search.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  assert.equal(symbol('tempo-accelerando'), null);
  search.value = 'Metronome'; search.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  assert.ok(symbol('tempo-metronome'));
  h.button('Project').click(); source.value = ''; source.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  h.button('Symbols').click(); category('recent').click(); assert.ok(symbol('tempo-accelerando'));
});

for (const newerDocument of [false, true]) test(`edit selection follows its exact document revision after a ${newerDocument ? 'document' : 'locale'} publication`, async t => {
  const h = await harness(t); await h.clickNote('melody');
  const before = new Set(inspectScoreDocument(h.editor.snapshot()).notes.map(note => note.id));
  h.field<HTMLSelectElement>('pitch').value = 'A'; h.field('pitch').dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  h.button('Add chord tone').click();
  h.dom.window.document.activeElement!.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  const request = await h.next('edit');
  await h.editor.apply(request.params.edits as Parameters<typeof h.editor.apply>[0], 0);
  const added = inspectScoreDocument(h.editor.snapshot()).notes.find(note => !before.has(note.id))!;
  const result = h.state();
  if (newerDocument) await h.editor.apply([{ type: 'set-lyric', noteId: 'melody', verse: '1', text: 'Later edit' }], 1);
  h.socket.receive({ state: h.state({ uiLanguage: 'zh-CN' }) });
  h.reply(request, { ...result, edit: { selection: [added.id] } });
  await wait(() => !h.button('Undo').disabled && h.button('File').textContent?.startsWith('文件') === true);
  const addedHead = await h.note(added.id), previousHead = await h.note('melody');
  await wait(() => addedHead.getAttribute('aria-pressed') === String(!newerDocument));
  assert.equal(previousHead.getAttribute('aria-pressed'), String(newerDocument));
});

test('an empty TAB selected through the fallback list renders editable fret heads after note and chord input', async t => {
  const h = await harness(t);
  const editor = await createScoreEditor(createScoreDocument({ title: 'TAB', parts: [{ id: 'P1', name: 'Guitar', presetId: 'guitar-tab' }], measures: 1, meter: { beats: 4, beatType: 4 } }));
  const state = () => h.state({ draft: { id: 'tab', sessionId: 'session', title: 'TAB', revision: editor.snapshot().revision, updatedAt: '2026-11-13T00:00:00Z' }, workspace: scoreWorkspaceState(editor) });
  h.socket.receive({ state: state() });
  const id = inspectScoreDocument(editor.snapshot()).notes[0]!.id;
  await wait(() => Boolean(h.field<HTMLSelectElement>('note-selection')?.querySelector(`option[value="${id}"]`)));
  const list = h.field<HTMLSelectElement>('note-selection'); list.value = id; list.dispatchEvent(new h.dom.window.Event('change'));
  assert.equal(h.field<HTMLSelectElement>('note-input-mode').value, 'tab');
  h.field<HTMLInputElement>('fret').value = '3'; h.field('fret').dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  h.dom.window.document.querySelector('form.score-note-properties')!.dispatchEvent(new h.dom.window.Event('submit', { bubbles: true, cancelable: true }));
  const entered = await h.next('edit'); await editor.apply(entered.params.edits as Parameters<typeof editor.apply>[0], 0); h.reply(entered, state());
  const head = await h.note(id); assert.equal(head.textContent?.trim(), '3');
  await wait(() => !h.button('Add chord tone').disabled);
  h.button('Add chord tone').click();
  h.field<HTMLSelectElement>('string').value = '2'; h.field('string').dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  h.field<HTMLInputElement>('fret').value = '5'; h.field('fret').dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  h.dom.window.document.activeElement!.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  const chord = await h.next('edit'); await editor.apply(chord.params.edits as Parameters<typeof editor.apply>[0], 1); h.reply(chord, state());
  const added = inspectScoreDocument(editor.snapshot()).notes.find(note => note.id !== id)!;
  const addedHead = await h.note(added.id); assert.equal(addedHead.textContent?.trim(), '5');
  assert.deepEqual(added.tab, { string: 2, fret: 5 });
  addedHead.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true }));
  assert.equal(h.field<HTMLSelectElement>('string').value, '2'); assert.equal(h.field<HTMLInputElement>('fret').value, '5');
});

test('empty score titles follow locale in window, picker and exported filename while authored titles retain their text', async t => {
  const h = await harness(t), blank = h.state({ uiLanguage: 'zh-CN', workspace: {
    document: scoreDocumentView(importScoreDocument(annotatedScore.replace('Theme &amp; variation &#x1F3B5;', ''))), canUndo: false, canRedo: false,
  } });
  blank.draft.title = ''; blank.drafts[0]!.title = ''; blank.drafts[1]!.title = 'Untitled score';
  h.socket.receive({ state: blank });
  const picker = h.field<HTMLSelectElement>('score-draft');
  assert.equal(h.dom.window.document.title, '未命名乐谱 — Live Smith');
  assert.equal(picker.options[0]!.textContent, '未命名乐谱'); assert.equal(picker.options[1]!.textContent, 'Untitled score');
  assert.equal(h.native.filter(message => message.method === 'update_document_title').at(-1)!.params[0], '未命名乐谱');
  const exportXml = async (expectedName: string) => {
    const count = h.files.length;
    h.chooseExport('MusicXML');
    await wait(() => h.files.length > count); const file = h.files.at(-1)!; assert.equal(file.name, expectedName);
    (h.dom.window as unknown as { LiveSmithScoreFiles: { receive(value: unknown): void } }).LiveSmithScoreFiles.receive({ id: file.id, status: 'saved' });
    await wait(() => !h.button('Export score').disabled);
  };
  await exportXml('未命名乐谱.musicxml');
  h.socket.receive({ state: h.state({ draft: blank.draft, drafts: blank.drafts, workspace: blank.workspace, uiLanguage: 'en' }) });
  assert.equal(h.dom.window.document.title, 'Untitled score — Live Smith');
  const options = [...picker.options];
  assert.ok(options.every(item => item.label.includes('Untitled score')));
  assert.notEqual(options[0]!.label, options[1]!.label);
  assert.deepEqual(options.map(item => item.value), blank.drafts.map(draft => draft.id));
  assert.equal(h.native.filter(message => message.method === 'update_document_title').at(-1)!.params[0], 'Untitled score');
  await exportXml('Untitled score.musicxml');
  const authored = { ...blank.draft, title: 'Untitled score' };
  h.socket.receive({ state: h.state({ draft: authored, drafts: [authored], uiLanguage: 'zh-CN' }) });
  assert.equal(h.dom.window.document.title, 'Untitled score — Live Smith'); assert.equal(picker.options[0]!.textContent, 'Untitled score');
  assert.equal(h.native.filter(message => message.method === 'update_document_title').at(-1)!.params[0], 'Untitled score');
});

test('file controls create, import raw bytes and switch drafts while stale snapshots cannot roll back the selection', async t => {
  const h = await harness(t);
  h.button('File').click(); h.button('New score').click();
  h.field<HTMLInputElement>('title').value = 'A <b>safe</b> score';
  const instrument = h.field<HTMLSelectElement>('new-score-instrument');
  instrument.value = 'bass-staff'; instrument.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  h.dom.window.document.querySelector<HTMLFormElement>('.score-new-form')!.dispatchEvent(new h.dom.window.Event('submit', { bubbles: true, cancelable: true }));
  const create = await h.next('create'); assert.equal(create.params.title, 'A <b>safe</b> score'); assert.deepEqual(create.params.parts, ['bass-staff']); assert.equal(create.params.locale, 'en');
  const replacement = createScoreDocument({ title: 'A <b>safe</b> score', parts: [{ id: 'P1', name: 'Bass', presetId: 'bass-staff' }], measures: 2, meter: { beats: 4, beatType: 4 } });
  const created = h.state({ draft: { id: 'second', sessionId: 'session', title: 'A <b>safe</b> score', revision: 0, updatedAt: '' }, workspace: { document: scoreDocumentView(replacement), canUndo: false, canRedo: false } });
  h.reply(create, created); await wait(() => !h.button('File').disabled);
  assert.equal(h.dom.window.document.querySelector('h1')!.textContent, 'A <b>safe</b> score'); assert.equal(h.dom.window.document.querySelector('h1 b'), null);
  h.button('File').click(); h.button('Open saved score…').click(); h.field<HTMLSelectElement>('score-draft').value = 'first'; h.field('score-draft').dispatchEvent(new h.dom.window.Event('change'));
  const open = await h.next('open'); assert.equal(open.params.draftId, 'first'); const restored = h.state(); h.reply(open, restored); await h.note('melody');
  h.socket.receive({ id: create.id, result: created }); assert.equal(h.dom.window.document.title, 'Theme & variation 🎵 — Live Smith');
  const imported = h.state({ draft: { ...restored.draft, id: 'imported', title: 'Imported.mid' } }); h.importResult(imported);
  h.button('File').click(); h.button('Import score').click();
  const upload = h.dom.window.document.querySelector<HTMLInputElement>('input[type=file]')!;
  const file = new h.dom.window.File([new Uint8Array([0, 1, 255])], 'étude.mid'); Object.defineProperty(upload, 'files', { value: [file], configurable: true });
  upload.dispatchEvent(new h.dom.window.Event('change'));
  await wait(() => h.dom.window.document.title === 'Imported.mid — Live Smith');
  assert.equal(h.uploadCall()!.options.body, file); assert.equal(new Headers(h.uploadCall()!.options.headers).get('X-Score-Filename'), encodeURIComponent('étude.mid'));
  assert.equal(new Headers(h.uploadCall()!.options.headers).get('Content-Type'), 'application/octet-stream');
});

for (const replaced of [true, false]) test(`a late edit receipt after a higher-sequence ${replaced ? 'replacement keeps the new document and draft fields' : 'save on the same score delivers the edit cursor'}`, async t => {
  const h = await harness(t), alternate = await createScoreEditor(h.editor.snapshot());
  await h.clickNote('melody'); h.button('Add part…').click();
  h.dom.window.document.querySelector<HTMLButtonElement>('[data-score-action=create-part]')!.click();
  const request = await h.next('edit');
  const result = await h.editor.apply(request.params.edits as Parameters<typeof h.editor.apply>[0], 0);
  const committed = h.state();
  h.socket.receive({state: committed});
  await alternate.apply([{type:'set-part-name',partId:'P1',name:'Replacement'}], 0);
  const latest = h.state({workspace: replaced ? scoreWorkspaceState(alternate) : committed.workspace, saveState:'saved'});
  h.socket.receive({state: latest});
  h.reply(request, {...committed, edit:{selection:result.selection!, cursor:result.cursor!}});
  const cursor = h.field<HTMLSelectElement>('cursor-part');
  if (replaced) {
    await wait(() => !h.button('Reload part fields').disabled);
    h.button('Reload part fields').click();
    await wait(() => !h.button('Undo').disabled);
    assert.deepEqual([...cursor.options].map(option => option.textContent), ['Replacement']);
    assert.ok(h.field('add-part-name')); assert.equal(h.field<HTMLSelectElement>('add-part-reference').selectedOptions[0]!.textContent, 'Replacement');
  } else {
    await wait(() => !h.field('add-part-name')); h.button('Note input').click();
    assert.equal(cursor.value, result.cursor!.partId);
  }
});

test('failed score creation preserves the form until reopening restores its initial instrumentation, meter and focus', async t => {
  const h = await harness(t), doc = h.dom.window.document;
  function open() { h.button('File').click(); h.button('New score').click(); }
  open();
  const title = h.field<HTMLInputElement>('title'), measures = h.field<HTMLInputElement>('measures');
  const beats = h.field<HTMLInputElement>('beats'), unit = h.field<HTMLSelectElement>('beatType');
  assert.equal(doc.activeElement, title);
  title.value = 'Quartet'; measures.value = '3'; beats.value = '6'; unit.value = '8';
  doc.querySelector<HTMLButtonElement>('[aria-label="Add instrument"]')!.click();
  const second = doc.querySelector<HTMLSelectElement>('select[aria-label="Part 2"]')!;
  assert.equal(doc.activeElement, second);
  second.value = 'viola'; second.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  const form = title.form!; form.requestSubmit();
  const request = await h.next('create'); assert.deepEqual(request.params.parts, ['piano', 'viola']);
  h.socket.receive({id:request.id,error:'Rejected'});
  await wait(() => !h.button('File').disabled);
  assert.deepEqual([title.value, measures.value, beats.value, unit.value], ['Quartet', '3', '6', '8']);
  assert.equal(second.value, 'viola');
  form.querySelector<HTMLButtonElement>('[data-text="Cancel"]')!.click();
  open(); assert.equal(doc.activeElement, title);
  assert.deepEqual([title.value, measures.value, beats.value, unit.value], ['', '8', '4', '4']);
  assert.deepEqual(Array.from(form.querySelectorAll<HTMLSelectElement>('[name=new-score-instrument]'), picker => picker.value), ['piano']);
});

test('file publication actions submit only the saved draft revision and keep artifact versions separate from edits', async t => {
  const h = await harness(t);
  h.button('File').click(); h.button('Save version').click(); h.button('Save version').click();
  const publish = await h.next('publish');
  assert.deepEqual(publish.params, { draftId: 'first', expectedRevision: 0 });
  const published = { id: 'score-version', version: { groupId: 'score-version', number: 1 }, documentRevision: 0 };
  const initial = h.state(); initial.draft.published = published; initial.drafts[0]!.published = published;
  h.reply(publish, initial);
  await wait(() => !h.button('File').disabled);
  assert.equal(h.dom.window.document.querySelector('.score-publication-state')!.textContent, 'v1');
  h.button('File').click(); h.button('Save to Library').click();
  const favorite = await h.next('favorite'); assert.deepEqual(favorite.params, publish.params);
  h.reply(favorite, { ...h.state({ draft: initial.draft, drafts: initial.drafts }), favoriteId: 'material_a_saved' });
  await wait(() => !h.button('File').disabled);
  assert.ok(h.dom.window.document.querySelector('.score-publication-state')!.textContent!.includes('Saved to Library'));
  await h.clickNote('melody'); await wait(() => !h.field<HTMLSelectElement>('pitch').disabled);
  h.field<HTMLSelectElement>('pitch').value = 'F'; h.field('pitch').dispatchEvent(new h.dom.window.Event('input', { bubbles: true })); h.button('Apply').click();
  const edit = await h.next('edit'); assert.equal(edit.params.expectedRevision, 0);
  await h.editor.apply(edit.params.edits as Parameters<typeof h.editor.apply>[0], 0);
  const edited = h.state(); edited.draft.published = published; h.reply(edit, edited);
  await wait(() => !h.button('Undo').disabled);
  assert.equal((h.dom.window.document.querySelector('.score-publication-state') as HTMLElement).hidden, true);
  assert.equal(h.requests.filter(request => request.method === 'publish').length, 1);
});

test('File and Export keyboard navigation keeps selected notes unchanged while canvas arrows transpose', async t => {
  const h = await harness(t); await h.clickNote('melody'); await wait(() => !h.field<HTMLSelectElement>('pitch').disabled);
  const key = (target: Element, value: string) => target.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }));
  const initialRequests = h.requests.length;
  h.button('File').focus(); key(h.button('File'), 'ArrowDown');
  assert.equal(h.button('File').getAttribute('aria-expanded'), 'true');
  assert.equal(h.dom.window.document.activeElement, h.button('New score'));
  assert.equal(h.requests.length, initialRequests);
  const exportButton = h.button('Export score');
  key(h.dom.window.document.activeElement!, 'End'); assert.equal(h.dom.window.document.activeElement, h.button('Reload saved score'));
  key(h.dom.window.document.activeElement!, 'ArrowUp'); assert.equal(h.dom.window.document.activeElement, exportButton);
  exportButton.click();
  assert.equal(h.dom.window.document.activeElement!.textContent, 'MIDI');
  key(h.dom.window.document.activeElement!, 'ArrowDown'); assert.equal(h.dom.window.document.activeElement!.textContent, 'MusicXML');
  key(h.dom.window.document.activeElement!, 'ArrowUp'); assert.equal(h.dom.window.document.activeElement!.textContent, 'MIDI');
  assert.equal(h.requests.length, initialRequests);
  key(h.dom.window.document.activeElement!, 'Escape');
  assert.equal(h.dom.window.document.activeElement, h.button('File'));
  key(await h.note('melody'), 'ArrowUp');
  const edit = await h.next('edit');
  assert.deepEqual(edit.params.edits, [{ type: 'set-pitch', noteId: 'melody', pitch: { step: 'F', octave: 4 } }]);
  await h.editor.apply(edit.params.edits as Parameters<typeof h.editor.apply>[0], 0); h.reply(edit);
});

test('file popup position observers stop on dismissal and document disposal', async t => {
  const h = await harness(t, true), panel = h.dom.window.document.getElementById('scoreFilePanel')!;
  const active = () => h.observers.filter(observer => observer.active && observer.targets.has(panel));
  h.button('File').click(); assert.equal(active().length, 0);
  h.button('New score').click(); assert.equal(active().length, 1);
  h.field('title').dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(panel.hidden, true); assert.equal(active().length, 0);
  h.button('File').click(); h.button('New score').click(); assert.equal(active().length, 1);
  h.dom.window.dispatchEvent(new h.dom.window.Event('pagehide')); assert.equal(active().length, 0);
});

test('save, locale and selection updates preserve rejected unsubmitted pitch fields', async t => {
  const h = await harness(t); await h.clickNote('melody'); await wait(() => !h.field<HTMLSelectElement>('pitch').disabled);
  const octave = h.field<HTMLInputElement>('octave'); octave.value = '5';
  octave.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  h.socket.receive({ state: h.state({ uiLanguage: 'zh-CN' }) });
  await wait(() => h.button('File').textContent?.startsWith('文件') === true); assert.equal(octave.value, '5');
  h.dom.window.document.querySelector<HTMLFormElement>('.score-note-properties')!.dispatchEvent(new h.dom.window.Event('submit', { bubbles: true, cancelable: true }));
  const edit = await h.next('edit');
  assert.equal((edit.params.edits as Array<{ pitch: { octave: number } }>)[0]!.pitch.octave, 5);
  h.socket.receive({ id: edit.id, error: 'Pitch rejected', state: h.state({ uiLanguage: 'zh-CN' }) });
  await wait(() => !h.field<HTMLSelectElement>('pitch').disabled); assert.equal(octave.value, '5');
  await h.clickNote('bass'); assert.equal(octave.value, '5');
});

test('autosave errors retain edits, retry exact revision, and failed close keeps the window open', async t => {
  const h = await harness(t); await h.clickNote('melody'); await wait(() => !h.button('Delete note').disabled); h.button('Delete note').click();
  const edit = await h.next('edit'); await h.editor.apply(edit.params.edits as Parameters<typeof h.editor.apply>[0], 0);
  h.socket.receive({ id: edit.id, error: { source: 'The score could not be saved. Try again.', values: {} }, state: h.state({ saveState: 'unsaved' }) });
  await wait(() => !h.button('Retry save').hidden); assert.equal(h.beforeUnload(), true);
  const close = h.close(), save = await h.next('save'); assert.equal(save.params.expectedRevision, 1);
  h.socket.receive({ id: save.id, error: 'Disk unavailable', state: h.state({ saveState: 'unsaved' }) }); await close;
  assert.equal(h.native.some(message => message.method === 'close_and_send'), false); assert.equal(h.button('Retry save').disabled, false);
  h.button('Retry save').click(); const retry = await h.next('save'); assert.equal(retry.params.expectedRevision, 1); h.reply(retry);
  await wait(() => !h.button('File').disabled); assert.equal(h.button('Retry save').hidden, true); assert.equal(h.beforeUnload(), false);
  const finish = h.close(); h.reply(await h.next('save')); await finish;
  assert.equal(h.native.filter(message => message.method === 'close_and_send').length, 1);
});

test('a correlated edit reply cannot overwrite a newer pushed document or its next expected revision', async t => {
  const h = await harness(t); await h.clickNote('melody'); await wait(() => !h.field<HTMLSelectElement>('pitch').disabled);
  h.field<HTMLSelectElement>('pitch').value = 'F'; h.field('pitch').dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  const form = h.dom.window.document.querySelector<HTMLFormElement>('.score-note-properties')!;
  form.dispatchEvent(new h.dom.window.Event('submit', { bubbles: true, cancelable: true }));
  const request = await h.next('edit'); await h.editor.apply(request.params.edits as Parameters<typeof h.editor.apply>[0], 0); const older = h.state();
  await h.editor.apply([{ type: 'set-pitch', noteId: 'melody', pitch: { step: 'G', octave: 4 } }], 1);
  h.socket.receive({ state: h.state() }); h.reply(request, older);
  await wait(() => !h.field<HTMLSelectElement>('pitch').disabled); assert.equal(h.field<HTMLSelectElement>('pitch').value, 'G');
  h.button('Undo').click(); const undo = await h.next('history'); assert.equal(undo.params.expectedRevision, 2); await h.editor.undo(2); h.reply(undo);
});

test('explicit reload rebuilds a lower document revision and disconnect rejects in-flight edits while exports remain available', async t => {
  const h = await harness(t); await h.clickNote('melody'); await wait(() => !h.button('Delete note').disabled); h.button('Delete note').click();
  const edit = await h.next('edit'); await h.editor.apply(edit.params.edits as Parameters<typeof h.editor.apply>[0], 0); h.reply(edit); await wait(() => !h.button('File').disabled && !h.button('Undo').disabled);
  h.button('File').click(); h.button('Reload saved score').click();
  const reload = await h.next('reload'); const initial = importScoreDocument(annotatedScore); h.reply(reload, h.state({ workspace: { document: scoreDocumentView(initial), canUndo: false, canRedo: false } }));
  await h.clickNote('melody'); await wait(() => !h.button('Delete note').disabled); h.button('Delete note').click(); await h.next('edit');
  h.socket.disconnect(); await wait(() => h.button('Undo').disabled && h.button('Reload saved score').disabled);
  assert.ok(h.dom.window.document.querySelector('[role=alert]:not([hidden])')?.textContent?.includes('disconnected'));
  h.chooseExport('MusicXML'); await wait(() => h.files.length === 1);
  (h.dom.window as unknown as { LiveSmithScoreFiles: { receive(value: unknown): void } }).LiveSmithScoreFiles.receive({ id: h.files[0]!.id, status: 'saved' });
  const before = h.requests.length; h.dom.window.document.querySelector<HTMLElement>('.score-canvas-scroll')!.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
  await new Promise(resolve => setTimeout(resolve, 5)); assert.equal(h.requests.length, before);
});

test('standalone same-draft rollback keeps the chosen full-score pitch and a fresh draft uses its opening pitch', async t => {
  const h = await harness(t);
  const editor = await createScoreOwnerEditor(importScoreDocument(await readFile('tests/ui/score/fixtures/clarinet.musicxml', 'utf8')));
  const state = (revision: number, pitchView?: ScorePitchView, id = 'clarinet') => {
    const next = h.state(), view = scoreWorkspaceState(editor, undefined, pitchView);
    return { ...next, draft: { ...next.draft, id, revision }, saveState: revision ? 'unsaved' as const : 'saved' as const,
      workspace: { ...view, document: { ...view.document, revision }, openingPitchView: 'concert' as const } };
  };
  const control = (mode: ScorePitchView) => h.dom.window.document.querySelector<HTMLButtonElement>(`[data-pitch-view=${mode}]`)!;
  const checked = (mode: ScorePitchView) => control(mode).getAttribute('aria-checked') === 'true';
  h.socket.receive({ state: state(0) });
  const opening = await h.next('source_view');
  h.reply(opening, state(0, 'concert'));
  await wait(() => checked('concert'));
  (control('written').closest('[role=menu]')!.previousElementSibling as HTMLButtonElement).click(); control('written').click();
  await wait(() => checked('written'));
  h.socket.receive({ state: state(1) });
  h.dom.window.confirm = () => true;
  h.button('File').click(); h.button('Reload saved score').click();
  const reload = await h.next('reload');
  assert.deepEqual(reload.params, { draftId: 'clarinet' });
  h.reply(reload, state(0));
  await wait(() => checked('written') && h.dom.window.document.querySelector('[data-note-id=head]')?.getAttribute('aria-label')?.includes('D4') === true);
  assert.equal(h.requests.at(-1)?.method, 'reload');

  h.socket.receive({ state: state(0, undefined, 'another') });
  const imported = await h.next('source_view');
  assert.deepEqual(imported.params, { draftId: 'another', expectedRevision: 0, pitchView: 'concert' });
  h.reply(imported, state(0, 'concert', 'another'));
  await wait(() => checked('concert') && h.dom.window.document.querySelector('[data-note-id=head]')?.getAttribute('aria-label')?.includes('C4') === true);
});

for (const format of ['musicxml', 'mxl'] as const) test(`${format} export saves the complete canonical source with metadata, lyrics and unknown annotations`, async t => {
  const h = await harness(t); h.chooseExport(format === 'mxl' ? 'MXL' : 'MusicXML');
  await wait(() => h.files.length === 1);
  const saved = h.files[0]!, bytes = Buffer.from(saved.base64, 'base64');
  assert.equal(new URL(h.uploadCall()!.url, h.dom.window.location.href).pathname, `/export/${format}`);
  const xml = importScoreFile(bytes, saved.name).xml;
  assert.equal(xml, h.editor.documentView().xml);
  const parsed = new h.dom.window.DOMParser().parseFromString(xml, 'application/xml');
  assert.equal(parsed.querySelector('work-title')!.textContent, 'Theme & variation 🎵'); assert.equal(parsed.querySelector('creator')!.textContent, 'Test composer');
  assert.equal(parsed.querySelector('part-name')!.textContent, 'Guitar'); assert.equal(parsed.querySelector('lyric text')!.textContent, 'été');
  assert.equal(parsed.getElementsByTagNameNS('urn:score-fixture', 'keep')[0]!.textContent, 'unchanged');
  (h.dom.window as unknown as { LiveSmithScoreFiles: { receive(value: unknown): void } }).LiveSmithScoreFiles.receive({ id: h.files[0]!.id, status: 'saved' });
});

test('MIDI export requests the displayed revision and saves the returned bytes through the native receipt', async t => {
  const h = await harness(t), bytes = new Uint8Array([77, 84, 104, 100, 0, 1, 255]);
  h.midiResult({ ok: true, bytes });
  const exportButton = h.button('Export score');
  h.chooseExport('MIDI');
  await wait(() => h.files.length === 1);
  const call = h.uploadCall()!, url = new URL(call.url, h.dom.window.location.href);
  assert.equal(url.pathname, '/export/midi'); assert.equal(url.searchParams.get('token'), 'token</script>');
  assert.deepEqual(JSON.parse(call.options.body as string), { draftId: 'first', expectedRevision: 0 });
  assert.equal(new Headers(call.options.headers).get('Content-Type'), 'application/json');
  assert.equal(h.files[0]!.name, 'Theme & variation 🎵.mid');
  assert.deepEqual(Buffer.from(h.files[0]!.base64, 'base64'), Buffer.from(bytes));
  assert.equal(exportButton.getAttribute('aria-busy'), 'true');
  h.button('File').click(); exportButton.click();
  assert.equal(exportButton.disabled, true);
  assert.equal(h.exportMenu().hidden, true); assert.equal(h.files.length, 1); assert.equal(h.uploadCall(), call);
  const bridge = (h.dom.window as unknown as { LiveSmithScoreFiles: { receive(value: unknown): void } }).LiveSmithScoreFiles;
  bridge.receive({ id: 'unrelated-midi', status: 'error' }); await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(exportButton.getAttribute('aria-busy'), 'true'); exportButton.click();
  assert.equal(h.exportMenu().hidden, true); assert.equal(h.files.length, 1); assert.equal(h.uploadCall(), call);
  bridge.receive({ id: h.files[0]!.id, status: 'saved' });
  await wait(() => exportButton.getAttribute('aria-busy') === 'false');
  h.chooseExport('MIDI');
  await wait(() => h.files.length === 2); assert.notEqual(h.uploadCall(), call);
  bridge.receive({ id: h.files[1]!.id, status: 'cancelled' }); await wait(() => exportButton.getAttribute('aria-busy') === 'false');
  assert.equal(h.requests.length, 1);
});

test('MIDI export rejection preserves the score and cancelling a pending export never opens Save', async t => {
  const h = await harness(t), exportButton = h.button('Export score');
  const run = () => h.chooseExport('MIDI');
  h.midiResult({ ok: false, error: { error: 'Unsupported playback marking', state: h.state() } }); run();
  await wait(() => h.dom.window.document.querySelector('[role=alert]:not([hidden])')?.textContent?.includes('Unsupported playback marking') === true);
  assert.equal(h.files.length, 0); assert.equal(h.editor.documentView().revision, 0);
  const previousCall = h.uploadCall(), held = Promise.withResolvers<void>(); h.midiResult({ ok: true, bytes: new Uint8Array([1, 2, 3]) }, held.promise); run();
  await wait(() => h.uploadCall() !== previousCall);
  h.button('Cancel export').click(); held.resolve(); await wait(() => exportButton.getAttribute('aria-busy') === 'false');
  assert.equal(h.uploadCall()!.options.signal!.aborted, true); assert.equal(h.files.length, 0);
});

test('standalone export cancels its wait without changing the pending edit', async t => {
  const h = await harness(t);
  await h.clickNote('melody');
  await wait(() => !h.button('Delete note').disabled);
  h.button('Delete note').click();
  const edit = await h.next('edit');
  h.chooseExport('MusicXML');
  await wait(() => !h.button('Cancel export').hidden);
  h.button('Cancel export').click();
  await wait(() => !h.button('Export score').disabled);
  assert.equal(h.uploadCall(), undefined);
  assert.equal(h.files.length, 0);
  await h.editor.apply(edit.params.edits as Parameters<typeof h.editor.apply>[0], 0);
  h.reply(edit);
  await wait(() => !h.button('Undo').disabled);
  assert.equal(h.editor.snapshot().revision, 1);
});

test('an open export menu follows edit and history completion, and a reopened menu uses the saved revision', async t => {
  const h = await harness(t), { window } = h.dom;
  const open = () => {
    h.button('File').click(); h.button('Export score').click();
    const menu = h.exportMenu();
    assert.equal(menu.hidden, false);
    return [...menu.querySelectorAll('button')].find(item => item.textContent === 'Export measure range…')!;
  };
  function useRange(button: HTMLButtonElement) {
    assert.equal(button.disabled, false);
    button.click();
    const first = h.field<HTMLSelectElement>('excerpt-first');
    assert.equal(window.document.activeElement, first);
    first.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(window.document.activeElement, h.button('File'));
  }
  await h.clickNote('melody');
  const pitch = h.field<HTMLSelectElement>('pitch');
  pitch.value = 'F'; pitch.dispatchEvent(new window.Event('input', { bubbles: true }));
  pitch.form!.requestSubmit();
  const edit = await h.next('edit'), range = open();
  assert.equal(range.disabled, true);
  await h.editor.apply(edit.params.edits as Parameters<typeof h.editor.apply>[0], 0); h.reply(edit);
  await wait(() => !h.button('Undo').disabled);
  assert.equal(h.exportMenu().hidden, false);
  useRange(range);
  for (const [action, direction, ready] of [['Undo', 'undo', 'Redo'], ['Redo', 'redo', 'Undo']] as const) {
    h.button(action).click();
    const request = await h.next('history');
    assert.equal(request.params.direction, direction);
    await h.editor[direction](h.editor.snapshot().revision); h.reply(request);
    await wait(() => !h.button(ready).disabled);
    useRange(open());
  }
});

test('switching file actions retires the prior form and its pending template read', async t => {
  const h = await harness(t), { window } = h.dom, doc = window.document;
  const panel = doc.querySelector<HTMLElement>('#scoreFilePanel')!;
  const file = h.button('File');
  function gesture(button: HTMLButtonElement) {
    assert.ok(!button.disabled && !button.closest('[hidden]'));
    button.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true }));
    button.focus(); button.click();
  }
  gesture(file); gesture(h.button('Save as score template…'));
  const request = await h.next('score_templates');
  h.field<HTMLInputElement>('score-template-name').value = 'Arrangement';
  gesture(file);
  assert.equal(file.getAttribute('aria-expanded'), 'true');
  assert.equal(panel.hidden, true);
  gesture(h.button('Export score'));
  gesture([...h.exportMenu().querySelectorAll('button')].find(item => item.textContent === 'Export measure range…')!);
  const first = h.field<HTMLSelectElement>('excerpt-first');
  h.reply(request, { ...h.state(), templateParts: ['Piano'] });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(panel.hidden, true);
  assert.equal(h.button('Save template').disabled, true);
  assert.equal(doc.activeElement, first);
  first.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(doc.activeElement, file);
  assert.equal(first.isConnected, false);
  gesture(file); gesture(h.button('New score'));
  assert.equal(doc.activeElement, h.field('title'));
  h.chooseExport('Export measure range…');
  const next = h.field('excerpt-first');
  assert.equal(doc.activeElement, next);
  assert.equal(panel.hidden, true);
  file.focus();
  file.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  assert.equal(next.isConnected, false);
  assert.equal(doc.activeElement, h.button('New score'));
  h.button('New score').click();
  assert.equal(doc.activeElement, h.field('title'));
});

test('opening File or Live retires the current form and Escape returns to the active surface trigger', async t => {
  const h = await harness(t), { window } = h.dom, doc = window.document;
  const panel = doc.querySelector<HTMLElement>('#scoreFilePanel')!;
  const file = h.button('File'), live = h.button('Live'), tempoAction = h.button('Set Live tempo…');
  const key = (element: Element, value: string) => element.dispatchEvent(new window.KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }));
  h.socket.receive({ state: h.state({ live: { status: 'offline', linked: false, canChoose: false, canSetTempo: true, setTempo: 96 } }) });
  file.click(); h.button('New score').click();
  assert.equal(doc.activeElement, h.field('title'));

  live.focus(); key(live, 'ArrowDown');
  assert.equal(panel.hidden, true);
  assert.equal(doc.activeElement, tempoAction);
  tempoAction.click();
  assert.equal(panel.hidden, false);
  assert.equal(doc.activeElement, h.field('live-tempo'));

  live.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true }));
  live.focus(); live.click();
  assert.equal(panel.hidden, true);
  assert.equal(doc.activeElement, tempoAction);
  key(tempoAction, 'Escape');
  assert.equal(live.getAttribute('aria-expanded'), 'false');
  assert.equal(doc.activeElement, live);

  key(live, 'ArrowDown'); tempoAction.click();
  key(h.field('live-tempo'), 'Escape');
  assert.equal(panel.hidden, true);
  assert.equal(doc.activeElement, live);

  key(live, 'ArrowDown'); tempoAction.click();
  file.focus(); key(file, 'ArrowDown');
  assert.equal(panel.hidden, true);
  assert.equal(doc.activeElement, h.button('New score'));
});

test('stale excerpt reads release the standalone export before save and each accepted save owns its receipt', async t => {
  const h = await harness(t), { window } = h.dom, doc = window.document;
  const reads: { signal: AbortSignal; finish(response: Response): void }[] = [];
  const fetch = window.fetch;
  window.fetch = (input, init) => {
    if (String(input).startsWith('/export/view?') && reads.length < 2) {
      const held = Promise.withResolvers<Response>();
      reads.push({ signal: init!.signal!, finish: held.resolve });
      return held.promise;
    }
    return fetch(input, init);
  };
  const start = () => {
    h.chooseExport('Export measure range…');
    h.field<HTMLSelectElement>('excerpt-first').form!.requestSubmit();
  };
  const exportButton = h.button('Export score');
  for (const revision of [0, 1]) {
    start(); await wait(() => reads.length === revision + 1);
    h.socket.receive({ state: h.state() });
    assert.equal(reads[revision]!.signal.aborted, false);
    assert.equal(exportButton.disabled, true);
    await h.editor.apply([{ type: 'add-review-comment', text: 'Revision ' + revision, target: [{ kind: 'note', noteId: 'melody' }] }], revision);
    h.socket.receive({ state: h.state() });
    assert.equal(reads[revision]!.signal.aborted, true);
    await wait(() => !exportButton.disabled);
  }
  start(); await wait(() => h.files.length === 1);
  const saved = h.files[0]!;
  assert.equal(JSON.parse(String(h.uploadCall()!.options.body)).expectedRevision, 2);
  const stale = h.state(); stale.draft = { ...stale.draft, id: 'obsolete', title: 'Superseded' };
  reads[0]!.finish(Response.json({ xml: annotatedScore }));
  reads[1]!.finish(Response.json({ state: stale, error: 'Old excerpt failed' }, { status: 409 }));
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(doc.title, 'Theme & variation 🎵 — Live Smith');
  assert.equal(doc.querySelector('.score-error:not([hidden])'), null);
  const replacement = h.state(); replacement.draft = { ...replacement.draft, id: 'second', title: 'Second' };
  h.socket.receive({ state: replacement });
  assert.equal(h.files.length, 1);
  assert.equal(exportButton.disabled, true);
  const bridge = (window as unknown as { LiveSmithScoreFiles: { receive(value: unknown): void } }).LiveSmithScoreFiles;
  bridge.receive({ id: 'another-save', status: 'saved' });
  assert.equal(exportButton.disabled, true);
  bridge.receive({ id: saved.id, status: 'saved' });
  await wait(() => !exportButton.disabled);
});

test('excerpt save receipts belong to the open draft across later edits', async t => {
  const h = await harness(t), { window } = h.dom, doc = window.document;
  const exportButton = h.button('Export score');
  const errors = () => doc.querySelector('.score-error:not([hidden])')?.textContent;
  for (const [receipt, switchDraft] of [['error', false], ['saved', false], ['cancelled', false], ['error', true]] as const) {
    const count = h.files.length, revision = h.editor.snapshot().revision;
    h.chooseExport('Export measure range…');
    h.field<HTMLSelectElement>('excerpt-first').form!.requestSubmit();
    await wait(() => h.files.length === count + 1);
    const { id } = h.files[count]!;
    await h.editor.apply([{ type: 'add-review-comment', text: 'Edit during save ' + revision, target: [{ kind: 'note', noteId: 'melody' }] }], revision);
    const next = h.state();
    if (switchDraft) next.draft = { ...next.draft, id: 'second', title: 'Second' };
    h.socket.receive({ state: next });
    const bridge = (window as unknown as { LiveSmithScoreFiles: { receive(value: unknown): void } }).LiveSmithScoreFiles;
    bridge.receive({ id: 'another-file', status: 'error' });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(exportButton.disabled, true);
    assert.equal(errors(), undefined);
    bridge.receive({ id, status: receipt });
    await wait(() => !exportButton.disabled);
    if (receipt === 'error' && !switchDraft) assert.match(errors() ?? '', /could not be saved/i);
    else assert.equal(errors(), undefined);
    if (switchDraft) assert.equal(doc.title, 'Second — Live Smith');
    assert.equal(h.files.length, count + 1);
  }
});

test('standalone source and layout excerpts expire as soon as a new projection is requested', async t => {
  const h = await harness(t), { window } = h.dom, doc = window.document;
  const clarinet = importScoreDocument(await readFile('tests/ui/score/fixtures/clarinet.musicxml', 'utf8'));
  const project = appendScoreSource(clarinet, clarinet), source = project.sources[0]!.id;
  const solo = { id: 'solo', name: 'Solo', partIds: [inspectScoreDocument(scoreOwnerView(project)).parts[0]!.id] };
  const editor = await createScoreOwnerEditor({ ...project, layouts: [solo] });
  const state = (id?: string, layout?: string) => h.state({ workspace: scoreWorkspaceState(editor, id, undefined, layout) });
  h.socket.receive({ state: state() });
  const gate = Promise.withResolvers<void>();
  h.notationResult(() => editor.snapshot(), gate.promise);
  async function start() {
    const previous = h.uploadCall();
    h.chooseExport('Export measure range…');
    h.field<HTMLSelectElement>('excerpt-first').form!.requestSubmit();
    await wait(() => h.uploadCall() !== previous);
    return h.uploadCall()!.options.signal!;
  }
  async function checkTransition(signal: AbortSignal, id?: string, layout?: string) {
    const read = await h.next('source_view');
    assert.equal(signal.aborted, true);
    await wait(() => !h.button('Export score').disabled);
    h.button('File').click(); h.button('Export score').click();
    const range = [...h.exportMenu().querySelectorAll('button')].find(item => item.textContent === 'Export measure range…')!;
    assert.equal(range.disabled, true);
    h.reply(read, state(id, layout));
    await wait(() => !range.disabled);
    assert.equal(h.exportMenu().hidden, false);
    h.exportMenu().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  }
  try {
    const first = await start(), picker = h.field<HTMLSelectElement>('score-source');
    picker.value = source; picker.dispatchEvent(new window.Event('change', { bubbles: true }));
    await checkTransition(first, source);
    const second = await start();
    doc.querySelector<HTMLButtonElement>('[data-layout-id=solo]')!.click();
    await checkTransition(second, undefined, solo.id);
    const third = await start();
    await editor.apply([{ type: 'set-layout', layout: { ...solo, name: 'Principal' } }], editor.snapshot().revision);
    h.socket.receive({ state: state() });
    await checkTransition(third, undefined, solo.id);
  } finally {
    gate.resolve();
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  assert.equal(h.files.length, 0);
});

test('full SVG engraving includes authored title, composer and lyrics while canonical XML remains unchanged', async t => {
  const h = await harness(t), original = h.editor.documentView().xml;
  for (const dimension of ['width', 'height']) Object.defineProperty(h.dom.window.SVGSVGElement.prototype, dimension, {
    configurable: true, get(this: SVGSVGElement) { return { baseVal: { value: Number(this.getAttribute(dimension)) } }; },
  });
  h.chooseExport('SVG');
  await wait(() => h.files.length === 1 || !h.dom.window.document.querySelector<HTMLElement>('[role=alert]')!.hidden);
  assert.equal(h.files.length, 1, h.dom.window.document.querySelector<HTMLElement>('[role=alert]')!.textContent ?? 'SVG export failed');
  assert.equal(new URL(h.uploadCall()!.url, h.dom.window.location.href).pathname, '/export/view');
  const parsed = new h.dom.window.DOMParser().parseFromString(Buffer.from(h.files[0]!.base64, 'base64').toString('utf8'), 'image/svg+xml');
  assert.equal(parsed.documentElement.localName, 'svg', parsed.documentElement.textContent ?? 'Invalid SVG');
  const text = [...parsed.querySelectorAll('text')].map(node => node.textContent).join(' ');
  assert.ok(text.includes('Theme & variation 🎵'), text); assert.ok(text.includes('Test composer'), text); assert.ok(text.includes('été'), text);
  assert.equal(h.editor.documentView().xml, original);
  (h.dom.window as unknown as { LiveSmithScoreFiles: { receive(value: unknown): void } }).LiveSmithScoreFiles.receive({ id: h.files[0]!.id, status: 'saved' });
});

test('canonical export cancellation releases the shared export lock', async () => {
  const controller = new AbortController(); controller.abort();
  await assert.rejects(createMusicXmlScoreFile(annotatedScore, 'musicxml', 'Source', controller.signal), { name: 'AbortError' });
  const file = await createMusicXmlScoreFile(annotatedScore, 'musicxml', 'Source'); assert.equal(new TextDecoder().decode(file.bytes), annotatedScore);
});

test('Link reviews existing edits, sends exact confirmation and turns off while input is pending', async t => {
  const h = await harness(t);
  const source = { clipName: 'Phrase', trackName: 'Lead', location: { kind: 'session' as const, trackIndex: 0, slotIndex: 0 } };
  const live = { linked: false, canChoose: true, canLink: true, canReadSource: true, canCaptureSource: true, source };
  h.socket.receive({ state: h.state({ live: { ...live, status: 'offline' } }) });
  h.button('Linked editing').click(); const enable = await h.next('live_enable');
  assert.deepEqual(enable.params, { draftId: 'first', expectedRevision: 0 });
  h.reply(enable, h.state({ live: { ...live, status: 'review',
    preview: { purpose: 'notes', token: 'review-token', revision: 0, previews: [{ kind: 'midi-notes', actionIndex: 0, status: 'proposed', targetLabel: 'Phrase', range: { coordinate: 'clip-beats', start: -0.25, end: 4 },
      before: { notes: [{ pitch: 60, startTime: -0.25, duration: 1 }], totalNoteCount: 1, omittedNoteCount: 0 },
      after: { notes: [{ pitch: 62, startTime: -0.25, duration: 1 }], totalNoteCount: 1, omittedNoteCount: 0 } }] } } }));
  await wait(() => !h.button('Sync current changes').closest<HTMLElement>('[hidden]'));
  assert.equal(h.button('Linked editing').getAttribute('aria-pressed'), 'false');
  h.button('Sync current changes').click(); const confirm = await h.next('live_confirm');
  assert.deepEqual(confirm.params, { draftId: 'first', expectedRevision: 0, token: 'review-token' });
  h.reply(confirm, h.state({ live: { ...live, status: 'pending', linked: true } }));
  await h.clickNote('melody'); h.field<HTMLSelectElement>('pitch').value = 'F'; h.field('pitch').dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  h.dom.window.document.querySelector<HTMLFormElement>('.score-note-properties')!.dispatchEvent(new h.dom.window.Event('submit', { bubbles: true, cancelable: true }));
  const edit = await h.next('edit');
  h.button('Linked editing').click(); const off = await h.next('live_off');
  assert.deepEqual(off.params, { draftId: 'first' });
  h.reply(off, h.state({ live: { ...live, status: 'offline' } })); h.reply(edit);
});

test('a readable source with a missing target permits checking and rereading while Link is disabled', async t => {
  const h = await harness(t);
  const source = { clipName: 'Phrase', trackName: 'Lead', location: { kind: 'session' as const, trackIndex: 0, slotIndex: 0 } };
  const live = { status: 'unconfirmed' as const, linked: false, canChoose: true, canLink: false, canReadSource: true, canCaptureSource: true, source };
  h.socket.receive({ state: h.state({ live }) });
  assert.equal(h.button('Linked editing').disabled, true);
  assert.equal(h.button('Check Live result').disabled, false);
  h.button('Check Live result').click(); const check = await h.next('live_recheck');
  assert.deepEqual(check.params, { draftId: 'first' }); h.reply(check, h.state({ live: { ...live, status: 'offline' } }));
  h.button('Live').click(); assert.equal(h.button('Read Clip again').hidden, false);
  h.button('Read Clip again').click(); const reload = await h.next('live_reload');
  assert.deepEqual(reload.params, { draftId: 'first', expectedRevision: 0 }); h.reply(reload);
});

test('Set tempo and locator review use their own confirmation and cancellation without changing Linked editing', async t => {
  const h = await harness(t);
  const source = { clipName: 'Phrase', trackName: 'Lead', location: { kind: 'arrangement' as const, trackIndex: 0, clipIndex: 0 } };
  const live = { status: 'synced' as const, linked: true, canChoose: true, canLink: true, canSetTempo: true, setTempo: 96, canSyncLocators: true, source };
  h.socket.receive({ state: h.state({ live }) });
  h.button('Live').click(); h.button('Set Live tempo…').click();
  const bpm = h.field<HTMLInputElement>('live-tempo'); assert.equal(bpm.value, '96'); bpm.value = '112';
  bpm.closest('form')!.dispatchEvent(new h.dom.window.Event('submit', { bubbles: true, cancelable: true }));
  const set = await h.next('live_set_tempo'); assert.deepEqual(set.params, { draftId: 'first', expectedRevision: 0, bpm: 112 });
  h.reply(set, h.state({ live: { ...live, status: 'review', preview: { purpose: 'tempo', token: 'tempo-review', revision: 0, actions: [{ type: 'set_tempo', tempo: 112 }], previews: [] } } }));
  const review = () => h.dom.window.document.querySelector<HTMLElement>('.score-live-review')!;
  await wait(() => !review().closest('[hidden]') && !review().querySelector<HTMLButtonElement>('[data-text=Cancel]')!.disabled);
  assert.ok(review().textContent!.includes('112'));
  review().querySelector<HTMLButtonElement>('[data-text=Cancel]')!.click(); const cancel = await h.next('live_cancel_project');
  assert.deepEqual(cancel.params, { draftId: 'first', expectedRevision: 0, token: 'tempo-review' }); h.reply(cancel, h.state({ live }));
  await wait(() => !h.button('Live').disabled); assert.equal(h.button('Linked editing').getAttribute('aria-pressed'), 'true');
  h.button('Sync sections to Live').click(); const prepare = await h.next('live_sync_locators');
  const actions = Array.from({ length: 66 }, (_, i) => ({ type: 'create_cue_point' as const, name: `Section ${i + 1}`, timeBeat: i * 4 }));
  h.reply(prepare, h.state({ live: { ...live, status: 'review', preview: { purpose: 'locators', token: 'cue-review', revision: 0, actions, previews: [] } } }));
  await wait(() => !review().closest('[hidden]') && review().querySelector<HTMLButtonElement>('[data-text="Apply to Live"]')?.disabled === false);
  assert.ok(review().textContent!.includes('Section 66'));
  review().querySelector<HTMLButtonElement>('[data-text="Apply to Live"]')!.click(); const confirm = await h.next('live_confirm_project');
  assert.deepEqual(confirm.params, { draftId: 'first', expectedRevision: 0, token: 'cue-review' }); h.reply(confirm, h.state({ live }));
  await wait(() => !h.button('Live').disabled);
  assert.equal(h.requests.some(request => request.method === 'live_confirm' || request.method === 'live_off'), false);
});

test('Live publication uses the visible part layout and the shared project review', async t => {
  const h = await harness(t), editor = await createScoreOwnerEditor(createScoreDocument({title:'Duo',parts:[{id:'A',name:'Violin',presetId: 'treble-staff'},{id:'B',name:'Cello',presetId: 'bass-staff'}],measures:2,meter:{beats:4,beatType:4}}));
  await editor.apply([{type:'set-layout',layout:{id:'cello',name:'Cello',partIds:['B']}}],0);
  const live = {status:'offline' as const,linked:false,canChoose:true,canPublish:true,canSetTempo:true,setTempo:120};
  const state = h.state({workspace:scoreWorkspaceState(editor),live,uiLanguage:'zh-CN'}); state.draft.revision=1;
  h.socket.receive({state});
  await wait(()=>!!h.dom.window.document.querySelector('[data-layout-id="cello"]'));
  h.dom.window.document.querySelector<HTMLButtonElement>('[data-layout-id="cello"]')!.click();
  const layoutRead = await h.next('source_view');
  assert.deepEqual(layoutRead.params, { draftId: 'first', expectedRevision: 1, layoutId: 'cello' });
  h.reply(layoutRead, { ...state, workspace: scoreWorkspaceState(editor, undefined, undefined, 'cello') });
  h.button('Send to Live…').click();
  await wait(()=>!!h.field('publish-start-beat') && !h.field('publish-start-beat').closest('[hidden]'));
  const checks=[...h.dom.window.document.querySelectorAll<HTMLInputElement>('[name=publish-part]')];
  assert.deepEqual(checks.map(input=>input.value),['B']);
  h.field<HTMLInputElement>('publish-start-beat').value='16'; h.field<HTMLInputElement>('publish-tempo').click();
  h.button('Create MIDI tracks').click();
  const prepare=await h.next('live_publish_prepare');
  assert.deepEqual(prepare.params,{draftId:'first',expectedRevision:1,layoutId:'cello',partIds:['B'],startBeat:16,syncTempo:true});
  const review=h.state({...state,sequence:state.sequence+1,live:{...live,status:'review',preview:{purpose:'publish',token:'publish-review',revision:1,previews:[],actions:[
    {type:'create_midi_track',name:'Cello',ref:'cello'},
    {type:'create_midi_clip',trackRef:'cello',name:'Duo',startBeat:16,durationBeats:8,notes:[]},
    {type:'set_tempo',tempo:105},
  ]}}});
  h.reply(prepare,review);
  await wait(()=>!h.button('Apply to Live').disabled && !h.button('Apply to Live').closest('[hidden]'));
  assert.equal(h.button('Apply to Live').textContent,'应用到 Live');
  assert.match(h.dom.window.document.querySelector('.score-set-preview')!.textContent!, /16–24.*Duo.*Cello.*0 个音符.*105 BPM/);
  h.button('Apply to Live').click(); const confirm=await h.next('live_confirm_project');
  assert.deepEqual(confirm.params,{draftId:'first',expectedRevision:1,token:'publish-review'});
  h.reply(confirm,h.state({...state,sequence:review.sequence+1,live:{...live,canCaptureSource:true,canReadSource:true,canLink:true,sources:[{targetId:'published-B',partId:'B',trackName:'Cello',clipName:'Duo',projectBeat:16,available:true,canRefresh:false}]}}));
  await wait(()=>!h.button('Live').disabled);
  assert.equal(h.button('Read Clip again').hidden,false); assert.equal(h.button('Capture as new score').hidden,false);
  assert.equal(h.button('Linked editing').disabled,false);
  h.button('Capture as new score').click(); const capture=await h.next('live_capture_new');
  assert.deepEqual(capture.params,{draftId:'first',expectedRevision:1,targetId:'published-B'}); h.reply(capture);
});

test('Live publication freezes the source view and cancels without a creation command',async t=>{
  const h=await harness(t), source=importScoreDocument(annotatedScore);
  const initial=h.state({live:{status:'offline',linked:false,canChoose:true,canPublish:true},workspace:{...h.state().workspace,sources:[{id:'source-one',title:'Original'}]}});
  h.socket.receive({state:initial});
  const picker=h.field<HTMLSelectElement>('score-source'); picker.value='source-one';picker.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
  const fetch=await h.next('source_view'); h.reply(fetch,h.state({workspace:{document:scoreDocumentView(source),canUndo:false,canRedo:false,sourceId:'source-one'}}));
  await wait(()=>!h.button('Note input').disabled);
  h.button('Send to Live…').click(); await wait(()=>!h.field('publish-start-beat').closest('[hidden]'));
  const form=h.field('publish-start-beat').closest('form')!;
  const choices=[...form.querySelectorAll<HTMLInputElement>('[name=publish-part]')];
  choices.forEach(choice=>choice.click()); assert.equal(h.button('Create MIDI tracks').disabled,true);
  choices[0]!.click(); h.button('Create MIDI tracks').click();
  const prepare=await h.next('live_publish_prepare');
  assert.deepEqual(prepare.params,{draftId:'first',expectedRevision:0,sourceId:'source-one',partIds:[choices[0]!.value],startBeat:0,syncTempo:false});
  h.reply(prepare,h.state({live:{status:'review',linked:false,canChoose:true,canPublish:true,preview:{purpose:'publish',token:'cancel-publication',revision:0,previews:[],actions:[]}}}));
  await wait(()=>!h.button('Cancel').closest('[hidden]')); h.button('Cancel').click();
  const cancel=await h.next('live_cancel_project');assert.deepEqual(cancel.params,{draftId:'first',expectedRevision:0,token:'cancel-publication'});h.reply(cancel);
  assert.equal(h.requests.some(request=>request.method==='live_confirm_project'),false);
});

test('Session publication selects one part and the precise empty slot for shared review', async t => {
  const h = await harness(t);
  const editor = await createScoreOwnerEditor(createScoreDocument({
    title: 'Duo', parts: [{ id: 'P1', name: ' Violin ', presetId: 'treble-staff' }, { id: 'P2', name: ' ', presetId: 'bass-staff' }],
    measures: 2, meter: { beats: 4, beatType: 4 },
  }));
  const live = { status: 'offline' as const, linked: false, canChoose: true, canPublish: true };
  const state = () => h.state({ workspace: scoreWorkspaceState(editor), live, uiLanguage: 'zh-CN' });
  h.socket.receive({ state: state() });
  h.button('Send to Live…').click();
  const destination = h.field<HTMLSelectElement>('publish-destination');
  assert.ok(destination);
  await wait(() => !destination.closest('[hidden]'));
  const change = (field: HTMLSelectElement, value: string) => {
    field.value = value;
    field.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  };
  assert.equal(destination.value, 'new-tracks');
  const startBeat = h.field<HTMLInputElement>('publish-start-beat'), tempo = h.field<HTMLInputElement>('publish-tempo');
  const newTrackParts = [...h.dom.window.document.querySelectorAll<HTMLInputElement>('[name=publish-part]')];
  assert.deepEqual(newTrackParts.filter(part => part.checked).map(part => part.value), ['P1', 'P2']);
  startBeat.value = '12'; tempo.click();
  assert.equal(h.requests.length, 1);

  change(destination, 'session');
  const request = await h.next('live_publish_slots');
  assert.deepEqual(request.params, { draftId: 'first', expectedRevision: 0 });
  const slot = h.field<HTMLSelectElement>('publish-slot'), part = h.field<HTMLSelectElement>('publish-session-part');
  assert.equal(slot.value, '');
  assert.equal(slot.disabled, true);
  assert.equal(h.button('Create Session Clip').disabled, true);
  assert.equal(startBeat.disabled, true); assert.ok(startBeat.closest('[hidden]'));
  assert.equal(tempo.disabled, true); assert.ok(tempo.closest('[hidden]'));
  assert.ok(newTrackParts.every(choice => choice.closest('[hidden]') && choice.matches(':disabled')));
  assert.deepEqual([...part.options].map(option => option.textContent), ['Violin', 'P2']);
  const choices = [
    { token: 'first-slot', trackIndex: 0, trackName: 'Strings', slotIndex: 2, sceneName: 'Verse' },
    { token: 'second-slot', trackIndex: 1, trackName: 'Strings', slotIndex: 2, sceneName: 'Verse' },
    { token: 'later-scene', trackIndex: 1, trackName: 'Strings', slotIndex: 3, sceneName: 'Verse' },
  ];
  h.reply(request, { ...state(), publicationSlots: choices });
  await wait(() => !slot.disabled);
  assert.equal(slot.value, '');
  assert.equal(h.button('Create Session Clip').disabled, true);
  assert.deepEqual([...slot.options].slice(1).map(option => option.textContent),
    ['轨道 1 Strings · 场景 3 Verse', '轨道 2 Strings · 场景 3 Verse', '轨道 2 Strings · 场景 4 Verse']);
  change(part, 'P2');
  change(slot, 'second-slot');
  h.button('Create Session Clip').click();
  const prepare = await h.next('live_publish_prepare');
  assert.deepEqual(prepare.params, {
    draftId: 'first', expectedRevision: 0, layoutId: 'full-score', partIds: ['P2'],
    destination: { kind: 'session', token: 'second-slot' },
  });

  const review = {
    ...live, status: 'review' as const, preview: {
      purpose: 'publish' as const, token: 'session-review', revision: 0, previews: [],
      actions: [{ type: 'create_session_midi_clip' as const, slotIndex: 2, requireEmpty: true, name: 'P2', durationBeats: 8,
        notes: [{ pitch: 60, startTime: 0, duration: 1, velocity: 96 }] }],
      sessionDestination: { trackIndex: 1, trackName: 'Strings', sceneName: 'Verse' },
    },
  };
  h.reply(prepare, { ...state(), live: review });
  const apply = h.button('Apply to Live');
  await wait(() => !apply.disabled && !apply.closest('[hidden]'));
  assert.match(h.dom.window.document.querySelector('.score-set-preview')!.textContent!,
    /P2.*轨道 2 Strings.*场景 3 Verse.*空 Session 槽位.*8 拍.*1 个音符/);
  apply.click();
  const confirm = await h.next('live_confirm_project');
  assert.deepEqual(confirm.params, { draftId: 'first', expectedRevision: 0, token: 'session-review' });
  const lastResult = { revision: 0, status: 'partial' as const, targets: [] };
  h.reply(confirm, { ...state(), live: { ...live, lastResult } });
  const status = h.dom.window.document.querySelector<HTMLElement>('.score-live-state')!;
  await wait(() => !h.button('Live').disabled);
  assert.equal(status.hidden, false);
  assert.equal(status.textContent, 'Live Clip 发布未完成，请在 Live 中检查 Clip。');
  assert.equal(h.button('Linked editing').disabled, true);
  h.button('Send to Live…').click();
  await wait(() => !destination.closest('[hidden]'));
  assert.equal(destination.value, 'new-tracks');
  assert.equal(startBeat.value, '0');
  assert.equal(tempo.checked, false);
});

for (const uiLanguage of ['en', 'zh-CN'] as const) {
  test(`Session publication keeps a dismissed review out of the new destination form (${uiLanguage})`, async t => {
    const h = await harness(t), document = h.dom.window.document;
    const live = { status: 'offline' as const, linked: false, canChoose: true, canPublish: true };
    const state = () => h.state({ live, uiLanguage });
    const slots = [
      { token: 'slot-A', trackIndex: 0, trackName: 'Duet', slotIndex: 0, sceneName: 'Intro' },
      { token: 'slot-B', trackIndex: 1, trackName: 'Duet', slotIndex: 1, sceneName: 'Outro' },
    ];
    const review = (target: 'A' | 'B') => {
      const { trackIndex, trackName, slotIndex, sceneName } = slots[target === 'A' ? 0 : 1]!;
      return h.state({ uiLanguage, live: { ...live, status: 'review', preview: {
        purpose: 'publish', token: `review-for-${target}`, revision: 0, previews: [],
        actions: [{ type: 'create_session_midi_clip', requireEmpty: true, name: 'Melody', slotIndex, durationBeats: 4, notes: [] }],
        sessionDestination: { trackIndex, trackName, sceneName },
      } } });
    };
    h.socket.receive({ state: state() });
    const panel = document.querySelector<HTMLElement>('#scoreFilePanel')!;
    const close = panel.querySelector<HTMLButtonElement>(`button[aria-label="${uiLanguage === 'en' ? 'Close' : '关闭'}"]`)!;
    const reviewPanel = panel.querySelector<HTMLElement>('.score-live-review')!;
    const apply = reviewPanel.querySelector<HTMLButtonElement>('[data-text="Sync current changes"]')!;
    const cancel = reviewPanel.querySelector<HTMLButtonElement>('[data-text="Continue offline"]')!;
    const destination = h.field<HTMLSelectElement>('publish-destination'), slot = h.field<HTMLSelectElement>('publish-slot');
    const change = (field: HTMLSelectElement, value: string) => {
      field.value = value;
      field.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
    };
    const menu = (label: string) => {
      h.button('Live').click();
      const item = h.button(label);
      assert.ok(!item.closest('[hidden]'));
      item.click();
    };
    const openPublication = async () => {
      menu('Send to Live…');
      await wait(() => !destination.closest('[hidden]'));
      change(destination, 'session');
      return h.next('live_publish_slots');
    };
    const chooseSlot = async (token: string) => {
      await wait(() => !slot.disabled);
      change(slot, token);
    };

    h.reply(await openPublication(), { ...state(), publicationSlots: slots });
    await chooseSlot('slot-A');
    h.button('Create Session Clip').click();
    const first = await h.next('live_publish_prepare');
    assert.deepEqual(first.params.destination, { kind: 'session', token: 'slot-A' });
    h.reply(first, review('A'));
    await wait(() => !apply.closest('[hidden]') && !apply.disabled);
    assert.match(reviewPanel.textContent!, /1 Duet.*1 Intro/);
    close.click();
    assert.equal(panel.hidden, true);
    assert.equal(document.activeElement, h.button('Live'));
    assert.equal(h.requests.length, 3);

    const read = await openPublication();
    h.socket.receive({ state: review('A') });
    h.reply(read, { ...review('A'), publicationSlots: slots });
    await chooseSlot('slot-B');
    assert.ok(apply.closest('[hidden]'));
    assert.ok(cancel.closest('[hidden]'));
    assert.equal(apply.disabled, true);
    assert.equal(cancel.disabled, true);
    assert.ok(!h.button('Create Session Clip').disabled);
    apply.click(); cancel.click();
    assert.equal(h.requests.length, 4);

    menu('Review changes');
    assert.ok(!apply.closest('[hidden]'));
    assert.equal(apply.disabled, false);
    assert.match(reviewPanel.textContent!, /1 Duet.*1 Intro/);
    close.click();

    const refreshed = { ...slots[1]!, token: 'refreshed-slot-B' };
    h.reply(await openPublication(), { ...review('A'), publicationSlots: [refreshed] });
    await chooseSlot(refreshed.token);
    assert.ok(apply.closest('[hidden]'));
    h.button('Create Session Clip').click();
    const second = await h.next('live_publish_prepare');
    assert.deepEqual(second.params, { ...first.params, destination: { kind: 'session', token: refreshed.token } });
    h.reply(second, review('B'));
    await wait(() => !apply.closest('[hidden]') && !apply.disabled);
    assert.match(reviewPanel.textContent!, /2 Duet.*2 Outro/);
    apply.click();
    const confirmation = await h.next('live_confirm_project');
    assert.deepEqual(confirmation.params, { draftId: 'first', expectedRevision: 0, token: 'review-for-B' });
    h.reply(confirmation, state());
    await wait(() => panel.hidden);
    assert.deepEqual(h.requests.filter(request => request.method === 'live_confirm_project'), [confirmation]);
  });
}

test('Session slot replies stay with their publication form, revision and score view', async t => {
  const h = await harness(t);
  const editor = await createScoreOwnerEditor(createScoreDocument({
    title: 'Duo', parts: [{ id: 'P1', name: 'Violin', presetId: 'treble-staff' }, { id: 'P2', name: 'Cello', presetId: 'bass-staff' }],
    measures: 2, meter: { beats: 4, beatType: 4 },
  }));
  await editor.apply([{ type: 'set-layout', layout: { id: 'cello', name: 'Cello', partIds: ['P2'] } }], 0);
  const live = { status: 'offline' as const, linked: false, canChoose: true, canPublish: true };
  const state = () => h.state({ workspace: scoreWorkspaceState(editor), live });
  h.socket.receive({ state: state() });
  const destination = h.field<HTMLSelectElement>('publish-destination');
  const slot = h.field<HTMLSelectElement>('publish-slot'), part = h.field<HTMLSelectElement>('publish-session-part');
  assert.ok(destination);
  const change = (value: string) => {
    destination.value = value;
    destination.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  };
  h.button('Send to Live…').click();
  await wait(() => !destination.closest('[hidden]'));
  change('session');
  const outOfMode = await h.next('live_publish_slots');
  change('new-tracks');
  assert.ok(slot.closest('[hidden]')); assert.equal(slot.disabled, true);
  assert.equal(h.field<HTMLInputElement>('publish-start-beat').disabled, false);
  change('session');
  const current = await h.next('live_publish_slots');
  const obsoleteSlot = { token: 'stale', trackIndex: 1, trackName: 'Old track', slotIndex: 0, sceneName: '' };
  h.reply(outOfMode, { ...state(), publicationSlots: [obsoleteSlot] });
  await Promise.resolve();
  assert.equal(slot.value, ''); assert.equal(slot.disabled, true);
  h.reply(current, { ...state(), publicationSlots: [] });
  await wait(() => slot.selectedOptions[0]?.textContent === 'No empty Session slots');
  assert.equal(h.button('Create Session Clip').disabled, true);
  change('new-tracks');
  assert.equal(h.button('Create MIDI tracks').disabled, false);

  change('session');
  const outOfLayout = await h.next('live_publish_slots');
  h.dom.window.document.querySelector<HTMLButtonElement>('[data-layout-id="cello"]')!.click();
  const layoutRead = await h.next('source_view');
  assert.deepEqual(layoutRead.params, { draftId: 'first', expectedRevision: 1, layoutId: 'cello' });
  h.reply(outOfLayout, { ...state(), publicationSlots: [obsoleteSlot] });
  h.reply(layoutRead, { ...state(), workspace: scoreWorkspaceState(editor, undefined, undefined, 'cello') });
  await wait(() => !!destination.closest('[hidden]'));

  h.button('Send to Live…').click();
  await wait(() => !destination.closest('[hidden]'));
  change('session');
  const outOfDraft = await h.next('live_publish_slots');
  assert.deepEqual([...part.options].map(option => option.value), ['P2']);
  const nextDraft = state(); nextDraft.draft = { ...nextDraft.drafts[1]!, revision: 1 };
  h.socket.receive({ state: nextDraft });
  h.reply(outOfDraft, { ...state(), publicationSlots: [obsoleteSlot] });
  await Promise.resolve();
  assert.ok(destination.closest('[hidden]'));
  h.button('Send to Live…').click();
  await wait(() => !destination.closest('[hidden]'));
  change('session');
  const outOfRevision = await h.next('live_publish_slots');
  assert.deepEqual(outOfRevision.params, { draftId: 'second', expectedRevision: 1 });
  assert.equal(slot.value, ''); assert.equal(slot.disabled, true);
  await editor.apply([{ type: 'set-layout', layout: { id: 'violin', name: 'Violin', partIds: ['P1'] } }], 1);
  h.socket.receive({ state: { ...state(), draft: { ...nextDraft.draft, revision: 2 } } });
  h.reply(outOfRevision, { ...nextDraft, sequence: state().sequence, publicationSlots: [obsoleteSlot] });
  await Promise.resolve();
  assert.ok(destination.closest('[hidden]'));
  h.button('Send to Live…').click();
  await wait(() => !destination.closest('[hidden]'));
  change('session');
  assert.deepEqual((await h.next('live_publish_slots')).params, { draftId: 'second', expectedRevision: 2 });
});

test('Session publication retries with fresh slots and cancels the review from a source view', async t => {
  const h = await harness(t), source = importScoreDocument(annotatedScore);
  const live = { status: 'offline' as const, linked: false, canChoose: true, canPublish: true };
  const state = () => h.state({ live, workspace: { ...h.state().workspace, sources: [{ id: 'source-one', title: 'Original' }] } });
  h.socket.receive({ state: state() });
  const change = (field: HTMLSelectElement, value: string) => {
    field.value = value;
    field.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  };
  const destination = h.field<HTMLSelectElement>('publish-destination'), slot = h.field<HTMLSelectElement>('publish-slot');
  const sourcePicker = h.field<HTMLSelectElement>('score-source');
  h.button('Send to Live…').click();
  await wait(() => !destination.closest('[hidden]'));
  change(destination, 'session');
  const obsolete = await h.next('live_publish_slots');
  change(sourcePicker, 'source-one');
  const sourceView = await h.next('source_view');
  h.reply(sourceView, { ...state(), workspace: { document: scoreDocumentView(source), canUndo: false, canRedo: false, sourceId: 'source-one' } });
  const choice = { token: 'expired-slot', trackIndex: 0, trackName: 'Lead', slotIndex: 1, sceneName: 'Chorus' };
  h.reply(obsolete, { ...state(), publicationSlots: [choice] });
  await wait(() => !!destination.closest('[hidden]') && !h.button('Note input').disabled);

  h.button('Send to Live…').click();
  await wait(() => !destination.closest('[hidden]'));
  change(destination, 'session');
  const read = await h.next('live_publish_slots');
  h.reply(read, { ...state(), publicationSlots: [choice] });
  await wait(() => !slot.disabled);
  change(slot, choice.token);
  h.button('Create Session Clip').click();
  const prepare = await h.next('live_publish_prepare');
  assert.deepEqual(prepare.params, { draftId: 'first', expectedRevision: 0, sourceId: 'source-one',
    partIds: [h.field<HTMLSelectElement>('publish-session-part').value], destination: { kind: 'session', token: choice.token } });

  const expired = 'Choose a current empty Session slot.';
  h.socket.receive({ id: prepare.id, error: { source: expired, values: {} }, state: state() });
  const refresh = await h.next('live_publish_slots');
  assert.deepEqual(refresh.params, read.params);
  assert.equal(slot.value, '');
  assert.equal(slot.disabled, true);
  const error = slot.form!.querySelector<HTMLElement>('[role=alert]:not([hidden])');
  assert.equal(error?.textContent, expired);
  h.socket.receive({ id: refresh.id, error: { source: 'The score could not be updated. Try again.', values: {} }, state: state() });
  await wait(() => slot.selectedOptions[0]?.textContent === expired);
  assert.equal(error?.textContent, expired);
  assert.equal(slot.disabled, true);
  change(destination, 'new-tracks'); change(destination, 'session');
  const readAgain = await h.next('live_publish_slots');
  const fresh = { ...choice, token: 'fresh-slot' };
  h.reply(readAgain, { ...state(), publicationSlots: [fresh] });
  await wait(() => !slot.disabled);
  assert.equal(error?.hidden, true);
  assert.deepEqual([...slot.options].map(option => option.value), ['', fresh.token]);
  assert.equal(h.button('Create Session Clip').disabled, true);
  change(slot, fresh.token);
  h.button('Create Session Clip').click();
  const retry = await h.next('live_publish_prepare');
  assert.deepEqual(retry.params, { ...prepare.params, destination: { kind: 'session', token: fresh.token } });
  h.reply(retry, { ...state(), live: { ...live, status: 'review', preview: {
    purpose: 'publish', token: 'session-review', revision: 0, previews: [],
    actions: [{ type: 'create_session_midi_clip', slotIndex: 1, requireEmpty: true, name: 'Lead', durationBeats: 4, notes: [] }],
    sessionDestination: { trackIndex: 0, trackName: 'Lead', sceneName: 'Chorus' },
  } } });
  const cancel = h.dom.window.document.querySelector<HTMLButtonElement>('.score-live-review [data-text="Cancel"]')!;
  await wait(() => !cancel.disabled && !cancel.closest('[hidden]'));
  assert.match(h.dom.window.document.querySelector('.score-set-preview')!.textContent!,
    /Lead.*Track 1 Lead.*Scene 2 Chorus.*empty Session slot.*4 beats.*0 notes/);
  cancel.click();
  const request = await h.next('live_cancel_project');
  assert.deepEqual(request.params, { draftId: 'first', expectedRevision: 0, token: 'session-review' });
  h.reply(request, state());
  await wait(() => !!cancel.closest('[hidden]'));
  assert.equal(h.requests.some(request => request.method === 'live_confirm_project'), false);
});

test('Live source commands distinguish several targets from the same document',async t=>{
  const h=await harness(t);
  const live={status:'offline' as const,linked:false,canChoose:true,canReadSource:true,canCaptureSource:true,sources:[
    {targetId:'captured',sourceId:'shared',partId:'P1',trackName:'Original',clipName:'Captured',projectBeat:0,available:true,canRefresh:true},
    {targetId:'published',sourceId:'shared',partId:'P2',trackName:'Copy',clipName:'Published',projectBeat:0,available:true,canRefresh:false},
  ]};
  h.socket.receive({state:h.state({live})});
  h.button('Read Clip again').click();
  await wait(()=>!h.field('live-source').closest('[hidden]'));
  const selected=h.field<HTMLSelectElement>('live-source');
  assert.deepEqual([...selected.options].map(o=>o.textContent),['Original · Captured · P1','Copy · Published · P2']);
  selected.value='published'; selected.closest('form')!.requestSubmit();
  const reload=await h.next('live_reload');
  assert.deepEqual(reload.params,{draftId:'first',expectedRevision:0,targetId:'published'});h.reply(reload,h.state({live}));
  await wait(()=>!h.button('Live').disabled); h.button('Capture as new score').click();
  await wait(()=>!h.field('live-source').closest('[hidden]'));
  const picker=h.field<HTMLSelectElement>('live-source'); assert.deepEqual([...picker.options].map(option=>option.value),['captured','published']);
  picker.value='published';picker.closest('form')!.dispatchEvent(new h.dom.window.Event('submit',{bubbles:true,cancelable:true}));
  const capture=await h.next('live_capture_new');assert.deepEqual(capture.params,{draftId:'first',expectedRevision:0,targetId:'published'});h.reply(capture);
});

test('multi-source refresh and new capture keep the chosen source and exact draft revision', async t => {
  const h = await harness(t);
  const live = { status: 'offline' as const, linked: false, canChoose: true, canReadSource: true, canCaptureSource: true, sources: ['one', 'two'].map((sourceId, i) => ({ targetId: sourceId, sourceId, partId: 'P1', canRefresh: true, trackName: `Track ${i + 1}`, clipName: `Clip ${i + 1}`, projectBeat: i * 4, available: true })) };
  h.socket.receive({ state: h.state({ live }) });
  h.button('Live').click();
  assert.equal(h.button('Read Clip again').closest('[hidden]'), null);
  h.button('Read Clip again').click(); await wait(() => !!h.field('live-source') && !h.field('live-source').closest('[hidden]'));
  const source = h.field<HTMLSelectElement>('live-source'); source.value = 'two';
  source.closest('form')!.dispatchEvent(new h.dom.window.Event('submit', { bubbles: true, cancelable: true }));
  const reload = await h.next('live_reload'); assert.deepEqual(reload.params, { draftId: 'first', expectedRevision: 0, targetId: 'two' }); h.reply(reload, h.state({ live }));
  await wait(() => !h.button('Live').disabled); h.button('Live').click();
  assert.equal(h.button('Capture as new score').closest('[hidden]'), null);
  h.button('Capture as new score').click();
  await wait(() => !source.closest('[hidden]')); source.value = 'one'; source.closest('form')!.dispatchEvent(new h.dom.window.Event('submit', { bubbles: true, cancelable: true }));
  const capture = await h.next('live_capture_new'); assert.deepEqual(capture.params, { draftId: 'first', expectedRevision: 0, targetId: 'one' }); h.reply(capture, h.state({ live }));
});

test('Live source context opens its local meter without overwriting project timing', async t => {
  const h = await harness(t), editor = await createScoreOwnerEditor(createScoreDocument({ title: 'Context', parts: [{ id: 'P1', name: 'Lead', presetId: 'treble-staff' }], measures: 2, meter: { beats: 4, beatType: 4 } }));
  await editor.apply([{ type: 'set-project-meter', at: '0', groups: [{ beats: 3, beatType: 4 }] }], 0);
  const sourceId = editor.projectSources![0]!.id;
  const context = { startTime: 8, endTime: 16, startMarker: 0, endMarker: 8, loopStart: 0, loopEnd: 4, looping: true, sceneMeter: { beats: 4, beatType: 4 }, setTempo: 96 };
  const live = { status: 'offline' as const, linked: false, canChoose: true, canReadSource: true, canCaptureSource: true, canSetTempo: true, setTempo: 96,
    sources: [{ targetId: 'captured', sourceId, trackName: 'Lead', clipName: 'Theme', projectBeat: 0, available: true, location: { kind: 'session' as const, trackIndex: 0, slotIndex: 2 }, context }] };
  const state = () => h.state({ workspace: scoreWorkspaceState(editor), live }); h.socket.receive({ state: state() });
  const sourceButton = () => h.dom.window.document.querySelector<HTMLButtonElement>(`[data-source-meter="${sourceId}"]`)!;
  await wait(() => !!sourceButton() && !sourceButton().disabled); sourceButton().click();
  const read = await h.next('source_view'); assert.equal(read.params.sourceId, sourceId);
  h.reply(read, { ...state(), workspace: scoreWorkspaceState(editor, sourceId) });
  await wait(() => Boolean(h.field('declaration-beats')));
  assert.equal(h.field<HTMLInputElement>('declaration-beats').value, '4');
  h.field<HTMLInputElement>('declaration-beats').value = '5'; h.button('Apply annotation').click();
  const edit = await h.next('edit'); assert.equal(edit.params.sourceId, sourceId);
  const result = await editor.apply(edit.params.edits as Parameters<typeof editor.apply>[0], editor.snapshot().revision, { sourceId });
  h.reply(edit, { ...state(), workspace: scoreWorkspaceState(editor, sourceId), edit: { selection: [], ...(result.declarationSelection ? { declarationSelection: result.declarationSelection } : {}) } });
  const local = inspectScoreDocument(editor.documentView(sourceId));
  const meter = local.declarations.find(value => value.kind === 'time-signature')!;
  assert.ok(meter.kind === 'time-signature'); assert.equal(meter.value!.groups[0]!.beats, 5);
  assert.equal(editor.timing!.meter![0]!.groups[0]!.beats, 3);
});

for (const linked of [true, false]) test(`Link can stop ${linked ? 'a retained grant after save failure' : 'an outstanding preview'} when the target is unavailable`, async t => {
  const h = await harness(t);
  const source = { clipName: 'Phrase', trackName: 'Lead', location: { kind: 'session' as const, trackIndex: 0, slotIndex: 0 } };
  const live = { status: linked ? 'synced' as const : 'review' as const, linked, canChoose: true, canLink: false, canReadSource: true, canCaptureSource: true, source,
    ...(!linked ? { preview: { purpose: 'notes' as const, token: 'review-token', revision: 0, previews: [] } } : {}) };
  h.socket.receive({ state: h.state({ saveState: 'unsaved', live }) });
  assert.equal(h.button('Linked editing').getAttribute('aria-pressed'), String(linked));
  assert.equal(h.button('Linked editing').disabled, false);
  h.button('Linked editing').click(); const off = await h.next('live_off');
  assert.deepEqual(off.params, { draftId: 'first' });
  h.reply(off, h.state({ saveState: 'unsaved', live: { linked: false, status: 'offline', canChoose: true, canLink: false, canReadSource: true, canCaptureSource: true, source } }));
  await wait(() => h.button('Linked editing').disabled);
  assert.equal(h.button('Linked editing').getAttribute('aria-pressed'), 'false');
});

test('Live picker distinguishes identical names by location and follows Chinese controls', async t => {
  const h = await harness(t);
  h.socket.receive({ state: h.state({ uiLanguage: 'zh-CN', live: { status: 'offline', linked: false, canChoose: true } }) });
  h.button('Live').click(); h.button('Read Live Clip').click(); const list = await h.next('live_list');
  h.reply(list, { ...h.state({ uiLanguage: 'zh-CN', live: { status: 'offline', linked: false, canChoose: true } }), liveClips: [
    { token: 'first-choice', name: 'Phrase', location: { kind: 'arrangement', clipIndex: 0 }, context: {startTime: 16, endTime: 32} },
    { token: 'second-choice', name: 'Phrase', location: { kind: 'take-lane', laneIndex: 0, laneName: 'Take 1', clipIndex: 0 } },
  ] });
  const picker = h.field<HTMLSelectElement>('live-clip'); await wait(() => picker.options.length === 2);
  assert.match(picker.options[0]!.label, /编曲.*16–32/);
  assert.match(picker.options[1]!.label, /Take 1/);
  assert.equal(h.button('Read Live Clip').textContent, '读取 Live Clip');
  picker.value = 'second-choice'; h.button('Open Clip').click(); const chosen = await h.next('live_import');
  assert.deepEqual(chosen.params, { token: 'second-choice' }); h.reply(chosen);
});

for (const newerDocument of [false, true]) test(`annotation feedback keeps its exact revision after a ${newerDocument ? 'document' : 'locale'} publication`, async t => {
  const h = await harness(t); await h.clickNote('melody');
  h.button('Add annotation…').click(); h.field<HTMLInputElement>('annotation-text').value = 'cantabile'; h.field('annotation-text').dispatchEvent(new h.dom.window.Event('input', { bubbles: true })); h.button('Apply annotation').click();
  const request = await h.next('edit'); const applied = await h.editor.apply(request.params.edits as Parameters<typeof h.editor.apply>[0], 0);
  const result = h.state();
  if (newerDocument) await h.editor.apply([{ type: 'set-pitch', noteId: 'next', pitch: { step: 'G', octave: 4 } }], 1);
  h.socket.receive({ state: h.state({ uiLanguage: 'zh-CN' }) });
  assert.ok(applied.selection);
  h.reply(request, { ...result, edit: { selection: applied.selection, annotationSelection: applied.annotationSelection! } });
  await wait(() => !h.button('Undo').disabled);
  const selected = [...h.dom.window.document.querySelectorAll<SVGElement>('[data-annotation-ids][aria-pressed=true]')].some(glyph => (JSON.parse(glyph.dataset.annotationIds!) as string[]).includes(applied.annotationSelection!));
  assert.equal(selected, !newerDocument);
  if (newerDocument) { assert.equal((await h.note('melody')).getAttribute('aria-pressed'), 'true'); assert.equal(h.field<HTMLInputElement>('annotation-text').value, 'cantabile'); assert.equal(h.button('Apply annotation').disabled, true); }
});

test('an explicit reload cancels annotation endpoints even when the saved revision is unchanged', async t => {
  const h = await harness(t); await h.clickNote('melody'); h.button('Add annotation…').click();
  const category = h.field<HTMLSelectElement>('annotation-type'); category.value = 'slur'; category.dispatchEvent(new h.dom.window.Event('change', { bubbles: true })); h.button('Pick end').click();
  h.button('Reload saved score').click(); const request = await h.next('reload'); h.reply(request);
  await wait(() => !h.button('File').disabled); assert.equal(h.dom.window.document.querySelector('[name=annotation-type]'), null);
});

test('the trusted score menu copies through one RPC, waits for its receipt and undoes its exact new selection', async t => {
  const h = await harness(t); await h.clickNote('bass');
  const editMenu = [...h.dom.window.document.querySelectorAll<HTMLButtonElement>('button[aria-haspopup=menu]')].find(button => button.textContent?.startsWith('Edit'))!;
  editMenu.click();
  const passages = h.dom.window.document.querySelector<HTMLElement>('[role=menu][aria-label=Passages]')!;
  (passages.previousElementSibling as HTMLButtonElement).click();
  const copy = h.button('Copy to…');
  assert.equal(copy.closest('[hidden]'), null);
  copy.click();
  h.field<HTMLInputElement>('transform-measure').value = '2'; h.field<HTMLInputElement>('transform-beat').value = '1';
  const apply = h.dom.window.document.querySelector<HTMLButtonElement>('.score-transform-properties [data-label=Apply]')!; apply.click();
  const request = await h.next('edit'), edits = request.params.edits as Parameters<typeof h.editor.apply>[0];
  assert.equal(edits.length, 1); assert.equal(edits[0]!.type, 'transform-events'); assert.equal(request.params.expectedRevision, 0);
  const result = await h.editor.apply(edits, 0), broadcast = h.state(); h.socket.receive({ state: broadcast });
  assert.ok(result.selection); const selectedIds = result.selection;
  assert.equal(h.dom.window.document.querySelector<HTMLButtonElement>('.score-transform-properties [data-label=Apply]')!.disabled, true);
  h.reply(request, { ...h.state(), edit: { selection: result.selection, ...(result.cursor ? { cursor: result.cursor } : {}) } });
  await wait(() => !h.button('Undo').disabled && !h.dom.window.document.querySelector('.score-transform-properties'));
  await wait(() => h.dom.window.document.querySelector(`[data-note-id="${selectedIds[0]}"]`)?.getAttribute('aria-pressed') === 'true');
  assert.notEqual(result.selection[0], 'bass'); assert.ok(inspectScoreDocument(h.editor.snapshot()).notes.some(note => note.id === 'bass'));
  h.button('Undo').click(); const undo = await h.next('history'); await h.editor.undo(1); h.reply(undo);
  await wait(() => !h.button('Redo').disabled); await wait(() => h.dom.window.document.querySelector('[data-note-id=bass]')?.getAttribute('aria-pressed') === 'true');
});

for (const path of ['shortcut', 'command search'] as const) test(`standalone Insert cut through ${path} preserves the trusted event and selected scope`, async t => {
  const h = await harness(t, false, true); await h.clickNote('bass');
  const native = h.dom.window as unknown as { webkit: { messageHandlers: Record<string, { postMessage(value: unknown): void }> }; LiveSmithScoreClipboard: { receive(value: unknown): void } };
  const writes: { id: string; type: string; text: string }[] = [];
  native.webkit.messageHandlers.scoreClipboard = { postMessage(value) { writes.push(value as typeof writes[number]); } };
  const inputMenu = h.dom.window.document.querySelector<HTMLElement>('[role=menu][aria-label=Input]')!;
  (inputMenu.previousElementSibling as HTMLButtonElement).click();
  h.button('Current voice').click(); h.button('Insert mode').click();
  const canvas = h.dom.window.document.querySelector<HTMLElement>('.score-canvas-scroll')!;
  const query = h.dom.window.document.querySelector<HTMLInputElement>('[role=combobox][aria-label="Find command…"]')!;
  function openCut() {
    canvas.focus();
    canvas.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'P', metaKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    query.value = 'Cut'; query.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
    assert.equal(h.dom.window.document.activeElement, query);
  }
  if (path === 'command search') {
    openCut();
    const requestCount = h.requests.length;
    (h.dom.window.document.getElementById(query.getAttribute('aria-activedescendant')!) as HTMLElement).click();
    assert.equal(h.requests.length, requestCount);
    assert.equal(writes.length, 0);
    openCut();
    query.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  } else canvas.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'x', metaKey: true, bubbles: true, cancelable: true }));
  const prepare = await h.next('clipboard_prepare');
  assert.deepEqual(prepare.params, { draftId: 'first', expectedRevision: 0, noteIds: ['bass'], anchorNoteId: 'bass' });
  const { text } = h.editor.prepareClipboard(['bass'], 'bass', 0);
  h.socket.receive({ id: prepare.id, result: { text } });
  await wait(() => writes.length === 1); assert.equal(writes[0]!.text, text); assert.equal(writes[0]!.type, 'write');
  assert.equal(h.requests.at(-1), prepare);
  native.LiveSmithScoreClipboard.receive({ id: writes[0]!.id, status: 'ok' });
  const cut = await h.next('clipboard_cut'); assert.deepEqual(cut.params, { ...prepare.params, insertion: { scope: 'voice' } });
  const result = await h.editor.cutClipboard(['bass'], 'bass', 0, {}, { scope: 'voice' });
  h.reply(cut, { ...h.state(), edit: { selection: result.selection, ...(result.cursor ? { cursor: result.cursor } : {}) } });
  await wait(() => h.button('Undo').disabled === false);
  assert.equal(h.editor.documentView().revision, 1);
});

test('score clipboard errors follow locale through the window bridge and allow a later paste', async t => {
  const h = await harness(t, false, true);
  const { scoreWindowError } = await import('../../../src/app/score/window-state.js');
  const { ScoreError } = await import('../../../src/score/types.js');
  const { inspectScoreClipboard } = await import('../../../src/score/clipboard-inspect.js');
  const source = await createScoreEditor(importScoreDocument('<score-partwise><part-list><score-part id="S"><part-name>Source</part-name></score-part></part-list><part id="S"><measure><attributes><divisions>1</divisions></attributes><note id="a"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice></note></measure></part></score-partwise>'));
  const valid = source.prepareClipboard(['a'], 'a', 0).text, prefix = 'LiveSmith-Score-Clipboard/1;deflate-base64\n';
  let clipboard = prefix + 'A'.repeat(1024 * 1024 - prefix.length);
  const native = (h.dom.window as unknown as { webkit: { messageHandlers: Record<string, { postMessage(value: unknown): void }> }; LiveSmithScoreClipboard: { receive(value: unknown): void } });
  native.webkit.messageHandlers.scoreClipboard = { postMessage(value) { const request = value as { id: string }; native.LiveSmithScoreClipboard.receive({ id: request.id, status: 'ok', text: clipboard }); } };
  h.socket.receive({ state: h.state({ uiLanguage: 'zh-CN' }) }); await wait(() => h.dom.window.document.documentElement.lang === 'zh-CN');
  async function startPaste() { const list = h.dom.window.document.querySelector<HTMLSelectElement>('[name=note-selection]')!; await wait(() => [...list.options].some(option => option.value === 'rest')); list.value = 'rest'; list.dispatchEvent(new h.dom.window.Event('change', { bubbles: true })); const canvas = h.dom.window.document.querySelector<HTMLElement>('.score-canvas-scroll')!; canvas.focus(); canvas.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'v', metaKey: true, bubbles: true, cancelable: true })); }
  async function paste() { await startPaste(); return h.next('clipboard_inspect'); }
  const requestCount = h.requests.length; await startPaste();
  await wait(() => [...h.dom.window.document.querySelectorAll<HTMLElement>('.score-error:not([hidden])')].some(node => node.textContent?.includes('超过 1 MiB')));
  await wait(() => h.dom.window.document.querySelector('.score-workspace')?.getAttribute('aria-busy') === 'false');
  assert.equal(h.requests.length, requestCount); clipboard = prefix + 'private-invalid-payload';
  const invalid = await paste(); h.socket.receive({ id: invalid.id, error: scoreWindowError(new ScoreError('invalid-edit', 'The score clipboard fragment is invalid or too large.')), state: h.state({ uiLanguage: 'zh-CN' }) });
  await wait(() => [...h.dom.window.document.querySelectorAll<HTMLElement>('.score-error:not([hidden])')].some(node => node.textContent?.includes('乐谱剪贴板内容无效')));
  assert.ok(!h.dom.window.document.body.textContent?.includes('private-invalid-payload')); assert.equal(h.editor.documentView().revision, 0);
  h.socket.receive({ state: h.state({ uiLanguage: 'en' }) }); await wait(() => h.dom.window.document.documentElement.lang === 'en');
  const english = await paste(); h.socket.receive({ id: english.id, error: scoreWindowError(new ScoreError('invalid-edit', 'The score clipboard fragment is invalid or too large.')), state: h.state() });
  await wait(() => [...h.dom.window.document.querySelectorAll<HTMLElement>('.score-error:not([hidden])')].some(node => node.textContent?.includes('The score clipboard fragment is invalid')));
  clipboard = valid; const inspect = await paste();
  h.socket.receive({ id: inspect.id, result: inspectScoreClipboard(h.editor.snapshot(), valid, inspect.params.target as import('../../../src/score/types.js').ScorePosition) });
  const request = await h.next('clipboard_paste'); const result = await h.editor.pasteClipboard(valid, request.params.target as import('../../../src/score/types.js').ScorePosition, undefined, 0);
  h.reply(request, { ...h.state(), edit: { selection: result.selection, ...(result.cursor ? { cursor: result.cursor } : {}) } });
  await wait(() => h.editor.documentView().revision === 1 && h.button('Undo').disabled === false);
});

test('asynchronous SVG export preserves authored XML and renders original part measure numbers', async t => {
  const h = await harness(t), xml = await readFile('tests/score/support/async-measures/async12.musicxml', 'utf8');
  const editor = await createScoreEditor(importScoreDocument(xml)), canonical = editor.documentView().xml;
  h.notationResult(() => editor.snapshot());
  h.socket.receive({ state: h.state({ workspace: scoreWorkspaceState(editor) }) });
  await wait(() => h.dom.window.document.querySelectorAll('[data-note-id="P1n0"]').length === 2);
  for (const dimension of ['width', 'height']) Object.defineProperty(h.dom.window.SVGSVGElement.prototype, dimension, {
    configurable: true, get(this: SVGSVGElement) { return { baseVal: { value: Number(this.getAttribute(dimension)) } }; },
  });
  const run = h.chooseExport;
  run('SVG'); await wait(() => h.files.length === 1 || !h.dom.window.document.querySelector<HTMLElement>('[role=alert]')!.hidden);
  assert.equal(h.files.length, 1, h.dom.window.document.querySelector<HTMLElement>('[role=alert]')!.textContent ?? 'SVG export failed');
  const svg = new h.dom.window.DOMParser().parseFromString(Buffer.from(h.files[0]!.base64, 'base64').toString('utf8'), 'image/svg+xml');
  const labels = [...svg.querySelectorAll('text')].map(value => value.textContent);
  for (const number of ['P1-1', 'P1-2', 'P2-1', 'P2-2', 'P2-3']) assert.ok(labels.includes(number), number);
  assert.equal(editor.documentView().xml, canonical);
  (h.dom.window as unknown as { LiveSmithScoreFiles: { receive(value: unknown): void } }).LiveSmithScoreFiles.receive({ id: h.files[0]!.id, status: 'saved' });
  await wait(() => h.button('Export score').getAttribute('aria-busy') === 'false');
  const hiddenXml = xml.replace('<note id="P1n0">', '<note id="P1n0" print-object="no">')
    .replace('</measure>', '<barline location="right"><bar-style>heavy-heavy</bar-style></barline></measure>');
  const hidden = await createScoreEditor(importScoreDocument(hiddenXml)), hiddenCanonical = hidden.documentView().xml;
  h.notationResult(() => hidden.snapshot());
  h.socket.receive({ state: h.state({ workspace: scoreWorkspaceState(hidden) }) });
  await wait(() => h.dom.window.document.querySelectorAll('[data-note-id="P1n0"]').length === 0);
  run('SVG'); await wait(() => h.files.length === 2 || !h.dom.window.document.querySelector<HTMLElement>('[role=alert]')!.hidden);
  assert.equal(h.files.length, 2, h.dom.window.document.querySelector<HTMLElement>('[role=alert]')!.textContent ?? 'Hidden score SVG export failed');
  const hiddenSvg = new h.dom.window.DOMParser().parseFromString(Buffer.from(h.files[1]!.base64, 'base64').toString('utf8'), 'image/svg+xml');
  const invisible = (page: Document) => [...page.querySelectorAll('g.vf-note')].filter(note => {
    const paths = [...note.querySelectorAll('path')];
    return paths.length > 0 && paths.every(path => ['none', '#00000000', null].includes(path.getAttribute('fill')) && ['none', '#00000000', null].includes(path.getAttribute('stroke')));
  }).length;
  assert.equal(invisible(svg), 0); assert.equal(invisible(hiddenSvg), 2);
  assert.equal(hidden.documentView().xml, hiddenCanonical);
  (h.dom.window as unknown as { LiveSmithScoreFiles: { receive(value: unknown): void } }).LiveSmithScoreFiles.receive({ id: h.files[1]!.id, status: 'saved' });
});

test('the Live picker appends the selected Session Clip to its listed draft at a chosen project beat', async t => {
  const h = await harness(t), state = h.state({ live: { status: 'offline', linked: false, canChoose: true } });
  h.socket.receive({ state }); h.button('Live').click(); h.button('Read Live Clip').click();
  const list = await h.next('live_list');
  h.reply(list, { ...state, liveClips: [
    { token: 'arrangement', name: 'Phrase', trackName: 'Lead', trackIndex: 0, location: { kind: 'arrangement', clipIndex: 0 } },
    { token: 'session', name: 'Phrase', trackName: 'Strings', trackIndex: 1, location: { kind: 'session', slotIndex: 2 } },
  ] });
  const picker = h.field<HTMLSelectElement>('live-clip'); await wait(() => picker.options.length === 2);
  picker.value = 'session'; picker.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  h.field<HTMLInputElement>('project-beat').value = '12.5'; h.button('Add Clip to score').click();
  const append = await h.next('live_append');
  assert.deepEqual(append.params, { draftId: state.draft.id, expectedRevision: state.draft.revision, token: 'session', projectBeat: 12.5 }); h.reply(append);
});


test('a settled project receipt exposes Check Live result when both source Clips have been deleted', async t => {
  const h = await harness(t);
  const state = h.state({ live: { status: 'unconfirmed', linked: false, canChoose: true, canReadSource: false, canCaptureSource: false, canRecheck: true,
    sources: [{ targetId: 'removed', sourceId: 'removed', trackName: 'Lead', clipName: 'Phrase', projectBeat: 0, available: false }] } });
  h.socket.receive({ state });
  const check = h.button('Check Live result'); await wait(() => !check.hidden && !check.disabled);
  check.click(); const op = await h.next('live_recheck'); assert.deepEqual(op.params, { draftId: state.draft.id }); h.reply(op);
});


test('placing a captured loop keeps one source row and repeats it by occurrence ID',async t=>{
  const h=await harness(t), original=h.state(), loop={id:'occ',sourceId:'source',at:'0',sourceStart:'1/2',sourceEnd:'5',repeatFrom:'2',playLength:'8'};
  const snapshot=h.state({workspace:{...original.workspace,sources:[{id:'source',title:'Take'}],occurrences:[loop]}});
  h.socket.receive({state:snapshot});
  h.button('Arrange sources…').click();
  const picker=h.field<HTMLSelectElement>('score-occurrence'); await wait(()=>picker.options.length===1);
  assert.equal(picker.value,loop.id);
  h.field<HTMLInputElement>('occurrence-start').value='8'; h.button('Place another occurrence').click();
  const edit=await h.next('edit');
  assert.deepEqual(edit.params.edits,[{type:'place-occurrence',sourceId:'source',laneId:'occ',at:'8',repeatOf:'occ'}]);
  h.reply(edit);
});

test('the normal annotation editor creates a timed project section from a selected performed note, jumps, renames and deletes it',async t=>{
  const h=await harness(t);
  const leaf=importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Lead</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>4</divisions></attributes><note id="gr"><grace make-time="2"/><pitch><step>D</step><octave>4</octave></pitch><type>eighth</type></note><note id="main"><pitch><step>C</step><octave>4</octave></pitch><duration>16</duration><type>whole</type></note></measure></part></score-partwise>');
  const editor=await createScoreOwnerEditor(leaf);
  const snap=()=>h.state({workspace:scoreWorkspaceState(editor),draft:{...h.state().draft,id:'section-test',revision:editor.snapshot().revision}});
  h.socket.receive({state:snap()}); await h.clickNote('main');
  h.button('Add annotation…').click();
  const type=h.field<HTMLSelectElement>('annotation-type'); type.value='section';type.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
  assert.equal(h.field<HTMLInputElement>('annotation-project-beat').value,'1/2');
  const change=(name:string,value:string)=>{const field=h.field<HTMLInputElement>(name);field.value=value;field.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));};
  const submit=async()=>{
    h.button('Apply annotation').click();const req=await h.next('edit');
    const result=await editor.apply(req.params.edits as import('../../../src/score/types.js').ScoreOwnerEdit[],editor.snapshot().revision);
    h.reply(req,{...snap(),edit:{selection:result.selection??[],...(result.annotationSelection?{annotationSelection:result.annotationSelection}:{})}});
    await wait(()=>!h.button('Select annotation…').disabled && !h.field('annotation-type') && h.field<HTMLInputElement>('annotation-text')?.value===editor.sections?.[0]?.text);
    return req;
  };
  change('annotation-text','Verse');const added=await submit();assert.deepEqual(added.params.edits,[{type:'add-section',at:'1/2',text:'Verse'}]);
  h.button('Select annotation…').click();
  const picker=h.field<HTMLSelectElement>('annotation-selection');
  const selected=[...picker.options].find(o=>o.textContent?.includes('Project section') && o.textContent.includes('Verse'))!;
  assert.ok(selected);picker.value=selected.value;picker.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
  change('annotation-text','Chorus');change('annotation-project-beat','2');await submit();
  assert.deepEqual(editor.sections?.map(s=>[s.text,s.at]),[['Chorus','2']]);
  const id=editor.sections![0]!.id;
  h.button('Delete annotation').click();const removal=await h.next('edit');
  assert.deepEqual(removal.params.edits,[{type:'remove-section',sectionId:id}]);h.reply(removal);
});

test('the standalone measure range form edits its labeled parts and format, cancels, and downloads the selected bars',async t=>{
  const h=await harness(t), doc=h.dom.window.document;
  const score=createScoreDocument({title:'Range',parts:[{id:'piano',name:'Piano',presetId: 'treble-staff'},{id:'cello',name:'Cello',presetId: 'bass-staff'}],measures:3,meter:{beats:4,beatType:4}});
  const editor=await createScoreOwnerEditor(score), view=inspectScoreDocument(score), part=view.parts[0]!.id;
  h.socket.receive({state:h.state({workspace:scoreWorkspaceState(editor),uiLanguage:'zh-CN'})}); h.notationResult(()=>score);
  const n=view.notes.find(n=>n.measureIndex===1)!; await h.clickNote(n.id);
  const open = () => {
    h.chooseExport('导出小节选区…');
    return doc.querySelector<HTMLFormElement>('.score-excerpt-form')!;
  };
  const partLabel = (form: HTMLFormElement, name: string) => [...form.querySelectorAll('label')].find(label => label.textContent === name)!;
  const dismissed = open();
  partLabel(dismissed, 'Piano').click();
  assert.equal(dismissed.querySelector<HTMLButtonElement>('[type=submit]')!.disabled, true);
  const cello = partLabel(dismissed, 'Cello');
  cello.click();
  assert.equal(dismissed.querySelector<HTMLButtonElement>('[type=submit]')!.disabled, false);
  cello.control!.focus();
  cello.control!.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', {key:'Escape',bubbles:true}));
  assert.equal(dismissed.isConnected, false);
  assert.equal(h.files.length, 0);
  const form = open();
  const first=h.field<HTMLSelectElement>('excerpt-first'),last=h.field<HTMLSelectElement>('excerpt-last');
  assert.deepEqual([first.value,last.value],['1','1']);
  assert.deepEqual([...doc.querySelectorAll<HTMLInputElement>('[name=excerpt-part]:checked')].map(n=>n.value),[part]);
  partLabel(form, 'Piano').click(); partLabel(form, 'Cello').click();
  const formatLabel = [...form.querySelectorAll('label')].find(label => label.textContent?.startsWith('格式'));
  assert.ok(formatLabel?.control instanceof h.dom.window.HTMLSelectElement);
  formatLabel.control.value = 'mxl'; formatLabel.control.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
  last.value='2'; last.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
  doc.querySelector<HTMLButtonElement>('.score-excerpt-form [type=submit]')!.click();
  await wait(()=>h.files.length>0);
  const saved=h.files[0]!, music=inspectScoreDocument(importScoreFile(Buffer.from(saved.base64,'base64'),saved.name));
  assert.deepEqual(music.parts.map(p=>p.id),[view.parts[1]!.id]);
  assert.deepEqual(music.parts[0]!.measures.map(m=>m.number),['2','3']);
  assert.match(saved.name,/2–3.*\.mxl$/);
  assert.equal(JSON.parse(String(h.uploadCall()!.options.body)).expectedRevision,score.revision);
  assert.equal((await h.note(n.id)).getAttribute('aria-pressed'),'true');
  (h.dom.window as unknown as {LiveSmithScoreFiles:{receive(input:unknown):void}}).LiveSmithScoreFiles.receive({id:saved.id,status:'saved'});
});

test('the standalone export menu sends the selected layout or the full score to the revision-bound MusicXML exporter', async t => {
  const h = await harness(t);
  await h.editor.apply([{ type: 'add-part', partId: 'Viola', name: 'Viola', presetId: 'treble-staff', referencePartId: 'P1', referenceStaff: 1 }], 0);
  await h.editor.apply([{ type: 'set-layout', layout: { id: 'viola-layout', name: 'Viola part', partIds: ['Viola'] } }], 1);
  h.socket.receive({ state: h.state() });
  h.dom.window.document.querySelector<HTMLButtonElement>('[data-layout-id=viola-layout]')!.click();
  const layoutRead = await h.next('source_view');
  for (const [label, layoutId, parts] of [['Current layout · MusicXML', 'viola-layout', ['Viola']], ['Full score · MusicXML', 'full-score', ['P1', 'Viola']], ['Current layout · MXL', 'viola-layout', ['Viola']], ['Full score · MXL', 'full-score', ['P1', 'Viola']]] as const) {
    const before = h.files.length; h.chooseExport(label);
    if (before === 0) h.reply(layoutRead, h.state({ workspace: scoreWorkspaceState(h.editor, undefined, undefined, 'viola-layout') }));
    await wait(() => h.files.length > before);
    assert.deepEqual(JSON.parse(String(h.uploadCall()!.options.body)), { draftId: 'first', expectedRevision: 2, layoutId, ...(before === 0 ? {} : { pitchView: 'written' }) });
    const file = h.files.at(-1)!;
    const title = layoutId === 'full-score' ? 'Theme & variation 🎵' : 'Theme & variation 🎵 · Viola part';
    assert.equal(file.name, title + (label.endsWith('MXL') ? '.mxl' : '.musicxml'));
    assert.deepEqual(inspectScoreDocument(importScoreFile(Buffer.from(file.base64, 'base64'), file.name)).parts.map(part => part.id), parts);
    (h.dom.window as unknown as { LiveSmithScoreFiles: { receive(value: unknown): void } }).LiveSmithScoreFiles.receive({ id: file.id, status: 'saved' });
    await wait(() => !h.button('Export score').disabled);
  }
  for (const [label,layoutId] of [['Current layout · MIDI','viola-layout'],['Full score · MIDI','full-score']]) {
    const before = h.files.length; h.chooseExport(label!);
    await wait(() => h.files.length > before);
    assert.deepEqual(JSON.parse(String(h.uploadCall()!.options.body)),{draftId:'first',expectedRevision:2,layoutId});
    assert.equal(h.files.at(-1)!.name, layoutId === 'full-score' ? 'Theme & variation 🎵.mid' : 'Theme & variation 🎵 · Viola part.mid');
    (h.dom.window as unknown as { LiveSmithScoreFiles: {receive(value:unknown):void} }).LiveSmithScoreFiles.receive({id:h.files.at(-1)!.id,status:'saved'});
    await wait(() => !h.button('Export score').disabled);
  }
});

test('same-name layouts save with their sidebar numbers while printed metadata keeps the work title', async t => {
  const h = await harness(t), { window } = h.dom;
  for (const dimension of ['width', 'height']) Object.defineProperty(window.SVGSVGElement.prototype, dimension, {
    get(this: SVGSVGElement) { return { baseVal: { value: Number(this.getAttribute(dimension)) } }; },
  });
  Object.defineProperty(window.SVGElement.prototype, 'getBBox', { value(this: SVGElement) {
    return { x: 0, y: 0, width: (this.textContent ?? '').length * 8, height: 12 };
  } });
  Object.defineProperty(window.document, 'fonts', { value: { ready: Promise.resolve() } });
  const editor = await createScoreEditor(createScoreDocument({ title: '', parts: [
    { id: 'V1', name: 'Violin', presetId: 'treble-staff' }, { id: 'V2', name: 'Violin', presetId: 'treble-staff' },
  ], measures: 1, meter: { beats: 4, beatType: 4 } }));
  await editor.apply(['V1', 'V2'].map(id => ({ type: 'set-layout', layout: { id, name: 'Violin', partIds: [id] } })), 0);
  const state = h.state({ workspace: scoreWorkspaceState(editor) });
  state.draft.title = 'Suite';
  h.socket.receive({ state });
  h.notationResult(() => editor.snapshot());
  for (const [id, format] of [['V1', 'SVG'], ['V2', 'SVG'], ['V2', 'PDF']] as const) {
    const layout = window.document.querySelector<HTMLButtonElement>(`[data-layout-id=${id}]`)!;
    if (layout.getAttribute('aria-pressed') !== 'true') {
      layout.click();
      h.reply(await h.next('source_view'), h.state({ workspace: scoreWorkspaceState(editor, undefined, undefined, id) }));
    }
    const before = h.files.length;
    h.chooseExport('Current layout · ' + format);
    await wait(() => h.files.length > before);
    const file = h.files.at(-1)!, bytes = Buffer.from(file.base64, 'base64');
    assert.equal(file.name, `Suite · ${layout.textContent}.${format.toLowerCase()}`);
    const title = format === 'SVG'
      ? new window.DOMParser().parseFromString(bytes.toString(), 'image/svg+xml').querySelector('svg > title')?.textContent
      : bytes.toString('latin1').match(/\/Title\s*\(([^)]*)\)/u)?.[1];
    assert.equal(title, 'Suite');
    (window as unknown as { LiveSmithScoreFiles: { receive(value: unknown): void } }).LiveSmithScoreFiles.receive({ id: file.id, status: 'saved' });
    await wait(() => !h.button('Export score').disabled);
  }
  assert.notEqual(h.files[0]!.name, h.files[1]!.name);
});

test('an excerpt keeps the layout and measure range when a long title needs shortening', async t => {
  const h = await harness(t), title = '🎵'.repeat(110);
  const layout = { id: 'solo', name: 'Guitar / Solo', partIds: ['P1'] };
  await h.editor.apply([{ type: 'set-layout', layout }], 0);
  const state = h.state();
  state.draft.title = title;
  h.socket.receive({ state });
  h.dom.window.document.querySelector<HTMLButtonElement>('[data-layout-id=solo]')!.click();
  h.reply(await h.next('source_view'), h.state({ workspace: scoreWorkspaceState(h.editor, undefined, undefined, layout.id) }));
  h.button('File').click(); h.button('Export score').click();
  const range = [...h.exportMenu().querySelectorAll('button')].find(item => item.textContent === 'Export measure range…')!;
  await wait(() => !range.disabled);
  range.click();
  const first = h.field<HTMLSelectElement>('excerpt-first');
  first.value = '1';
  h.field<HTMLSelectElement>('excerpt-last').value = '1';
  first.form!.requestSubmit();
  await wait(() => h.files.length === 1);
  const file = h.files[0]!;
  const suffix = ' · Guitar _ Solo · Bars 2–2';
  assert.equal(file.name, '🎵'.repeat(100 - suffix.length) + suffix + '.musicxml');
  assert.deepEqual(inspectScoreDocument(importScoreFile(Buffer.from(file.base64, 'base64'), file.name)).parts[0]!.measures.map(measure => measure.number), ['2']);
  (h.dom.window as unknown as { LiveSmithScoreFiles: { receive(value: unknown): void } }).LiveSmithScoreFiles.receive({ id: file.id, status: 'saved' });
});

test('standalone notation export keeps the clicked pitch and layout across delayed reads and source changes', async t => {
  const h = await harness(t);
  const clarinet = importScoreDocument(await readFile('tests/ui/score/fixtures/clarinet.musicxml', 'utf8'));
  const project = appendScoreSource(clarinet, clarinet);
  const part = inspectScoreDocument(scoreOwnerView(project)).parts[1]!.id;
  const editor = await createScoreOwnerEditor({ ...project, layouts: [{ id: 'solo', name: 'Solo', partIds: [part] }] });
  const state = () => h.state({ workspace: scoreWorkspaceState(editor) });
  h.socket.receive({ state: state() }); h.notationResult(() => editor.snapshot());
  const pitchControl = (pitchView: ScorePitchView) => h.dom.window.document.querySelector<HTMLButtonElement>(`[data-pitch-view=${pitchView}]`)!;
  const pitch = (pitchView: ScorePitchView) => {
    const control = pitchControl(pitchView);
    (control.closest('[role=menu]')!.previousElementSibling as HTMLButtonElement).click();
    control.click();
  };
  const checked = (pitchView: ScorePitchView) => pitchControl(pitchView).getAttribute('aria-checked') === 'true';
  await wait(() => checked('written'));
  pitch('concert');
  const fullRead = await h.next('source_view');
  assert.deepEqual(fullRead.params, { draftId: 'first', expectedRevision: project.revision, pitchView: 'concert' });
  const full = state();
  h.reply(fullRead, { ...full, draft: { ...full.draft, title: 'Private projection' }, workspace: scoreWorkspaceState(editor, undefined, 'concert') });
  await wait(() => checked('concert'));
  assert.equal(h.dom.window.document.title, 'Theme & variation 🎵 — Live Smith');
  h.dom.window.document.querySelector<HTMLButtonElement>('[data-layout-id=solo]')!.click();
  const solo = await h.next('source_view');
  assert.deepEqual(solo.params, { draftId: 'first', expectedRevision: project.revision, layoutId: 'solo' });
  h.reply(solo, { ...state(), workspace: scoreWorkspaceState(editor, undefined, undefined, 'solo') });
  await wait(() => checked('written'));

  const hold = Promise.withResolvers<void>();
  h.notationResult(() => editor.snapshot(), hold.promise);
  h.chooseExport('Current layout · MusicXML');
  await wait(() => Boolean(h.uploadCall()));
  assert.deepEqual(JSON.parse(String(h.uploadCall()!.options.body)), { draftId: 'first', expectedRevision: project.revision, layoutId: 'solo', pitchView: 'written' });
  pitch('concert');
  const concertSolo = await h.next('source_view');
  assert.deepEqual(concertSolo.params, { draftId: 'first', expectedRevision: project.revision, layoutId: 'solo', pitchView: 'concert' });
  h.reply(concertSolo, { ...state(), workspace: scoreWorkspaceState(editor, undefined, 'concert', 'solo') });
  await wait(() => checked('concert'));
  hold.resolve();
  await wait(() => h.files.length === 1);
  const xml = (index: number) => {
    const file = h.files[index]!;
    return importScoreFile(Buffer.from(file.base64, 'base64'), file.name);
  };
  const steps = (index: number) => inspectScoreDocument(xml(index)).notes.map(note => [note.pitch?.step, note.midiPitch]);
  assert.deepEqual(inspectScoreDocument(xml(0)).parts.map(row => row.id), [part]);
  assert.deepEqual(steps(0), [['D', 60]]);
  const save = (index: number) => (h.dom.window as unknown as { LiveSmithScoreFiles: { receive(value: unknown): void } }).LiveSmithScoreFiles.receive({ id: h.files[index]!.id, status: 'saved' });
  save(0);
  await wait(() => !h.button('Export score').disabled);

  const sourceId = editor.projectSources![1]!.id;
  h.button('Project').click();
  const source = h.field<HTMLSelectElement>('score-source');
  source.value = sourceId; source.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  const sourceRead = await h.next('source_view');
  assert.equal(sourceRead.params.sourceId, sourceId);
  h.reply(sourceRead, { ...state(), workspace: scoreWorkspaceState(editor, sourceId) });
  await wait(() => checked('written'));
  h.chooseExport('Full score · MXL');
  await wait(() => h.files.length === 2);
  assert.deepEqual(JSON.parse(String(h.uploadCall()!.options.body)), { draftId: 'first', expectedRevision: project.revision, layoutId: 'full-score', pitchView: 'concert' });
  assert.deepEqual(steps(1), [['C', 60], ['C', 60]]);
  save(1);
  await wait(() => !h.button('Export score').disabled);

  const replacement = Promise.withResolvers<void>(), previous = h.uploadCall();
  h.notationResult(() => editor.snapshot(), replacement.promise);
  h.chooseExport('Full score · SVG');
  await wait(() => h.uploadCall() !== previous);
  const pending = h.uploadCall()!;
  assert.equal(new URL(pending.url, h.dom.window.location.href).pathname, '/export/view');
  assert.deepEqual(JSON.parse(String(pending.options.body)), { draftId: 'first', expectedRevision: project.revision, layoutId: 'full-score', pitchView: 'concert' });
  const next = h.state();
  h.socket.receive({ state: { ...next, draft: { ...next.draft, id: 'second', title: 'Another score' } } });
  replacement.resolve();
  await wait(() => !h.button('Export score').disabled);
  assert.equal(pending.options.signal?.aborted, true);
  assert.equal(h.files.length, 2);
  assert.equal(h.dom.window.document.title, 'Another score — Live Smith');
});

test('rebound clipboard chords cancel the browser edit on the score and retain native text editing', async t => {
  const h = await harness(t,false,true);
  await h.clickNote('bass');
  h.socket.receive({state:h.state({shortcutPreferences:{revision:1,config:{version:1,overrides:{
    copy:[{key:'J'}],cut:[{key:'H'}],paste:[{key:'K'}],
  }}}})});
  const doc = h.dom.window.document, head = await h.note('bass');
  await wait(()=>doc.querySelector('[data-score-command=cut]')?.getAttribute('aria-keyshortcuts')==='H');
  const press = (target:Element,key:string,metaKey:boolean) => target.dispatchEvent(new h.dom.window.KeyboardEvent('keydown',{key,metaKey,bubbles:true,cancelable:true}));
  const before = h.requests.length;
  for (const key of ['x','c','v']) assert.equal(press(head,key,true),false);
  assert.equal(h.requests.length,before);
  h.button('Score information…').click();
  const text = doc.querySelector<HTMLTextAreaElement>('[name=document-info-title]')!;
  for (const key of ['x','c','v']) assert.equal(press(text,key,true),true);
  text.dispatchEvent(new h.dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  assert.equal(press(head,'h',false),false);
  const prepare = await h.next('clipboard_prepare');
  assert.deepEqual(prepare.params.noteIds,['bass']);
});

test('a late track list cannot replace the current form, and a failed remember keeps one-time publication on the selected track', async t => {
  const h = await harness(t);
  const state = () => h.state({live:{status:'offline',linked:false,canChoose:true,canPublish:true}});
  h.socket.receive({state:state()});
  h.button('Send to Live…').click();
  const destination=h.field<HTMLSelectElement>('publish-destination'),track=h.field<HTMLSelectElement>('publish-track');
  const change=(select:HTMLSelectElement,value:string)=>{select.value=value;select.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));};
  await wait(()=>!destination.closest('[hidden]')); change(destination,'arrangement-track');
  const late=await h.next('live_publish_tracks');
  change(destination,'new-tracks');change(destination,'arrangement-track');
  const current=await h.next('live_publish_tracks');
  const choices=[{token:'a',trackIndex:0,trackName:'Lead'},{token:'b',trackIndex:1,trackName:'Lead'}];
  h.reply(late,{draftId:'first',expectedRevision:0,publicationTracks:{choices,saved:{trackLabel:'Lead',choiceToken:'a',clearToken:'clear-old'}}});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(track.disabled,true);
  h.reply(current,{draftId:'first',expectedRevision:0,publicationTracks:{choices,saved:{trackLabel:'Former piano',clearToken:'clear'}}});
  await wait(()=>!track.disabled);assert.equal(track.value,'');
  assert.match(track.closest('form')!.querySelector('[role=status]')!.textContent!,/Former piano/);
  const remember = h.field<HTMLInputElement>('remember-publish-track');
  assert.ok(remember.checked && !remember.disabled);
  remember.click();
  const clear = await h.next('live_publish_binding');
  assert.deepEqual(clear.params, { ...current.params, token: 'clear' });
  h.reply(clear, { draftId: 'first', expectedRevision: 0, publicationTracks: { choices } });
  await wait(() => !remember.checked && !track.disabled);
  assert.equal(track.value, '');
  change(track,'b'); assert.equal(remember.checked, false);
  remember.click(); assert.equal(h.button('Create Arrangement Clip').disabled, true);
  const binding=await h.next('live_publish_binding');
  assert.deepEqual(binding.params,{...current.params,token:'b'});
  h.socket.receive({id:binding.id,error:{source:'The saved track changed. Read the track choices again.',values:{}}});
  await wait(()=>!h.button('Create Arrangement Clip').disabled);
  assert.equal(h.requests.some(r=>r.method==='live_publish_prepare'),false);
  assert.equal(track.value,'b');assert.equal(track.closest('form')!.hidden,false);
  assert.equal(remember.checked, false); h.button('Create Arrangement Clip').click();
  const send=await h.next('live_publish_prepare');
  assert.deepEqual(send.params,{draftId:'first',expectedRevision:0,layoutId:'full-score',partIds:[current.params.partId],
    startBeat:0,destination:{kind:'arrangement-track',token:'b'}});
  h.reply(send,state());
});

test('Live summary, tooltip and Project details follow each Clip across linked and offline states', async t => {
  const h = await harness(t);
  const live = JSON.parse(await readFile(new URL('./fixtures/mixed-live-sources.json', import.meta.url), 'utf8')) as NonNullable<ScoreWindowSnapshot['live']>;
  const show = (next: typeof live, uiLanguage: ScoreWindowSnapshot['uiLanguage'] = 'en') => h.socket.receive({state:h.state({live:next,uiLanguage})});
  show(live);
  const doc = h.dom.window.document;
  const status = doc.querySelector<HTMLElement>('.score-live-state[role=status]')!;
  assert.equal(status.textContent,'Arrangement · 1 synced · 1 offline');
  assert.deepEqual(status.title.split('\n'),['Arrangement · Beats 8–9 · A · Bass · Offline','Arrangement · Beats 0–1 · Explicit destination · Piano · Synced to Live · Matches score change']);
  doc.querySelector<HTMLButtonElement>('[data-icon-label=Sidebar]')!.click(); h.button('Project').click();
  const rows = () => [...doc.querySelectorAll<HTMLElement>('[role=tabpanel]:not([hidden]) .score-live-source')];
  const detail = (row: HTMLElement, label: string) => [...row.querySelectorAll('dt')].find(term => term.textContent === label)?.nextElementSibling?.textContent;
  const details = (label: string) => rows().map(row => detail(row,label));
  assert.deepEqual(rows().map(row=>row.querySelector('h3')?.textContent),['A · Bass','Explicit destination · Piano']);
  assert.deepEqual(details('Clip status'),['Offline','Synced to Live']);assert.deepEqual(details('Arrangement beats'),['8–9','0–1']);

  h.button('Linked editing').click(); const off = await h.next('live_off');
  const unlinked = {...live,linked:false,status:'offline' as const};
  h.reply(off,h.state({live:unlinked})); await wait(()=>!h.button('Live').disabled);
  assert.equal(status.textContent,'Arrangement · 1 available · 1 offline');
  assert.deepEqual(details('Clip status'),['Offline','Available']);
  assert.match(status.title,/Piano · Available · Matches score change/);
  h.button('Capture as new score').click();const capture=await h.next('live_capture_new');
  assert.equal(capture.params.targetId,live.sources!.find(s=>s.available)!.targetId);h.reply(capture,h.state({live:unlinked}));
  await wait(()=>!h.button('Live').disabled);

  const availability = (available:boolean) => live.sources!.map(source=>({...source,available}));
  show({...unlinked,canLink:false,canCaptureSource:false,sources:availability(false)});
  assert.equal(status.textContent,'Arrangement · 2 offline'); assert.deepEqual(details('Clip status'),['Offline','Offline']);assert.ok(h.button('Linked editing').disabled);
  show({...unlinked,sources:availability(true)});
  assert.equal(status.textContent,'Arrangement · 2 available'); assert.deepEqual(details('Clip status'),['Available','Available']);
  show({...live,sources:availability(true)});
  assert.equal(status.textContent,'Arrangement · 2 synced'); assert.deepEqual(details('Clip status'),['Synced to Live','Synced to Live']);
  show(live,'zh-CN');
  assert.equal(status.textContent,'编曲 · 1 个已同步 · 1 个离线');
  assert.deepEqual(details('Clip 状态'),['离线','已同步到 Live']);assert.match(status.title,/Bass · 离线/);
});

test('Take Lane form rejects late replies after part, track, view, revision and connection changes', async t => {
  const h = await harness(t);
  const editor = await createScoreOwnerEditor(createScoreDocument({title: 'Duo', parts: [
    {id: 'P1', name: 'Violin', presetId: 'treble-staff'}, {id: 'P2', name: 'Cello', presetId: 'bass-staff'},
  ], measures: 2, meter: {beats: 4, beatType: 4}}));
  await editor.apply([{type: 'set-layout', layout: {id: 'cello', name: 'Cello', partIds: ['P2']}}], 0);
  const state = () => h.state({workspace: scoreWorkspaceState(editor), live: {status: 'offline', linked: false, canChoose: true, canPublish: true}});
  h.socket.receive({state: state()});
  const destination = h.field<HTMLSelectElement>('publish-destination'), track = h.field<HTMLSelectElement>('publish-track');
  const part = h.field<HTMLSelectElement>('publish-session-part'), lane = h.field<HTMLSelectElement>('publish-lane');
  const change = (control: HTMLSelectElement, value: string) => {control.value = value; control.dispatchEvent(new h.dom.window.Event('change', {bubbles: true}));};
  const answerTracks = async () => {
    const read = await h.next('live_publish_tracks');
    h.reply(read, {draftId: 'first', expectedRevision: Number(read.params.expectedRevision), publicationTracks: {choices: [
      {token: 'a', trackIndex: 0, trackName: 'Lead'}, {token: 'b', trackIndex: 1, trackName: 'Lead'},
    ]}});
    await wait(() => !track.disabled);
    return read;
  };
  const answerLanes = (read: Request, token: string) => h.reply(read, {draftId: 'first', expectedRevision: Number(read.params.expectedRevision), publicationLanes: [{token, takeLaneIndex: 1, laneName: 'Alternate'}]});
  h.button('Send to Live…').click(); await wait(() => !destination.closest('[hidden]')); change(destination, 'take-lane');
  await answerTracks(); change(track, 'a'); const first = await h.next('live_publish_lanes');
  assert.deepEqual(first.params, {draftId: 'first', expectedRevision: 1, layoutId: 'full-score', partId: 'P1', token: 'a'});
  change(part, 'P2'); await answerTracks(); change(track, 'b'); const current = await h.next('live_publish_lanes');
  answerLanes(first, 'old-part'); await Promise.resolve(); assert.equal(lane.disabled, true);
  answerLanes(current, 'chosen'); await wait(() => !lane.disabled); change(lane, 'chosen');
  assert.equal(h.button('Create Take Lane Clip').disabled, false);
  change(track, 'a'); const previousTrack = await h.next('live_publish_lanes');
  change(track, 'b'); const latestTrack = await h.next('live_publish_lanes');
  answerLanes(previousTrack, 'old-track'); await Promise.resolve(); assert.equal(lane.disabled, true);
  answerLanes(latestTrack, 'new-track'); await wait(() => !lane.disabled);
  assert.equal(lane.value, ''); assert.equal(h.button('Create Take Lane Clip').disabled, true);
  h.field<HTMLInputElement>('remember-publish-track').click();
  const save = await h.next('live_publish_binding');
  assert.equal(save.params.token, 'b');
  h.reply(save, { draftId: 'first', expectedRevision: 1, publicationTracks: {
    choices: [{ token: 'saved', trackIndex: 1, trackName: 'Lead' }],
    saved: { trackLabel: 'Lead', choiceToken: 'saved', clearToken: 'clear' },
  } });
  await wait(() => !lane.disabled && track.value === 'saved');
  h.dom.window.document.querySelector<HTMLButtonElement>('button[aria-label="Refresh Take Lanes"]')!.click();
  const outOfLayout = await h.next('live_publish_lanes');
  assert.equal(outOfLayout.params.token, 'saved');
  h.dom.window.document.querySelector<HTMLButtonElement>('[data-layout-id="cello"]')!.click();
  const view = await h.next('source_view');
  answerLanes(outOfLayout, 'old-layout');
  h.reply(view, {...state(), workspace: scoreWorkspaceState(editor, undefined, undefined, 'cello')});
  await wait(() => !!destination.closest('[hidden]'));
  h.button('Send to Live…').click(); await wait(() => !destination.closest('[hidden]')); change(destination, 'take-lane');
  await answerTracks(); change(track, 'a'); const outOfRevision = await h.next('live_publish_lanes');
  assert.equal(outOfRevision.params.layoutId, 'cello'); assert.equal(outOfRevision.params.partId, 'P2');
  await editor.apply([{type: 'set-layout', layout: {id: 'cello', name: 'Cello solo', partIds: ['P2']}}], 1);
  h.socket.receive({state: state()}); answerLanes(outOfRevision, 'old-revision');
  await wait(() => !!destination.closest('[hidden]'));
  const refreshedView = await h.next('source_view');
  h.reply(refreshedView, {...state(), workspace: scoreWorkspaceState(editor, undefined, undefined, 'cello')});
  h.button('Send to Live…').click(); await wait(() => !destination.closest('[hidden]')); change(destination, 'take-lane');
  await answerTracks(); change(track, 'a'); const disconnected = await h.next('live_publish_lanes');
  h.socket.disconnect(); answerLanes(disconnected, 'disconnected'); await Promise.resolve();
  assert.ok(destination.closest('[hidden]')); assert.equal(h.requests.filter(r => r.method === 'live_publish_prepare').length, 0);
});

test('Take Lane review shows the actual destination and cancel consumes the review without confirmation', async t => {
  const h = await harness(t);
  const live = {status: 'offline' as const, linked: false, canChoose: true, canPublish: true};
  const state = () => h.state({live, uiLanguage: 'zh-CN'});
  h.socket.receive({state: state()}); h.button('Send to Live…').click();
  const destination = h.field<HTMLSelectElement>('publish-destination'), track = h.field<HTMLSelectElement>('publish-track'), lane = h.field<HTMLSelectElement>('publish-lane');
  const change = (control: HTMLSelectElement, value: string) => {control.value = value; control.dispatchEvent(new h.dom.window.Event('change', {bubbles: true}));};
  await wait(() => !destination.closest('[hidden]')); change(destination, 'take-lane');
  const tracks = await h.next('live_publish_tracks');
  const trackChoice = {token: 'track', trackKey: 'keys', trackIndex: 2, trackName: 'Keys'};
  h.reply(tracks, {draftId: 'first', expectedRevision: 0, publicationTracks: {choices: [trackChoice]}});
  await wait(() => !track.disabled); change(track, 'track');
  const lanes = await h.next('live_publish_lanes');
  h.reply(lanes, {draftId: 'first', expectedRevision: 0, publicationLanes: [{token: 'lane', takeLaneIndex: 1, laneName: 'Alternate'}]});
  await wait(() => !lane.disabled); change(lane, 'lane'); h.field<HTMLInputElement>('publish-start-beat').value = '16.25';
  h.button('Create Take Lane Clip').click();
  const prepare = await h.next('live_publish_prepare');
  assert.deepEqual(prepare.params, {draftId: 'first', expectedRevision: 0, layoutId: 'full-score', partIds: [tracks.params.partId], startBeat: 16.25, destination: {kind: 'take-lane', token: 'lane'}});
  h.reply(prepare, h.state({uiLanguage: 'zh-CN', live: {...live, status: 'review', preview: {purpose: 'publish', token: 'review-lane', revision: 0, previews: [],
    takeLaneDestination: {trackIndex: 2, trackName: 'Keys', takeLaneIndex: 1, laneName: 'Alternate'}, actions: [
      {type: 'create_midi_clip', name: 'Phrase', startBeat: 16.25, durationBeats: 1.5, laneIndex: 1, requireEmpty: true, notes: [{pitch: 60, startTime: 0, duration: 1.5}]},
    ]}}}));
  await wait(() => !h.button('Apply to Live').closest('[hidden]'));
  const review = h.dom.window.document.querySelector('.score-set-preview')!.textContent!;
  assert.match(review, /16.25–17.75.*Phrase.*轨道 3 Keys.*Take Lane 2 Alternate.*1.5 拍.*1 个音符.*乐器和路由/);
  h.dom.window.document.querySelector<HTMLButtonElement>('.score-live-review [data-text="Cancel"]')!.click();
  const cancel = await h.next('live_cancel_project');
  assert.deepEqual(cancel.params, {draftId: 'first', expectedRevision: 0, token: 'review-lane'}); h.reply(cancel, state());
  h.reply(await h.next('live_publish_tracks'), {draftId: 'first', expectedRevision: 0,
    publicationTracks: {choices: [{...trackChoice, token: 'fresh-track'}]}});
  const fresh = await h.next('live_publish_lanes');
  assert.equal(fresh.params.token, 'fresh-track');
  h.reply(fresh, {draftId: 'first', expectedRevision: 0, publicationLanes: [{token: 'fresh-lane', takeLaneIndex: 1, laneName: 'Alternate'}]});
  await wait(() => !lane.disabled && !lane.closest('[hidden]'));
  assert.equal(lane.value, '');
  assert.equal(h.button('Create Take Lane Clip').disabled, true);
  assert.equal(h.requests.some(request => request.method === 'live_confirm_project'), false);
});

test('reopened Take Lane overwrites keep the lane and Clip visible and require explicit confirmation', async t => {
  const h = await harness(t), doc = h.dom.window.document;
  h.socket.receive({state: h.state({live: {status: 'review', linked: false, canChoose: true, canPublish: true, preview: {
    purpose: 'publish', token: 'replace-take', revision: 0, previews: [],
    takeLaneDestination: {trackIndex: 2, trackName: 'Keys', takeLaneIndex: 1, laneName: 'Alternate'},
    overwrites: [{partIndex: 0, clipName: 'Previous take', noteCount: 4}],
    actions: [{type: 'create_midi_clip', name: 'Phrase', startBeat: 16, durationBeats: 4, laneIndex: 1, requireEmpty: false,
      notes: [{pitch: 60, startTime: 0, duration: 1}]}],
  }}})});
  const panel = doc.getElementById('scoreFilePanel')!, apply = h.button('Overwrite 1 Clip');
  panel.querySelector<HTMLButtonElement>('header button')!.click();
  assert.ok(apply.disabled && panel.hidden);
  h.button('Live').click(); h.button('Review changes').click();
  assert.equal(apply.disabled, false); assert.notEqual(doc.activeElement, apply);
  assert.match(panel.querySelector('.score-set-preview')!.textContent!, /16–20.*Phrase.*Track 3 Keys.*Take Lane 2 Alternate.*Previous take.*4 → 1/);
  apply.click();
  assert.deepEqual((await h.next('live_confirm_project')).params, {draftId: 'first', expectedRevision: 0, token: 'replace-take'});
});
