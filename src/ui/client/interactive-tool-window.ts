import { autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom';
import type { ToolDocumentConfiguration } from '../interactive-tool-document.js';
import type { InteractiveToolState } from '../../tools/author-contract.js';
import { isImeKeyboardEvent } from './ime-keyboard.js';
import { createMidiPianoRoll } from './midi-piano-roll.js';
import { createNativeArtifactDragButton } from './native-artifact-drag.js';
import { createMidiAudition } from './midi-audition.js';
import { createMidiAuditionControls } from './midi-audition-controls.js';
type Preset = { id: string; name: string };
type Page = { unresolvedRunId?: string; uiLanguage?: 'system' | 'en' | 'zh-CN'; state: InteractiveToolState; html: string; inputKind: 'none' | 'midi'; versions: { id: string; name: string; version: number }[]; inputs: { id: string; label: string }[]; presets: Preset[]; runs: { id: string; createdAt: string; saved: boolean }[]; deletedResultIds: string[] };
const browser = window as typeof window & { __LIVE_SMITH_TOOL__: ToolDocumentConfiguration & { sdk: string; authorStyles: string }; LiveSmithUI?: { requestClose(): void }; LiveSmithNativeDrag?: { refreshLocale(): void } };
const config = browser.__LIVE_SMITH_TOOL__;
const localization = window.LiveSmithI18n as NonNullable<typeof window.LiveSmithI18n> & { configure(value: string): boolean; locale: 'en' | 'zh-CN' };
const host = (window as typeof window & { LiveSmithHostAdapter?: { refreshLocale(): void; updateToolTitle(name: string): void } }).LiveSmithHostAdapter;
const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
let page: Page | undefined, state: InteractiveToolState | undefined, serial = 0, frameGeneration = 0;
let unresolvedRunId: string | undefined;
let runRequest = 0;
let savedId: string | undefined, previewId: string | undefined, frameToolId: string | undefined;
const pending = new Map<string, { resolve(value: unknown): void; reject(error: Error): void }>();
const socket = new WebSocket(`${location.origin.replace('http:', 'ws:')}/channel?token=${encodeURIComponent(config.token)}`);
const frameOrigin = new window.URL(config.sandboxUrl).origin;
let frame = get<HTMLIFrameElement>('generated');
const versionPicker = get<HTMLSelectElement>('version');
const presetPicker = get<HTMLSelectElement>('preset');
const presetOptionsButton = get<HTMLButtonElement>('presetOptionsButton');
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
const piano = createMidiPianoRoll({ id: 'tool-midi-preview', label: () => t('MIDI preview') });
const preview = get('preview');
const audition = createMidiAudition({ changed: renderAudition, failed: message => error(message) });
const auditionControls = createMidiAuditionControls({ audition, t, position: beat => piano.setPlaybackPosition(beat) });
preview.append(auditionControls.element, piano.element);
let previewLocale: string | undefined;
function renderAudition() {
  const result = audition.snapshot().result;
  if (result && (result.resultId !== previewId || previewLocale !== state?.locale)) {
    piano.update({ notes: result.output.tracks.flatMap(track => track.notes), durationBeats: result.output.durationBeats });
    previewId = result.resultId; previewLocale = state?.locale;
  }
  preview.hidden = !result;
  if (!result) previewId = undefined;
  auditionControls.render();
}
function call<T = unknown>(method: string, params: unknown = {}): Promise<T> {
  if (method === 'stop' || method === 'input' || method === 'version' || method === 'recover') audition.stop(true);
  if (socket.readyState !== 1) return Promise.reject(new Error(t('This tool window has disconnected. Reopen it from the artifact library.')));
  if (method === 'stop' || method === 'input' || method === 'version') ++runRequest;
  const id = String(++serial);
  return new Promise<T>((resolve, reject) => { pending.set(id, { resolve: value => resolve(value as T), reject }); socket.send(JSON.stringify({ id, instanceId: config.instanceId, method, params })); });
}
const error = (reason: unknown) => { get('error').textContent = t(typeof reason === 'string' ? reason : reason instanceof Error ? reason.message : 'The operation could not finish. Refresh the tool or try again.'); };
const act = (operation: () => Promise<unknown>) => { get('error').textContent = ''; void operation().catch(error); };
const post = (value: unknown) => frame.contentWindow?.postMessage(value, frameOrigin);
function render(next: InteractiveToolState) {
  const sourceChanged = state && (state.tool.id !== next.tool.id || state.input?.ref.id !== next.input?.ref.id);
  if (state?.status === 'running' && next.status === 'idle') ++runRequest;
  if (state && state.tool.id !== next.tool.id) closePresetOptions();
  localization.configure(page?.uiLanguage ?? next.locale);
  next.locale = localization.locale as 'en' | 'zh-CN'; state = next; host?.refreshLocale(); host?.updateToolTitle(next.tool.name); browser.LiveSmithNativeDrag?.refreshLocale();
  for (const element of document.querySelectorAll<HTMLElement>('[data-text]')) element.textContent = t(element.dataset.text!);
  if (document.activeElement !== seedField) seedField.value = String(next.seed);
  frame.title = t('Interactive MIDI tool');
  get<HTMLSelectElement>('input').title = next.input?.label ?? t('Choose MIDI');
  get<HTMLSelectElement>('version').title = `${next.tool.name} · v${next.tool.version.number}`;
  for (const [id, text] of [['input', 'Choose MIDI'], ['preset', 'No preset'], ['runs', 'Choose saved run']]) { const empty = get<HTMLSelectElement>(id!).querySelector('option[value=""]'); if (empty) empty.textContent = t(text!); }
  renderPresetControls(); renderRunSelection();
  get('toolName').textContent = get('toolName').title = next.tool.name; document.title = `${next.tool.name} — Live Smith`;
  const run = get<HTMLButtonElement>('run'); run.textContent = t(next.status === 'running' ? 'Stop' : 'Run'); run.disabled = next.status === 'saving' || page?.inputKind === 'midi' && !next.input; run.classList.toggle('stop', next.status === 'running');
  const canSave = Boolean(next.result && next.status !== 'running' && next.status !== 'saving' && !next.result.saved && next.result.output.tracks.some(track => track.notes.length));
  run.classList.toggle('primary', !canSave); run.classList.toggle('secondary', canSave);
  const save = get<HTMLButtonElement>('save');
  save.disabled = !canSave;
  save.classList.toggle('primary', canSave); save.classList.toggle('secondary', !canSave);
  const changed = next.result && (JSON.stringify(next.parameters) !== JSON.stringify(next.result.parameters) || next.seed !== next.result.seed);
  const missingInput = page?.inputKind === 'midi' && !next.input;
  const emptyResult = next.status === 'ready' && next.result && !next.result.output.tracks.some(track => track.notes.length);
  get('status').textContent = missingInput ? t('Choose MIDI to run this tool.') : emptyResult ? t('No notes generated') : changed && next.status !== 'saving' ? t('Parameters changed · showing previous preview') : t({ idle: 'Ready', running: 'Running…', ready: 'Preview', saving: 'Saving…', saved: 'Saved', error: 'Review the tool and try again.' }[next.status]);
  if (next.error) error(next.error);
  if (sourceChanged) audition.stop(true);
  if (next.result) audition.setResult(next.result);
  else if (!(next.status === 'running' && audition.snapshot().status === 'playing' && audition.snapshot().loop)) audition.stop(true);
  renderAudition();
  savedId = next.result?.saved?.artifactRef;
  updateExport();
  if (next.tool.id === frameToolId) post({ jsonrpc: '2.0', method: 'tool/state', params: next });
}
function updateExport() {
  const link = get<HTMLAnchorElement>('export'); link.hidden = !savedId; link.href = savedId ? `/midi/${encodeURIComponent(savedId)}?token=${encodeURIComponent(config.token)}` : '';
  link.download = ''; get('drag').hidden = !savedId || !drag;
}
function choices(id: string, items: { id: string; label: string }[], value = '', empty?: string) {
  const select = get<HTMLSelectElement>(id); const options = empty ? [{ id: '', label: t(empty) }, ...items] : items;
  select.replaceChildren(...options.map(item => { const option = document.createElement('option'); option.value = item.id; option.textContent = item.label; option.title = item.label; return option; })); select.value = value;
}
function renderPresetControls() {
  const selected = page?.presets.find(preset => preset.id === selectedPreset);
  const enabled = Boolean(state && page?.state.tool.id === state.tool.id && socket.readyState === 1 && !switchingVersion);
  presetOptionsButton.disabled = !enabled;
  for (const control of [presetPicker, createPreset, updatePreset, savePreset, removePreset, presetName, newSeed, seedField]) {
    control.disabled = !enabled || presetBusy;
  }
  const label = t('Preset and seed options');
  presetOptionsButton.title = label;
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
  if (restoreFocus) presetOptionsButton.focus({ preventScroll: true });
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
  audition.reconcileDeletedResults(value.deletedResultIds);
  page = value; unresolvedRunId = value.unresolvedRunId; get('recover').hidden = !unresolvedRunId; render(value.state);
  choices('version', value.versions.map(item => ({ id: item.id, label: `${item.name} · v${item.version}` })), value.state.tool.id);
  versionPicker.disabled = switchingVersion;
  choices('input', value.inputs, value.state.input?.ref.id ?? '', 'Choose MIDI'); get('inputField').hidden = value.inputKind !== 'midi';
  presetChoices(reload ? '' : selectedPreset);
  choices('runs', value.runs.map(item => ({ id: item.id, label: `${new Date(item.createdAt).toLocaleString(value.state.locale)} · ${t(item.saved ? 'Saved' : 'Save needs confirmation')}` })), value.runs.some(item => item.id === selectedRun) ? selectedRun : '', 'Choose saved run');
  get('savedResults').hidden = value.runs.length === 0;
  renderRunSelection();
  if (reload) reloadFrame();
}
function reloadFrame() {
  ++frameGeneration; frameToolId = page?.state.tool.id; get('uiError').textContent = ''; get('uiStatus').hidden = true;
  const replacement = frame.cloneNode(false) as HTMLIFrameElement; frame.replaceWith(replacement); frame = replacement; frame.style.height = '240px';
  frame.src = config.sandboxUrl;
}
window.addEventListener('message', event => {
  if (event.source !== frame.contentWindow || event.origin !== frameOrigin || !page || !state || state.tool.id !== frameToolId) return;
  const message = event.data;
  if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0') return;
  if (message.method === 'ui/notifications/sandbox-proxy-ready') {
    const html = `<!doctype html><style>${config.authorStyles}</style><script>${config.sdk}<` + `/script>${page.html}`;
    post({ jsonrpc: '2.0', method: 'ui/notifications/sandbox-resource-ready', params: { html } }); return;
  }
  if (message.method === 'tool/ready') { post({ jsonrpc: '2.0', method: 'tool/state', params: state }); return; }
  if (message.method === 'tool/size') {
    if (message.params && Object.keys(message.params).join(',') === 'height' && Number.isInteger(message.params.height) && message.params.height >= 160 && message.params.height <= 1600) frame.style.height = `${message.params.height}px`;
    return;
  }
  if (message.method === 'tool/error') {
    if (message.params && Object.keys(message.params).join(',') === 'message' && typeof message.params.message === 'string' && message.params.message.length <= 300) {
      get('uiStatus').hidden = false; get('uiError').textContent = `${t('Interface error')}: ${message.params.message.replace(/[\u0000-\u001f]/g, ' ')}`;
    } return;
  }
  if (Object.keys(message).sort().join(',') !== 'id,jsonrpc,method,params' || !Number.isSafeInteger(message.id) || message.id < 1 || typeof message.method !== 'string' || JSON.stringify(message).length > 100_000) return;
  const allowed = ['parameters', 'run', 'stop', 'save', 'presets', 'savePreset', 'applyPreset'];
  const method = message.method.startsWith('tool/') ? message.method.slice(5) : '';
  const generation = frameGeneration;
  if (!allowed.includes(method)) { post({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: t('Unknown tool operation.') } }); return; }
  const toolId = state.tool.id;
  const params = method === 'savePreset' ? { ...message.params, toolArtifactId: toolId } : message.params;
  void call(method, params).then(result => {
    if (generation !== frameGeneration) return;
    if (method === 'save') { const saved = result as { artifactRef: string; runId: string }; result = { artifactRef: saved.artifactRef, runId: saved.runId }; }
    if (method === 'savePreset' && state?.tool.id === toolId && page?.state.tool.id === toolId) rememberPreset(result as Preset, selectedPreset);
    post({ jsonrpc: '2.0', id: message.id, result });
  }, reason => { if (generation === frameGeneration) post({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: t(reason.message) } }); });
});
socket.addEventListener('open', () => act(async () => { loadPage(await call<Page>('state'), true); }));
socket.addEventListener('message', event => {
  const message = JSON.parse(String(event.data));
  if (message.state) {
    if (page && message.uiLanguage) page.uiLanguage = message.uiLanguage;
    render(message.state);
    if (message.artifactsChanged) void act(async () => loadPage(await call<Page>('state'), false));
    return;
  }
  const entry = pending.get(message.id); if (!entry) return; pending.delete(message.id);
  if (message.outcomeUnknown && typeof message.runId === 'string') { unresolvedRunId = message.runId; get('recover').hidden = false; }
  if (message.error) entry.reject(new Error(message.error)); else entry.resolve(message.result);
});
socket.addEventListener('close', () => {
  audition.stop(true);
  ++runRequest;
  const message = 'This tool window has disconnected. Reopen it from the artifact library.';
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
  const result = await call<{ artifactRef: string }>('recover', { runId: selected.id }); savedId = result.artifactRef; updateExport();
}));
function renderRunSelection() {
  const selected = page?.runs.find(run => run.id === get<HTMLSelectElement>('runs').value);
  get<HTMLButtonElement>('restore').disabled = !selected;
  get('restore').textContent = t(selected?.saved ? 'Open saved result' : 'Finish saving result');
}
get('runs').addEventListener('change', renderRunSelection);
const drag = createNativeArtifactDragButton(() => savedId ? { sessionId: config.sessionId, artifact: { kind: 'midi', id: savedId } } : undefined); if (drag) get('drag').append(drag);
browser.LiveSmithUI = { requestClose() { audition.stop(true); socket.close(); window.close(); } };
document.addEventListener('visibilitychange', () => { if (document.hidden) audition.stop(); });
window.addEventListener('pagehide', () => { audition.stop(true); socket.close(); });
