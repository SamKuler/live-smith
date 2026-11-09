import assert from 'node:assert/strict';
import test from 'node:test';
import type { ExtensionContext } from '@ableton-extensions/sdk';
import { createLiveSetGuard } from '../../../src/live/set-identity.js';
import { interactiveStorage } from '../../../src/app/tools/interactive-storage.js';

test('interactive storage preserves the known Set lifecycle failure and redacts arbitrary backend errors', async () => {
  const context = { application: { song: { handle: { id: 1n } } } } as unknown as ExtensionContext<'1.0.0'>;
  const guard = createLiveSetGuard(context);
  (context.application.song.handle as { id: bigint }).id = 2n;
  let invalidated: unknown;
  try { guard(); } catch (error) { invalidated = error; }
  assert.ok(invalidated instanceof Error);
  await assert.rejects(interactiveStorage(async () => { throw invalidated; }), error => error === invalidated);
  const backend = new Error('Private host path: /private/host-data/credential');
  await assert.rejects(interactiveStorage(async () => { throw backend; }), error =>
    error instanceof Error && error !== backend && !error.message.includes('/private/host-data/credential') && error.cause === undefined);
});
