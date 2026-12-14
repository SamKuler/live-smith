import { readLeafDraft as readScoreDraft } from '../../score/support/leaf-storage.js';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { passagePreviewXml } from '../../score/support/passage-preview.js';
import { deleteLibraryMaterial, listLibraryMaterials, readLibraryPassage } from '../../../src/storage/material-library.js';
import { mutateMaterialLibrary } from '../../../src/app/session/material-library-events.js';
import test from 'node:test';
import { TextEncoder, TextDecoder } from 'node:util';
import { WebSocket } from 'ws';
import { scorePublicationHost, takeLanePublicationHost, score, playedNote } from '../../live/support/score-publication-host.js';
import { LiveMutationQueue } from '../../../src/app/live-mutation-queue.js';
import { JSDOM, VirtualConsole } from 'jsdom';
import { createScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { importScoreFile } from '../../../src/score/files.js';
import { saveScoreArtifact } from '../../../src/storage/score-artifacts.js';
import { readScoreDraft as readOwnerDraft, readScoreOriginal } from '../../../src/storage/score-drafts.js';
import { readProjectClipLedger } from '../../../src/storage/score-live-project.js';
import { clarinetLayoutProject } from '../../app/score/support/transposing-score.js';
import { staffRolePosition, staffRoleXml } from '../../app/score/support/staff-role.js';
import { inspectScoreStaffRole } from '../../../src/score/staff-role.js';
import { child, childElements, childText, parseMusicXml } from '../../../src/score/xml.js';
import { documentInfoScore } from '../../score/support/document-info.js';
import { annotatedScore } from '../../score/support/musicxml.js';
import { linkedStaffScore } from '../../score/support/layout-selection.js';
import { parseScoreClipboard } from '../../../src/score/clipboard-validation.js';
import { publicationScore } from '../../app/score/support/publication-window.js';
import { scoreWindowFixture, waitForScore } from '../../app/score/support/window-fixture.js';
import { installNotationDom } from '../tools/support/notation-dom.js';

async function renderedScoreWindow(t: test.TestContext, languages?: string[],
  options: { reopen?: Awaited<ReturnType<typeof scoreWindowFixture>>; platform?: 'MacIntel' | 'Win32'; live?: NonNullable<Parameters<typeof scoreWindowFixture>[1]>['live'] } = {}) {
  const fixture = options.reopen ?? await scoreWindowFixture(t, options.live ? {live: options.live} : {});
  const h = options.reopen ? { ...fixture, ...await fixture.reopen() } : fixture;
  const errors: Error[] = [];
  const console = new VirtualConsole(); console.on('jsdomError', error => errors.push(error));
  const sockets: WebSocket[] = [];
  const requests: { method: string; params: unknown }[] = [];
  const replies: {id?:string;error?:unknown;state?:unknown;result?:unknown}[] = [];
  const dom = new JSDOM(h.html, { url: h.bridge.url, runScripts: 'dangerously', virtualConsole: console,
    beforeParse(window) {
      Object.defineProperty(window.navigator, 'platform', { value: options.platform ?? 'Win32' });
      if (languages) Object.defineProperty(window.navigator, 'languages', {value:languages});
      Object.assign(window, { TextEncoder, TextDecoder });
      window.WebSocket = class extends WebSocket {
        constructor(url: string) { super(url, { origin: new URL(h.bridge.url).origin }); sockets.push(this); this.on('message',raw=>replies.push(JSON.parse(String(raw)))); }
        override send(data: Parameters<WebSocket['send']>[0], options?: Parameters<WebSocket['send']>[1] | Parameters<WebSocket['send']>[2], cb?: Parameters<WebSocket['send']>[2]) {
          if (typeof data === 'string') requests.push(JSON.parse(data));
          if (!options || typeof options === 'function') super.send(data, options);
          else super.send(data, options, cb);
        }
      } as unknown as typeof window.WebSocket;
      window.fetch = (async (input: string, options: RequestInit = {}) => {
        let body = options.body;
        if (body instanceof window.Blob) {
          body = await new Promise<ArrayBuffer>((resolve, reject) => {
            const reader = new window.FileReader(); reader.onload = () => resolve(reader.result as ArrayBuffer); reader.onerror = () => reject(reader.error); reader.readAsArrayBuffer(body as Blob);
          });
        }
        const controller = new AbortController();
        if (options.signal?.aborted) controller.abort();
        options.signal?.addEventListener('abort', () => controller.abort(), { once: true });
        return fetch(new URL(input, h.bridge.url), { ...options, signal: controller.signal, ...(body === undefined ? {} : { body }), headers: { ...options.headers, Origin: new URL(h.bridge.url).origin } });
      }) as typeof window.fetch;
    },
  });
  Object.assign(dom.window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true; },
    close(this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new dom.window.Event('close')); },
  });
  installNotationDom(dom.window);
  t.after(() => { dom.window.dispatchEvent(new dom.window.Event('pagehide')); dom.window.close(); for (const socket of sockets) socket.terminate(); assert.deepEqual(errors, []); });
  const doc = dom.window.document;
  const button = (label: string) => label === 'Apply annotation' || label === 'Cancel annotation' ? doc.querySelector<HTMLButtonElement>(`[data-score-action="${label === 'Apply annotation' ? 'apply-annotation' : 'cancel-annotation'}"]`)! : doc.querySelector<HTMLButtonElement>(`button[data-text="${label}"],button[data-label="${label}"],button[data-icon-label="${label}"]`)!;
  const field = <T extends HTMLElement>(name: string) => doc.querySelector<T>(`[name="${name}"]`)!;
  await h.bridge.ready; await waitForScore(() => Boolean(button('File')) && !button('File').disabled);
  return { h, dom, doc, button, field, requests, replies };
}

function openScoreShortcuts(view: Awaited<ReturnType<typeof renderedScoreWindow>>, name = 'Keyboard shortcuts', helpName = 'Help') {
  const { doc, button, dom } = view;
  const help = doc.querySelector<HTMLElement>(`[role=menu][aria-label="${helpName}"]`)!;
  (help.previousElementSibling as HTMLButtonElement).click();
  button('Keyboard shortcuts').click();
  const dialog = doc.querySelector<HTMLDialogElement>(`dialog[aria-label="${name}"]`)!;
  assert.equal(dialog.open, true);
  const action = (label: string) => dialog.querySelector<HTMLButtonElement>(`button[data-label="${label}"], button[data-icon-label="${label}"]`)!;
  const edit = (command: string) => dialog.querySelector<HTMLButtonElement>(`[data-shortcut-edit="${command}"]`)!;
  const restore = (command: string) => dialog.querySelector<HTMLButtonElement>(`[data-shortcut-restore="${command}"]`)!;
  const key = (target: Element, name: string, options: KeyboardEventInit = {}) => target.dispatchEvent(
    new dom.window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...options }),
  );
  const capture = (command: string) => {
    edit(command).click();
    const field = dialog.querySelector<HTMLInputElement>('[name=score-shortcut-capture]')!;
    assert.equal(doc.activeElement, field);
    return field;
  };
  return { dialog, action, capture, edit, restore, key };
}

test('shortcut changes dispatch real score commands and synchronize command hints after reopening', async t => {
  const first = await renderedScoreWindow(t);
  const { h, doc, dom } = first;
  await h.state.importFile('Keyboard.musicxml', Buffer.from(annotatedScore));
  const note = () => doc.querySelector<SVGElement>('[data-note-id="melody"]')!;
  await waitForScore(() => Boolean(note()));
  note().dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));

  const settings = openScoreShortcuts(first);
  const capture = settings.capture('transposeUp'), edit = settings.edit('transposeUp');
  assert.equal(settings.key(capture, 'w', { ctrlKey: true }), true);
  assert.equal(h.state.snapshot().shortcutPreferences.revision, 0);
  capture.dispatchEvent(new dom.window.CompositionEvent('compositionstart', { bubbles: true }));
  assert.equal(settings.key(capture, 'H', { shiftKey: true }), true);
  capture.dispatchEvent(new dom.window.CompositionEvent('compositionend', { bubbles: true }));
  assert.equal(settings.key(capture, 'H', { shiftKey: true }), false);
  await waitForScore(() => edit.textContent === 'Shift+H');
  const menu = doc.querySelector('[data-score-command=transposeUp]')!;
  assert.equal(menu.getAttribute('aria-keyshortcuts'), 'Shift+H');
  settings.action('Close').click();

  const start = inspectScoreDocument(h.state.snapshot().workspace.document).notes.find(note => note.id === 'melody')!.midiPitch!;
  const octave = doc.querySelector<HTMLInputElement>('[name=octave]')!;
  octave.focus();
  assert.equal(settings.key(octave, 'H', { shiftKey: true }), true);
  note().focus();
  assert.equal(settings.key(note(), 'ArrowUp'), true);
  assert.equal(settings.key(note(), 'H', { shiftKey: true, isComposing: true }), true);
  assert.equal(settings.key(note(), 'H', { shiftKey: true }), false);
  await waitForScore(() => inspectScoreDocument(h.state.snapshot().workspace.document).notes.find(note => note.id === 'melody')?.midiPitch === start + 1);

  note().focus();
  assert.equal(settings.key(note(), 'P', { ctrlKey: true, shiftKey: true }), false);
  const query = doc.querySelector<HTMLInputElement>('.score-command-search input')!;
  query.value = 'Shift+H'; query.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  assert.equal(doc.querySelector('.score-command-search [role=option]')?.textContent?.includes('Transpose up a semitone'), true);
  assert.equal(settings.key(query, 'Escape'), false);

  const reopened = await renderedScoreWindow(t, undefined, { reopen: h, platform: 'MacIntel' });
  assert.notEqual(reopened.h.configuration.instanceId, h.configuration.instanceId);
  const openedSettings = openScoreShortcuts(reopened);
  assert.equal(openedSettings.edit('transposeUp').textContent, 'Shift+H');
  assert.equal(openedSettings.edit('redo').textContent, 'Command+Shift+Z');
  assert.equal(reopened.doc.querySelector('[data-score-command=redo] kbd')?.textContent, '⇧⌘Z');
  openedSettings.action('Close').click();
  const reopenedNote = () => reopened.doc.querySelector<SVGElement>('[data-note-id="melody"]')!;
  await waitForScore(() => Boolean(reopenedNote()));
  reopenedNote().dispatchEvent(new reopened.dom.window.MouseEvent('click', { bubbles: true }));
  reopenedNote().focus();
  assert.equal(openedSettings.key(reopenedNote(), 'P', { metaKey: true, shiftKey: true }), false);
  openedSettings.key(reopened.doc.querySelector('.score-command-search input')!, 'Escape');
  assert.equal(openedSettings.key(reopenedNote(), 'H', { shiftKey: true }), false);
  await waitForScore(() => inspectScoreDocument(reopened.h.state.snapshot().workspace.document).notes.find(note => note.id === 'melody')?.midiPitch === start + 2);
});

test('shortcut conflicts name the affected command, require a decision and preserve saved keys on invalid imports', async t => {
  const view = await renderedScoreWindow(t);
  const { h, doc } = view;
  h.state.updateLanguage('zh-CN');
  await waitForScore(() => doc.documentElement.lang === 'zh-CN');
  const s = openScoreShortcuts(view, '快捷键', '帮助');
  assert.match(s.edit('redo').getAttribute('aria-label')!, /重做/);
  assert.equal(s.edit('redo').textContent, 'Ctrl+Shift+Z');
  assert.equal(s.action('Close').getAttribute('aria-label'), '关闭');
  const restoreNoteInput = s.restore('noteInput');
  assert.equal(restoreNoteInput.hidden, true);
  assert.equal(restoreNoteInput.disabled, true);
  s.key(s.capture('redo'), 'N');
  assert.match(s.dialog.querySelector('[role=alert]')!.textContent!, /音符输入/);
  assert.equal(s.action('Replace shortcut').hidden, false);
  s.action('Cancel').click();
  assert.equal(s.edit('noteInput').textContent, 'N');
  assert.equal(h.state.snapshot().shortcutPreferences.revision, 0);
  s.key(s.capture('redo'), 'N');
  s.action('Replace shortcut').click();
  await waitForScore(() => s.edit('redo').textContent === 'N');
  assert.equal(s.edit('noteInput').textContent, '未分配');
  assert.equal(doc.querySelector('[data-score-command=noteInput]')?.hasAttribute('aria-keyshortcuts'), false);

  const json = s.dialog.querySelector<HTMLTextAreaElement>('[name=score-shortcut-json]')!;
  s.action('Export JSON').click();
  assert.equal(json.readOnly, true);
  const exported = json.value;
  assert.deepEqual(JSON.parse(exported), { version: 1, overrides: { redo: [{ key: 'N' }], noteInput: [] } });
  s.action('Done').click();

  assert.equal(restoreNoteInput.hidden, false);
  assert.equal(restoreNoteInput.getAttribute('aria-label'), '恢复「音符输入」的默认快捷键');
  assert.equal(restoreNoteInput.title, '恢复默认');
  restoreNoteInput.focus();
  assert.equal(doc.activeElement, restoreNoteInput);
  restoreNoteInput.click();
  assert.match(s.dialog.querySelector('[role=alert]')!.textContent!, /重做/);
  s.action('Replace shortcut').click();
  await waitForScore(() => s.edit('noteInput').textContent === 'N');
  assert.equal(restoreNoteInput.hidden, true);
  assert.equal(s.edit('redo').textContent, '未分配');
  s.action('Restore all defaults').click();
  await waitForScore(() => s.edit('redo').textContent === 'Ctrl+Shift+Z');

  s.action('Import JSON').click();
  json.value = exported;
  s.action('Apply shortcuts').click();
  await waitForScore(() => s.edit('redo').textContent === 'N');
  assert.equal(h.state.snapshot().shortcutPreferences.revision, 4);

  s.action('Import JSON').click();
  const saved = h.state.snapshot().shortcutPreferences;
  for (const invalid of [
    { version: 2, overrides: {} },
    { version: 1, overrides: { redo: [{ key: 'F12' }] } },
    { version: 1, overrides: { unknown: [{ key: 'N' }] } },
    { version: 1, overrides: { redo: [{ key: 'N' }] } },
    { version: 1, overrides: { undo: [], noteInput: [{ key: 'Primary+Z' }] } },
    { version: 1, overrides: { redo: [], noteInput: [{ key: 'Shift+Z', primary: true }] } },
    { version: 1, overrides: { octaveUp: [], noteInput: [{ key: 'Shift+ArrowUp' }] } },
  ]) {
    json.value = JSON.stringify(invalid);
    s.action('Apply shortcuts').click();
    assert.equal(s.dialog.querySelector('[role=status]')!.textContent, '请选择有效的快捷键配置。');
    assert.equal(s.edit('redo').textContent, 'N');
    assert.deepEqual(h.state.snapshot().shortcutPreferences, saved);
  }
  s.action('Done').click();
});

