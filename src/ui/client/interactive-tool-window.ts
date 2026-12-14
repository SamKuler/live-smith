import { installScrollFeedback } from './scroll-feedback.js';
import type { ScoreShortcutPreferences } from '../../score/shortcuts.js';
import { isWireRecord, isWireUiMessage } from './wire-contracts/primitives.js';
import { readScoreClipboard, writeScoreClipboard } from './score/clipboard-adapter.js';
import { TOOL_RPC_BYTES, TOOL_RPC_ENVELOPE_BYTES, toolOperationJson, toolScoreMethods, isToolScoreViewMethod, type ToolScoreState, type ToolScoreUpdate } from '../../tools/score-contract.js';
import { exportToolEditor, isToolEditorExportRequest } from './tool-editor-export.js';
import { autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom';
import type { ToolDocumentConfiguration } from '../interactive-tool-document.js';
import type { InteractiveToolState } from '../../tools/author-contract.js';
import type { InteractiveWindowSnapshot } from '../../app/tools/interactive-window-state.js';
import { isImeKeyboardEvent } from './ime-keyboard.js';
import { createIcon } from './icon-button.js';
import { createInlineHelp } from './inline-help.js';
import { createToolMidiPreview } from './tool-midi-preview.js';
import { exportToolScore } from './tool-score-export.js';
import { isToolScoreExportRequest } from './wire-contracts/tool-score-export.js';
import { GuitarNotationError } from '../../score/projection/guitar.js';
import { createNativeArtifactDragButton } from './native-artifact-drag.js';
type Preset = { id: string; name: string };
type Page = { toolAvailable?: boolean; unresolvedRunId?: string; uiLanguage?: 'system' | 'en' | 'zh-CN'; state: InteractiveWindowSnapshot; html: string; inputKind: 'none' | 'midi'; versions: { id: string; name: string; version: number }[]; inputs: { id: string; label: string }[]; presets: Preset[]; runs: { id: string; createdAt: string; saved: boolean }[] };
const browser = window as typeof window & { __LIVE_SMITH_TOOL__: ToolDocumentConfiguration & { sdk: string; authorStyles: string; i18n: string }; LiveSmithUI?: { requestClose(): Promise<void> }; LiveSmithNativeDrag?: { refreshLocale(): void } };
installScrollFeedback();
const config = browser.__LIVE_SMITH_TOOL__;
const localization = window.LiveSmithI18n as NonNullable<typeof window.LiveSmithI18n> & { configure(value: string): boolean; locale: 'en' | 'zh-CN' };
const host = (window as typeof window & { LiveSmithHostAdapter?: { refreshLocale(): void; updateDocumentTitle(name: string): void; closeWithResult(result: unknown): void } }).LiveSmithHostAdapter;
const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
let page: Page | undefined, state: InteractiveToolState | undefined, serial = 0, frameGeneration = 0;
let scoreExportController: AbortController | undefined;
let scoreExportRequestId: number | undefined;
let frameReady: Promise<unknown> = Promise.resolve();
async function fetchScoreExport(endpoint: 'midi' | 'state', scope: unknown, params: unknown, signal: AbortSignal): Promise<Response> {
  const response = await window.fetch(`/export/${endpoint}?token=${encodeURIComponent(config.token)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scope, params }), signal });
  if (!response.ok) {
    const result: unknown = await response.json().catch(() => undefined);
    if (signal.aborted) throw new window.DOMException('The operation was aborted.', 'AbortError');
    throw new Error(isWireRecord(result) && isWireUiMessage(result.error) ? localization.format(result.error) : localization.t('The score operation could not finish. Try again.'));
  }
  return response;
}
async function fetchScoreMidi(scope: unknown, params: unknown, signal: AbortSignal): Promise<Uint8Array> {
  const response = await fetchScoreExport('midi', scope, params, signal);
  return new Uint8Array(await response.arrayBuffer());
}
async function fetchScoreExportState(scope: unknown, params: unknown, signal: AbortSignal): Promise<ToolScoreState> {
  const response = await fetchScoreExport('state', scope, params, signal);
  return await response.json() as ToolScoreState;
}
let scoreShortcuts: ScoreShortcutPreferences | undefined;
const scoreBindings = new Map<string, ToolScoreState>();
type ComponentView = { editorId: string; generation: number; nonce: string; url: string; port?: MessagePort; ready: Promise<ToolScoreState>; resolve(value: ToolScoreState): void; reject(reason: Error): void; closed: boolean; timer: number; exports: Map<number, { controller: AbortController; handedOff: boolean }>; controls: Map<string, { resolve(): void; reject(reason: Error): void }> };
const componentViews = new Map<string, ComponentView>();
function closeComponent(view: ComponentView) { if (view.closed) return; view.closed = true; window.clearTimeout(view.timer); for (const task of view.exports.values()) if (!task.handedOff) task.controller.abort(); for (const control of view.controls.values()) control.reject(new Error('The score editor has disconnected. Reopen it to continue.')); view.controls.clear(); const handedOff = [...view.exports].filter(([, task]) => task.handedOff).map(([id]) => id); view.port?.postMessage({ type: 'disconnected', handedOff }); if (!handedOff.length) view.port?.close(); void call('scoreComponentRetire', { url: view.url }).catch(() => {}); view.reject(new Error('The score editor has disconnected. Reopen it to continue.')); }
function closeComponents() { for (const view of componentViews.values()) closeComponent(view); componentViews.clear(); }
function publishScore(next: ToolScoreState) {
  if (next.workspace.sourceId) return;
  const previous = scoreBindings.get(next.editorId); if (previous && previous.sequence >= next.sequence) return;
  scoreBindings.set(next.editorId, next);
  for (const view of componentViews.values()) if (!view.closed && view.editorId === next.editorId) view.port?.postMessage({ type: 'state', state: next });
  post({ jsonrpc: '2.0', method: 'tool/scoreState', params: next });
}
window.addEventListener('message', event => {
  if (event.origin !== 'null' || event.data?.type !== 'score-component-register' || typeof event.data.nonce !== 'string' || event.ports.length !== 1) return;
  const view = [...componentViews.values()].find(item => !item.closed && !item.port && item.nonce === event.data.nonce && item.generation === frameGeneration);
  if (!view || !scoreBindings.has(view.editorId)) { event.ports[0]?.close(); return; }
  view.nonce = ''; const port = view.port = event.ports[0]!;
  port.onmessage = event => {
    const message = event.data;
    if (message?.type === 'dispose') { closeComponent(view); return; }
    if (message?.type === 'cancel') { const task = view.exports.get(message.id); if (task && !task.handedOff) task.controller.abort(); return; }
    if (message?.type === 'cancelDraftDone') { const control = view.controls.get(message.id); if (control) { view.controls.delete(message.id); control.resolve(); } return; }
    if (view.closed || view.generation !== frameGeneration || !message || !Number.isSafeInteger(message.id) || typeof message.method !== 'string') return;
    const reply = (result?: unknown, reason?: unknown) => { if (!view.closed || view.exports.get(message.id)?.handedOff) port.postMessage(reason ? { id: message.id, error: reason instanceof Error ? reason.message : 'The score operation could not finish.' } : { id: message.id, result }); };
    const scope = scoreScope(), generation = view.generation;
    const readView = isToolScoreViewMethod(message.method);
    const params = { ...message.params, editorId: view.editorId };
    const operation = (method: string, input: unknown) => {
      const envelope = { scope, method, params: input };
      const encoder = new TextEncoder();
      if (encoder.encode(toolOperationJson(method, input)).byteLength > TOOL_RPC_BYTES || encoder.encode(JSON.stringify({ id: String(serial + 1), instanceId: config.instanceId, method: 'scoreClipboard', params: envelope })).byteLength > TOOL_RPC_BYTES + TOOL_RPC_ENVELOPE_BYTES) return Promise.reject(new Error('The score clipboard fragment exceeds the 1 MiB request limit.'));
      return call('scoreClipboard', envelope);
    };
    let task: Promise<unknown>;
    if (message.method === 'clipboard_write') {
      task = writeScoreClipboard(async () => (await operation('clipboard_prepare', params) as { text: string }).text).then(() => null);
    } else if (message.method === 'clipboard_cut') {
      if (scoreBindings.get(view.editorId)?.workspace.document.revision !== params.expectedRevision) task = Promise.reject(new Error('Copied, but the score changed before it could be cut.'));
      else task = operation('clipboard_cut', params).then(result => { publishScore(result as ToolScoreState); return result; }, reason => {
        const failed = reason as Error & { scoreState?: ToolScoreState };
        if (failed.scoreState) publishScore(failed.scoreState);
        throw new Error('Copied, but the cut result could not be confirmed. Check the score before trying again.');
      });
    } else if (message.method === 'clipboard_read') task = readScoreClipboard();
    else if (['clipboard_inspect', 'clipboard_paste'].includes(message.method)) task = operation(message.method, params).then(result => { if (message.method === 'clipboard_paste') publishScore(result as ToolScoreState); return result; });
    else if (readView) task = call('score', { scope, method: message.method, params });
    else if (['scoreEdit', 'scoreHistory', 'scoreSave', 'scoreReload', 'scoreSaveVersion'].includes(message.method)) task = call('score', { scope, method: message.method, params }).then(result => { publishScore(result as ToolScoreState); return result; });
    else if (message.method === 'scoreExport' && isToolEditorExportRequest(params)) {
      const controller = new window.AbortController();
      const exportTask = { controller, handedOff: false }; view.exports.set(message.id, exportTask);
      task = exportToolEditor(params, { signal: controller.signal, handoff() { exportTask.handedOff = true; },
        async state(params, signal) { if (view.closed || generation !== frameGeneration) throw new Error('The score editor has disconnected. Reopen it to continue.'); return fetchScoreExportState(scope, params, signal); },
        midi: (params, signal) => fetchScoreMidi(scope, params, signal),
      });
    }
    else { reply(undefined, new Error('Unknown score operation.')); return; }
    void task.then(value => reply(value), reason => { const failed = reason as Error & { scoreState?: ToolScoreState }; if (failed.scoreState && !view.closed && !readView) publishScore(failed.scoreState); reply(undefined, reason); }).finally(() => {
      view.exports.delete(message.id);
      if (view.closed && ![...view.exports.values()].some(value => value.handedOff)) port.close();
    });
  };
  void call<ToolScoreState>('score', { scope: scoreScope(), method: 'scoreState', params: { editorId: view.editorId } }).then(next => {
    if (view.closed || view.generation !== frameGeneration) return;
    publishScore(next); const latest = scoreBindings.get(view.editorId)!; port.postMessage({ type: 'init', state: latest, locale: localization.locale, scoreShortcuts }); window.clearTimeout(view.timer); view.resolve(latest);
  }, () => { closeComponent(view); });
});

const editorExports = new Map<number, { controller: AbortController; handedOff: boolean }>();
function cancelEditorExports() { for (const task of editorExports.values()) if (!task.handedOff) task.controller.abort(); }
const scoreScope = () => ({ generation: frameGeneration, toolArtifactId: frameToolId! });
let unresolvedRunId: string | undefined;
let openingSavedRun = false;
let savedNoticeTimer: number | undefined;
let runRequest = 0;
let savedId: string | undefined, frameToolId: string | undefined;
const pending = new Map<string, { resolve(value: unknown): void; reject(error: Error): void }>();
const socket = new WebSocket(`${location.origin.replace('http:', 'ws:')}/channel?token=${encodeURIComponent(config.token)}`);
const frameOrigin = new window.URL(config.sandboxUrl).origin;
let frame = get<HTMLIFrameElement>('generated');
const versionPicker = get<HTMLSelectElement>('version');
const presetPicker = get<HTMLSelectElement>('preset');
const presetOptionsButton = get<HTMLButtonElement>('presetOptionsButton');
presetOptionsButton.append(createIcon('M3 7h5m4 0h9M3 17h9m4 0h5M12 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M16 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0'));
const inlineHelp = createInlineHelp();
const presetOptions = get('presetOptions');
const presetActions = get('presetActions');
const presetEditor = get<HTMLFormElement>('presetEditor');
const presetName = get<HTMLInputElement>('presetName');
const createPreset = get<HTMLButtonElement>('createPreset');
const updatePreset = get<HTMLButtonElement>('updatePreset');
const savePreset = get<HTMLButtonElement>('savePreset');
const removePreset = get<HTMLButtonElement>('removePreset');
const newSeed = get<HTMLButtonElement>('newSeed');
const seedField = get<HTMLInputElement>('seed');
let selectedPreset = '';
let editingPreset: Preset | undefined;
let stopPositioning: (() => void) | undefined;
let presetBusy = false;
let switchingVersion = false;
const t = (text: string, values?: Record<string, string>) => localization.t(text, values);
const preview = get('preview');
const midiPreview = createToolMidiPreview({ id: 'tool-midi-preview' });
preview.append(midiPreview.element);
let embeddedMidiPreview = false;
function renderPreview() {
  if (state) midiPreview.update(state);
  preview.hidden = embeddedMidiPreview || midiPreview.element.hidden;
}
function call<T = unknown>(method: string, params: unknown = {}): Promise<T> {
  if (socket.readyState !== 1) return Promise.reject(new Error(t('This tool window has disconnected. Reopen it from Artifacts.')));
  if (method === 'stop' || method === 'input' || method === 'version') ++runRequest;
  const id = String(++serial);
  return new Promise<T>((resolve, reject) => { pending.set(id, { resolve: value => resolve(value as T), reject }); socket.send(JSON.stringify({ id, instanceId: config.instanceId, method, params })); });
}
const error = (reason: unknown) => { get('error').textContent = t(typeof reason === 'string' ? reason : reason instanceof Error ? reason.message : 'The operation could not finish. Refresh the tool or try again.'); };
const act = (operation: () => Promise<unknown>) => { get('error').textContent = ''; void operation().catch(error); };
const post = (value: unknown) => frame.contentWindow?.postMessage(value, frameOrigin);
function toolState({ error, ...snapshot }: InteractiveWindowSnapshot): InteractiveToolState {
  return { ...snapshot, locale: localization.locale, ...(error ? { error: typeof error === 'string' ? t(error) : localization.format(error) } : {}) };
}
function render(snapshot: InteractiveWindowSnapshot, selectedRun?: string) {
  const languageChanged = localization.configure(page?.uiLanguage ?? snapshot.locale);
  const next = toolState(snapshot);
  if (state?.error && !next.error) get('error').textContent = '';
  if (state?.status === 'running' && next.status === 'idle') ++runRequest;
  if (state?.status !== next.status) {
    window.clearTimeout(savedNoticeTimer);
    savedNoticeTimer = undefined;
    if (state?.status === 'saving' && next.status === 'saved' && !openingSavedRun) {
      savedNoticeTimer = window.setTimeout(() => {
        savedNoticeTimer = undefined;
        if (state) renderStatus(state);
      }, 1800);
    }
  }
  if (state && state.tool.id !== next.tool.id) closePresetOptions();
  for (const view of componentViews.values()) if (!view.closed) view.port?.postMessage({ type: 'locale', locale: localization.locale });
  state = next; host?.refreshLocale(); host?.updateDocumentTitle(next.tool.name);
  for (const element of document.querySelectorAll<HTMLElement>('[data-text]')) element.textContent = t(element.dataset.text!);
  if (document.activeElement !== seedField) seedField.value = String(next.seed);
  frame.title = t('Interactive MIDI tool');
  get<HTMLSelectElement>('input').title = next.input?.label ?? t('Choose MIDI');
  get<HTMLSelectElement>('version').title = `${next.tool.name} · v${next.tool.version.number}`;
  for (const [id, text] of [['input', 'Choose MIDI'], ['preset', 'No preset']]) { const empty = get<HTMLSelectElement>(id!).querySelector('option[value=""]'); if (empty) empty.textContent = t(text!); }
  if (page && (languageChanged || selectedRun !== undefined)) {
    const selected = selectedRun ?? get<HTMLSelectElement>('runs').value;
    choices('runs', page.runs.map(run => ({
      id: run.id,
      label: new Date(run.createdAt).toLocaleString(next.locale) + (run.saved ? '' : ` · ${t('Save needs confirmation')}`),
    })), page.runs.some(run => run.id === selected) ? selected : '', 'Choose a result');
  }
  renderPresetControls(); renderRunSelection();
  get('toolName').textContent = get('toolName').title = next.tool.name; document.title = `${next.tool.name} — Live Smith`;
  const run = get<HTMLButtonElement>('run'); run.textContent = t(next.status === 'running' ? 'Stop' : 'Run'); run.disabled = page?.toolAvailable === false || next.status === 'saving' || page?.inputKind === 'midi' && !next.input; run.classList.toggle('stop', next.status === 'running');
  const canSave = Boolean(next.result && next.status !== 'running' && next.status !== 'saving' && !next.result.saved && next.result.output.tracks.some(track => track.notes.length));
  run.classList.toggle('primary', !canSave); run.classList.toggle('secondary', canSave);
  const save = get<HTMLButtonElement>('save');
  save.disabled = page?.toolAvailable === false || !canSave;
  save.classList.toggle('primary', canSave); save.classList.toggle('secondary', !canSave);
  renderStatus(next);
  if (next.error) get('error').textContent = next.error;
  renderPreview();
  savedId = next.result?.saved?.artifactRef;
  updateExport();
  if (next.tool.id === frameToolId) post({ jsonrpc: '2.0', method: 'tool/state', params: next });
}
function renderStatus(next: InteractiveToolState) {
  const { result, status } = next;
  let message = '';
  if (status === 'saving') message = openingSavedRun ? '' : 'Saving…';
  else if (status === 'error') message = 'Review the tool and try again.';
  else if (page?.inputKind === 'midi' && !next.input) message = 'Choose MIDI to run this tool.';
  else if (status === 'running') message = 'Running…';
  else if (status === 'ready' && result && !result.output.tracks.some(track => track.notes.length)) message = 'No notes generated';
  else if (result && (JSON.stringify(next.parameters) !== JSON.stringify(result.parameters) || next.seed !== result.seed)) message = 'Parameters changed · showing previous preview';
  else if (savedNoticeTimer !== undefined) message = 'Saved';
  const label = t(message);
  if (get('status').textContent !== label) get('status').textContent = label;
}
function updateExport() {
  const link = get<HTMLAnchorElement>('export'); link.hidden = !savedId; link.href = savedId ? `/midi/${encodeURIComponent(savedId)}?token=${encodeURIComponent(config.token)}` : '';
  link.download = ''; get('drag').hidden = !savedId || !drag;
  browser.LiveSmithNativeDrag?.refreshLocale();
}
function choices(id: string, items: { id: string; label: string }[], value = '', empty?: string) {
  const select = get<HTMLSelectElement>(id); const options = empty ? [{ id: '', label: t(empty) }, ...items] : items;
  select.replaceChildren(...options.map(item => { const option = document.createElement('option'); option.value = item.id; option.textContent = item.label; option.title = item.label; return option; })); select.value = value;
}
function renderPresetControls() {
  const selected = page?.presets.find(preset => preset.id === selectedPreset);
  const enabled = Boolean(page?.toolAvailable !== false && state && page?.state.tool.id === state.tool.id && socket.readyState === 1 && !switchingVersion);
  presetOptionsButton.disabled = !enabled;
  for (const control of [presetPicker, createPreset, updatePreset, savePreset, removePreset, presetName, newSeed, seedField]) {
    control.disabled = !enabled || presetBusy;
  }
  const label = t('Preset and seed options');
  presetOptionsButton.dataset.tooltip = label;
  presetOptionsButton.setAttribute('aria-label', label);
  presetPicker.title = selected?.name ?? t('No preset');
  createPreset.textContent = t(selected ? 'Save as new preset' : 'New preset');
  updatePreset.hidden = removePreset.hidden = !selected;
}
function presetChoices(selected: string) {
  const presets = page!.presets;
  selectedPreset = presets.some(item => item.id === selected) ? selected : '';
  choices('preset', presets.map(item => ({ id: item.id, label: item.name })), selectedPreset, 'No preset');
  renderPresetControls();
}
function rememberPreset(saved: Preset, selected: string) {
  const { id, name } = saved;
  page!.presets = [...page!.presets.filter(item => item.id !== id), { id, name }]
    .sort((left, right) => left.name.localeCompare(right.name, state?.locale) || left.id.localeCompare(right.id));
  presetChoices(selected);
}
async function withPresetControls<T>(operation: (source: string) => Promise<T>): Promise<T | undefined> {
  if (presetOptionsButton.disabled || presetBusy || !state) return;
  const source = state.tool.id;
  presetBusy = true;
  renderPresetControls();
  try {
    const result = await operation(source);
    if (!switchingVersion && state.tool.id === source && page?.state.tool.id === source) return result;
  }
  finally { presetBusy = false; renderPresetControls(); }
}
function resetPresetEditor() {
  editingPreset = undefined;
  presetName.value = '';
  presetEditor.hidden = true;
  presetActions.hidden = false;
}
function closePresetOptions(restoreFocus = false) {
  if (presetOptions.hidden) return;
  stopPositioning?.();
  stopPositioning = undefined;
  presetOptions.hidden = true;
  presetOptionsButton.setAttribute('aria-expanded', 'false');
  resetPresetEditor();
  if (restoreFocus) {
    presetOptionsButton.focus({ preventScroll: true });
    inlineHelp.close();
  }
}
function openPresetOptions() {
  presetOptions.hidden = false;
  presetOptionsButton.setAttribute('aria-expanded', 'true');
  seedField.value = String(state!.seed);
  stopPositioning = autoUpdate(presetOptionsButton, presetOptions, () => {
    void computePosition(presetOptionsButton, presetOptions, {
      strategy: 'fixed', placement: 'bottom-end',
      middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 8 }), size({ padding: 8,
        apply({ availableHeight }) { presetOptions.style.maxHeight = `${Math.max(0, availableHeight)}px`; } })],
    }).then(({ x, y }) => Object.assign(presetOptions.style, { left: `${x}px`, top: `${y}px` }));
  });
  if (presetBusy) presetOptionsButton.focus();
  else createPreset.focus({ preventScroll: true });
}
function editPreset(preset?: Preset) {
  editingPreset = preset;
  presetName.value = preset?.name ?? '';
  presetActions.hidden = true;
  presetEditor.hidden = false;
  presetName.focus({ preventScroll: true });
  presetName.select();
}
function loadPage(value: Page, reload: boolean) {
  if (!reload && value.state.tool.id !== state?.tool.id) return;
  const selectedRun = !reload && page?.state.tool.id === value.state.tool.id ? get<HTMLSelectElement>('runs').value : '';
  page = value; unresolvedRunId = value.unresolvedRunId; get('recover').hidden = !unresolvedRunId; render(value.state, selectedRun);
  choices('version', value.versions.map(item => ({ id: item.id, label: `v${item.version} · ${item.name}` })), value.state.tool.id);
  versionPicker.disabled = switchingVersion || value.toolAvailable === false;
  if (value.toolAvailable === false) { for (const id of ['run', 'save', 'input', 'revise', 'restore']) get<HTMLButtonElement>(id).disabled = true; }
  choices('input', value.inputs, value.state.input?.ref.id ?? '', 'Choose MIDI'); get('inputField').hidden = value.inputKind !== 'midi';
  presetChoices(reload ? '' : selectedPreset);
  get('savedResults').hidden = value.runs.length === 0;
  if (reload) reloadFrame();
}
function reloadFrame() {
  embeddedMidiPreview = false; renderPreview();
  scoreExportController?.abort(); cancelEditorExports(); closeComponents(); scoreBindings.clear(); ++frameGeneration; frameToolId = page?.state.tool.id; get('uiError').textContent = ''; get('uiStatus').hidden = true;
  const replacement = frame.cloneNode(false) as HTMLIFrameElement; frame.replaceWith(replacement); frame = replacement; frame.style.height = '240px';
  frameReady = call('scoreFrame', scoreScope()); void frameReady.catch(error);
  frame.src = config.sandboxUrl;
}
window.addEventListener('message', event => {
  if (event.source !== frame.contentWindow || event.origin !== frameOrigin || !page || !state || state.tool.id !== frameToolId) return;
  const message = event.data;
  if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0') return;
  if (message.method === 'ui/notifications/sandbox-proxy-ready') {
    const html = `<!doctype html><style>${config.authorStyles}</style><script>${config.i18n}<` + `/script><script>${config.sdk}<` + `/script>${page.html}`;
    post({ jsonrpc: '2.0', method: 'ui/notifications/sandbox-resource-ready', params: { html } }); return;
  }
  if (message.method === 'tool/ready') { post({ jsonrpc: '2.0', method: 'tool/state', params: state }); return; }
  if (message.method === 'tool/cancelScoreExport') {
    if (Object.keys(message).sort().join(',') === 'jsonrpc,method,params' && message.params && !Array.isArray(message.params)
      && Object.keys(message.params).join(',') === 'requestId' && Number.isSafeInteger(message.params.requestId)
      && Number.isSafeInteger(message.params.requestId)) {
      if (message.params.requestId === scoreExportRequestId) scoreExportController?.abort();
      const task = editorExports.get(message.params.requestId); if (task && !task.handedOff) task.controller.abort();
    }
    return;
  }
  if (message.method === 'tool/ui') {
    if (Object.keys(message).sort().join(',') === 'jsonrpc,method,params' && message.params && !Array.isArray(message.params) &&
      Object.keys(message.params).join(',') === 'midiPreview' && typeof message.params.midiPreview === 'boolean') {
      embeddedMidiPreview = message.params.midiPreview; renderPreview();
    }
    return;
  }
  if (message.method === 'tool/size') {
    if (message.params && Object.keys(message.params).join(',') === 'height' && Number.isInteger(message.params.height) && message.params.height >= 1 && message.params.height <= 100000) frame.style.height = `${message.params.height}px`;
    return;
  }
  if (message.method === 'tool/error') {
    if (message.params && Object.keys(message.params).join(',') === 'message' && typeof message.params.message === 'string' && message.params.message.length <= 300) {
      get('uiStatus').hidden = false; get('uiError').textContent = `${t('Interface error')}: ${message.params.message.replace(/[\u0000-\u001f]/g, ' ')}`;
    } return;
  }
  if (Object.keys(message).sort().join(',') !== 'id,jsonrpc,method,params' || !Number.isSafeInteger(message.id) || message.id < 1 || typeof message.method !== 'string') return;
  const method = message.method.startsWith('tool/') ? message.method.slice(5) : '';
  const generation = frameGeneration;
  const {view: editView, ...editParams} = method === 'scoreEdit' && isWireRecord(message.params) ? message.params : {};
  const scoreParams = editView === undefined ? message.params : editParams;
  if (new TextEncoder().encode(toolOperationJson(method, scoreParams)).byteLength > TOOL_RPC_BYTES) {
    post({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: t('The tool operation exceeds the 1 MiB request limit.') } }); return;
  }
  if (method === 'scoreComponentIssue') {
    const editorId = message.params?.editorId;
    if (!scoreBindings.has(editorId)) { post({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: 'Choose a valid score operation.' } }); return; }
    void call<{ url: string; nonce: string }>('scoreComponentIssue').then(issued => {
      if (generation !== frameGeneration || !scoreBindings.has(editorId)) { void call('scoreComponentRetire', { url: issued.url }).catch(() => {}); return; }
      const key = window.crypto.randomUUID(); let resolve!: (value: ToolScoreState) => void, reject!: (reason: Error) => void;
      const ready = new Promise<ToolScoreState>((yes, no) => { resolve = yes; reject = no; }); void ready.catch(() => {});
      const view: ComponentView = { editorId, generation, nonce: issued.nonce, url: issued.url, ready, resolve, reject, closed: false, timer: 0, exports: new Map(), controls: new Map() };
      view.timer = window.setTimeout(() => { closeComponent(view); componentViews.delete(key); }, 30000);
      componentViews.set(key, view);
      post({ jsonrpc: '2.0', id: message.id, result: { url: issued.url, view: key } });
    }, reason => post({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: reason.message } })); return;
  }
  if (method === 'scoreComponentReady' || method === 'scoreComponentDispose' || method === 'scoreComponentCancelDraft') {
    const view = componentViews.get(message.params?.view);
    if (!view || view.generation !== generation) { post({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: 'Choose a valid score operation.' } }); return; }
    if (method === 'scoreComponentDispose') { closeComponent(view); componentViews.delete(message.params.view); post({ jsonrpc: '2.0', id: message.id, result: null }); }
    else if (method === 'scoreComponentCancelDraft') {
      const id = window.crypto.randomUUID();
      const done = new Promise<void>((resolve, reject) => { view.controls.set(id, { resolve, reject }); view.port!.postMessage({ type: 'cancelDraft', id }); });
      void done.then(() => post({ jsonrpc: '2.0', id: message.id, result: null }), reason => post({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: reason.message } }));
    }
    else void view.ready.then(result => post({ jsonrpc: '2.0', id: message.id, result }), reason => post({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: reason.message } }));
    return;
  }
  if ((toolScoreMethods as readonly string[]).includes(method)) {
    const scope = scoreScope(), readView = isToolScoreViewMethod(method);
    const origin = typeof editView === 'string' ? componentViews.get(editView) : undefined;
    if (editView !== undefined && (!origin?.port || origin.closed || origin.generation !== generation || origin.editorId !== editParams.editorId)) {
      post({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: 'Choose a valid score operation.' } }); return;
    }
    const editResult = (result?: ToolScoreUpdate) => {
      if (origin && !origin.closed) origin.port?.postMessage({type:'editResult', id:message.id, result});
    };
    void frameReady.then(() => {
      if (generation !== frameGeneration) throw new Error('The score editor has disconnected. Reopen it to continue.');
      if (origin && !origin.closed) origin.port?.postMessage({type:'editStart', id:message.id, revision:editParams.expectedRevision});
      return call('score', { scope, method, params: scoreParams });
    }).then(result => {
      if (generation !== frameGeneration) return;
      if (method === 'scoreDetach') scoreBindings.delete(message.params.editorId);
      else if (method !== 'scoreDrafts' && !readView) { const next = result as ToolScoreState; const previous = scoreBindings.get(next.editorId); if (!next.workspace.sourceId && (!previous || previous.sequence < next.sequence)) scoreBindings.set(next.editorId, next); }
      if (origin) {
        const next = result as ToolScoreUpdate;
        editResult(next.edit?.staffChanges?.length ? next : undefined);
      }
      post({ jsonrpc: '2.0', id: message.id, result });
    }, reason => {
      editResult();
      if (generation === frameGeneration) post({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: reason.message,
        ...(reason.scoreState && !readView ? { data: { scoreState: reason.scoreState } } : {}) } });
    });
    return;
  }
  if (method === 'scoreExport') {
    if (!isToolEditorExportRequest(message.params) || !scoreBindings.has(message.params.editorId) || editorExports.has(message.id)) {
      post({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: t('Choose a valid score operation.') } }); return;
    }
    const request = message.params, scope = scoreScope();
    const task = { controller: new window.AbortController(), handedOff: false }; editorExports.set(message.id, task);
    void exportToolEditor(request, {
      signal: task.controller.signal, handoff() { task.handedOff = true; },
      async state(params, signal) { if (generation !== frameGeneration || !scoreBindings.has(request.editorId)) throw new Error('The score editor has disconnected. Reopen it to continue.');
        return fetchScoreExportState(scope, params, signal); },
      midi: (params, signal) => fetchScoreMidi(scope, params, signal),
    }).then(result => { if (generation === frameGeneration) post({ jsonrpc: '2.0', id: message.id, result }); }, reason => {
      if (generation === frameGeneration) post({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: t(reason.message) } });
    }).finally(() => { editorExports.delete(message.id); }); return;
  }
  if (method === 'exportScore') {
    if (!isToolScoreExportRequest(message.params) || scoreExportController) {
      post({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: t(scoreExportController ? 'A score export is already in progress.' : 'Choose a MIDI part to export.') } }); return;
    }
    const controller = new window.AbortController(); scoreExportController = controller; scoreExportRequestId = message.id;
    void exportToolScore(() => {
      if (!state || generation !== frameGeneration) throw new Error('The MIDI preview changed. Export the score again.');
      return state;
    }, message.params, controller.signal).then(() => {
      if (generation === frameGeneration) post({ jsonrpc: '2.0', id: message.id, result: null });
    }, error => {
      if (generation === frameGeneration) post({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: t(error instanceof Error ? error.message : 'The score could not be exported. Try again.',
        error instanceof GuitarNotationError ? { count: String(error.count) } : undefined) } });
    }).finally(() => { if (scoreExportController === controller) { scoreExportController = undefined; scoreExportRequestId = undefined; } });
    return;
  }
  const allowed = ['parameters', 'run', 'stop', 'save', 'presets', 'savePreset', 'applyPreset'];
  if (!allowed.includes(method)) { post({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: t('Unknown tool operation.') } }); return; }
  const toolId = state.tool.id;
  const params = method === 'savePreset' ? { ...message.params, toolArtifactId: toolId } : message.params;
  void call(method, params).then(result => {
    if (generation !== frameGeneration) return;
    if (method === 'save') { const saved = result as { artifactRef: string; runId: string }; result = { artifactRef: saved.artifactRef, runId: saved.runId }; }
    if (method === 'parameters' || method === 'applyPreset' || method === 'stop') result = toolState(result as InteractiveWindowSnapshot);
    if (method === 'savePreset' && state?.tool.id === toolId && page?.state.tool.id === toolId) rememberPreset(result as Preset, selectedPreset);
    post({ jsonrpc: '2.0', id: message.id, result });
  }, reason => { if (generation === frameGeneration) post({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: t(reason.message) } }); });
});
socket.addEventListener('open', () => act(async () => { loadPage(await call<Page>('state'), true); }));
socket.addEventListener('message', event => {
  const message = JSON.parse(String(event.data));
  if (message.scoreShortcuts && !message.id) {
    const next = message.scoreShortcuts as ScoreShortcutPreferences;
    if (!scoreShortcuts || next.revision > scoreShortcuts.revision) {
      scoreShortcuts = next;
      for (const view of componentViews.values()) if (!view.closed) view.port?.postMessage({ type: 'shortcuts', scoreShortcuts });
    }
    return;
  }
  if (message.scoreState && !message.id) {
    const next = message.scoreState as ToolScoreState;
    if (scoreBindings.has(next.editorId)) publishScore(next);
    return;
  }
  if (message.state) {
    if (page && message.uiLanguage) page.uiLanguage = message.uiLanguage;
    render(message.state);
    if (message.artifactsChanged) void act(async () => loadPage(await call<Page>('state'), false));
    return;
  }
  const entry = pending.get(message.id); if (!entry) return; pending.delete(message.id);
  if (message.outcomeUnknown && typeof message.runId === 'string') { unresolvedRunId = message.runId; get('recover').hidden = false; }
  if (message.error) {
    const reason = new Error(typeof message.error === 'string' ? t(message.error) : localization.format(message.error));
    if (message.scoreState) Object.assign(reason, { scoreState: message.scoreState }); entry.reject(reason);
  } else entry.resolve(message.result);
});
socket.addEventListener('close', () => {
  closeComponents();
  ++runRequest;
  const message = 'This tool window has disconnected. Reopen it from Artifacts.';
  for (const entry of pending.values()) entry.reject(new Error(message));
  pending.clear();
  versionPicker.disabled = get<HTMLButtonElement>('run').disabled = get<HTMLButtonElement>('save').disabled = true;
  closePresetOptions();
  renderPresetControls();
  error(message);
});
function commitSeed() {
  if (presetOptions.hidden || seedField.disabled || !state) return;
  const current = state;
  act(async () => {
    if (!seedField.value || !seedField.checkValidity()) throw new Error('Enter a whole-number seed from 0 to 4294967295.');
    const seed = Number(seedField.value);
    if (seed !== current.seed) await call('parameters', { parameters: current.parameters, seed });
  });
}
seedField.addEventListener('change', commitSeed);
seedField.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || isImeKeyboardEvent(event)) return;
  event.preventDefault();
  commitSeed();
});
newSeed.addEventListener('click', () => act(async () => {
  const next = await call<InteractiveToolState>('parameters', { parameters: state!.parameters, seed: window.crypto.getRandomValues(new Uint32Array(1))[0] });
  if (state?.tool.id === next.tool.id) seedField.value = String(next.seed);
}));
get('run').addEventListener('click', () => {
  if (state?.status === 'running') { act(() => call('stop')); return; }
  const request = ++runRequest;
  get('error').textContent = '';
  void call('run').catch(reason => { if (request === runRequest) error(reason); });
});
get('save').addEventListener('click', () => act(async () => { if (state?.result) await call('save', { resultId: state.result.resultId }); }));
get('input').addEventListener('change', () => act(async () => {
  try { await call('input', { id: get<HTMLSelectElement>('input').value || null }); }
  finally { get<HTMLSelectElement>('input').value = state?.input?.ref.id ?? ''; }
}));
versionPicker.addEventListener('change', () => {
  const id = versionPicker.value;
  closePresetOptions();
  switchingVersion = versionPicker.disabled = true;
  renderPresetControls();
  act(async () => {
    try { loadPage(await call<Page>('version', { id }), true); }
    finally {
      switchingVersion = false;
      versionPicker.disabled = socket.readyState !== 1;
      if (state) versionPicker.value = state.tool.id;
      renderPresetControls();
    }
  });
});
presetPicker.addEventListener('change', () => act(async () => {
  const id = presetPicker.value;
  closePresetOptions();
  if (!id) { selectedPreset = ''; renderPresetControls(); return; }
  try {
    if (await withPresetControls(() => call('applyPreset', { id }))) selectedPreset = id;
  } finally { presetPicker.value = selectedPreset; renderPresetControls(); }
}));
presetOptionsButton.addEventListener('click', () => {
  if (presetOptions.hidden) openPresetOptions();
  else closePresetOptions(true);
});
document.addEventListener('click', event => {
  const target = event.target as Node;
  if (!presetOptions.contains(target) && !presetOptionsButton.contains(target)) {
    const focused = document.activeElement;
    closePresetOptions(focused === document.body || presetOptions.contains(focused));
  }
});
document.addEventListener('focusin', event => {
  if (event.target !== presetOptionsButton && !presetOptions.contains(event.target as Node)) closePresetOptions();
});
window.addEventListener('blur', () => {
  window.setTimeout(() => { if (document.activeElement === frame) closePresetOptions(); }, 0);
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || presetOptions.hidden || isImeKeyboardEvent(event)) return;
  event.preventDefault();
  closePresetOptions(true);
});
createPreset.addEventListener('click', () => editPreset());
updatePreset.addEventListener('click', () => {
  const selected = page?.presets.find(preset => preset.id === selectedPreset);
  if (selected) editPreset(selected);
});
get('cancelPreset').addEventListener('click', () => {
  const action = editingPreset ? updatePreset : createPreset;
  resetPresetEditor();
  if (!action.disabled) action.focus();
  else presetOptionsButton.focus();
});
presetEditor.addEventListener('submit', event => {
  event.preventDefault();
  if (presetEditor.hidden || savePreset.disabled) return;
  const id = editingPreset?.id;
  const name = presetName.value;
  act(async () => {
    if (!name.trim()) { presetName.focus(); throw new Error('Enter a preset name.'); }
    const saved = await withPresetControls(toolArtifactId => call<Preset>('savePreset', { toolArtifactId, name, ...(id ? { id } : {}) }));
    if (!saved) return;
    rememberPreset(saved, saved.id);
    closePresetOptions(true);
  });
});
removePreset.addEventListener('click', () => act(async () => {
  const id = selectedPreset;
  const removed = await withPresetControls(async toolArtifactId => { await call('removePreset', { toolArtifactId, id }); return true; });
  if (!removed) return;
  page!.presets = page!.presets.filter(item => item.id !== id);
  presetChoices('');
  closePresetOptions(true);
}));
get('reload').addEventListener('click', reloadFrame);
get('revise').addEventListener('click', () => act(() => call('revise')));
get('recover').addEventListener('click', () => act(async () => { if (!unresolvedRunId) return; await call('recover', { runId: unresolvedRunId }); }));
get('restore').addEventListener('click', () => act(async () => {
  const selected = page?.runs.find(run => run.id === get<HTMLSelectElement>('runs').value); if (!selected) return;
  if (!selected.saved && !window.confirm(t('Finish saving this result?'))) return;
  openingSavedRun = selected.saved;
  try { await call('recover', { runId: selected.id }); }
  finally { openingSavedRun = false; }
}));
function renderRunSelection() {
  const runs = get<HTMLSelectElement>('runs');
  const selected = page?.runs.find(run => run.id === runs.value);
  runs.title = runs.selectedOptions[0]?.label ?? '';
  get<HTMLButtonElement>('restore').disabled = page?.toolAvailable === false || !selected || state?.status === 'saving';
  get('restore').textContent = t(selected && !selected.saved ? 'Finish saving result' : 'Open result');
}
get('runs').addEventListener('change', renderRunSelection);
const drag = createNativeArtifactDragButton(() => savedId ? { sessionId: config.sessionId, artifact: { kind: 'midi', id: savedId } } : undefined); if (drag) get('drag').append(drag);
browser.LiveSmithUI = { async requestClose() {
  cancelEditorExports(); scoreExportController?.abort();
  try { await call('prepareClose'); if (config.native) host?.closeWithResult({}); else { socket.close(); window.close(); } }
  catch (reason) { error(reason); }
} };
window.addEventListener('pagehide', () => { cancelEditorExports(); scoreExportController?.abort(); midiPreview.dispose(); socket.close(); });
