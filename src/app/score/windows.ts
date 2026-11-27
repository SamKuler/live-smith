import { captureWindowScoreClip } from './live-window.js';
import type { LiveMutationQueue } from '../live-mutation-queue.js';
import { MidiClip, MidiTrack, type ExtensionContext } from '@ableton-extensions/sdk';
import type { LiveInteractionContext } from '../../live/context.js';
import { createLiveSetGuard } from '../../live/set-identity.js';
import { createNativeChatHost, type NativeChatHost, type NativeChatWindow } from '../../runtime/native-chat-window.js';
import { createSystemBrowserOpener } from '../../runtime/system-browser.js';
import { createHostAbortController, throwIfAborted } from '../../runtime/host.js';
import { canonicalStorageDirectory } from '../../storage/scope.js';
import { loadAgentSettings } from '../../storage/settings.js';
import { listSessions } from '../../storage/sessions.js';
import { uiMessage, UiMessageError } from '../../i18n/ui-message.js';
import { getOrCreateDefaultSession, projectKeyForContext } from '../context/session-context.js';
import { subscribeGlobalSettingsChanges } from '../chat/global-settings-events.js';
import { subscribeSessionStateInvalidations } from '../session/session-state-events.js';
import { createScoreWindowState } from './window-state.js';
import { startScoreWindowBridge } from './window-bridge.js';

type Api = ExtensionContext<'1.0.0'>;
type Dependencies = { liveMutationQueue?: LiveMutationQueue; nativeHost?: NativeChatHost; openBrowser?(url: string): Promise<void> };
type Owner = ReturnType<typeof createScoreWindows>;
const owners = new WeakMap<Api, Owner>();

export function initializeScoreWindows(context: Api, dependencies: Dependencies = {}): Owner {
  let owner = owners.get(context);
  if (!owner) { owner = createScoreWindows(context, dependencies); owners.set(context, owner); }
  return owner;
}