test('remapped note entry retains pitch typing, caret navigation and native text keys', async t => {
  const view = await renderedScoreWindow(t);
  const { h, doc, dom } = view;
  const s = openScoreShortcuts(view);
  const config = { version: 1, overrides: { enterNote: [{ key: 'J' }], endInput: [{ key: 'H' }] } };
  const reserved = 'This shortcut is reserved for note input navigation.';
  for (const command of ['enterNote', 'endInput']) {
    s.key(s.capture(command), 'ArrowUp');
    assert.equal(s.dialog.querySelector('[role=status]')!.textContent, reserved);
    assert.equal(s.action('Replace shortcut').hidden, true);
    assert.equal(h.state.snapshot().shortcutPreferences.revision, 0);
    s.action('Cancel').click();
  }
  s.action('Import JSON').click();
  const json = s.dialog.querySelector<HTMLTextAreaElement>('[name=score-shortcut-json]')!;
  json.value = JSON.stringify({ version: 1, overrides: { enterNote: [{ key: 'ArrowUp', shift: true }], octaveUp: [] } });
  s.action('Apply shortcuts').click();
  assert.equal(s.dialog.querySelector('[role=status]')!.textContent, reserved);
  assert.equal(h.state.snapshot().shortcutPreferences.revision, 0);
  json.value = JSON.stringify(config);
  s.action('Apply shortcuts').click();
  await waitForScore(() => s.edit('enterNote').textContent === 'J');
  s.action('Close').click();

  const canvas = doc.querySelector<HTMLElement>('.score-canvas-scroll')!;
  const toggle = doc.querySelector('[data-score-command=noteInput]')!;
  canvas.focus();
  assert.equal(s.key(canvas, 'N'), false);
  assert.equal(toggle.getAttribute('aria-pressed'), 'true');
  const revision = h.state.snapshot().workspace.document.revision;
  assert.equal(s.key(canvas, 'Enter'), true);
  assert.equal(s.key(canvas, 'Escape'), true);
  assert.equal(toggle.getAttribute('aria-pressed'), 'true');
  assert.equal(s.key(canvas, 'ArrowRight'), false);
  const octave = doc.querySelector<HTMLInputElement>('[name=octave]')!;
  octave.focus();
  assert.equal(s.key(octave, 'J'), true);
  canvas.focus();
  assert.equal(s.key(canvas, 'J'), false);
  await waitForScore(() => h.state.snapshot().workspace.document.revision === revision + 1, 'Remapped Insert note did not save an edit');
  canvas.focus();
  assert.equal(s.key(canvas, 'G'), false);
  await waitForScore(() => h.state.snapshot().workspace.document.revision === revision + 2);
  const notes = inspectScoreDocument(h.state.snapshot().workspace.document).notes;
  assert.ok(notes.some(note => note.pitch?.step === 'G'));
  canvas.dispatchEvent(new dom.window.CompositionEvent('compositionstart', { bubbles: true }));
  assert.equal(s.key(canvas, 'H'), true);
  canvas.dispatchEvent(new dom.window.CompositionEvent('compositionend', { bubbles: true }));
  assert.equal(s.key(canvas, 'H'), false);
  assert.equal(toggle.getAttribute('aria-pressed'), 'false');
});

test('focus selection help and execution follow the effective Enter binding', async t => {
  const view = await renderedScoreWindow(t), { h, doc, dom } = view;
  await h.state.importFile('Selection.musicxml', Buffer.from(annotatedScore));
  const note = (id: string) => doc.querySelector<SVGElement>(`[data-note-id="${id}"]`)!;
  await waitForScore(() => Boolean(note('bass') && note('next')));
  const s = openScoreShortcuts(view);
  const selectionHelp = () => s.dialog.querySelector('[data-label="Select the focused item"]')?.nextElementSibling?.textContent;
  assert.equal(selectionHelp(), 'Enter / Space');
  s.key(s.capture('delete'), 'Enter');
  s.action('Replace shortcut').click();
  await waitForScore(() => s.edit('delete').textContent === 'Enter');
  assert.equal(selectionHelp(), 'Space');
  h.state.updateLanguage('zh-CN');
  await waitForScore(() => doc.documentElement.lang === 'zh-CN');
  assert.equal(selectionHelp(), '空格键');
  s.action('Close').click();

  const click = (id: string) => note(id).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  click('bass');
  note('next').focus();
  const revision = h.state.snapshot().workspace.document.revision;
  assert.equal(s.key(note('next'), ' '), false);
  await waitForScore(() => note('next').getAttribute('aria-pressed') === 'true');
  assert.equal(note('bass').getAttribute('aria-pressed'), 'false');
  assert.equal(h.state.snapshot().workspace.document.revision, revision);

  click('bass');
  await waitForScore(() => note('bass').getAttribute('aria-pressed') === 'true');
  note('next').focus();
  assert.equal(s.key(note('next'), 'Enter'), false);
  await waitForScore(() => h.state.snapshot().workspace.document.revision === revision + 1 && !note('bass'));
  assert.ok(note('next'));
  const restored = openScoreShortcuts(view, '快捷键', '帮助');
  restored.action('Restore all defaults').click();
  await waitForScore(() => selectionHelp() === 'Enter／空格键');
  restored.action('Close').click();
  note('next').focus();
  assert.equal(restored.key(note('next'), 'Enter'), false);
  await waitForScore(() => note('next').getAttribute('aria-pressed') === 'true');
  assert.equal(h.state.snapshot().workspace.document.revision, revision + 1);
});

test('selecting guitar in the initial part creates a single six-string TAB score directly', async t => {
  const { h, button, field, dom } = await renderedScoreWindow(t);
  button('File').click(); button('New score').click();
  field<HTMLInputElement>('title').value = 'Guitar study';
  const guitar = field<HTMLSelectElement>('new-score-instrument');
  guitar.value = 'guitar-tab'; guitar.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  button('Create score').click();
  await waitForScore(() => h.state.snapshot().draft.title === 'Guitar study' && !button('File').disabled);
  const score = parseMusicXml(h.state.snapshot().workspace.document.xml);
  assert.equal(score.getElementsByTagName('part').length, 1);
  assert.deepEqual(Array.from(score.getElementsByTagName('clef'), clef => childText(clef, 'sign')), ['TAB']);
  assert.deepEqual(Array.from(score.getElementsByTagName('staff-tuning'), tuning => childText(tuning, 'tuning-step')), ['E', 'A', 'D', 'G', 'B', 'E']);
});

test('system-language instrumentation keeps row focus and saves the ordered parts for reopening and further additions', async t => {
  const {h, doc, dom, button, field} = await renderedScoreWindow(t, ['zh-CN', 'en']);
  h.state.updateLanguage('system');
  await waitForScore(() => doc.documentElement.lang === 'zh-CN');
  const original = h.state.snapshot().draft.id;
  const requests: { method: string; params: unknown }[] = [];
  const socket = dom.window.WebSocket.prototype, send = socket.send;
  socket.send = function (data) { if (typeof data === 'string') requests.push(JSON.parse(data)); send.call(this, data); };
  button('File').click(); button('New score').click();
  const title = field<HTMLInputElement>('title'), form = title.form!;
  const picker = field<HTMLSelectElement>('new-score-instrument');
  const byName = (name: string) => form.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
  const rows = () => [...form.querySelectorAll('li')];
  function add(preset: string) {
    byName('加入乐器').click();
    const instrument = rows().at(-1)!.querySelector<HTMLSelectElement>('[name=new-score-instrument]')!;
    assert.equal(doc.activeElement, instrument);
    instrument.value = preset; instrument.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  }
  assert.equal(doc.activeElement, title); assert.equal(picker.selectedOptions[0]?.textContent, '钢琴');
  assert.deepEqual(['measures','beats','beatType'].map(name => field<HTMLInputElement>(name).value), ['8','4','4']);
  byName('移除钢琴').click(); assert.equal(rows().length, 0); assert.equal(doc.activeElement, byName('加入乐器'));
  assert.equal(button('Create score').disabled, true);
  add('clarinet-bb'); add('horn-f'); add('clarinet-bb'); add('viola'); add('trumpet-bb');
  const clarinet = rows()[2]!;
  byName('上移3 · 降 B 单簧管').click();
  assert.equal(rows()[1], clarinet); assert.ok(clarinet.contains(doc.activeElement));
  byName('下移2 · 降 B 单簧管').click(); assert.equal(rows()[2], clarinet); assert.ok(clarinet.contains(doc.activeElement));
  byName('移除2 · F 调圆号').click(); assert.ok(clarinet.contains(doc.activeElement));
  add('horn-f');
  assert.equal(button('Create score').disabled, false); title.value = '管弦乐';
  button('Create score').click();
  await waitForScore(() => h.state.snapshot().draft.title === '管弦乐' && !button('File').disabled);
  const id = h.state.snapshot().draft.id;
  assert.deepEqual(requests.find(request => request.method === 'create')!.params, {
    title:'管弦乐', parts:['clarinet-bb','clarinet-bb','viola','trumpet-bb','horn-f'], locale:'zh-CN', measures:8, meter:{beats:4,beatType:4},
  });
  const names = ['降 B 单簧管', '降 B 单簧管', '中提琴', '降 B 小号', 'F 调圆号'];
  assert.deepEqual(inspectScoreDocument((await readScoreDraft(h.directory,h.session.id,id)).document).parts.map(part => part.name), names);
  async function open(draft: string) {
    button('File').click(); button('Open saved score…').click();
    const saved = field<HTMLSelectElement>('score-draft'); saved.value = draft; saved.dispatchEvent(new dom.window.Event('change'));
    await waitForScore(() => h.state.snapshot().draft.id === draft && !button('File').disabled);
  }
  await open(original); await open(id);
  assert.deepEqual(inspectScoreDocument(h.state.snapshot().workspace.document).parts.map(part => part.name), names);
  const menu = [...doc.querySelectorAll<HTMLButtonElement>('button[aria-haspopup=menu]')].find(item => item.textContent?.startsWith('乐谱'))!;
  menu.click(); button('Add part…').click();
  const next = field<HTMLSelectElement>('add-part-instrument'); next.value = 'double-bass'; next.dispatchEvent(new dom.window.Event('change'));
  assert.equal(field<HTMLInputElement>('add-part-name').value, '低音提琴');
  const reference = field<HTMLSelectElement>('add-part-reference'); reference.selectedIndex = 1; reference.dispatchEvent(new dom.window.Event('change'));
  doc.querySelector<HTMLButtonElement>('[data-score-action="create-part"]')!.click();
  await waitForScore(() => h.state.snapshot().workspace.document.revision === 1 && !doc.querySelector('[name=add-part-name]'));
  assert.deepEqual(inspectScoreDocument(h.state.snapshot().workspace.document).parts.map(part => part.name), [...names, '低音提琴']);
});

