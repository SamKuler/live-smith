import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readScoreShortcutPreferences, saveScoreShortcutPreferences, subscribeScoreShortcutPreferences } from '../../src/storage/score-shortcuts.js';
import { readStoredText, writeStoredJson } from '../../src/storage/sqlite.js';

test('a shortcut save validates the effective map and serializes competing preference changes', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'score-shortcut-preferences-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const initial = await readScoreShortcutPreferences(directory);
  assert.deepEqual(initial, { revision: 0, config: { version: 1, overrides: {} } });
  const revisions: number[] = [];
  const unsubscribe = subscribeScoreShortcutPreferences(directory, stored => { revisions.push(stored.revision); });
  t.after(unsubscribe);
  const config = { version: 1, overrides: { noteInput: [{ key: 'H' }] } };
  const saved = { revision: 1, config };
  const results = await Promise.allSettled([
    saveScoreShortcutPreferences(directory, initial.revision, config, () => {}),
    saveScoreShortcutPreferences(directory, initial.revision, { version: 1, overrides: { noteInput: [{ key: 'J' }] } }, () => {}),
  ]);
  assert.equal(results[0]?.status, 'fulfilled');
  assert.match(String((results[1] as PromiseRejectedResult).reason), /changed in another window/);
  for (const overrides of [
    { noteInput: [{ key: 'A' }] },
    { noteInput: [{ key: 'F12' }] },
    { noteInput: [{ key: 'Z', primary: true }] },
    { undo: [], noteInput: [{ key: 'Primary+Z' }] },
    { redo: [], noteInput: [{ key: 'Shift+Z', primary: true }] },
    { octaveUp: [], noteInput: [{ key: 'Shift+ArrowUp' }] },
    { nonexistent: [] },
    { insertMode: [{ key: 'I', shift: false }] },
  ]) {
    await assert.rejects(saveScoreShortcutPreferences(directory, 1, { version: 1, overrides }, () => {}), /valid shortcut configuration/);
  }
  for (const [command, displaced, key] of [['enterNote', 'transposeUp', { key: 'ArrowUp' }], ['endInput', 'octaveDown', { key: 'ArrowDown', shift: true }]] as const) {
    const candidate = { version: 1, overrides: { [command]: [key], [displaced]: [] } };
    await assert.rejects(saveScoreShortcutPreferences(directory, 1, candidate, () => {}), /reserved for note input navigation/);
  }
  await assert.rejects(saveScoreShortcutPreferences(directory, 1, initial.config, () => { throw new Error('Disconnected'); }), /Disconnected/);
  assert.deepEqual(await readScoreShortcutPreferences(directory), saved);
  assert.deepEqual(revisions, [1]);
});

test('an unsupported stored version stays available for recovery and cannot be overwritten', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'score-shortcut-version-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = 'live-smith-score-shortcuts.json';
  const original = { revision: 4, config: { version: 2, overrides: { noteInput: [{ key: 'H' }] } } };
  await writeStoredJson(directory, path, original);
  assert.deepEqual(await readScoreShortcutPreferences(directory), { revision: 0, config: null });
  await assert.rejects(saveScoreShortcutPreferences(directory, 0, { version: 1, overrides: {} }, () => {}), /could not be read/);
  assert.deepEqual(JSON.parse(await readStoredText(directory, path)), original);
});
