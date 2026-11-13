import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import test, { type TestContext } from 'node:test';
import type { ExtensionContext } from '@ableton-extensions/sdk';
import { publishGlobalSettingsChange } from '../../../src/app/chat/global-settings-events.js';
import { initializeScoreEntryMenu } from '../../../src/app/score/entry-menu.js';
import type { UiLanguage } from '../../../src/model/profile.js';
import { saveGlobalSettings } from '../../../src/storage/settings.js';

type Api = ExtensionContext<'1.0.0'>;
type Registration = Parameters<Api['ui']['registerContextMenuAction']>;
type Settings = Awaited<ReturnType<typeof saveGlobalSettings>>;

async function fixture(t: TestContext, language: UiLanguage = 'en') {
  const directory = await mkdtemp(join(tmpdir(), 'score-entry-menu-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const initial = await saveGlobalSettings(directory, { uiLanguage: language });
  const active = new Set<Registration>();
  const registrations: Registration[] = [];
  const errors: unknown[] = [];
  let maximumActive = 0;
  let registrationGate = Promise.resolve();
  let unregisterGate = Promise.resolve();
  const context = {
    environment: { storageDirectory: directory },
    ui: {
      async registerContextMenuAction(...registration: Registration) {
        active.add(registration);
        registrations.push(registration);
        maximumActive = Math.max(maximumActive, active.size);
        await registrationGate;
        return async () => {
          await unregisterGate;
          active.delete(registration);
        };
      },
    },
  } as unknown as Api;
  const broadcast = (value: Settings) => {
    const { integrationConnections: _connections, ...settings } = value;
    publishGlobalSettingsChange(directory, { ...settings, commandId: 'score-menu-settings' });
  };
  return {
    directory, initial, active, registrations, errors, broadcast,
    initialize: () => initializeScoreEntryMenu(context, error => errors.push(error)),
    async change(language: UiLanguage) {
      const saved = await saveGlobalSettings(directory, { uiLanguage: language });
      broadcast(saved);
      await setImmediate();
      return saved;
    },
    delayRegistration() {
      let release!: () => void;
      registrationGate = new Promise<void>(resolve => { release = resolve; });
      return release;
    },
    delayUnregister() {
      let release!: () => void;
      unregisterGate = new Promise<void>(resolve => { release = resolve; });
      return release;
    },
    maximumActive: () => maximumActive,
  };
}

test('saved language registers the standalone MIDI track score command', async t => {
  const h = await fixture(t, 'zh-CN');
  await h.initialize();
  assert.deepEqual([...h.active], [['MidiTrack', '乐谱编辑器', 'live-smith.open-score'], ['MidiClip', '乐谱编辑器', 'live-smith.open-score']]);
  assert.deepEqual(h.errors, []);
});

test('language changes await SDK unregister and retain one menu per object type', async t => {
  const h = await fixture(t);
  await h.initialize();
  const release = h.delayUnregister();
  await h.change('zh-CN');
  assert.equal(h.registrations.length, 2);
  assert.equal([...h.active][0]?.[1], 'Score editor');
  release();
  await setImmediate();
  assert.deepEqual([...h.active], [['MidiTrack', '乐谱编辑器', 'live-smith.open-score'], ['MidiClip', '乐谱编辑器', 'live-smith.open-score']]);
  await h.change('en');
  await h.change('system');
  assert.equal([...h.active][0]?.[1], 'Score editor');
  assert.equal(h.registrations.length, 6);
  assert.equal(h.maximumActive(), 2);
  assert.deepEqual(h.errors, []);
});

test('a newer settings broadcast wins against the pending initial settings read', async t => {
  const h = await fixture(t);
  const ready = h.initialize();
  h.broadcast({ ...h.initial, uiLanguage: 'zh-CN', uiLanguageRevision: '2' });
  await ready;
  assert.deepEqual([...h.active], [['MidiTrack', '乐谱编辑器', 'live-smith.open-score'], ['MidiClip', '乐谱编辑器', 'live-smith.open-score']]);
  h.broadcast(h.initial);
  await setImmediate();
  assert.equal(h.registrations.length, 2);
  assert.deepEqual(h.errors, []);
});

test('language broadcasts during pending registration replace only after its SDK handle arrives', async t => {
  const h = await fixture(t);
  const release = h.delayRegistration();
  const ready = h.initialize();
  while (h.registrations.length === 0) await setImmediate();
  await h.change('zh-CN');
  assert.equal(h.registrations.length, 1);
  release();
  await ready;
  await setImmediate();
  assert.deepEqual([...h.active], [['MidiTrack', '乐谱编辑器', 'live-smith.open-score'], ['MidiClip', '乐谱编辑器', 'live-smith.open-score']]);
  assert.equal(h.maximumActive(), 2);
  assert.deepEqual(h.errors, []);
});