test('standalone tuning reads preserve the current score and selection', async t => {
  const { h, doc, dom, field } = await renderedScoreWindow(t);
  const before = await h.state.importFile('Guitar.musicxml', Buffer.from(annotatedScore));
  const note = () => doc.querySelector<SVGElement>('[data-note-id="melody"]');
  await waitForScore(() => Boolean(note()));
  note()!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await waitForScore(() => note()?.getAttribute('aria-pressed') === 'true');
  const score = [...doc.querySelectorAll<HTMLButtonElement>('button[aria-haspopup=menu]')].find(button => button.textContent?.startsWith('Score'))!;
  score.click(); doc.querySelector<HTMLButtonElement>('button:has([data-label="Tuning and capo…"])')!.click();
  await waitForScore(() => field<HTMLInputElement>('tuning-string-1')?.value === 'E4');
  assert.equal(field<HTMLInputElement>('tuning-capo').value, '0');
  assert.equal(note()?.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(h.state.snapshot(), before);
});

for (const emptyStaff of [false, true]) test(`the rendered score window reads and saves staff playback on the ${emptyStaff ? 'empty staff' : 'selected note staff'}`, async t => {
  const { h, doc, dom, field } = await renderedScoreWindow(t);
  const xml = emptyStaff ? staffRoleXml.replace(/<backup>[\s\S]*?<\/measure>/, '</measure>') : staffRoleXml;
  const before = await h.state.importFile('Guitar.musicxml', Buffer.from(xml));
  const note = () => doc.querySelector(`[data-note-id="${emptyStaff ? 'upper' : 'lower'}"]`);
  await waitForScore(() => Boolean(note()));
  note()!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await waitForScore(() => note()?.getAttribute('aria-pressed') === 'true');
  const staff = field<HTMLInputElement>('cursor-staff');
  if (emptyStaff) {
    staff.value = '2';
    staff.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  }
  const scoreMenu = doc.querySelector('[role=menu][aria-label="Score"]')!;
  (scoreMenu.previousElementSibling as HTMLButtonElement).click();
  scoreMenu.querySelector<HTMLButtonElement>('button:has([data-label="Staff playback…"])')!.click();
  const role = () => field<HTMLSelectElement>('staff-role-role');
  await waitForScore(() => role()?.value === 'cue' && !role().disabled);
  assert.deepEqual(h.state.snapshot(), before);
  assert.equal(note()?.getAttribute('aria-pressed'), 'true');

  role().value = 'alternate';
  role().dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  doc.querySelector<HTMLButtonElement>('.score-staff-role-properties button[data-label="Apply"]')!.click();
  await waitForScore(() => !role() && h.state.snapshot().saveState === 'saved');
  const { document } = await readOwnerDraft(h.directory, h.session.id, before.draft.id);
  assert.equal(document.revision, before.draft.revision + 1);
  const position = emptyStaff ? {...staffRolePosition, offset:'0'} : staffRolePosition;
  assert.equal(inspectScoreStaffRole(document, position).role, 'alternate');
  await waitForScore(() => note()?.getAttribute('aria-pressed') === 'true' && doc.querySelector('.score-workspace')?.getAttribute('aria-busy') === 'false');
  assert.equal(doc.querySelector<HTMLElement>('.score-position')!.hidden, false);
  assert.equal(staff.value, '2');
});

test('rendered score page imports a real file and saves selected pitch, undo and reopen through HTTP and WebSocket', async t => {
  const { h, dom, doc, button, field } = await renderedScoreWindow(t);
  const file = new dom.window.File([annotatedScore], 'Theme.musicxml', { type: 'application/vnd.recordare.musicxml+xml' });
  const upload = doc.querySelector<HTMLInputElement>('input[type=file]')!;
  Object.defineProperty(upload, 'files', { configurable: true, value: [file] });
  upload.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await waitForScore(() => h.state.snapshot().draft.original?.name === 'Theme.musicxml' && !button('File').disabled, 'Imported score did not become the saved active draft');
  const imported = h.state.snapshot(), draftId = imported.draft.id;
  assert.equal((await readScoreOriginal(h.directory, h.session.id, draftId))!.bytes.toString(), annotatedScore);
  await waitForScore(() => Boolean(doc.querySelector('[data-note-id="melody"]')));
  doc.querySelector<HTMLElement>('[data-note-id="melody"]')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  field<HTMLSelectElement>('note-input-mode').value = 'pitched'; field('note-input-mode').dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await waitForScore(() => !field<HTMLSelectElement>('pitch').disabled);
  field<HTMLSelectElement>('pitch').value = 'F'; field('pitch').dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  button('Apply').click();
  await waitForScore(() => h.state.snapshot().workspace.document.revision === 1 && h.state.snapshot().saveState === 'saved' && !button('Undo').disabled);
  assert.equal(inspectScoreDocument((await readScoreDraft(h.directory, h.session.id, draftId)).document).notes.find(note => note.id === 'melody')!.midiPitch, 65);
  button('Undo').click();
  await waitForScore(() => h.state.snapshot().workspace.document.revision === 2 && h.state.snapshot().saveState === 'saved' && !button('Redo').disabled);
  assert.equal(inspectScoreDocument((await readScoreDraft(h.directory, h.session.id, draftId)).document).notes.find(note => note.id === 'melody')!.midiPitch, 64);
  button('File').click(); button('Save version').click();
  await waitForScore(() => h.state.snapshot().draft.published?.documentRevision === 2 && !button('File').disabled);
  [...doc.querySelectorAll<HTMLButtonElement>('button[aria-haspopup=menu]')].find(button => button.textContent?.startsWith('Edit'))!.click(); button('Add annotation…').click(); field<HTMLInputElement>('annotation-text').value = '轻柔地'; field('annotation-text').dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  button('Apply annotation').click();
  await waitForScore(() => h.state.snapshot().workspace.document.revision === 3 && h.state.snapshot().saveState === 'saved' && !button('Undo').disabled);
  const annotation = inspectScoreDocument(h.state.snapshot().workspace.document).annotations.find(value => value.kind === 'words' && value.text === '轻柔地')!;
  assert.ok(annotation); await waitForScore(() => [...doc.querySelectorAll<SVGElement>('[data-annotation-ids][aria-pressed=true]')].some(glyph => (JSON.parse(glyph.dataset.annotationIds!) as string[]).includes(annotation.id)));
  assert.equal(doc.querySelector<HTMLElement>('.score-publication-state')!.hidden, true);
  button('File').click(); button('Save version').click(); await waitForScore(() => h.state.snapshot().draft.published?.documentRevision === 3 && !button('File').disabled);
  assert.equal(doc.querySelector<HTMLElement>('.score-publication-state')!.hidden, false);
  button('File').click(); button('New score').click(); field<HTMLInputElement>('title').value = 'Second score';
  doc.querySelector<HTMLFormElement>('.score-new-form')!.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await waitForScore(() => h.state.snapshot().draft.title === 'Second score' && !button('File').disabled);
  assert.notEqual(h.state.snapshot().draft.id, draftId);
  button('File').click(); const drafts = field<HTMLSelectElement>('score-draft'); drafts.value = draftId;
  drafts.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await waitForScore(() => h.state.snapshot().draft.id === draftId && !button('File').disabled);
  assert.equal(doc.title, 'Theme & variation 🎵 — Live Smith');
  assert.ok(inspectScoreDocument(h.state.snapshot().workspace.document).annotations.some(value => value.id === annotation.id));
  assert.equal(inspectScoreDocument(h.state.snapshot().workspace.document).notes.find(note => note.id === 'melody')!.midiPitch, 64);
  assert.equal((await readScoreDraft(h.directory, h.session.id, draftId)).document.revision, 3);
});

test('the standalone window reads and exports a written part when the hidden part needs concert pitch', async t => {
  const { h, dom, doc, button } = await renderedScoreWindow(t);
  const owner = clarinetLayoutProject(), partId = owner.layouts![0]!.partIds![0]!;
  const artifact = await saveScoreArtifact(h.directory, h.session.id, { document: owner, label: 'Clarinet layout', source: { kind: 'editor' } });
  const opened = await h.state.operate('open_artifact', { artifactId: artifact.id });
  const initial = opened.workspace.document;
  assert.equal(initial.pitchView, 'concert');
  const note = inspectScoreDocument(initial).notes.find(value => value.partId === partId)!;
  const label = () => doc.querySelector(`[data-note-id="${note.id}"]`)?.getAttribute('aria-label');
  await waitForScore(() => label()?.includes('C4') === true);

  const written = () => doc.querySelector<HTMLButtonElement>('[data-pitch-view=written]')!;
  (written().closest('[role=menu]')!.previousElementSibling as HTMLButtonElement).click();
  written().click();
  await waitForScore(() => [...doc.querySelectorAll('[role=alert]:not([hidden])')].some(alert => alert.textContent?.includes('falls outside MusicXML octaves')));
  assert.match(label()!, /C4/);

  doc.querySelector<HTMLButtonElement>('[data-layout-id=solo]')!.click();
  await waitForScore(() => label()?.includes('D4') === true);
  assert.equal(written().getAttribute('aria-checked'), 'true');
  assert.deepEqual(h.state.snapshot().workspace.document, initial);

  const files: Array<{ id: string; name: string; base64: string }> = [];
  Object.defineProperty(dom.window, 'webkit', { value: { messageHandlers: { scoreFile: { postMessage(file: typeof files[number]) {
    files.push(file);
    (dom.window as unknown as { LiveSmithScoreFiles: { receive(value: unknown): void } }).LiveSmithScoreFiles.receive({ id: file.id, status: 'saved' });
  } } } } });
  button('File').click(); button('Export score').click();
  const formats = doc.querySelector('[role=menu][aria-label="Export score"]')!;
  [...formats.querySelectorAll('button')].find(item => item.textContent === 'Current layout · MusicXML')!.click();
  await waitForScore(() => files.length === 1);
  const [saved] = files;
  const score = inspectScoreDocument(importScoreFile(Buffer.from(saved!.base64, 'base64'), saved!.name));
  assert.deepEqual(score.parts.map(part => part.id), [partId]);
  assert.deepEqual(score.notes.map(value => [value.pitch?.step, value.midiPitch]), [['D', 60]]);
});

test('printed rehearsal marks select their own source, including grouped runs and a shared orchestral label', async t => {
  const { h, dom, doc, button, field } = await renderedScoreWindow(t);
  const section = (runs: string, offset: number) => '<direction system="only-top"><direction-type>' + runs + '</direction-type><offset>' + offset + '</offset></direction>';
  const run = (id: string, label: string) => '<rehearsal id="' + id + '">' + label + '</rehearsal>';
  const note = '<note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>';
  const part = (id: string, markings: string) => '<part id="' + id + '"><measure number="1"><attributes><divisions>1</divisions></attributes>' + markings + note.repeat(4) + '</measure></part>';
  const xml = '<score-partwise><part-list><score-part id="P"><part-name>Keys</part-name></score-part><score-part id="S"><part-name>Strings</part-name></score-part></part-list>' +
    part('P', section(run('a','A') + run('one','1'),0) + section(run('b','B'),2)) + part('S',section(run('strings','A1'),0)) + '</score-partwise>';
  await h.state.importFile('Sections.musicxml', Buffer.from(xml));
  const glyph = (ids: string[]) => [...doc.querySelectorAll<SVGElement>('[data-annotation-ids]')].find(element =>
    JSON.stringify(JSON.parse(element.dataset.annotationIds!).sort()) === JSON.stringify(ids));
  await waitForScore(() => !!glyph(['a','one','strings']) && !!glyph(['b']));
  glyph(['a','one','strings'])!.dispatchEvent(new dom.window.MouseEvent('click',{ bubbles:true }));
  assert.ok(field<HTMLSelectElement>('annotation-selection').options.length >= 3);
  glyph(['b'])!.dispatchEvent(new dom.window.MouseEvent('click',{ bubbles:true }));
  const text = field<HTMLInputElement>('annotation-text'); assert.equal(text.value,'B');
  text.value='桥段'; text.dispatchEvent(new dom.window.Event('input',{bubbles:true}));
  button('Apply annotation').click();
  const marks = () => inspectScoreDocument(h.state.snapshot().workspace.document).annotations.filter(mark=>mark.kind==='rehearsal');
  await waitForScore(() => marks().some(mark=>mark.id==='b' && mark.text==='桥段'));
  assert.deepEqual(marks().map(mark=>[mark.id,mark.text]),[['a','A'],['one','1'],['b','桥段'],['strings','A1']]);
  await waitForScore(() => !button('Undo').disabled && button('Undo').getAttribute('aria-disabled') !== 'true');
  button('Undo').click(); await waitForScore(() => marks().some(mark=>mark.id==='b' && mark.text==='B'));
});

test('ordinary rehearsal marks own their individual piano staves and also-top keeps both copies editable', async t => {
  const { h, dom, doc, button, field } = await renderedScoreWindow(t);
  const mark = (id: string, text: string, staff: number, system: string, placement: string, offset: number) =>
    `<direction system="${system}" placement="${placement}"><direction-type><rehearsal id="${id}">${text}</rehearsal></direction-type><offset>${offset}</offset><staff>${staff}</staff></direction>`;
  const music = (staff: number) => '<note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type><staff>' + staff + '</staff></note>';
  const both = music(1) + '<backup><duration>4</duration></backup>' + music(2);
  const xml = '<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>' +
    mark('upper', 'S', 1, 'none', 'above', 0) + mark('lower', 'S', 2, 'none', 'below', 0) + mark('echo','Trio',2,'also-top','above',5) + both + '</measure><measure number="2">' + both + '</measure></part></score-partwise>';
  await h.state.importFile('Piano.musicxml', Buffer.from(xml));
  const glyphs = (id: string) => [...doc.querySelectorAll<SVGElement>('[data-annotation-id]')].filter(g => g.dataset.annotationId === id);
  await waitForScore(() => glyphs('echo').length === 2);
  const staff = (node: SVGElement) => node.closest('.osmd-staffline')!;
  assert.notEqual(staff(glyphs('upper')[0]!), staff(glyphs('lower')[0]!));
  const echoed = glyphs('echo');
  assert.deepEqual(new Set(echoed.map(staff)), new Set([staff(glyphs('upper')[0]!),staff(glyphs('lower')[0]!) ]));
  assert.notEqual(echoed[0]!.closest('.vf-measure'),glyphs('upper')[0]!.closest('.vf-measure'));
  glyphs('lower')[0]!.dispatchEvent(new dom.window.MouseEvent('click',{ bubbles:true }));
  const text = field<HTMLInputElement>('annotation-text'); text.value = 'Bass entry'; text.dispatchEvent(new dom.window.Event('input',{bubbles:true}));
  button('Apply annotation').click();
  const rehearsals = () => inspectScoreDocument(h.state.snapshot().workspace.document).annotations.filter(item => item.kind === 'rehearsal');
  await waitForScore(() => rehearsals().some(item=>item.id==='lower' && item.text==='Bass entry'));
  assert.equal(rehearsals().find(item=>item.id==='upper')!.text,'S');
});

test('the File menu adds a source and editing an overlapping local note advances the whole project history', async t => {
  const { h, dom, doc, button, field } = await renderedScoreWindow(t);
  const upload = doc.querySelector<HTMLInputElement>('input[type=file]')!;
  async function importFile(action: string, text: string) {
    button('File').click(); button(action).click();
    const file = new dom.window.File([text], 'Theme.musicxml', { type: 'application/vnd.recordare.musicxml+xml' });
    Object.defineProperty(upload, 'files', { configurable: true, value: [file] });
    upload.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  }
  await importFile('Import score', annotatedScore);
  await waitForScore(() => !!h.state.snapshot().draft.original && !button('File').disabled);
  const draftId = h.state.snapshot().draft.id;
  await importFile('Add to project…', annotatedScore.replace('Test composer', 'Singer'));
  const picker = () => field<HTMLSelectElement>('score-source');
  await waitForScore(() => h.state.snapshot().workspace.document.revision === 1 && !button('File').disabled && picker().options.length === 3);
  const melody = () => {
    const score = inspectScoreDocument(h.state.snapshot().workspace.document);
    return score.parts.map(part => score.notes.find(note => note.partId === part.id && note.tab?.string === 2)!);
  };
  const pitches = () => melody().map(note => note.midiPitch);
  const glyph = (i: number) => doc.querySelector<HTMLElement>(`[data-note-id="${melody()[i]!.id}"]`)!;
  const key = () => doc.querySelector<HTMLElement>('.score-canvas')!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
  const settled = (revision: number) => waitForScore(() => h.state.snapshot().workspace.document.revision === revision && !button('Undo').disabled && !!glyph(1));
  await settled(1);
  glyph(1).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); key();
  await settled(2); assert.deepEqual(pitches(), [64, 65]);
  glyph(0).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, metaKey: true })); key();
  await settled(3); assert.deepEqual(pitches(), [65, 66]);
  button('Undo').click(); await settled(4); assert.deepEqual(pitches(), [64, 65]);
  button('Redo').click(); await settled(5); assert.deepEqual(pitches(), [65, 66]);
  const source = picker().options[2]!.value;
  picker().value = source; picker().dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await waitForScore(() => Boolean(doc.querySelector('[data-note-id="melody"]')));
  doc.querySelector<HTMLElement>('[data-note-id="melody"]')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  field<HTMLSelectElement>('note-input-mode').value = 'pitched'; field('note-input-mode').dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await waitForScore(() => !field<HTMLSelectElement>('pitch').disabled);
  field<HTMLSelectElement>('pitch').value = 'G'; field<HTMLSelectElement>('accidental').value = '0'; field('pitch').dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  button('Apply').click();
  await waitForScore(() => h.state.snapshot().workspace.document.revision === 6 && !button('Undo').disabled);
  assert.deepEqual(pitches(), [65, 67]);
  button('Undo').click(); await waitForScore(() => h.state.snapshot().workspace.document.revision === 7);
  assert.deepEqual(pitches(), [65, 66]);
  assert.equal(h.state.snapshot().draft.id, draftId);
  assert.equal(picker().value, source);
  await waitForScore(() => !button('Note input').disabled);
  const noteChoices = field<HTMLSelectElement>('note-selection');
  if ([...noteChoices.options].some(option => option.value === 'rest')) {
    noteChoices.value = 'rest'; noteChoices.dispatchEvent(new dom.window.Event('change'));
  }
  doc.querySelector<HTMLElement>('[data-note-id="rest"]')?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  button('Note input').click();
  const length = field<HTMLSelectElement>('note-value'); length.value = 'quarter'; length.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  const canvas = doc.querySelector<HTMLElement>('.score-canvas')!;
  for (const key of ['c', 'd']) canvas.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  await waitForScore(() => h.state.snapshot().workspace.document.revision === 9, 'Both queued notes must be saved');
  const result = await h.state.operate('source_view', { draftId, expectedRevision: 9, sourceId: source });
  assert.deepEqual(inspectScoreDocument(result.workspace.document).notes.filter(note => note.measureIndex === 1 && note.kind === 'pitched').map(note => [note.at, note.pitch!.step]), [['4','C'],['5','D']]);

});


