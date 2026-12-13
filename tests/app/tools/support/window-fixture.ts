import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildClientScript } from '../../../../scripts/build-client-script.js';
import { compileUiStyles } from '../../../../scripts/build-ui-styles.js';
import { createInteractiveWindowState } from '../../../../src/app/tools/interactive-window-state.js';
import { startInteractiveWindowBridge } from '../../../../src/app/tools/interactive-window-bridge.js';
import { createSession } from '../../../../src/storage/sessions.js';
import { saveToolArtifact } from '../../../../src/storage/tool-artifacts.js';
import { saveMidiArtifact } from '../../../../src/storage/midi-artifacts.js';
import { writeStandardMidi } from '../../../../src/attachments/midi-writer.js';
import { createHostAbortController } from '../../../../src/runtime/host.js';
import { toolAlgorithmFixture } from '../../../runtime/support/tool-algorithm-harness.js';
import type { renderInteractiveToolDocument } from '../../../../src/ui/interactive-tool-document.js';
import type { ToolDefinition } from '../../../../src/tools/contracts.js';

// Each newly required bundle stays in Node's module cache. Share the stateless
// renderer and SDK while each window owns its storage, runtime and connection.
let toolDocument: ReturnType<typeof buildToolDocument> | undefined;
async function buildToolDocument(directory: string) {
  const [sdk, client, styles, toolStyles, authorStyles, component, i18n, host] = await Promise.all([
    buildClientScript('src/ui/client/interactive-tool-sdk.ts', false),
    buildClientScript('src/ui/client/interactive-tool-window.ts', false),
    compileUiStyles('src/ui/styles/chat.css', false),
    compileUiStyles('src/ui/styles/tool.css', false),
    compileUiStyles('src/ui/styles/tool-author.css', false),
    buildClientScript('src/ui/client/score-component.ts', false),
    readFile('src/ui/client/i18n.script.html', 'utf8'),
    readFile('src/ui/client/host-adapter.script.html', 'utf8'),
  ]);
  Object.assign(globalThis, { __LIVE_SMITH_SCORE_COMPONENT_SCRIPT__: component, __LIVE_SMITH_TOOL_I18N_SCRIPT__: i18n, __LIVE_SMITH_TOOL_AUTHOR_STYLES__: authorStyles });
  const bundle = await build({ entryPoints: ['src/ui/interactive-tool-document.ts'], platform: 'node', format: 'cjs', bundle: true, write: false, loader: { '.html': 'text' },
    define: { __LIVE_SMITH_TOOL_I18N_SCRIPT__: JSON.stringify(i18n), __LIVE_SMITH_TOOL_HOST_SCRIPT__: JSON.stringify(host), __LIVE_SMITH_TOOL_SDK_SCRIPT__: JSON.stringify(sdk), __LIVE_SMITH_TOOL_WINDOW_SCRIPT__: JSON.stringify(client), __LIVE_SMITH_CHAT_STYLES__: JSON.stringify(styles), __LIVE_SMITH_TOOL_STYLES__: JSON.stringify(toolStyles), __LIVE_SMITH_TOOL_AUTHOR_STYLES__: JSON.stringify(authorStyles) } });
  const file = join(directory, 'tool-page.cjs'); await writeFile(file, bundle.outputFiles[0]!.contents);
  const render = (createRequire(import.meta.url)(file) as { renderInteractiveToolDocument: typeof renderInteractiveToolDocument }).renderInteractiveToolDocument;
  return { render, sdk };
}
export async function interactiveWindowFixture(t: { after(fn: () => Promise<void>): void }, example = 'drum', locale: 'en' | 'zh-CN' = 'en', native = false) {
  const directory = await mkdtemp(join(tmpdir(), 'interactive-window-'));
  const cleanups: Array<() => Promise<void>> = [];
  const document = await (toolDocument ??= buildToolDocument(directory));
  const { runtime } = await toolAlgorithmFixture({ after(fn) { cleanups.push(fn); } });
  const session = await createSession(directory, { title: 'Interactive tools', projectKey: 'fixture', scope: { kind: 'selection', identity: 'set', label: 'Set' } });
  const definition = JSON.parse(await readFile(`tests/ui/tools/fixtures/${example}.json`, 'utf8')) as ToolDefinition;
  const tool = await saveToolArtifact(directory, session.id, { definition, actor: { kind: 'model', profileId: 'fixture', model: 'fixture' } });
  await saveToolArtifact(directory, session.id, { definition: { ...definition, name: `${definition.name} II` }, revisionOf: tool.id, actor: { kind: 'model', profileId: 'fixture', model: 'fixture' } });
  await saveMidiArtifact(directory, session.id, { label: 'Piano phrase', source: { kind: 'model', profileId: 'fixture', model: 'fixture' }, serverId: 'host', toolName: 'fixture', signal: createHostAbortController().signal,
    bytes: writeStandardMidi({ midiFile: { version: 1, ticksPerQuarterNote: 960, globalEvents: [] }, durationBeats: 4, tracks: [{ name: 'Piano', channel: 1, notes: [60,64,67].map((pitch,i) => ({ pitch, startTime: i, duration: 1, velocity: 90 })) }] }) });
  let bridge: Awaited<ReturnType<typeof startInteractiveWindowBridge>> | undefined;
  let current = true;
  const options = { storageDirectory: directory, sessionId: session.id, projectKey: 'fixture', toolArtifactId: tool.id, runner: runtime, locale,
    assertLiveSetCurrent() { if (!current) throw new Error('Set changed'); }, changed(artifactsChanged?: boolean) { bridge?.publish(artifactsChanged); }, scoreChanged(value: import('../../../../src/tools/score-contract.js').ToolScoreState) { bridge?.publishScore(value); } };
  const state = await createInteractiveWindowState(options);
  bridge = await startInteractiveWindowBridge({ state, storageDirectory: directory, sessionId: session.id, native, render: document.render, revise: async () => {} });
  t.after(async () => { await bridge!.close(); for (const cleanup of cleanups) await cleanup(); await rm(directory, { recursive: true, force: true }); });
  return { directory, session, tool, state, bridge, document, options, invalidate() { current = false; } };
}
