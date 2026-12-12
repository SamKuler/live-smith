import { TOOL_RPC_BYTES, toolOperationJson, type ToolScoreEditor, type ToolScoreState, type ToolScoreMountOptions } from '../../tools/score-contract.js';
import type { InteractiveToolState, InteractiveToolUiSdk, ToolMidiView } from '../../tools/author-contract.js';
import { createToolMidiPreview } from './tool-midi-preview.js';
let state: InteractiveToolState | undefined;
let serial = 0;
const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void; cleanup?(): void }>();
const listeners = new Set<(state: InteractiveToolState) => void>();
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
function call(method: string, params: unknown = {}, signal?: AbortSignal, view?: string): Promise<unknown> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  if (new TextEncoder().encode(toolOperationJson(method, params)).byteLength > TOOL_RPC_BYTES) return Promise.reject(new Error('The tool operation exceeds the 1 MiB request limit.'));
  if (pending.size >= 32) return Promise.reject(new Error('Too many pending tool operations.'));
  const id = ++serial;
  return new Promise((resolve, reject) => {
    const abort = () => {
      if (!pending.has(id)) return;
      parent.postMessage({ jsonrpc: '2.0', method: 'tool/cancelScoreExport', params: { requestId: id } }, '*');
    };
    pending.set(id, { resolve, reject, ...(signal ? { cleanup: () => signal.removeEventListener('abort', abort) } : {}) });
    signal?.addEventListener('abort', abort, { once: true });
    const scoped = view === undefined ? params : {...params as Record<string,unknown>, view};
    parent.postMessage({ jsonrpc: '2.0', id, method: `tool/${method}`, params: scoped }, '*');
  });
}
let readyResolve!: (state: InteractiveToolState) => void;
const ready = new Promise<InteractiveToolState>(resolve => { readyResolve = resolve; });
window.addEventListener('message', event => {
  if (event.source !== parent || event.data?.jsonrpc !== '2.0') return;
  const message = event.data;
  if (message.method === 'tool/state') {
    state = clone(message.params); document.documentElement.lang = state!.locale;
    const localization = window.LiveSmithI18n as (NonNullable<typeof window.LiveSmithI18n> & { configure(locale: string): boolean }) | undefined;
    localization?.configure(state!.locale); readyResolve(clone(state!));
    for (const listener of listeners) { try { listener(clone(state!)); } catch (error) { report(error); } }
  } else if (message.method === 'tool/scoreState') {
    scoreUpdate(message.params);
  } else if (typeof message.id === 'number') {
    const entry = pending.get(message.id); if (!entry) return; pending.delete(message.id); entry.cleanup?.();
    if (message.error?.data?.scoreState) scoreUpdate(message.error.data.scoreState);
    if (message.error) entry.reject(new Error(String(message.error.message).slice(0, 300))); else entry.resolve(clone(message.result));
  }
});
let errorCount = 0;
function report(error: unknown) {
  if (errorCount++ >= 5) return;
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : 'Generated interface error';
  parent.postMessage({ jsonrpc: '2.0', method: 'tool/error', params: { message: message.slice(0, 300).replace(/[\u0000-\u001f]/g, ' ') } }, '*');
}
window.addEventListener('error', event => report(event.message));
window.addEventListener('unhandledrejection', event => report(event.reason));
const components = new Set<{ element: HTMLElement; dispose(): void }>();
const midiComponents = new Set<{ element: HTMLElement; dispose(): void }>();
const scoreListeners = new Map<string, Set<(state: ToolScoreState) => void>>();
const detachedScores = new Set<string>();
let openingScores = 0;
function scoreUpdate(value: ToolScoreState) { for (const listener of scoreListeners.get(value.editorId) ?? []) { try { listener(clone(value)); } catch (error) { report(error); } } }
function releaseScores() { if (openingScores) return; for (const id of detachedScores) { detachedScores.delete(id); if (!scoreListeners.get(id)?.size) void call('scoreDetach', { editorId: id }).catch(() => {}); } }
function watchComponents() {
  if (componentObserver) return;
  componentObserver = new MutationObserver(() => { for (const mounted of components) if (mounted.element.getRootNode() !== document) mounted.dispose(); });
  componentObserver.observe(document.documentElement, { childList: true, subtree: true });
}
function mountScoreEditor(target: HTMLElement, options: ToolScoreMountOptions): ToolScoreEditor {
  if (!(target instanceof HTMLElement) || target.getRootNode() !== document) throw new Error("Mount the score editor in a connected element in this tool document's light DOM.");
  const element = document.createElement('iframe'); element.style.width = '100%'; element.style.border = '0';
  const translate = () => { element.title = window.LiveSmithI18n?.t('Score editor') ?? 'Score editor'; };
  listeners.add(translate); translate();
  let handle!: ToolScoreEditor;
  let current: ToolScoreState | undefined, disposed = false, view = '', unsubscribe: (() => void) | undefined, exporting: AbortController | undefined;
  const subscribers = new Set<(state: ToolScoreState) => void>();
  function apply(next: ToolScoreState) { if (disposed || next.workspace.sourceId || current && next.sequence <= current.sequence) return; current = clone(next); for (const fn of subscribers) { try { fn(clone(next)); } catch (error) { report(error); } } }
  const size = (event: MessageEvent) => { if (event.source === element.contentWindow && event.data?.type === 'score-component-size' && Number.isSafeInteger(event.data.height) && event.data.height > 0 && event.data.height <= 100000) element.style.height = `${event.data.height}px`; };
  window.addEventListener('message', size); openingScores++;
  const ready = (async () => {
    try {
      const opened = await call('scoreOpen', clone(options)) as ToolScoreState;
      if (disposed) { detachedScores.add(opened.editorId); throw new Error('The score editor has been disposed.'); }
      let entries = scoreListeners.get(opened.editorId); if (!entries) { entries = new Set(); scoreListeners.set(opened.editorId, entries); } entries.add(apply);
      unsubscribe = () => { entries!.delete(apply); if (!entries!.size) scoreListeners.delete(opened.editorId); };
      apply(opened);
      const issued = await call('scoreComponentIssue', { editorId: opened.editorId }) as { url: string; view: string };
      view = issued.view;
      if (disposed) { void call('scoreComponentDispose', { view }).catch(() => {}); throw new Error('The score editor has been disposed.'); }
      element.src = issued.url;
      const latest = await call('scoreComponentReady', { view }) as ToolScoreState;
      if (disposed) throw new Error('The score editor has been disposed.');
      apply(latest); return clone(current!);
    } catch (reason) { if (!disposed) handle.dispose(); throw reason; }
    finally { openingScores--; releaseScores(); }
  })();
  async function callBound(method: string, params: Record<string, unknown>, useComponent = false) {
    const requested = current;
    await ready;
    if (disposed) throw new Error('The score editor has been disposed.');
    const { editorId, draftId } = requested ?? current!;
    return call(method, { ...params, editorId, draftId }, undefined, useComponent ? view : undefined);
  }
  async function command(method: string, params: Record<string, unknown>, useComponent = false) {
    const result = await callBound(method, params, useComponent) as ToolScoreState;
    if (method !== 'scoreSourceView') apply(result);
    return clone(result);
  }
  const getView: ToolScoreEditor['getView'] = async (expectedRevision, { sourceId, pitchView, layoutId } = {}) =>
    (await command('scoreSourceView', {
      expectedRevision, ...(sourceId !== undefined ? { sourceId } : {}), ...(pitchView !== undefined ? { pitchView } : {}),
      ...(layoutId !== undefined ? { layoutId } : {}),
    })).workspace.document;
  handle = {
    element, ready: () => ready.then(clone), getState() { if (!current) throw new Error('Await the score editor ready() first.'); return clone(current); },
    onStateChange(fn) { subscribers.add(fn); return () => { subscribers.delete(fn); }; },
    getView,
    getSourceView: (sourceId, expectedRevision) => getView(expectedRevision, { sourceId }),
    getMidiControls: (query, expectedRevision, scope) => callBound('scoreMidiControls', { ...scope, query, expectedRevision }) as ReturnType<ToolScoreEditor['getMidiControls']>,
    getStaffRole: (position, expectedRevision, scope) => callBound('scoreStaffRole', { ...scope, position, expectedRevision }) as ReturnType<ToolScoreEditor['getStaffRole']>,
    getStaffTuning: (position, expectedRevision, scope) => callBound('scoreStaffTuning', { ...scope, position, expectedRevision }) as ReturnType<ToolScoreEditor['getStaffTuning']>,
    edit: (edits, expectedRevision, sourceId, pitchView, layoutId) => command('scoreEdit', { edits, expectedRevision, ...(sourceId !== undefined ? { sourceId } : {}), ...(pitchView !== undefined ? { pitchView } : {}), ...(layoutId !== undefined ? { layoutId } : {}) },
      edits.some(edit => edit.type === 'add-staff' || edit.type === 'delete-staff')),
    history: (direction, expectedRevision) => command('scoreHistory', { direction, expectedRevision }),
    save: expectedRevision => command('scoreSave', { expectedRevision }), async reload() { await ready; if (view) await call('scoreComponentCancelDraft', { view }); return command('scoreReload', {}); },
    async saveVersion(expectedRevision) { const result = await command('scoreSaveVersion', { expectedRevision }); if (!result.published) throw new Error('The score version could not be saved.'); return result.published; },
    async export(format, expectedRevision, extra) {
      const clicked = current, { signal, layoutId, pitchView } = extra ?? {};
      await ready;
      if (disposed) throw new Error('The score editor has been disposed.');
      if (exporting) throw new Error('A score export is already in progress.');
      const controller = new window.AbortController(); exporting = controller;
      const abort = () => controller.abort(signal?.reason); signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
      const { editorId, draftId } = clicked ?? current!;
      try { return await call('scoreExport', { editorId, draftId, expectedRevision, format, ...(layoutId !== undefined ? { layoutId } : {}), ...(pitchView !== undefined ? { pitchView } : {}) }, controller.signal) as Awaited<ReturnType<ToolScoreEditor['export']>>; }
      finally { signal?.removeEventListener('abort', abort); exporting = undefined; }
    },
    dispose() { if (disposed) return; disposed = true; exporting?.abort(); components.delete(handle); listeners.delete(translate); window.removeEventListener('message', size); unsubscribe?.(); subscribers.clear(); if (view) void call('scoreComponentDispose', { view }).catch(() => {}); if (current) { detachedScores.add(current.editorId); releaseScores(); } element.remove(); if (!components.size) { componentObserver?.disconnect(); componentObserver = undefined; } },
  };
  target.append(element); components.add(handle); watchComponents(); void ready.catch(() => {}); return Object.freeze(handle);
}