test('Score information applies one editable draft revision, cancels locally and reopens the saved project and originals', async t => {
  const { h, doc, dom, button, field } = await renderedScoreWindow(t, ['zh-CN', 'en']);
  const original = Buffer.from(documentInfoScore);
  const first = await h.state.importFile('Original.musicxml', original);
  const draftId = first.draft.id;
  const scoreMenu = () => [...doc.querySelectorAll<HTMLButtonElement>('button[aria-haspopup=menu]')].find(button => button.textContent?.startsWith('Score') || button.textContent?.startsWith('乐谱'))!;
  const openInfo = async () => {
    await waitForScore(() => !button('Score information…').disabled);
    scoreMenu().click(); button('Score information…').click();
  };
  const history = async (command:'Undo'|'Redo') => {
    await waitForScore(() => !button(command).disabled);
    button(command).click();
  };
  const form = () => field<HTMLTextAreaElement>('document-info-title').form!;
  const formsButton = (label: string) => form().querySelector<HTMLButtonElement>(`button[data-label="${label}"]`)!;
  const change = (key: string, value: string) => {
    const input = field<HTMLTextAreaElement>('document-info-' + key);
    input.value = value; input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  };
  await waitForScore(() => doc.title.startsWith('Original Title') && !button('File').disabled);
  await openInfo();
  assert.equal(field<HTMLTextAreaElement>('document-info-title').value, 'Original\nTitle');
  assert.equal(field<HTMLTextAreaElement>('document-info-composers').value, 'Ada Bell\nDorothy Reed');
  assert.equal(doc.activeElement, field('document-info-title'));
  change('title', 'Discarded'); formsButton('Cancel').click();
  assert.equal(h.state.snapshot().draft.revision, 0);
  assert.equal((await readOwnerDraft(h.directory, h.session.id, draftId)).document.version, 2);
  await openInfo(); change('title', 'Leaf\nUpdated'); change('lyricists', 'New Lyricist'); formsButton('Apply').click();
  await waitForScore(() => h.state.snapshot().draft.revision === 1 && doc.title.startsWith('Leaf Updated'));
  await history('Undo');
  await waitForScore(() => h.state.snapshot().draft.revision === 2 && doc.title.startsWith('Original Title'));
  await history('Redo');
  await waitForScore(() => h.state.snapshot().draft.revision === 3 && doc.title.startsWith('Leaf Updated'));

  const second = Buffer.from(documentInfoScore.replaceAll('Original', 'Second'));
  const combined = await h.state.importFile('Second.musicxml', second, { draftId, expectedRevision: 3 });
  await waitForScore(() => field<HTMLSelectElement>('score-source')?.options.length === 3);
  await openInfo();
  change('title', '工程\n乐谱'); change('subtitle', '目录'); change('copyright', 'Copyright 2030'); formsButton('Apply').click();
  await waitForScore(() => h.state.snapshot().draft.revision === combined.draft.revision + 1 && doc.title.startsWith('工程 乐谱'));
  let saved = await readOwnerDraft(h.directory, h.session.id, draftId);
  assert.equal(saved.document.version, 3);
  assert.equal(saved.document.title, '工程\n乐谱');
  assert.deepEqual(saved.document.sources.map(source => inspectScoreDocument(source.document).title), ['Leaf\nUpdated', 'Second\nTitle']);
  const projectRevision = saved.document.revision;
  await history('Undo');
  await waitForScore(() => h.state.snapshot().draft.revision === projectRevision + 1 && doc.title.startsWith('Leaf Updated'));
  await history('Redo');
  await waitForScore(() => h.state.snapshot().draft.revision === projectRevision + 2 && doc.title.startsWith('工程 乐谱'));

  const sourcePicker = field<HTMLSelectElement>('score-source');
  const selectSource = async (id: string) => {
    await waitForScore(() => !sourcePicker.disabled);
    sourcePicker.value = id;
    sourcePicker.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  };
  await selectSource(saved.document.sources[1]!.id);
  await waitForScore(() => Boolean(doc.querySelector('[data-note-id="melody"]')) && !button('Score information…').disabled);
  await openInfo();
  assert.equal(field<HTMLTextAreaElement>('document-info-title').value, 'Second\nTitle');
  change('title', 'Second source only'); change('composers', 'S. Source'); formsButton('Apply').click();
  await waitForScore(() => h.state.snapshot().draft.revision === projectRevision + 3 && !button('Score information…').disabled);
  saved = await readOwnerDraft(h.directory, h.session.id, draftId);
  assert.equal(saved.document.version, 3);
  assert.equal(saved.document.title, '工程\n乐谱');
  assert.deepEqual(saved.document.sources.map(source => inspectScoreDocument(source.document).title), ['Leaf\nUpdated', 'Second source only']);
  await selectSource('');
  await waitForScore(() => !doc.querySelector('[data-note-id="melody"]') && !button('Score information…').disabled);
  const originals = h.state.snapshot().draft.originals!;
  assert.deepEqual((await readScoreOriginal(h.directory, h.session.id, draftId, originals[0]!.id))!.bytes, original);
  assert.deepEqual((await readScoreOriginal(h.directory, h.session.id, draftId, originals[1]!.id))!.bytes, second);

  h.state.updateLanguage('system');
  await waitForScore(() => doc.documentElement.lang === 'zh-CN');
  for (const format of ['musicxml', 'mxl'] as const) {
    const bytes = await h.state.exportFile({ draftId, expectedRevision: saved.document.revision }, format);
    const root = parseMusicXml(importScoreFile(bytes, 'Export.' + format).xml, true).documentElement!;
    assert.equal(childText(child(root, 'work')!, 'work-title'), '工程\n乐谱');
    assert.equal(childText(child(root, 'identification')!, 'rights'), 'Copyright 2030');
    assert.ok(childElements(root, 'credit').some(credit => childText(credit, 'credit-words') === '目录'));
  }
  button('File').click(); button('New score').click(); field<HTMLInputElement>('title').value = 'Another score';
  doc.querySelector<HTMLFormElement>('.score-new-form')!.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await waitForScore(() => h.state.snapshot().draft.id !== draftId && !button('File').disabled);
  button('File').click(); button('Open saved score…').click();
  const savedPicker = field<HTMLSelectElement>('score-draft'); savedPicker.value = draftId;
  savedPicker.dispatchEvent(new dom.window.Event('change'));
  await waitForScore(() => h.state.snapshot().draft.id === draftId && doc.title.startsWith('工程 乐谱'));
  await openInfo();
  assert.equal(field<HTMLTextAreaElement>('document-info-subtitle').value, '目录');
  assert.equal(field<HTMLTextAreaElement>('document-info-copyright').value, 'Copyright 2030');
  assert.equal(formsButton('Apply').textContent, '应用');
  assert.equal(field<HTMLTextAreaElement>('document-info-composers').labels?.[0]?.textContent, '作曲（每行一人）');
});

test('notation presets can be copied, searched, revised and removed through both part pickers',async t => {
  const {h,dom,doc,button,field} = await renderedScoreWindow(t);
  const event = (node:HTMLElement,type:string) => node.dispatchEvent(new dom.window.Event(type,{bubbles:true}));
  const action = (parent:Element,label:string) => parent.querySelector<HTMLButtonElement>(`button[data-label="${label}"]`)!;
  const search = async (parent:Element,text:string) => {
    const input = parent.querySelector<HTMLInputElement>('[name=notation-preset-search]')!;
    input.value = text; event(input,'input');
    const results = parent.querySelector<HTMLSelectElement>('[name=notation-preset-results]')!;
    await waitForScore(()=>!results.disabled && results.options.length===1);
    return results;
  };
  button('File').click(); button('New score').click();
  const form = field<HTMLInputElement>('title').form!;
  form.querySelector<HTMLButtonElement>('button[aria-label="Add instrument"]')!.click();
  const picker = form.querySelector<HTMLSelectElement>('select[aria-label="Part 2"]')!;
  picker.closest('li')!.querySelector<HTMLButtonElement>('[data-icon-label="Notation presets…"]')!.click();
  await search(form,'B♭ Clarinet');
  action(form,'Duplicate preset').click();
  await waitForScore(()=>!!form.querySelector('[name=notation-preset-name]'));
  const name = field<HTMLInputElement>('notation-preset-name');
  assert.equal(doc.activeElement,name);
  assert.equal(field<HTMLInputElement>('notation-preset-chromatic').value,'-2');
  field<HTMLInputElement>('notation-preset-playable-low').value = 'C(+0.5)4';
  field<HTMLInputElement>('notation-preset-playable-high').value = 'G5';
  name.value = 'Solo trumpet'; field<HTMLInputElement>('notation-preset-abbreviation').value = 'Trp.';
  action(form,'Save and use').click();
  await waitForScore(()=>picker.selectedOptions[0]?.textContent==='Solo trumpet');
  assert.equal(doc.activeElement,picker);
  field<HTMLInputElement>('title').value = 'Solo chart'; button('Create score').click();
  await waitForScore(()=>h.state.snapshot().draft.title === 'Solo chart' && !button('File').disabled);
  assert.deepEqual(inspectScoreDocument(h.state.snapshot().workspace.document).parts.map(p=>p.name),['Piano','Solo trumpet']);

  button('Add part…').click();
  const add = field<HTMLInputElement>('add-part-name').closest('.score-part-properties')!;
  const manage = action(add,'Notation presets…'); manage.click();
  await search(add,'Solo trumpet');
  action(add,'Edit preset').click();
  await waitForScore(()=>!!add.querySelector('[name=notation-preset-name]'));
  const nativeEnter = (node:Element) => node.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  const saves:unknown[] = [], socket = dom.window.WebSocket.prototype, send = socket.send;
  socket.send = function(data) {
    if (typeof data === 'string') {
      const message = JSON.parse(data);
      if (message.method === 'instrument_library' && message.params.action === 'save') saves.push(message.params);
    }
    send.call(this,data);
  };
  assert.equal(nativeEnter(field<HTMLSelectElement>('notation-preset-first-clef')),true);
  assert.deepEqual(saves,[]);
  field<HTMLInputElement>('notation-preset-name').value = 'Quartet TAB';
  const notation = field<HTMLSelectElement>('notation-preset-kind'); notation.value = 'tab'; event(notation,'change');
  field<HTMLInputElement>('notation-preset-tuning').value = 'G2 D2 A1 E1';
  field<HTMLInputElement>('notation-preset-playable-low').value = 'E1';
  field<HTMLInputElement>('notation-preset-playable-high').value = 'G4';
  const choice = JSON.parse(picker.value);
  const existing = (await h.state.notationPresets({action:'read',choice})).instrumentDefinition!;
  await h.state.notationPresets({action:'save',id:choice.instrumentId,expectedRevision:choice.instrumentRevision,
    definition:{...existing,name:'Revised in another window'}});
  action(add,'Save and use').click();
  await waitForScore(()=>!action(add,'Compare saved revision').hidden);
  assert.equal(field<HTMLInputElement>('notation-preset-name').value,'Quartet TAB');
  action(add,'Compare saved revision').click();
  await waitForScore(()=>!!add.querySelector('details input[name=notation-preset-name]'));
  assert.equal(add.querySelector<HTMLInputElement>('details input[name=notation-preset-name]')!.value,'Revised in another window');
  const beforeToggle = saves.length;
  const comparison = add.querySelector('details input[name=notation-preset-name]')!.closest('details')!;
  assert.equal(nativeEnter(comparison.querySelector('summary')!),true);
  assert.equal(saves.length,beforeToggle);
  const observed = (await h.state.notationPresets({action:'read',choice:{...choice,instrumentRevision:2}})).instrumentDefinition!;
  assert.equal(observed.name,'Revised in another window');
  action(add,'Save and use').click();
  await waitForScore(()=>field<HTMLInputElement>('add-part-name').value === 'Quartet TAB');
  const reference = field<HTMLSelectElement>('add-part-reference'); reference.selectedIndex = 1; event(reference,'change');
  add.querySelector<HTMLButtonElement>('[data-score-action=create-part]')!.click();
  await waitForScore(()=>inspectScoreDocument(h.state.snapshot().workspace.document).parts.length===3);
  const notationXml = h.state.snapshot().workspace.document.xml;
  assert.deepEqual(inspectScoreDocument({xml:notationXml}).parts.map(part => part.range), [
    undefined, {playable:{low:{step:'C',octave:4,alter:0.5},high:{step:'G',octave:5}}},
    {playable:{low:{step:'E',octave:1},high:{step:'G',octave:4}}},
  ]);
  const part = Array.from(parseMusicXml(notationXml).getElementsByTagName('part')).at(-1)!;
  const details = part.getElementsByTagName('staff-details')[0]!;
  assert.equal(childText(details,'staff-lines'),'4');
  assert.deepEqual(childElements(details,'staff-tuning').map(s=>childText(s,'tuning-step')),['E','A','D','G']);

  button('File').click(); button('New score').click(); button('Notation presets…').click();
  await search(form,'Quartet TAB'); action(form,'Remove preset').click(); action(form,'Confirm removal').click();
  const results = field<HTMLSelectElement>('notation-preset-results');
  await waitForScore(()=>!results.disabled && results.options.length === 0);
  results.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  assert.equal(doc.activeElement,button('Notation presets…'));
  assert.equal(h.state.snapshot().workspace.document.xml,notationXml);
});

