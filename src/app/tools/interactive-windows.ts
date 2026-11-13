import { listSessions } from '../../storage/sessions.js';
import { subscribeSessionStateInvalidations } from "../session/session-state-events.js";
import { canonicalStorageDirectory } from "../../storage/scope.js";
import { subscribeGlobalSettingsChanges } from "../chat/global-settings-events.js";
import type { ExtensionContext } from '@ableton-extensions/sdk';
import { acquireInteractiveToolRunner } from './interactive-runner.js';
import { createInteractiveWindowState } from './interactive-window-state.js';
import { startInteractiveWindowBridge } from './interactive-window-bridge.js';
import { createNativeChatHost, type NativeChatHost, type NativeChatWindow } from '../../runtime/native-chat-window.js';
import { createSystemBrowserOpener } from '../../runtime/system-browser.js';
import { createLiveSetGuard } from '../../live/set-identity.js';
import { projectKeyForContext } from '../context/session-context.js';
import { loadAgentSettings } from '../../storage/settings.js';
import { materializeArtifactExport } from '../../storage/artifact-exports.js';
import { midiArtifactExport } from '../../storage/midi-artifacts.js';
import { createHostAbortController, throwIfAborted } from '../../runtime/host.js';

type Api = ExtensionContext<'1.0.0'>;
type Owner = ReturnType<typeof createInteractiveWindows>;
const owners = new WeakMap<Api, Owner>();
/** Activation ownership keeps tool windows alive after their source chat is closed. */
export function initializeInteractiveWindows(context: Api, dependencies: { nativeHost?: NativeChatHost; openBrowser?(url: string): Promise<void>; revise?(sessionId: string, toolArtifactId: string): Promise<void> } = {}): Owner {
  let owner = owners.get(context);
  if (!owner) { owner = createInteractiveWindows(context, dependencies); owners.set(context, owner); }
  return owner;
}
function createInteractiveWindows(context: Api, dependencies: { nativeHost?: NativeChatHost; openBrowser?(url: string): Promise<void>; revise?(sessionId: string, toolArtifactId: string): Promise<void> }) {
  type Entry = { sessionId: string; toolArtifactId: string; close(): Promise<void>; reopen(): Promise<void> };
  const windows = new Set<Entry>();
  const native = dependencies.nativeHost ?? createNativeChatHost({ ...(context.environment.tempDirectory ? { temporaryDirectory: context.environment.tempDirectory } : {}) });
  return {
    async open(sessionId: string, toolArtifactId: string) {
      const retained = [...windows].find(entry => entry.sessionId === sessionId && entry.toolArtifactId === toolArtifactId);
      if (retained) { await retained.reopen(); return; }
      if (!context.environment.storageDirectory) throw new Error('Tool storage is unavailable.');
      const storageDirectory = await canonicalStorageDirectory(context.environment.storageDirectory);
      const assertLiveSetCurrent = createLiveSetGuard(context), projectKey = projectKeyForContext(context);
      const settings = await loadAgentSettings(storageDirectory);
      const lease = acquireInteractiveToolRunner(context, context.environment.tempDirectory);
      let bridge: Awaited<ReturnType<typeof startInteractiveWindowBridge>> | undefined;
      let nativeWindow: NativeChatWindow | undefined;
      const controller = createHostAbortController();
      const state = await createInteractiveWindowState({ storageDirectory, sessionId, toolArtifactId, projectKey, assertLiveSetCurrent, runner: lease.runner,
        uiLanguage: settings.uiLanguage, locale: settings.uiLanguage === 'zh-CN' ? 'zh-CN' : 'en', changed: artifactsChanged => bridge?.publish(artifactsChanged), scoreChanged: value => bridge?.publishScore(value) }).catch(async error => { await lease.close(); throw error; });
      const unsubscribe = subscribeGlobalSettingsChanges(storageDirectory, change => state.updateLanguage(change.uiLanguage));
      let closing: Promise<void> | undefined;
      const entry: Entry = { sessionId, toolArtifactId,
        async reopen() { if (nativeWindow) { nativeWindow.focus?.(); return; } await openWindow(); },
        close: () => closing ??= (async () => {
          await bridge?.close(); await state.close();
          unsubscribe(); unsubscribeArtifacts(); controller.abort(); nativeWindow?.close(); await nativeWindow?.closed;
          await lease.close(); windows.delete(entry);
        })().catch(error => { closing = undefined; throw error; }) };
      const openWindow = async () => {
        if (!bridge) throw new Error('Tool window unavailable.');
        if (settings.interfaceMode !== 'browser' && native.supported) {
          const opened = await native.open({ url: bridge.url, role: 'tool', title: `${state.snapshot().tool.name.replace(/[\p{Cc}]/gu, ' ').slice(0, 140)} — Live Smith`, signal: controller.signal,
            async authorizeArtifactClaim(input, signal) {
              throwIfAborted(signal);
              if (input.sessionId !== sessionId || input.artifact.kind !== 'midi') throw new Error('Choose saved MIDI output.');
              await state.authorizeMidi(input.artifact.id); throwIfAborted(signal);
            },
            async prepareArtifact(input, signal) {
              if (input.sessionId !== sessionId || input.artifact.kind !== 'midi') throw new Error('Choose saved MIDI output.');
              await state.authorizeMidi(input.artifact.id);
              const file = await materializeArtifactExport(storageDirectory, await midiArtifactExport(storageDirectory, sessionId, input.artifact.id), signal);
              try { await state.authorizeMidi(input.artifact.id); return file; } catch (error) { await file.discard(); throw error; }
            } });
          nativeWindow = opened;
          void opened.closed.then(() => { if (nativeWindow === opened) nativeWindow = undefined; void entry.close().catch(() => {}); });
        } else await (dependencies.openBrowser ?? createSystemBrowserOpener({ allowLoopbackHttp: true }))(bridge.url);
      };
      let reconciliation = Promise.resolve();
      const unsubscribeArtifacts = subscribeSessionStateInvalidations(storageDirectory, change => {
        if (change.sessionId !== sessionId || change.target === 'tools' || closing) return;
        reconciliation = reconciliation.then(async () => {
          if (!closing) {
            if (!(await listSessions(storageDirectory)).some(session => session.id === sessionId)) { await state.scores.abandonDeletedSession(); await entry.close(); }
            else { await state.scores.refresh(); if (!await state.reconcileArtifacts()) await entry.close(); }
          }
        }).catch(() => { /* A later invalidation retries a failed local read. */ });
      });
      windows.add(entry);
      try {
        if (!await state.reconcileArtifacts()) throw new Error('This tool was deleted.');
        bridge = await startInteractiveWindowBridge({ state, storageDirectory, sessionId, native: settings.interfaceMode !== 'browser' && native.supported,
          ...(dependencies.revise ? { revise: () => dependencies.revise!(sessionId, state.snapshot().tool.id) } : {}) });
        await openWindow();
        void bridge.closed.then(() => entry.close().catch(() => {}));
        await bridge.ready; assertLiveSetCurrent();
      } catch (error) { await entry.close(); throw error; }
    },
    async close() { const results = await Promise.allSettled([...windows].map(window => window.close())); const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected'); if (failure) throw failure.reason; },
  };
}