function createScoreWindows(context: Api, dependencies: Dependencies) {
  const native = dependencies.nativeHost ?? createNativeChatHost({ ...(context.environment.tempDirectory ? { temporaryDirectory: context.environment.tempDirectory } : {}) });
  const openBrowser = dependencies.openBrowser ?? createSystemBrowserOpener({ allowLoopbackHttp: true });
  type Entry = { state: Awaited<ReturnType<typeof createScoreWindowState>>; bridge: Awaited<ReturnType<typeof startScoreWindowBridge>>; window?: NativeChatWindow; close(): Promise<void> };
  const windows = new Map<string, Entry>();
  const openings = new Set<AbortController>();
  let work: Promise<unknown> = Promise.resolve();
  const serialize = <T>(operation: () => Promise<T>): Promise<T> => { const task = work.then(operation, operation); work = task.catch(() => {}); return task; };
  return {
    open(interaction: LiveInteractionContext, selected?: { sessionId: string; artifactId: string }): Promise<void> {
      const controller = createHostAbortController();
      openings.add(controller);
      return serialize(async () => {
        const assertOpening = () => throwIfAborted(controller.signal);
        assertOpening();
        if (!context.environment.storageDirectory) throw new UiMessageError(uiMessage('Score storage is unavailable.'));
        const guard = createLiveSetGuard(context), projectKey = projectKeyForContext(context);
        const directory = await canonicalStorageDirectory(context.environment.storageDirectory);
        const session = selected
          ? (await listSessions(directory, projectKey)).find(value => value.id === selected.sessionId && !value.archivedAt)
          : await getOrCreateDefaultSession(directory, interaction, projectKey);
        if (!session) throw new UiMessageError(uiMessage('The owning Session is unavailable for this score.'));
        const key = JSON.stringify([directory, projectKey, session.id]);
        const settings = await loadAgentSettings(directory);
        guard(); assertOpening();
        let entry = windows.get(key);
        const reused = Boolean(entry);
        const clip = !selected && interaction.target.clip instanceof MidiClip ? interaction.target.clip : undefined;
        if (entry?.window) {
          if (clip) await entry.state.openClip(clip);
          if (selected) await entry.state.operate('open_artifact', { artifactId: selected.artifactId });
          guard(); assertOpening(); entry.window.focus?.(); return;
        }
        if (!entry) {
          let bridge: Entry['bridge'] | undefined;
          const initialClip = clip ? await captureWindowScoreClip(context, clip) : undefined;
          const track = interaction.target.track instanceof MidiTrack ? interaction.target.track : undefined;
          const state = await createScoreWindowState({ storageDirectory: directory, sessionId: session.id, projectKey,
            ...(selected ? { source: { kind: 'artifact', id: selected.artifactId } as const } : {}),
            ...(initialClip ? { initialClip } : {}),
            ...(dependencies.liveMutationQueue ? { live: { context, mutationQueue: dependencies.liveMutationQueue, interaction, ...(track ? { track } : {}) } } : {}),
            uiLanguage: settings.uiLanguage, observeShortcutPreferences: true, changed: () => bridge?.publish() }, controller.signal);
          try { assertOpening(); bridge = await startScoreWindowBridge({ state, sessionId: session.id, native: settings.interfaceMode !== 'browser' && native.supported }); }
          catch (error) { await state.close(); throw error; }
          const ownedBridge = bridge;
          let closeWork: Promise<void> | undefined;
          let reconciliation = Promise.resolve();
          const created: Entry = { state, bridge, close: () => closeWork ??= (async () => {
            await ownedBridge.close(); await reconciliation; created.window?.close(); await created.window?.closed;
          })().catch(error => { closeWork = undefined; throw error; }) };
          const unsubscribeSettings = subscribeGlobalSettingsChanges(directory, change => state.updateLanguage(change.uiLanguage));
          const unsubscribeSession = subscribeSessionStateInvalidations(directory, change => {
            if (change.sessionId !== session.id || change.target === 'tools') return;
            reconciliation = reconciliation.then(async () => {
              if (!(await listSessions(directory)).some(value => value.id === session.id)) await ownedBridge.abandonDeletedSession();
              else await state.operate('state', {});
            }).catch(() => { /* A later notification or explicit operation retries the authoritative read. */ });
          });
          void ownedBridge.closed.then(async () => {
            unsubscribeSettings(); unsubscribeSession();
            await reconciliation;
            if (windows.get(key) === created) windows.delete(key);
            created.window?.close();
          });
          windows.set(key, created); entry = created;
        }
        try {
          guard(); assertOpening();
          if (clip && reused) await entry.state.openClip(clip);
          if (selected && reused) await entry.state.operate('open_artifact', { artifactId: selected.artifactId });
          guard(); assertOpening();
          if (settings.interfaceMode !== 'browser' && native.supported) {
            const title = entry.state.snapshot().draft.title || (settings.uiLanguage === 'zh-CN' ? '未命名乐谱' : 'Untitled score');
            const window = await native.open({ url: entry.bridge.url, role: 'score', signal: controller.signal,
              title: `${title.replace(/[\p{Cc}]/gu, ' ').slice(0, 140)} — Live Smith` });
            const opened = entry; opened.window = window;
            void window.closed.then(() => {
              if (opened.window === window) delete opened.window;
              void opened.close().catch(() => { /* Keep the draft owner available when its final save needs retrying. */ });
            });
          } else await openBrowser(entry.bridge.url);
          assertOpening();
          await entry.bridge.ready;
        } catch (error) {
          if (!reused) await entry.close();
          throw error;
        }
      }).finally(() => { openings.delete(controller); });
    },
    async close(): Promise<void> {
      for (const controller of openings) controller.abort();
      const results = await Promise.allSettled([...windows.values()].map(window => window.close()));
      await work;
      const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
      if (failure) throw failure.reason;
    },
  };
}