test('new score parts share selected preset revisions and require a replacement after deletion', async t => {
  const {h,dom,button,field} = await renderedScoreWindow(t);
  const {instrumentReference} = await h.state.notationPresets({action:'save',id:'score-instrument_duo',expectedRevision:0,
    definition:{kind:'pitched',name:'Solo horn',clefs:[{clef:'treble'}]}});
  button('File').click(); button('New score').click();
  const title = field<HTMLInputElement>('title'), form = title.form!;
  const first = field<HTMLSelectElement>('new-score-instrument');
  async function browse(instrument: HTMLSelectElement) {
    instrument.closest('li')!.querySelector<HTMLButtonElement>('[data-icon-label="Notation presets…"]')!.click();
    const search = field<HTMLInputElement>('notation-preset-search');
    search.value = 'Solo horn'; search.dispatchEvent(new dom.window.Event('input', {bubbles:true}));
    const results = field<HTMLSelectElement>('notation-preset-results');
    await waitForScore(() => !results.disabled && results.options.length === 1);
    return results;
  }
  await browse(first); button('Use preset').click();
  form.querySelector<HTMLButtonElement>('button[aria-label="Add instrument"]')!.click();
  const second = form.querySelector<HTMLSelectElement>('select[aria-label="Part 2"]')!;
  second.value = first.value;
  assert.equal(second.value, JSON.stringify(instrumentReference));
  second.dispatchEvent(new dom.window.Event('change', {bubbles:true}));
  await browse(second); button('Edit preset').click();
  await waitForScore(() => !!field('notation-preset-name'));
  field<HTMLInputElement>('notation-preset-name').value = 'Solo horn II';
  button('Save and use').click();
  await waitForScore(() => second.selectedOptions[0]?.textContent === 'Solo horn II');
  assert.deepEqual(JSON.parse(first.value), {...instrumentReference, instrumentRevision:2});
  const results = await browse(first);
  button('Remove preset').click(); button('Confirm removal').click();
  await waitForScore(() => !results.disabled && !results.options.length);
  results.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  assert.deepEqual([first.value, second.value], ['', '']);
  assert.equal(button('Create score').disabled,true);
  for (const instrument of [first,second]) {
    instrument.value = 'horn-f'; instrument.dispatchEvent(new dom.window.Event('change', {bubbles:true}));
  }
  assert.equal(button('Create score').disabled,false);
  title.value = 'Horn duet'; button('Create score').click();
  await waitForScore(() => h.state.snapshot().draft.title === 'Horn duet');
  assert.deepEqual(inspectScoreDocument(h.state.snapshot().workspace.document).parts.map(part => part.name), ['Horn in F','Horn in F']);
});

test('a notation preset keeps its edit target through local validation, server rejection and a failed save as new',async t => {
  const {h,dom,button,field} = await renderedScoreWindow(t);
  const id = 'score-instrument_test_tab', definition = {kind:'tab',name:'Four strings',tuning:[{step:'G',octave:2},{step:'D',octave:2},{step:'A',octave:1},{step:'E',octave:1}]};
  const choice = (await h.state.notationPresets({action:'save',id,expectedRevision:0,definition})).instrumentReference!;
  button('File').click(); button('New score').click();
  const form = field<HTMLInputElement>('title').form!;
  const action = (label:string) => form.querySelector<HTMLButtonElement>(`button[data-label="${label}"]`)!;
  button('Notation presets…').click();
  const search = field<HTMLInputElement>('notation-preset-search'); search.value=definition.name; search.dispatchEvent(new dom.window.Event('input',{bubbles:true}));
  await waitForScore(()=>field<HTMLSelectElement>('notation-preset-results').selectedOptions[0]?.textContent===definition.name);
  action('Edit preset').click(); await waitForScore(()=>!!form.querySelector('[name=notation-preset-tuning]'));
  const tuning = field<HTMLInputElement>('notation-preset-tuning');
  tuning.value='G2 D2 A1'; action('Save and use').click();
  assert.equal(action('Compare saved revision').hidden,true);
  assert.equal(action('Save changes as a new preset').hidden,true);
  tuning.value='G2 D2 A1 B9'; action('Save and use').click();
  await waitForScore(()=>form.querySelector('.score-preset-browser output')?.textContent==='Choose a valid instrument definition.');
  assert.equal(action('Compare saved revision').hidden,true);
  const remote = {...definition,name:'Other copy'};
  await h.state.notationPresets({action:'save',id,expectedRevision:choice.instrumentRevision,definition:remote});
  tuning.value='G2 D2 A1 D1'; action('Save and use').click();
  await waitForScore(()=>!action('Save changes as a new preset').hidden);
  tuning.value='G2 D2 A1 B9'; action('Save changes as a new preset').click();
  await waitForScore(()=>form.querySelector('.score-preset-browser output')?.textContent==='Choose a valid instrument definition.');
  tuning.value='G2 D2 A1 D1'; action('Compare saved revision').click();
  await waitForScore(()=>form.querySelector<HTMLInputElement>('details [name=notation-preset-name]')?.value==='Other copy');
  action('Save and use').click();
  const picker = field<HTMLSelectElement>('new-score-instrument');
  await waitForScore(()=>picker.selectedOptions[0]?.textContent===definition.name);
  assert.deepEqual(JSON.parse(picker.value),{instrumentId:id,instrumentRevision:3});
  assert.equal((await h.state.notationPresets({action:'list',query:'Four strings'})).instrumentPage!.total,1);
});

test('Chinese preset duplication localizes a built-in name and retains a user-defined name', async t => {
  const {h,dom,doc,button,field} = await renderedScoreWindow(t);
  const definition = {kind:'pitched',name:'Flute',clefs:[{clef:'bass'}]};
  await h.state.notationPresets({action:'save',id:'score-instrument_literal_name',expectedRevision:0,definition});
  h.state.updateLanguage('zh-CN'); await waitForScore(()=>doc.documentElement.lang==='zh-CN');
  assert.equal(doc.querySelector('[data-score-command="copy"] [data-label]')?.textContent,'复制');
  button('File').click(); button('New score').click();
  const form = field<HTMLInputElement>('title').form!;
  const action = (label:string) => form.querySelector<HTMLButtonElement>(`button[data-label="${label}"]`)!;
  button('Notation presets…').click();
  for (const [query, name] of [['降 B 单簧管','降 B 单簧管'],['score-instrument_literal_name','Flute']] as const) {
    const search = field<HTMLInputElement>('notation-preset-search');
    search.value=query; search.dispatchEvent(new dom.window.Event('input',{bubbles:true}));
    const results = field<HTMLSelectElement>('notation-preset-results');
    await waitForScore(()=>!results.disabled && results.options.length===1 && results.selectedOptions[0]?.textContent===name);
    action('Duplicate preset').click();
    await waitForScore(()=>!!form.querySelector('[name=notation-preset-name]'));
    assert.equal(field<HTMLInputElement>('notation-preset-name').value,name+' 副本');
    const clef = field<HTMLSelectElement>('notation-preset-first-clef');
    assert.equal([...clef.options].find(option=>option.value==='bass')?.textContent,'低音谱号（F4）');
    action('Back to presets').click();
  }
});

test('published source readback refreshes sounding-range selection in a named project part before linked approval', async t=>{
  const host=scorePublicationHost();
  const {h,dom,doc,button,field}=await renderedScoreWindow(t,['en'],{live:{
    context:host.context,interaction:{target:{}} as never,mutationQueue:new LiveMutationQueue(),
  }});
  const xml=score(playedNote('attack',4)+playedNote('second',5)).replace(
    '<part id="P2"><measure><attributes><divisions>1</divisions>',
    '<part id="P2"><measure><attributes><divisions>1</divisions><transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose>');
  await h.state.importFile('Transposing.musicxml',Buffer.from(xml));
  const params=()=>({draftId:h.state.snapshot().draft.id,expectedRevision:h.state.snapshot().draft.revision});
  const call=(method:string,extra={})=>h.state.trustedOperate(method,{...params(),...extra});
  await h.state.importFile('Other.musicxml',Buffer.from(xml),params());
  const sourceId=h.state.snapshot().workspace.sources![0]!.id;
  const partId=inspectScoreDocument(h.state.snapshot().workspace.document).parts[1]!.id;
  await call('edit',{edits:[{type:'set-layout',layout:{id:'solo',name:'Solo',partIds:[partId]}}]});
  await call('live_publish_prepare',{layoutId: 'full-score', partIds:[partId],startBeat:16,syncTempo:false});
  await waitForScore(()=>!!h.state.snapshot().live?.preview&&!button('Apply to Live').closest('[hidden]'));
  assert.deepEqual(host.writes,{create:0,name:0,notes:0});
  button('Apply to Live').click();
  await waitForScore(()=>h.state.snapshot().live?.lastResult?.status==='applied'&&!button('Live').disabled);
  const writes={...host.writes},published=(await readProjectClipLedger(h.directory,h.session.id,params().draftId,{projectKey:'score-fixture'}))!.targets[0]!;
  assert.equal(published.sourceId,undefined);
  await call('edit',{sourceId,edits:[{type:'set-note-velocity',noteId:'attack',velocity:111},
    {type:'set-pitch',noteId:'second',pitch:{step:'G',octave:5}}]});
  const local=await readOwnerDraft(h.directory,h.session.id,params().draftId);
  assert.ok(local.document.version===3);
  const unrelated=local.document.sources[1]!.document;
  await waitForScore(()=>!!doc.querySelector('[data-layout-id=solo]')&&!button('Live').disabled);
  const layout=()=>doc.querySelector<HTMLButtonElement>('[data-layout-id=solo]')!;
  button('Sidebar').click();doc.querySelector<HTMLButtonElement>('[role=tab][data-label=Project]')!.click();
  layout().click();await waitForScore(()=>layout().getAttribute('aria-pressed')==='true');
  button('Sidebar').click();
  const editMenu=doc.querySelector<HTMLElement>('[role=menu][aria-label=Edit]')!;
  const findCommand=editMenu.querySelector<HTMLButtonElement>('[data-score-command=findNotes]')!;
  await waitForScore(()=>!findCommand.disabled);
  (editMenu.previousElementSibling as HTMLButtonElement).click();findCommand.click();
  const find=()=>doc.querySelector<HTMLElement>('[role=search][aria-label="Find notes"]')!;
  const findField=(name:string)=>field<HTMLInputElement|HTMLSelectElement>('score-find-'+name);
  const set=(name:string,value:string)=>{const input=findField(name);input.value=value;input.dispatchEvent(new dom.window.Event('change',{bubbles:true}));};
  const action=(name:string)=>find().querySelector<HTMLButtonElement>(`[data-score-find-action=${name}]`)!;
  set('pitch-mode','sounding');set('minimum','D4');set('maximum','D4');
  assert.equal(action('select').disabled,true);
  host.created[0]!.notes.find(n=>n.pitch===58)!.pitch=62;
  host.created[0]!.notes.reverse();
  button('Live').click();doc.querySelector<HTMLButtonElement>('[role=menu][aria-label=Live] [data-text="Read Clip again"]')!.click();
  await waitForScore(()=>h.state.snapshot().draft.revision===local.document.revision+1&&!action('select').disabled);
  assert.equal(findField('minimum').value,'D4');assert.equal(findField('maximum').value,'D4');
  assert.equal(layout().getAttribute('aria-pressed'),'true');
  action('select').click();
  await waitForScore(()=>doc.querySelectorAll('[data-note-id][aria-pressed=true]').length===1);
  const visible=inspectScoreDocument(h.state.snapshot(undefined,'written','solo').workspace.document).notes.find(n=>n.midiPitch===62)!;
  assert.deepEqual([...doc.querySelectorAll<SVGElement>('[data-note-id][aria-pressed=true]')].map(n=>n.dataset.noteId),[visible.id]);
  assert.equal(field<HTMLSelectElement>('pitch').value,'E');
  const merged=await readOwnerDraft(h.directory,h.session.id,params().draftId);
  assert.ok(merged.document.version===3);assert.deepEqual(merged.document.sources[1]!.document,unrelated);
  assert.deepEqual(inspectScoreDocument(merged.document.sources[0]!.document).notes.filter(n=>n.partId==='P2').map(n=>[n.id,n.midiPitch]),[['attack',62],['second',77]]);
  assert.equal(h.state.snapshot(sourceId).workspace.document.noteVelocities?.attack,111);
  assert.deepEqual(host.writes,writes);
  assert.equal((await readProjectClipLedger(h.directory,h.session.id,params().draftId,{projectKey:'score-fixture'}))!.targets[0]!.baseline.sources[0]!.velocity,80);
  button('Live').click();button('Linked editing').click();
  await waitForScore(()=>h.state.snapshot().live?.status==='review'
    &&!button('Sync current changes').closest('[hidden]')&&!button('Sync current changes').disabled);
  const preview=h.state.snapshot().live!.preview!;
  assert.equal(preview.purpose,'notes');assert.equal(preview.revision,merged.document.revision);
  assert.deepEqual(host.writes,writes);
  action('next').click();
  await waitForScore(()=>doc.activeElement?.getAttribute('data-note-id')===visible.id);
  assert.equal(h.state.snapshot().live!.preview!.token,preview.token);
  assert.deepEqual(await readOwnerDraft(h.directory,h.session.id,params().draftId),merged);
  assert.deepEqual(host.writes,writes);
});

