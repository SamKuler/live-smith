import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { TextDecoder, TextEncoder } from 'node:util';
import { JSDOM, VirtualConsole } from 'jsdom';
import { createScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { createScoreOwnerEditor } from '../../../src/score/editor.js';
import { movementSources } from '../../../src/score/movements.js';
import { appendScoreSource, type ScoreOwnerDocument } from '../../../src/score/project.js';
import { scoreWorkspaceState } from '../../../src/score/workspace-state.js';
import type { ScoreWindowDraft, ScoreWindowSnapshot } from '../../../src/ui/score-state.js';
import { scoreDocumentFixture, waitForScore } from '../../app/score/support/window-fixture.js';
import { installNotationDom } from '../tools/support/notation-dom.js';

const score = createScoreDocument({ title: 'Theme', parts: [{ id: 'P', name: 'Violin', presetId: 'treble-staff' }],
  measures: 3, meter: { beats: 4, beatType: 4 } });
function draft(id: string, revision: number): ScoreWindowDraft {
  return { id, title: id, revision, sessionId: 'session', updatedAt: '2026-10-01T00:00:00Z' };
}
type Call = { id: string; method: string; params: Record<string, unknown> };

async function openWindow(t: test.TestContext, owner: ScoreOwnerDocument, others: ScoreWindowDraft[] = []) {
  const directory = await mkdtemp(join(tmpdir(), 'movement-window-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const render = await scoreDocumentFixture(directory);
  const editor = await createScoreOwnerEditor(owner), active = draft('Theme', owner.revision);
  const initial: ScoreWindowSnapshot = {
    sequence: 1, sessionId: 'session', draft: active, drafts: [active, ...others], workspace: scoreWorkspaceState(editor),
    saveState: 'saved', uiLanguage: 'en', shortcutPreferences: { revision: 0, config: { version: 1, overrides: {} } },
  };
  const requests: Call[] = [], errors: Error[] = [];
  const console = new VirtualConsole(); console.on('jsdomError', error => errors.push(error));
  let socket!: WebSocket;
  const dom = new JSDOM(render({ token: 'local', instanceId: 'instance', sessionId: 'session', native: false }), {
    url: 'http://127.0.0.1:43123/score', runScripts: 'dangerously', virtualConsole: console,
    beforeParse(window) {
      Object.assign(window, { TextEncoder, TextDecoder });
      window.WebSocket = class extends window.EventTarget {
        readyState = 1;
        constructor() { super(); socket = this as unknown as WebSocket; }
        send(body: string) { requests.push(JSON.parse(body)); }
        close() { this.readyState = 3; }
      } as unknown as typeof window.WebSocket;
    },
  });
  const { window } = dom, doc = window.document;
  installNotationDom(window);
  t.after(() => { window.dispatchEvent(new window.Event('pagehide')); window.close(); assert.deepEqual(errors, []); });
  const receive = (data: unknown) => socket.dispatchEvent(new window.MessageEvent('message', { data: JSON.stringify(data) }));
  const reply = (call: Call, result: unknown) => receive({ id: call.id, result });
  async function next(method: string) {
    await waitForScore(() => !!requests.length, 'Waiting for ' + method);
    const call = requests.shift()!; assert.equal(call.method, method); return call;
  }
  const button = (label: string) => doc.querySelector<HTMLButtonElement>('button[data-text="' + label + '"]')!;
  const field = (name: string) => doc.querySelector<HTMLSelectElement>('[name="' + name + '"]')!;
  function change(name: string, value: string) {
    const control = field(name); control.value = value;
    control.dispatchEvent(new window.Event(name === 'movement-title' ? 'input' : 'change', { bubbles: true }));
  }
  async function open(label: string) {
    button('File').click(); button(label).click();
    const get = await next('movement_sources');
    assert.deepEqual(get.params, { draftId: active.id, expectedRevision: active.revision });
    const form = field('movement-title').form!;
    reply(get, { movementSources: movementSources(owner) });
    await waitForScore(() => !field('movement-source').disabled);
    return { form, submit: form.querySelector<HTMLButtonElement>('[type=submit]')! };
  }
  socket.dispatchEvent(new window.Event('open')); reply(await next('state'), initial);
  return { window, doc, editor, initial, button, field, change, open, next, receive, reply, socket, requests };
}

test('extract uses written selection and bar order, validates the range, and opens the new draft', async t => {
  const repeated = { ...score, xml: score.xml.replace('number="2"', 'number="1"') };
  const h = await openWindow(t, repeated);
  assert.equal(h.button('Join movements…').disabled, true);
  const note = inspectScoreDocument(repeated).notes.find(n => n.measureIndex === 1)!;
  const glyph = () => h.doc.querySelector<HTMLElement>('[data-note-id="' + note.id + '"]');
  await waitForScore(() => !!glyph());
  glyph()!.dispatchEvent(new h.window.MouseEvent('click', { bubbles: true }));
  const { form, submit } = await h.open('Extract movement…');
  const first = h.field('movement-first'), last = h.field('movement-last');
  assert.deepEqual([first.value, last.value], ['1', '1']);
  assert.notEqual(first.options[0]!.text, first.options[1]!.text);
  h.change('movement-title', '   '); assert.equal(submit.disabled, true);
  h.change('movement-title', '  Coda  '); assert.equal(submit.disabled, false);
  h.change('movement-first', '2'); assert.equal(submit.disabled, true);
  h.change('movement-last', '2'); h.change('movement-first', '1'); submit.click();
  const call = await h.next('movement');
  assert.deepEqual(call.params, { draftId: 'Theme', expectedRevision: score.revision, title: 'Coda', first: 1, last: 2 });
  assert.equal(submit.disabled, true);
  h.reply(call, { ...h.initial, sequence: 2, draft: draft('Coda', 0), drafts: [draft('Coda', 0), h.initial.draft] });
  await waitForScore(() => !form.isConnected && !h.button('File').disabled);
  assert.equal(h.field('score-draft').value, 'Coda');
});

test('join starts at the active project source and only offers a different source from that project', async t => {
  const project = appendScoreSource(score, score), h = await openWindow(t, project);
  const a = project.sources[0]!.id, b = project.sources[1]!.id;
  h.change('score-source', b);
  h.reply(await h.next('source_view'), { ...h.initial, workspace: scoreWorkspaceState(h.editor, b) });
  const { submit, form } = await h.open('Join movements…');
  assert.equal(h.field('movement-source').value, b);
  assert.equal(h.field('movement-second').value, a);
  h.change('movement-title', 'Suite');
  h.change('movement-source', a);
  assert.equal(h.field('movement-second').value, b);
  h.change('movement-second', a); assert.equal(submit.disabled, true);
  h.change('movement-second', b); submit.click();
  const call = await h.next('movement');
  const base = { draftId: 'Theme', expectedRevision: project.revision };
  assert.deepEqual(call.params, { ...base, sourceId: a, title: 'Suite', append: { ...base, sourceId: b } });
  h.receive({ id: call.id, error: 'Incompatible parts', state: { ...h.initial, sequence: 2 } });
  await waitForScore(() => !submit.disabled);
  assert.equal(form.querySelector('output')!.value, 'Incompatible parts');
  assert.equal(h.field('movement-title').value, 'Suite');
});

test('join pins the chosen draft and source through out-of-order reads and a locale change', async t => {
  const h = await openWindow(t, score, [draft('A', 2), draft('B', 4)]);
  const { submit } = await h.open('Join movements…');
  h.change('movement-title', 'Suite');
  const old = await h.next('movement_sources');
  const latest = { ...h.initial, sequence: 2, drafts: [h.initial.draft, draft('B', 5), draft('A', 2)] };
  h.receive({ state: latest });
  assert.equal(h.field('movement-draft').value, 'A');
  h.change('movement-draft', 'B'); assert.equal(submit.disabled, true);
  const next = await h.next('movement_sources');
  assert.deepEqual(next.params, { draftId: 'B', expectedRevision: 5 });
  const project = appendScoreSource(score, score);
  h.reply(next, { movementSources: movementSources(project) });
  await waitForScore(() => !submit.disabled);
  const selected = project.sources[1]!.id;
  h.change('movement-second', selected);
  h.reply(old, { movementSources: movementSources(score) });
  await new Promise<void>(resolve => setImmediate(resolve));
  h.receive({ state: { ...latest, sequence: 3, uiLanguage: 'zh-CN' } });
  submit.click();
  const call = await h.next('movement');
  assert.deepEqual(call.params, { draftId: 'Theme', expectedRevision: score.revision, title: 'Suite',
    append: { draftId: 'B', expectedRevision: 5, sourceId: selected } });
  h.reply(call, { ...latest, sequence: 4, draft: draft('Suite', 0) });
  await waitForScore(() => !h.button('File').disabled);
});

test('closing, a changed draft and a disconnect retire pending movement choices', async t => {
  const h = await openWindow(t, score, [draft('Other', 1)]);
  const first = await h.open('Join movements…'), pending = await h.next('movement_sources');
  h.field('movement-title').dispatchEvent(new h.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(h.doc.activeElement, h.button('File'));
  const second = await h.open('Join movements…'), next = await h.next('movement_sources');
  h.receive({ id: pending.id, error: 'Stale read' });
  h.receive({ state: { ...h.initial, sequence: 2, drafts: [h.initial.draft, draft('Other', 3)] } });
  h.reply(next, { movementSources: movementSources(score) });
  assert.equal(first.form.isConnected || second.form.isConnected, false);
  const third = await h.open('Join movements…');
  assert.deepEqual((await h.next('movement_sources')).params, { draftId: 'Other', expectedRevision: 3 });
  h.socket.close(); h.socket.dispatchEvent(new h.window.Event('close'));
  assert.equal(third.form.isConnected, false);
  assert.equal(h.button('Extract movement…').disabled, true);
  assert.equal(h.button('Join movements…').disabled, true);
  assert.deepEqual(h.requests, []);
});