let componentSerial = 0, announcedPreview = false;
let componentObserver: MutationObserver | undefined;
function notifyComponents() {
  const midiPreview = midiComponents.size > 0;
  if (midiPreview === announcedPreview) return;
  announcedPreview = midiPreview;
  parent.postMessage({ jsonrpc: '2.0', method: 'tool/ui', params: { midiPreview } }, '*');
}
function mountMidiPreview(target: HTMLElement, options?: { view?: ToolMidiView }) {
  if (!(target instanceof HTMLElement) || target.getRootNode() !== document) {
    throw new Error("Mount the MIDI preview in a connected element in this tool document's light DOM.");
  }
  const view = options?.view ?? 'piano-roll';
  if (!['piano-roll', 'guitar-fretboard', 'guitar-tab', 'staff'].includes(view)) throw new Error('Choose a supported MIDI view.');
  const component = createToolMidiPreview({ id: `live-smith-midi-${++componentSerial}`, view,
    async exportScore(request, signal) { await call('exportScore', request, signal); },
  });
  const render = (next: InteractiveToolState) => component.update(next);
  const handle = Object.freeze({
    element: component.element,
    dispose() {
      if (!components.delete(handle)) return;
      midiComponents.delete(handle); listeners.delete(render); component.dispose(); component.element.remove();
      if (!components.size) { componentObserver?.disconnect(); componentObserver = undefined; }
      notifyComponents();
    },
  });
  target.append(component.element); components.add(handle); midiComponents.add(handle); listeners.add(render);
  if (state) render(clone(state));
  watchComponents();
  notifyComponents();
  return handle;
}
window.addEventListener('pagehide', () => { for (const component of components) component.dispose(); });
const sdk: InteractiveToolUiSdk = {
  ui: Object.freeze({ mountMidiPreview, mountScoreEditor, listScoreDrafts: () => call('scoreDrafts') as ReturnType<InteractiveToolUiSdk['ui']['listScoreDrafts']> }),
  ready: () => ready.then(clone),
  getState() { if (!state) throw new Error('Await LiveSmithTool.ready() first.'); return clone(state); },
  setParameters: (parameters, seed) => call('parameters', { parameters, seed: seed ?? state?.seed ?? 0 }) as Promise<InteractiveToolState>,
  run: () => call('run') as ReturnType<InteractiveToolUiSdk['run']>,
  stop: async () => { await call('stop'); },
  save: resultId => call('save', { resultId }) as ReturnType<InteractiveToolUiSdk['save']>,
  listPresets: () => call('presets') as ReturnType<InteractiveToolUiSdk['listPresets']>,
  savePreset: (name, id) => call('savePreset', { name, ...(id === undefined ? {} : { id }) }) as ReturnType<InteractiveToolUiSdk['savePreset']>,
  applyPreset: id => call('applyPreset', { id }) as ReturnType<InteractiveToolUiSdk['applyPreset']>,
  onStateChange(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
};
Object.defineProperty(window, 'LiveSmithTool', { value: Object.freeze(sdk), writable: false, configurable: false });
parent.postMessage({ jsonrpc: '2.0', method: 'tool/ready', params: {} }, '*');
let lastHeight = 0;
function watchSize() {
  const measure = () => {
    const body = document.body;
    const style = window.getComputedStyle(body);
    const height = Math.max(1, Math.min(100000, Math.ceil(Math.max(body.scrollHeight, body.offsetHeight) + (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0))));
    if (height !== lastHeight) { lastHeight = height; parent.postMessage({ jsonrpc: '2.0', method: 'tool/size', params: { height } }, '*'); }
  };
  measure();
  if (typeof window.ResizeObserver === 'function') new window.ResizeObserver(measure).observe(document.body);
  window.addEventListener('resize', measure);
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watchSize, { once: true }); else watchSize();