test('the score window restores a completed batch after reopening and keeps a changed part on its track across destination changes', async t => {
  const host = scorePublicationHost(), first = await host.song.createMidiTrack(), second = await host.song.createMidiTrack();
  first.name = second.name = 'Strings';
  const view = await renderedScoreWindow(t, ['en'], { live: {
    context: host.context, interaction: {target: {}} as never, mutationQueue: new LiveMutationQueue(),
  } });
  await view.h.state.importFile('Duo.musicxml', Buffer.from(publicationScore));
  await waitForScore(() => !!view.doc.querySelector('[data-note-id=note-P2]'));
  const form = async ({ button, doc, field, dom }: typeof view) => {
    button('Live').click(); button('Send to Live…').click();
    const destination = field<HTMLSelectElement>('publish-destination');
    await waitForScore(() => !destination.closest('[hidden]') && !destination.disabled);
    const change = (select: HTMLSelectElement, value: string) => {
      select.value = value;
      select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    };
    const tracks = () => [...doc.querySelectorAll<HTMLSelectElement>('[name=publish-mapped-track]')];
    return { change, destination, tracks, start: field<HTMLInputElement>('publish-start-beat') };
  };
  const send = await form(view);
  send.change(send.destination, 'arrangement-tracks');
  await waitForScore(() => send.tracks().length === 2 && !send.tracks()[0]!.disabled);
  const [lead, bass] = send.tracks();
  send.change(lead!, lead!.options[2]!.value); send.change(bass!, bass!.options[1]!.value);
  send.start.value = '12.5'; view.button('Create Arrangement Clips').click();
  await waitForScore(() => view.button('Apply to Live')?.closest('[hidden]') === null);
  view.button('Apply to Live').click();
  await waitForScore(() => view.h.state.snapshot().live?.lastResult?.status === 'applied' && !view.button('Live').disabled);
  assert.deepEqual(host.created.map(track => track.notes[0]!.pitch), [48, 60]);
  host.songData.tracks.reverse();
  const reopened = await renderedScoreWindow(t, ['en'], { reopen: view.h });
  const again = await form(reopened);
  assert.equal(again.destination.value, 'arrangement-tracks');
  assert.equal(again.start.value, '12.5');
  await waitForScore(() => again.tracks().length === 2 && !again.tracks()[0]!.disabled);
  assert.deepEqual(again.tracks().map(track => track.selectedIndex), [1, 2]);
  again.change(again.destination, 'arrangement-track');
  const single = reopened.field<HTMLSelectElement>('publish-track');
  await waitForScore(() => !single.disabled);
  assert.equal(single.selectedIndex, 1);
  again.change(single, single.options[2]!.value);
  again.change(again.destination, 'new-scene');
  await waitForScore(() => !again.tracks()[0]!.disabled);
  assert.deepEqual(again.tracks().map(track => track.selectedIndex), [2, 2]);
  assert.equal(reopened.button('Create Scene').disabled, true);
  assert.deepEqual(host.writes, {create: 2, name: 2, notes: 2});
});

test('sending from the score window remembers the second same-name track and clearing the default preserves its original review', async t => {
  const host = scorePublicationHost(), a = await host.song.createMidiTrack(), b = await host.song.createMidiTrack();
  a.name = b.name = 'Lead';
  const { h, dom, doc, button, field } = await renderedScoreWindow(t, ['en'], { live: {
    context: host.context, interaction: {target: {}} as never, mutationQueue: new LiveMutationQueue(),
  } });
  const initial = h.state.snapshot(), partId = inspectScoreDocument(initial.workspace.document).parts[0]!.id;
  await h.state.trustedOperate('edit', {draftId:initial.draft.id,expectedRevision:initial.draft.revision,
    edits:[{type:'set-layout',layout:{id:'solo',name:'Keyboard',partIds:[partId]}}]});
  await waitForScore(() => !!doc.querySelector('[data-layout-id=solo]'));
  const layout = () => doc.querySelector<HTMLButtonElement>('[data-layout-id=solo]')!;
  layout().click(); await waitForScore(() => layout().getAttribute('aria-pressed') === 'true');
  const destination = field<HTMLSelectElement>('publish-destination'), track = field<HTMLSelectElement>('publish-track');
  const change = (control: HTMLSelectElement, value: string) => { control.value = value; control.dispatchEvent(new dom.window.Event('change', {bubbles:true})); };
  const open = async (first = false) => {
    button('Live').click(); button('Send to Live…').click();
    await waitForScore(() => !destination.closest('[hidden]') && !destination.disabled);
    if (first) change(destination, 'arrangement-track');
    assert.equal(destination.value, 'arrangement-track');
    await waitForScore(() => !track.disabled && !!track.options[2]);
  };
  await open(true);
  assert.deepEqual([...track.options].slice(1).map(o=>o.textContent), ['Track 1 Lead','Track 2 Lead']);
  const remember = field<HTMLInputElement>('remember-publish-track');
  change(track, track.options[2]!.value); remember.click();
  await waitForScore(() => !remember.disabled && remember.checked);
  assert.equal(h.state.snapshot().live?.preview, undefined);
  change(track, track.options[1]!.value); assert.equal(remember.checked, false);
  change(track, track.options[2]!.value); assert.equal(remember.checked, true);
  field<HTMLInputElement>('publish-start-beat').value = '32';
  button('Create Arrangement Clip').click();
  await waitForScore(() => !!h.state.snapshot().live?.preview && !button('Apply to Live').closest('[hidden]'));
  assert.deepEqual(h.state.snapshot().live!.preview!.arrangementDestination, {trackIndex:1,trackName:'Lead'});
  assert.equal(host.writes.create,0);
  const review = h.state.snapshot().live!.preview!.token;
  const panel = doc.querySelector<HTMLElement>('#scoreFilePanel')!;
  panel.querySelector<HTMLButtonElement>('header button')!.click();
  await open();
  assert.equal(track.selectedIndex,2); assert.equal(layout().getAttribute('aria-pressed'),'true');
  assert.equal(remember.checked, true);
  remember.click();
  await waitForScore(() => !track.disabled && !remember.checked);
  assert.equal(track.selectedIndex,2); assert.equal(layout().getAttribute('aria-pressed'),'true');
  assert.equal(h.state.snapshot().live!.preview!.token,review);
  panel.querySelector<HTMLButtonElement>('header button')!.click();
  button('Live').click(); button('Review changes').click();
  button('Apply to Live').click();
  await waitForScore(() => h.state.snapshot().live?.lastResult?.status === 'applied' && !button('Live').disabled);
  assert.deepEqual(host.writes, {create:1,name:1,notes:1});
  assert.equal(a.arrangementClips.length,0);
  assert.equal(b.arrangementClips[0]!.startTime,32);
  host.songData.tracks.reverse();
  await open();
  assert.equal(track.selectedIndex, 1);
  assert.equal(field<HTMLInputElement>('publish-start-beat').value, '32');
  assert.equal(remember.checked, false);
  assert.deepEqual(host.writes, {create:1,name:1,notes:1});
});

test('a partial overlap on a same-name Arrangement track keeps it selected for a new beat and a fresh review',async t=>{
  const host=scorePublicationHost(), a=await host.song.createMidiTrack(), b=await host.song.createMidiTrack();
  a.name=b.name='Lead';const existing=await b.createMidiClip(33,3);existing.name='Piano';
  const before={...host.writes};
  const {h,dom,doc,button,field}=await renderedScoreWindow(t,['zh-CN'],{live:{
    context:host.context,interaction:{target:{}} as never,mutationQueue:new LiveMutationQueue(),
  }});
  const notes=['C','E','G','B'].map(step=>'<note><pitch><step>'+step+'</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>').join('');
  const score='<score-partwise><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>'+
    '<part id="P1"><measure><attributes><divisions>1</divisions></attributes>'+notes+'</measure></part></score-partwise>';
  await h.state.importFile('Piano.musicxml',Buffer.from(score));h.state.updateLanguage('zh-CN');
  await waitForScore(()=>button('Send to Live…').textContent==='发送到 Live…');
  const destination=field<HTMLSelectElement>('publish-destination'),track=field<HTMLSelectElement>('publish-track'),beat=field<HTMLInputElement>('publish-start-beat');
  const change=(select:HTMLSelectElement,value:string)=>{select.value=value;select.dispatchEvent(new dom.window.Event('change',{bubbles:true}));};
  button('Live').click();button('Send to Live…').click();await waitForScore(()=>!destination.closest('[hidden]'));
  change(destination,'arrangement-track');await waitForScore(()=>!track.disabled && track.options.length===3);
  assert.equal(track.value,'');const original=track.options[2]!.value;change(track,original);beat.value='32';
  button('Create Arrangement Clip').click();
  const conflict = () => doc.querySelector('.score-live-publish [role="alert"]:not([hidden])');
  await waitForScore(() => !!conflict() && track.value !== original && !track.disabled);
  assert.match(conflict()!.textContent!, /轨道“Lead”.*32–36.*Piano.*33–36/);
  assert.deepEqual(host.writes,before);assert.equal(h.state.snapshot().live?.preview,undefined);
  assert.equal(track.selectedIndex,2);assert.notEqual(track.value,original);assert.equal(beat.value,'32');assert.equal(button('Create Arrangement Clip').disabled,false);
  beat.value='36';button('Create Arrangement Clip').click();
  await waitForScore(()=>!!h.state.snapshot().live?.preview && !button('Apply to Live').closest('[hidden]'));
  assert.equal(h.state.snapshot().live!.preview!.arrangementDestination!.trackIndex,1);assert.deepEqual(host.writes,before);
  button('Apply to Live').click();await waitForScore(()=>h.state.snapshot().live?.lastResult?.status==='applied');
  assert.equal(a.arrangementClips.length,0);assert.deepEqual(b.arrangementClips.map(c=>[c.startTime,c.endTime]),[[33,36],[36,40]]);
  assert.deepEqual(host.writes,{create:before.create+1,name:before.name+1,notes:before.notes+1});
});

test('an exact Arrangement overwrite reviews the existing Clip, keeps its track on cancel and changes notes once', async t => {
  const host = scorePublicationHost(), other = await host.song.createMidiTrack(), selected = await host.song.createMidiTrack();
  other.name = selected.name = 'Lead';
  const clip = await selected.createMidiClip(16, 8);
  clip.name = 'Live take'; clip.notes = [{ pitch: 42, startTime: 0, duration: 2, velocity: 88 }];
  const before = { ...host.writes };
  const { h, dom, doc, button, field, requests } = await renderedScoreWindow(t, ['zh-CN'], { live: {
    context: host.context, interaction: { target: {} } as never, mutationQueue: new LiveMutationQueue(),
  } });
  await h.state.importFile('Piano.musicxml', Buffer.from(publicationScore));
  h.state.updateLanguage('zh-CN');
  await waitForScore(() => doc.documentElement.lang === 'zh-CN');
  const destination = field<HTMLSelectElement>('publish-destination'), track = field<HTMLSelectElement>('publish-track');
  const beat = field<HTMLInputElement>('publish-start-beat'), panel = doc.getElementById('scoreFilePanel')!;
  const change = (select: HTMLSelectElement, value: string) => {
    select.value = value;
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  };
  button('Live').click(); button('Send to Live…').click();
  await waitForScore(() => !destination.closest('[hidden]'));
  change(destination, 'arrangement-track');
  await waitForScore(() => !track.disabled && track.options.length === 3);
  const original = track.options[2]!.value;
  change(track, original); beat.value = '16';
  const apply = panel.querySelector<HTMLButtonElement>('.score-live-review .primary')!;
  const review = async () => {
    button('Create Arrangement Clip').click();
    await waitForScore(() => !apply.disabled && !apply.closest('[hidden]'));
    assert.notEqual(doc.activeElement, apply);
    assert.equal(apply.textContent, '覆盖 1 个 Clip');
    assert.match(panel.querySelector('.score-set-preview')!.textContent!, /16–24.*Piano.*轨道 2 Lead.*Live take.*1 → 2/);
    assert.deepEqual(host.writes, before);
    return h.state.snapshot().live!.preview!.token;
  };
  const first = await review();
  panel.querySelector<HTMLButtonElement>('.score-live-review [data-text="Cancel"]')!.click();
  await waitForScore(() => !track.closest('[hidden]') && !track.disabled);
  assert.equal(beat.value, '16'); assert.equal(track.selectedIndex, 2); assert.notEqual(track.value, original);
  const second = await review();
  assert.notEqual(first, second);
  apply.click();
  await waitForScore(() => panel.hidden && h.state.snapshot().live?.lastResult?.status === 'applied');
  assert.equal(requests.filter(request => request.method === 'live_confirm_project').length, 1);
  assert.deepEqual(host.writes, { ...before, notes: before.notes + 1 });
  assert.equal(other.arrangementClips.length, 0); assert.equal(selected.arrangementClips[0], clip);
  assert.equal(clip.name, 'Live take'); assert.deepEqual(clip.notes.map(note => note.pitch), [60, 60]);

  const resend = async () => {
    button('Live').click(); button('Send to Live…').click();
    await waitForScore(() => !track.closest('[hidden]') && !track.disabled);
    assert.equal(track.selectedIndex, 2); assert.equal(beat.value, '16');
    button('Create Arrangement Clip').click();
  };
  await resend();
  await waitForScore(() => !apply.disabled && !apply.closest('[hidden]'));
  assert.equal(apply.textContent, '应用到 Live');
  assert.match(panel.querySelector('.score-set-preview')!.textContent!, /保留.*Live take.*2 个音符/);
  apply.click(); await waitForScore(() => panel.hidden && !button('Live').disabled);
  button('Live').click(); button('Linked editing').click();
  await waitForScore(() => button('Linked editing').getAttribute('aria-pressed') === 'true');
  await resend();
  await waitForScore(() => panel.hidden && !button('Live').disabled);
  assert.equal(h.state.snapshot().live?.preview, undefined);
  assert.equal(h.state.snapshot().live?.linked, true);
  assert.equal(requests.filter(request => request.method === 'live_confirm_project').length, 2);
  assert.deepEqual(host.writes, { ...before, notes: before.notes + 1 });
});

test('standalone score screen keys follow RPC state broadcasts and advance by the saved beats', async t => {
  const { h, doc } = await renderedScoreWindow(t);
  const score = createScoreDocument({ title: 'Screen entry', parts: [{ id: 'P1', name: 'Piano', presetId: 'treble-staff' }],
    measures: 2, meter: { beats: 4, beatType: 4 } });
  await h.state.importFile('Screen.musicxml', Buffer.from(score.xml));
  await waitForScore(() => doc.querySelector('.score-workspace h1')?.textContent === 'Screen entry');
  const menu = doc.querySelector('[role=menu][aria-label=Input]')!;
  (menu.previousElementSibling as HTMLButtonElement).click();
  [...menu.querySelectorAll('button')].find(button => button.textContent === 'Piano keyboard')!.click();
  const key = (name: string) => doc.querySelector<HTMLButtonElement>(`.score-screen-input button[aria-label="${name}"]`)!;
  const before = h.state.snapshot().workspace.document.revision;
  key('D4').click(); key('E4').click();
  const error = doc.querySelector<HTMLElement>('.score-error')!;
  await waitForScore(() => h.state.snapshot().workspace.document.revision >= before + 2 || !error.hidden);
  assert.equal(h.state.snapshot().workspace.document.revision, before + 2, error.textContent ?? '');
  const pitches = () => inspectScoreDocument(h.state.snapshot().workspace.document).notes.filter(note => note.partId === 'P1' && note.staff === 1 && note.voice === '1' && note.kind === 'pitched');
  assert.ok(pitches().some(note => note.at === '0' && note.midiPitch === 62));
  assert.ok(pitches().some(note => note.at === '1' && note.midiPitch === 64));
});

test('File templates save, choose, rename and remove through the score window', async t => {
  const {h,doc,dom,button,field} = await renderedScoreWindow(t,['zh-CN']);
  h.state.updateLanguage('zh-CN');
  await waitForScore(()=>doc.documentElement.lang==='zh-CN');
  const file = button('File');
  const openFile = (label:string) => { file.click(); button(label).click(); };
  openFile('New score');
  const title = field<HTMLInputElement>('title');
  title.value = '旧谱';
  field<HTMLInputElement>('beats').value = '3';
  button('Create score').click();
  await waitForScore(()=>h.state.snapshot().draft.title==='旧谱' && !file.disabled);
  const original = h.state.snapshot().draft.id;

  openFile('Save as score template…');
  const name = field<HTMLInputElement>('score-template-name');
  assert.equal(doc.activeElement,name);
  name.value = '钢琴编制';
  await waitForScore(()=>!button('Save template').disabled);
  button('Save template').click();
  await waitForScore(()=>doc.getElementById('scoreFilePanel')!.hidden && !file.disabled);
  assert.equal(doc.activeElement,file);
  assert.equal(h.state.snapshot().draft.id,original);

  openFile('New score');
  title.value = '新稿';
  button('Choose template…').click();
  assert.equal(doc.activeElement,field('score-template-search'));
  field('score-template-search').dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  assert.equal(doc.activeElement,button('Choose template…'));
  assert.equal(title.value,'新稿');
  button('Choose template…').click();
  await waitForScore(()=>!button('Use template').disabled);
  button('Use template').click();
  assert.equal(doc.activeElement,title);
  assert.equal(title.value,'新稿');
  assert.equal(field<HTMLInputElement>('beats').value,'3');
  assert.match(title.form!.textContent ?? '',/钢琴编制 · 修订 1/);
  field<HTMLInputElement>('measures').value = '2';
  button('Create score').click();
  await waitForScore(()=>h.state.snapshot().draft.title==='新稿' && !file.disabled);
  assert.notEqual(h.state.snapshot().draft.id,original);
  const draft = h.state.snapshot().draft.id;
  assert.ok(inspectScoreDocument(h.state.snapshot().workspace.document).notes.every(n=>n.kind==='rest' && n.duration==='3'));

  openFile('Score templates…');
  await waitForScore(()=>!button('Rename template').disabled);
  button('Rename template').click();
  const rename = field<HTMLInputElement>('score-template-rename');
  assert.equal(doc.activeElement,rename);
  rename.value = '新编制'; button('Save name').click();
  const choices = field<HTMLSelectElement>('score-template-results');
  await waitForScore(()=>choices.options[0]?.textContent==='新编制' && !button('Remove template').disabled);
  button('Remove template').click();
  assert.equal(doc.activeElement,button('Confirm removal'));
  const browser = choices.closest('section')!;
  const cancel = browser.querySelector<HTMLButtonElement>('button[data-text="Cancel"]')!;
  cancel.click();
  assert.equal(choices.options.length,1);
  assert.equal(doc.activeElement,button('Remove template'));
  button('Remove template').click(); button('Confirm removal').click();
  await waitForScore(()=>!choices.options.length);
  assert.equal(h.state.snapshot().draft.id,draft);
});

test('a template with an additive opening meter requires choosing the new blank score meter',async t => {
  const {h,doc,dom,button,field} = await renderedScoreWindow(t);
  const score = createScoreDocument({title:'Additive',measures:1,meter:{beats:5,beatType:8},parts:[{id:'P1',presetId:'piano'}]});
  await h.state.importFile('additive.musicxml',Buffer.from(score.xml.replace('<beats>5</beats>','<beats>2+3</beats>')));
  const file = button('File');
  await waitForScore(()=>doc.title.startsWith('Additive') && !file.disabled);
  file.click(); button('Save as score template…').click();
  field<HTMLInputElement>('score-template-name').value = 'Additive ensemble';
  await waitForScore(()=>!button('Save template').disabled);
  button('Save template').click();
  await waitForScore(()=>doc.getElementById('scoreFilePanel')!.hidden && !file.disabled);
  file.click(); button('New score').click(); button('Choose template…').click();
  await waitForScore(()=>!button('Use template').disabled);
  button('Use template').click();
  const beats = field<HTMLInputElement>('beats'), unit = field<HTMLSelectElement>('beatType');
  assert.equal(beats.value,'');
  assert.equal(unit.value,'');
  const create = button('Create score');
  assert.equal(create.disabled,true);
  field<HTMLInputElement>('title').value = 'Blank in five';
  beats.value = '5'; beats.dispatchEvent(new dom.window.Event('input',{bubbles:true}));
  assert.equal(create.disabled,true);
  unit.value = '8'; unit.dispatchEvent(new dom.window.Event('change',{bubbles:true}));
  assert.equal(create.disabled,false);
  create.click();
  await waitForScore(()=>h.state.snapshot().draft.title==='Blank in five' && !file.disabled);
  assert.ok(inspectScoreDocument(h.state.snapshot().workspace.document).notes.every(n=>n.kind==='rest' && n.duration==='5/2'));
});

test('creating with a stale template refreshes the actual revision without submitting it or discarding inputs',async t => {
  const {h,dom,button,field} = await renderedScoreWindow(t);
  const original = h.state.snapshot().draft;
  const {templateReference} = await h.state.scoreTemplates({action:'save',id:'score-template_stale',name:'Original ensemble',draftId:original.id,expectedRevision:original.revision});
  button('File').click(); button('New score').click();
  const title = field<HTMLInputElement>('title'), measures = field<HTMLInputElement>('measures');
  title.value = 'Fresh draft'; measures.value = '5';
  button('Choose template…').click();
  await waitForScore(()=>!button('Use template').disabled);
  button('Use template').click();
  field<HTMLInputElement>('beats').value = '5'; field<HTMLSelectElement>('beatType').value = '8';
  await h.state.scoreTemplates({action:'rename',reference:templateReference!,name:'Updated ensemble'});
  button('Create score').click();
  const search = field<HTMLInputElement>('score-template-search'), chooser = search.closest('section')!;
  await waitForScore(()=>!chooser.hidden && !button('Use template').disabled && chooser.textContent!.includes('Updated ensemble · revision 2'));
  assert.equal(h.state.snapshot().draft.id,original.id);
  assert.equal(title.value,'Fresh draft'); assert.equal(measures.value,'5');
  search.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  assert.equal(chooser.hidden,true);
  assert.equal(button('Create score').disabled,true);
  assert.equal(title.form!.querySelector('section')!.hidden,true);
  button('Choose template…').click();
  await waitForScore(()=>!button('Use template').disabled && chooser.textContent!.includes('Updated ensemble · revision 2'));
  button('Use template').click();
  assert.equal(field<HTMLInputElement>('beats').value,'5');
  assert.equal(field<HTMLSelectElement>('beatType').value,'8');
  button('Create score').click();
  await waitForScore(()=>h.state.snapshot().draft.id!==original.id && !button('File').disabled);
  const made = inspectScoreDocument(h.state.snapshot().workspace.document);
  assert.equal(made.title,'Fresh draft');
  assert.equal(made.parts[0]?.measures.length,5);
  assert.ok(made.notes.every(n=>n.kind==='rest' && n.duration==='5/2'));
});

test('the template save preview reads the full owner while one source is selected',async t => {
  const {h,doc,dom,button,field} = await renderedScoreWindow(t);
  const basics = {measures:2,meter:{beats:4,beatType:4}};
  const first = createScoreDocument({...basics,title:'Full arrangement',parts:[{id:'P1',presetId:'piano',name:'Keyboard'}]});
  const second = createScoreDocument({...basics,title:'Second stem',parts:[{id:'P1',presetId:'flute',name:'Flute'}]});
  const start = await h.state.importFile('full.musicxml',Buffer.from(first.xml));
  const project = await h.state.importFile('source.musicxml',Buffer.from(second.xml.replace('id="ls-note-1"','id="flute-rest"')),{draftId:start.draft.id,expectedRevision:start.draft.revision});
  const source = project.workspace.sources![1]!.id;
  const sourcePicker = field<HTMLSelectElement>('score-source');
  await waitForScore(()=>sourcePicker.options.length===3 && !sourcePicker.disabled);
  sourcePicker.value = source;
  sourcePicker.dispatchEvent(new dom.window.Event('change',{bubbles:true}));
  await waitForScore(()=>!!doc.querySelector('[data-note-id="flute-rest"]') && !button('File').disabled);
  button('File').click(); button('Save as score template…').click();
  const name = field<HTMLInputElement>('score-template-name');
  await waitForScore(()=>!button('Save template').disabled);
  assert.deepEqual(Array.from(name.form!.querySelectorAll('ol li'),item=>item.textContent),['Keyboard','Flute']);
  name.value = 'Both lanes'; button('Save template').click();
  await waitForScore(()=>doc.getElementById('scoreFilePanel')!.hidden && !button('File').disabled);
  const {templatePage} = await h.state.scoreTemplates({action:'list',query:'Both lanes'});
  assert.equal(templatePage?.entries[0]?.partCount,2);
  assert.equal(h.state.snapshot().draft.id,project.draft.id);
});

test('new score template and instrument modes only submit their own ensemble, even with a preset lookup in flight',async t => {
  const {h,doc,dom,button,field} = await renderedScoreWindow(t);
  const meter = {beats:4,beatType:4};
  const source = await h.state.trustedOperate('create',{title:'Strings source',measures:2,meter,parts:['violin','cello']});
  const {templateReference} = await h.state.scoreTemplates({action:'save',id:'score-template_strings',name:'Strings',
    draftId:source.draft.id,expectedRevision:source.draft.revision});
  const requests: {method:string;params:unknown}[] = [];
  const socket = dom.window.WebSocket.prototype, send = socket.send;
  socket.send = function(data) {
    if (typeof data === 'string') requests.push(JSON.parse(data));
    send.call(this,data);
  };
  await waitForScore(()=>doc.title.startsWith('Strings source') && !button('File').disabled);
  const openNew = () => { button('File').click(); button('New score').click(); };
  openNew();
  const title = field<HTMLInputElement>('title'), form = title.form!;
  const picker = field<HTMLSelectElement>('new-score-instrument');
  const manage = button('Notation presets…');
  const add = form.querySelector<HTMLButtonElement>('button[aria-label="Add instrument"]')!;
  const chooseTemplate = async () => {
    button('Choose template…').click();
    await waitForScore(()=>!button('Use template').disabled);
    button('Use template').click();
    assert.equal(doc.activeElement,title);
    assert.equal(button('Create score').disabled,false);
  };

  add.click();
  const second = form.querySelector<HTMLSelectElement>('select[aria-label="Part 2"]')!;
  second.value = 'viola'; second.dispatchEvent(new dom.window.Event('change', {bubbles:true}));
  manage.click();
  assert.equal(button('Create score').disabled,true);
  assert.ok(form.querySelector('[name=notation-preset-search]'));
  await chooseTemplate();
  for (const control of [manage,picker,second,add]) {
    assert.ok(control.closest('[hidden]'));
    assert.equal(control.disabled,true);
  }
  const presetRequests = () => requests.filter(r=>r.method==='instrument_library').length;
  const pending = presetRequests();
  manage.click();
  assert.equal(presetRequests(),pending);
  assert.equal(form.querySelector('[name=notation-preset-search]'),null);

  button('Use instrument choices').click();
  assert.equal(doc.activeElement,picker);
  assert.deepEqual([picker.value, second.value], ['piano', 'viola']);
  add.click();
  const third = form.querySelector<HTMLSelectElement>('select[aria-label="Part 3"]')!;
  third.closest('li')!.querySelector<HTMLButtonElement>('[data-icon-label="Notation presets…"]')!.click();
  assert.equal(manage.disabled,true);
  const search = field<HTMLInputElement>('notation-preset-search');
  search.value = 'Flute'; search.dispatchEvent(new dom.window.Event('input',{bubbles:true}));
  const results = field<HTMLSelectElement>('notation-preset-results');
  await waitForScore(()=>!results.disabled && results.options.length===1 && results.options[0]?.textContent==='Flute');
  form.querySelector<HTMLButtonElement>('button[data-label="Use preset"]')!.click();
  assert.equal(doc.activeElement,third);
  title.value = 'Manually chosen';
  button('Create score').click();
  await waitForScore(()=>h.state.snapshot().draft.title==='Manually chosen' && !button('File').disabled);
  assert.deepEqual(inspectScoreDocument(h.state.snapshot().workspace.document).parts.map(p=>p.name),['Piano','Viola','Flute']);

  openNew();
  await chooseTemplate();
  title.value = 'From strings template';
  button('Create score').click();
  await waitForScore(()=>h.state.snapshot().draft.title==='From strings template' && !button('File').disabled);
  assert.deepEqual(inspectScoreDocument(h.state.snapshot().workspace.document).parts.map(p=>p.name),['Violin','Cello']);
  assert.deepEqual(requests.filter(r=>r.method==='create').map(r=>r.params),[
    {title:'Manually chosen',measures:8,meter,parts:['piano','viola','flute'],locale:'en'},
    {title:'From strings template',measures:8,meter,template:templateReference},
  ]);
});

test('leaving the new score panel disposes its preset browser and reopening starts a usable manual form',async t => {
  const {doc,button,field} = await renderedScoreWindow(t);
  const open = (label:string) => { button('File').click(); button(label).click(); };
  open('New score');
  const title = field<HTMLInputElement>('title'), form = title.form!;
  button('Notation presets…').click();
  assert.equal(button('Create score').disabled,true);
  open('Open saved score…');
  assert.equal(form.querySelector('[name=notation-preset-search]'),null);
  open('New score');
  assert.equal(doc.activeElement,title);
  assert.equal(button('Create score').disabled,false);
  button('Notation presets…').click();
  assert.ok(form.querySelector('[name=notation-preset-search]'));
  form.querySelector<HTMLButtonElement>('button[data-text="Cancel"]')!.click();
  assert.equal(form.querySelector('[name=notation-preset-search]'),null);
  assert.equal(doc.activeElement,button('File'));
});

test('the connected score form restores the part, track and offset but requires a fresh Take Lane', async t => {
  const host = await takeLanePublicationHost();
  const {h, dom, doc, button, field} = await renderedScoreWindow(t, ['en'], {live: {
    context: host.context, interaction: {target: {}} as never, mutationQueue: new LiveMutationQueue(),
  }});
  await h.state.importFile('Duo.musicxml', Buffer.from(score(playedNote('bass'))));
  await waitForScore(() => !!doc.querySelector('[data-note-id=bass]'));
  const destination = field<HTMLSelectElement>('publish-destination'), track = field<HTMLSelectElement>('publish-track');
  const part = field<HTMLSelectElement>('publish-session-part'), lane = field<HTMLSelectElement>('publish-lane');
  const change = (control: HTMLSelectElement, value: string) => {control.value = value; control.dispatchEvent(new dom.window.Event('change', {bubbles: true}));};
  const open = async () => {
    button('Live').click(); button('Send to Live…').click(); await waitForScore(() => !destination.closest('[hidden]'));
  };
  await open();
  change(destination, 'take-lane'); await waitForScore(() => !track.disabled);
  change(part, 'P2'); await waitForScore(() => !track.disabled);
  change(track, track.options[1]!.value);
  await waitForScore(() => !lane.disabled && lane.options.length === 3);
  change(lane, lane.options[2]!.value);
  const laneToken = lane.value, trackToken = track.value;
  field<HTMLInputElement>('remember-publish-track').click();
  await waitForScore(() => !track.disabled && track.value !== trackToken);
  assert.equal(lane.value, laneToken);
  field<HTMLInputElement>('publish-start-beat').value = '9.5'; button('Create Take Lane Clip').click();
  await waitForScore(() => !!h.state.snapshot().live?.preview && !button('Apply to Live').closest('[hidden]'));
  assert.deepEqual(h.state.snapshot().live!.preview!.takeLaneDestination, {trackIndex: 0, trackName: 'Lead', takeLaneIndex: 1, laneName: 'Alternate'});
  assert.deepEqual(host.writes, {create: 0, name: 0, notes: 0});
  button('Apply to Live').click();
  await waitForScore(() => h.state.snapshot().live?.lastResult?.status === 'applied' && !button('Live').disabled);
  const clip = host.laneClips[0]!.clip;
  assert.equal(clip.parent, host.other.lane); assert.equal(clip.startTime, 9.5); assert.deepEqual(clip.notes.map(n => n.pitch), [48]);
  assert.equal(host.selected.lane.clips.length, 0); assert.equal(host.selectedTrack.arrangementClips.length, 0);
  await open();
  assert.equal(destination.value, 'take-lane'); assert.equal(part.value, 'P2');
  assert.equal(field<HTMLInputElement>('publish-start-beat').value, '9.5');
  await waitForScore(() => !lane.disabled);
  assert.equal(track.selectedIndex, 1); assert.equal(lane.value, ''); assert.equal(button('Create Take Lane Clip').disabled, true);

  const offset = field<HTMLInputElement>('publish-start-beat');
  change(lane, lane.options[2]!.value);
  const previous = {track: track.value, lane: lane.value};
  offset.value = '9.75';
  button('Create Take Lane Clip').click();
  await waitForScore(() => !button('Live').disabled && lane.value !== previous.lane);
  assert.equal(track.selectedIndex, 1); assert.notEqual(track.value, previous.track);
  assert.equal(lane.selectedIndex, 2); assert.equal(offset.value, '9.75');
  assert.equal(h.state.snapshot().live?.preview, undefined);
  assert.deepEqual(host.writes, {create: 1, name: 1, notes: 1});

  offset.value = '16';
  button('Create Take Lane Clip').click();
  await waitForScore(() => !!h.state.snapshot().live?.preview && !button('Apply to Live').closest('[hidden]') && !button('Apply to Live').disabled);
  assert.equal(h.state.snapshot().live!.preview!.takeLaneDestination!.takeLaneIndex, 1);
  button('Apply to Live').click();
  await waitForScore(() => host.other.lane.clips.length === 2 && !button('Live').disabled);
  assert.deepEqual(host.other.lane.clips.map(c => c.startTime), [9.5, 16]);
  assert.equal(host.selected.lane.clips.length, 0);
});


test('a background passage list error and retry keep the current form and score document local',async t=>{
  const {h,doc,dom,button,field,replies}=await renderedScoreWindow(t);
  const score=await h.state.importFile('Phrase.musicxml',Buffer.from(passagePreviewXml));
  await waitForScore(()=>!!doc.querySelector('[data-note-id="a"]'));
  const target={draftId:score.draft.id,expectedRevision:0};
  const {favoriteId:id}=await h.state.trustedOperate('passage_save',{...target,label:'Opening',noteIds:['a','h'],anchorNoteId:'a'});
  const {favoriteId:other}=await h.state.trustedOperate('passage_save',{...target,label:'Rest',noteIds:['r'],anchorNoteId:'r'});
  (doc.querySelector('[role=menu][aria-label="Edit"]')!.previousElementSibling as HTMLButtonElement).click();button('Insert passage from Library…').click();
  await waitForScore(()=>field<HTMLSelectElement>('passage-results')?.options.length===2);
  const results=field<HTMLSelectElement>('passage-results');results.value=id!;results.dispatchEvent(new dom.window.Event('change',{bubbles:true}));
  doc.querySelector<HTMLElement>('.score-passage-preview summary')!.click();await waitForScore(()=>!!doc.querySelector('.piano-roll-note'));
  field<HTMLSelectElement>('passage-preview-part').value='part-2';field<HTMLSelectElement>('passage-preview-part').dispatchEvent(new dom.window.Event('change',{bubbles:true}));
  doc.querySelector<HTMLButtonElement>('.piano-roll-zoom-in')!.click();
  const part=field<HTMLSelectElement>('passage-preview-part');part.focus();
  const form=doc.querySelector('.score-passage-properties'),roll=doc.querySelector('.midi-piano-roll'),sheet=doc.querySelector('.score-canvas svg'),span=roll!.querySelector('.piano-roll-span')!.textContent;
  const before=h.state.snapshot().workspace.document,received=replies.length,operate=h.state.trustedOperate;let fail=true;
  const fault=t.mock.method(h.state,'trustedOperate',((method:string,...args:unknown[])=>{
    if(method==='passage_list'&&fail){fail=false;return Promise.reject(Error('Temporary list failure'));}
    return Reflect.apply(operate,h.state,[method,...args]);
  }) as typeof operate);
  await mutateMaterialLibrary(h.directory,()=>deleteLibraryMaterial(h.directory,other!,()=>{}));
  const retry=()=>doc.querySelector<HTMLButtonElement>('.score-passage-properties button[data-label="Retry"]')!;
  await waitForScore(()=>!!retry()&&!retry().hidden);
  const failure=replies.slice(received).find(reply=>reply.error!==undefined)!;
  assert.ok(failure);assert.equal(Object.hasOwn(failure,'state'),false);assert.equal(Object.hasOwn(failure,'result'),false);
  assert.equal(doc.querySelector('.score-passage-properties'),form);assert.equal(doc.querySelector('.midi-piano-roll'),roll);
  assert.equal(doc.querySelector('.score-canvas svg'),sheet);assert.equal(doc.activeElement,part);assert.equal(results.value,id);
  assert.equal(roll!.querySelector('.piano-roll-span')!.textContent,span);assert.equal(button('Insert passage').disabled,true);
  retry().click();await waitForScore(()=>retry().hidden&&!button('Insert passage').disabled);
  assert.equal(results.value,id);assert.equal(part.value,'part-2');assert.equal(doc.querySelector('.midi-piano-roll'),roll);
  assert.equal(doc.querySelector('.score-canvas svg'),sheet);assert.deepEqual(h.state.snapshot().workspace.document,before);
  fault.mock.restore();
});

test('the standalone staff menu applies and undoes a staff-only window receipt without clearing the selected note', async t => {
  const {h,dom,doc,button,replies} = await renderedScoreWindow(t);
  const xml = '<score-partwise><part-list><score-part id="P"><part-name>Keys</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes><note id="held"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note></measure></part></score-partwise>';
  await h.state.importFile('Keys.musicxml', Buffer.from(xml));
  const note = () => doc.querySelector<SVGElement>('[data-note-id=held]');
  await waitForScore(() => !!note());
  note()!.dispatchEvent(new dom.window.MouseEvent('click',{bubbles:true}));
  const scoreMenu = doc.querySelector<HTMLElement>('[role=menu][aria-label=Score]')!;
  (scoreMenu.previousElementSibling as HTMLButtonElement).click();
  button('Add staff…').click();
  const side = doc.querySelector<HTMLSelectElement>('[name=add-staff-side]')!;
  side.value = 'above'; side.dispatchEvent(new dom.window.Event('change',{bubbles:true}));
  doc.querySelector<HTMLButtonElement>('[data-score-action=add-staff]')!.click();
  await waitForScore(() => !side.isConnected && h.state.snapshot().draft.revision === 1 && note()?.getAttribute('aria-pressed') === 'true');
  const feedback = replies.map(reply => (reply.result as {edit?:unknown} | undefined)?.edit).find(Boolean);
  assert.deepEqual(feedback,{staffChanges:[{type:'add',partId:'P',staff:1}]});
  assert.equal(inspectScoreDocument(h.state.snapshot().workspace.document).notes.find(note => note.id === 'held')?.staff,2);
  button('Undo').click();
  await waitForScore(() => h.state.snapshot().draft.revision === 2);
  assert.equal(inspectScoreDocument(h.state.snapshot().workspace.document).notes.find(note => note.id === 'held')?.staff,1);
});

test('the connected score form keeps filtered parts out of all four Live requests', async t => {
  const host = scorePublicationHost();
  const { h, dom, doc, button, field, requests } = await renderedScoreWindow(t, ['zh-CN'], { live: {
    context: host.context, interaction: { target: {} } as never, mutationQueue: new LiveMutationQueue(),
  } });
  h.state.updateLanguage('zh-CN');
  const imported = await h.state.importFile('Duo.musicxml', Buffer.from(publicationScore));
  await h.state.trustedOperate('edit', { draftId: imported.draft.id, expectedRevision: imported.draft.revision,
    edits: [{ type: 'set-layout', layout: { id: 'desk', name: '分谱', partSelections: [{ partId: 'P1', staves: [{ staff: 1, voices: ['1'] }] }] } }],
  });
  await waitForScore(() => !!doc.querySelector('[data-layout-id=desk]'));
  doc.querySelector<HTMLButtonElement>('[data-layout-id=desk]')!.click();
  await waitForScore(() => requests.some(request => request.method === 'source_view') && !button('Live').disabled);
  button('Live').click(); button('Send to Live…').click();
  const destination = field<HTMLSelectElement>('publish-destination');
  await waitForScore(() => !destination.closest('[hidden]'));
  const form = destination.form!;
  const change = (value: string) => {
    destination.value = value;
    destination.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  };
  for (const [value, label] of [
    ['new-tracks', 'Create MIDI tracks'], ['arrangement-track', 'Create Arrangement Clip'],
    ['take-lane', 'Create Take Lane Clip'], ['session', 'Create Session Clip'],
  ]) {
    change(value!);
    assert.equal(button(label!).disabled, true);
    assert.equal(form.querySelector('.score-layout-target-hint[role=status]:not([hidden])')?.textContent, '切换到总谱以发送此分部到 Live。');
    form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  }
  assert.equal(requests.some(request => ['live_publish_prepare', 'live_publish_tracks', 'live_publish_slots', 'live_publish_lanes'].includes(request.method)), false);
  assert.deepEqual(host.writes, { create: 0, name: 0, notes: 0 });

  change('new-tracks');
  form.querySelector<HTMLInputElement>('input[name=publish-part][value=P1]')!.click();
  assert.equal(button('Create MIDI tracks').disabled, false);
  button('Create MIDI tracks').click();
  await waitForScore(() => !!h.state.snapshot().live?.preview);
  assert.deepEqual(requests.filter(request => request.method === 'live_publish_prepare').map(request => request.params), [{
    draftId: imported.draft.id, expectedRevision: imported.draft.revision + 1, layoutId: 'desk', partIds: ['P2'], startBeat: 0, syncTempo: false,
  }]);
  assert.deepEqual(host.writes, { create: 0, name: 0, notes: 0 });
});

test('saving a passage from a named layout requires every sounding member to be visible', async t => {
  const { h, dom, doc, button, requests } = await renderedScoreWindow(t, ['en']);
  const imported = await h.state.importFile('Cross-staff.musicxml', Buffer.from(linkedStaffScore().xml));
  await h.state.trustedOperate('edit', { draftId: imported.draft.id, expectedRevision: imported.draft.revision,
    edits: [{ type: 'set-layout', layout: { id: 'desk', name: 'Desk', partSelections: [{ partId: 'P1', staves: [{ staff: 2 }] }] } }],
  });
  const layout = (id: string) => doc.querySelector<HTMLButtonElement>(`[data-layout-id="${id}"]`)!;
  await waitForScore(() => !!layout('desk'));
  layout('desk').click();
  await waitForScore(() => layout('desk').getAttribute('aria-pressed') === 'true' && !!doc.querySelector('[data-note-id=attack]') && !doc.querySelector('[data-note-id=release]'));

  function save() {
    doc.querySelector<SVGElement>('[data-note-id=attack]')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    (doc.querySelector('[role=menu][aria-label="Edit"]')!.previousElementSibling as HTMLButtonElement).click();
    button('Save selection to Library…').click();
    doc.querySelector<HTMLInputElement>('[name=passage-name]')!.value = 'Complete tie';
    button('Save passage').click();
  }
  const signal = new AbortController().signal;
  save();
  await waitForScore(() => /use the complete event/i.test(doc.querySelector('[role=alert]:not([hidden])')?.textContent ?? ''));
  assert.equal((await listLibraryMaterials(h.directory, { offset: 0, signal })).total, 0);
  assert.equal(h.state.snapshot().draft.revision, imported.draft.revision + 1);
  layout('full-score').click();
  await waitForScore(() => layout('full-score').getAttribute('aria-pressed') === 'true' && !!doc.querySelector('[data-note-id=release]'));
  save();
  await waitForScore(() => !doc.querySelector('[name=passage-name]'));
  const library = await listLibraryMaterials(h.directory, { offset: 0, signal });
  assert.equal(library.total, 1);
  const fragment = parseScoreClipboard(await readLibraryPassage(h.directory, library.entries[0]!.id, signal));
  assert.deepEqual(fragment.events[0]!.segments.map(segment => segment.duration), ['1', '1']);
  assert.deepEqual(requests.filter(request => request.method === 'passage_save').map(request => (request.params as { layoutId?: string }).layoutId), ['desk', undefined]);
});
