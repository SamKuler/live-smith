import type { ToolDocumentConfiguration } from '../interactive-tool-document.js';
import type { InteractiveToolState } from '../../tools/author-contract.js';
import { createMidiPianoRoll } from './midi-piano-roll.js';
import { createNativeArtifactDragButton } from './native-artifact-drag.js';
type Preset = { id: string; name: string };
type Page = { unresolvedRunId?: string; uiLanguage?: 'system' | 'en' | 'zh-CN'; state: InteractiveToolState; html: string; inputKind: 'none' | 'midi'; versions: { id: string; name: string; version: number }[]; inputs: { id: string; label: string }[]; presets: Preset[]; runs: { id: string; createdAt: string; saved: boolean; outputMidiId: string }[] };
const browser = window as typeof window & { __LIVE_SMITH_TOOL__: ToolDocumentConfiguration & { sdk: string }; LiveSmithUI?: { requestClose(): void }; LiveSmithNativeDrag?: { refreshLocale(): void } };
const config = browser.__LIVE_SMITH_TOOL__;
const localization = window.LiveSmithI18n as NonNullable<typeof window.LiveSmithI18n> & { configure(value: string): boolean; locale: 'en' | 'zh-CN' };
const host = (window as typeof window & { LiveSmithHostAdapter?: { refreshLocale(): void; updateToolTitle(name: string): void } }).LiveSmithHostAdapter;
const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
let page: Page | undefined, state: InteractiveToolState | undefined, serial = 0, frameGeneration = 0;
let unresolvedRunId: string | undefined;
let savedId: string | undefined, previewId: string | undefined, frameToolId: string | undefined;
const pending = new Map<string, { resolve(value: unknown): void; reject(error: Error): void }>();
const socket = new WebSocket(`${location.origin.replace('http:', 'ws:')}/channel?token=${encodeURIComponent(config.token)}`);
const frameOrigin = new window.URL(config.sandboxUrl).origin;
let frame = get<HTMLIFrameElement>('generated');
const presetPicker = get<HTMLSelectElement>('preset');
const presetName = get<HTMLInputElement>('presetName');
const savePreset = get<HTMLButtonElement>('savePreset');
const removePreset = get<HTMLButtonElement>('removePreset');
let presetBusy = false;
const t = (text: string, values?: Record<string, string>) => localization.t(text, values);
const piano = createMidiPianoRoll({ id: 'tool-midi-preview', label: () => t('MIDI preview') });
get('preview').append(piano.element); piano.element.hidden = true;
function call<T = unknown>(method: string, params: unknown = {}): Promise<T> {
  if (socket.readyState !== 1) return Promise.reject(new Error(t('This tool window has disconnected. Reopen it from the artifact library.')));
  const id = String(++serial);
  return new Promise<T>((resolve, reject) => { pending.set(id, { resolve: value => resolve(value as T), reject }); socket.send(JSON.stringify({ id, instanceId: config.instanceId, method, params })); });
}
const error = (reason: unknown) => { get('error').textContent = t(typeof reason === 'string' ? reason : reason instanceof Error ? reason.message : 'The operation could not finish. Refresh the tool or try again.'); };
const act = (operation: () => Promise<unknown>) => { get('error').textContent = ''; void operation().catch(error); };
const post = (value: unknown) => frame.contentWindow?.postMessage(value, frameOrigin);
function render(next: InteractiveToolState) {
  const previousLocale = state?.locale;
  localization.configure(page?.uiLanguage ?? next.locale);
  next.locale = localization.locale as 'en' | 'zh-CN'; state = next; host?.refreshLocale(); host?.updateToolTitle(next.tool.name); browser.LiveSmithNativeDrag?.refreshLocale();
  for (const element of document.querySelectorAll<HTMLElement>('[data-text]')) element.textContent = t(element.dataset.text!);
  if (document.activeElement !== get('seed')) get<HTMLInputElement>('seed').value = String(next.seed);
  frame.title = t('Interactive MIDI tool');
  get<HTMLSelectElement>('input').title = next.input?.label ?? t('Choose MIDI');
  get<HTMLSelectElement>('version').title = `${next.tool.name} · v${next.tool.version.number}`;
  for (const [id, text] of [['input', 'Choose MIDI'], ['preset', 'New preset'], ['runs', 'Choose saved run']]) { const empty = get<HTMLSelectElement>(id!).querySelector('option[value=""]'); if (empty) empty.textContent = t(text!); }
  renderPresetControls();
  get('toolName').textContent = next.tool.name; document.title = `${next.tool.name} — Live Smith`;
  const run = get<HTMLButtonElement>('run'); run.textContent = t(next.status === 'running' ? 'Stop' : 'Run'); run.disabled = next.status === 'saving'; run.classList.toggle('stop', next.status === 'running');
  run.classList.toggle('primary', !next.result || Boolean(next.result.saved)); run.classList.toggle('secondary', Boolean(next.result && !next.result.saved));
  get('save').classList.toggle('primary', Boolean(next.result && !next.result.saved)); get('save').classList.toggle('secondary', !next.result || Boolean(next.result.saved));
  const changed = next.result && (JSON.stringify(next.parameters) !== JSON.stringify(next.result.parameters) || next.seed !== next.result.seed);
  get('status').textContent = changed ? t('Parameters changed · showing previous preview') : t({ idle: 'Ready', running: 'Running…', ready: 'Preview', saving: 'Saving…', saved: 'Saved', error: 'Review the tool and try again.' }[next.status]);
  get<HTMLButtonElement>('save').disabled = !next.result || next.status === 'running' || next.status === 'saving' || Boolean(next.result.saved) || !next.result.output.tracks.some(track => track.notes.length);
  if (next.error) error(next.error);
  if (next.result && (next.result.resultId !== previewId || previousLocale !== next.locale)) { previewId = next.result.resultId; piano.update({ notes: next.result.output.tracks.flatMap(track => track.notes), durationBeats: next.result.output.durationBeats }); piano.element.hidden = false; }
  if (!next.result) { previewId = undefined; piano.element.hidden = true; }
  savedId = next.result?.saved?.artifactRef;
  updateExport();
  if (next.tool.id === frameToolId) post({ jsonrpc: '2.0', method: 'tool/state', params: next });
}
function updateExport() {
  const link = get<HTMLAnchorElement>('export'); link.hidden = !savedId; link.href = savedId ? `/midi/${encodeURIComponent(savedId)}?token=${encodeURIComponent(config.token)}` : '';
  link.download = ''; get('drag').hidden = !savedId;
}
function choices(id: string, items: { id: string; label: string }[], value = '', empty?: string) {
  const select = get<HTMLSelectElement>(id); const options = empty ? [{ id: '', label: t(empty) }, ...items] : items;
  select.replaceChildren(...options.map(item => { const option = document.createElement('option'); option.value = item.id; option.textContent = item.label; option.title = item.label; return option; })); select.value = value;
}
function renderPresetControls() {
  const selected = Boolean(presetPicker.value);
  const enabled = page?.state.tool.id === state?.tool.id && socket.readyState === 1 && !presetBusy;
  presetPicker.disabled = savePreset.disabled = removePreset.disabled = !enabled;
  savePreset.textContent = t(selected ? 'Update preset' : 'Save preset');
  removePreset.hidden = !selected;
}
function presetChoices(selected: string) {
  const presets = page!.presets;
  const id = presets.some(item => item.id === selected) ? selected : '';
  choices('preset', presets.map(item => ({ id: item.id, label: item.name })), id, 'New preset');
  renderPresetControls();
}
function rememberPreset(saved: Preset, selected: string) {
  const { id, name } = saved;
  page!.presets = [...page!.presets.filter(item => item.id !== id), { id, name }]
    .sort((left, right) => left.name.localeCompare(right.name, state?.locale) || left.id.localeCompare(right.id));
  presetChoices(selected);
}
async function withPresetControls(operation: (source: string, isCurrent: () => boolean) => Promise<unknown>) {
  const source = state!.tool.id;
  const isCurrent = () => state?.tool.id === source && page?.state.tool.id === source;
  presetBusy = true;
  renderPresetControls();
  try { await operation(source, isCurrent); }
  finally { presetBusy = false; renderPresetControls(); }
}
function loadPage(value: Page, reload: boolean) {
  if (!reload && value.state.tool.id !== state?.tool.id) return;
  page = value; unresolvedRunId = value.unresolvedRunId; get('recover').hidden = !unresolvedRunId; render(value.state);
  choices('version', value.versions.map(item => ({ id: item.id, label: `${item.name} · v${item.version}` })), value.state.tool.id);
  choices('input', value.inputs, value.state.input?.ref.id ?? '', 'Choose MIDI'); get('inputField').hidden = value.inputKind !== 'midi';
  presetChoices(reload ? '' : presetPicker.value);
  if (reload) presetName.value = '';
  choices('runs', value.runs.map(item => ({ id: item.id, label: `${new Date(item.createdAt).toLocaleString(value.state.locale)} · ${t(item.saved ? 'Saved' : 'Save needs confirmation')}` })), '', 'Choose saved run');
  get('savedResults').hidden = value.runs.length === 0; get<HTMLButtonElement>('restore').disabled = true;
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
    const css = ['--color-canvas','--color-text','--color-muted','--color-accent','--font-ui'].map(key => `${key}:${getComputedStyle(document.documentElement).getPropertyValue(key)}`).join(';');
    const html = `<style>:root{${css}}body{background:var(--color-canvas);color:var(--color-text);font-family:var(--font-ui)}</style><script>${config.sdk}<` + `/script>${page.html}`;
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
    if (method === 'savePreset' && state?.tool.id === toolId && page?.state.tool.id === toolId) rememberPreset(result as Preset, presetPicker.value);
    post({ jsonrpc: '2.0', id: message.id, result });
  }, reason => { if (generation === frameGeneration) post({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: t(reason.message) } }); });
});
socket.addEventListener('open', () => act(async () => { loadPage(await call<Page>('state'), true); }));
socket.addEventListener('message', event => {
  const message = JSON.parse(String(event.data));
  if (message.state) { if (page && message.uiLanguage) page.uiLanguage = message.uiLanguage; render(message.state); return; }
  const entry = pending.get(message.id); if (!entry) return; pending.delete(message.id);
  if (message.outcomeUnknown && typeof message.runId === 'string') { unresolvedRunId = message.runId; get('recover').hidden = false; }
  if (message.error) entry.reject(new Error(message.error)); else entry.resolve(message.result);
});
socket.addEventListener('close', () => { for (const entry of pending.values()) entry.reject(new Error('This tool window has disconnected. Reopen it from the artifact library.')); pending.clear(); get<HTMLButtonElement>('run').disabled = true; get<HTMLButtonElement>('save').disabled = true; renderPresetControls(); error('This tool window has disconnected. Reopen it from the artifact library.'); });
get('seed').addEventListener('change', () => act(async () => { const field = get<HTMLInputElement>('seed'); if (!field.value || !field.checkValidity()) throw new Error('Enter a whole-number seed from 0 to 4294967295.'); await call('parameters', { parameters: state!.parameters, seed: Number(field.value) }); }));
get('newSeed').addEventListener('click', () => act(() => call('parameters', { parameters: state!.parameters, seed: window.crypto.getRandomValues(new Uint32Array(1))[0] })));
get('run').addEventListener('click', () => act(() => call(state?.status === 'running' ? 'stop' : 'run')));
get('save').addEventListener('click', () => act(async () => { if (state?.result) await call('save', { resultId: state.result.resultId }); loadPage(await call<Page>('state'), false); }));
get('input').addEventListener('change', () => act(() => call('input', { id: get<HTMLSelectElement>('input').value || null })));
get('version').addEventListener('change', () => act(async () => { loadPage(await call<Page>('version', { id: get<HTMLSelectElement>('version').value }), true); }));
presetPicker.addEventListener('change', () => act(async () => {
  const selected = page?.presets.find(preset => preset.id === presetPicker.value);
  presetName.value = selected?.name ?? '';
  renderPresetControls();
  if (selected) await withPresetControls(() => call('applyPreset', { id: selected.id }));
}));
savePreset.addEventListener('click', () => act(() => withPresetControls(async (toolArtifactId, isCurrent) => {
  const id = presetPicker.value;
  const name = presetName.value;
  if (!name.trim()) throw new Error('Enter a preset name.');
  const saved = await call<Preset>('savePreset', { toolArtifactId, name, ...(id ? { id } : {}) });
  if (isCurrent()) rememberPreset(saved, saved.id);
})));
removePreset.addEventListener('click', () => {
  const hadFocus = document.activeElement === removePreset;
  act(() => withPresetControls(async (toolArtifactId, isCurrent) => {
    const id = presetPicker.value;
    await call('removePreset', { toolArtifactId, id });
    if (!isCurrent()) return;
    page!.presets = page!.presets.filter(item => item.id !== id);
    presetName.value = '';
    presetChoices('');
  }).then(() => {
    if (hadFocus && removePreset.hidden && (document.activeElement === removePreset || document.activeElement === document.body)) presetPicker.focus();
  }));
});
get('reload').addEventListener('click', reloadFrame);
get('revise').addEventListener('click', () => act(() => call('revise')));
get('recover').addEventListener('click', () => act(async () => { if (!unresolvedRunId) return; await call('recover', { runId: unresolvedRunId }); loadPage(await call<Page>('state'), false); }));
get('restore').addEventListener('click', () => act(async () => {
  const selected = page?.runs.find(run => run.id === get<HTMLSelectElement>('runs').value); if (!selected) return;
  if (!selected.saved && !window.confirm(t('Finish saving this result?'))) return;
  const result = await call<{ artifactRef: string }>('recover', { runId: selected.id }); savedId = result.artifactRef; updateExport();
}));
get('runs').addEventListener('change', () => { const selected = page?.runs.find(run => run.id === get<HTMLSelectElement>('runs').value); get<HTMLButtonElement>('restore').disabled = !selected; get('restore').textContent = t(selected?.saved ? 'Open saved result' : 'Finish saving result'); });
const drag = createNativeArtifactDragButton(() => savedId ? { sessionId: config.sessionId, artifact: { kind: 'midi', id: savedId } } : undefined); if (drag) get('drag').append(drag);
browser.LiveSmithUI = { requestClose() { socket.close(); window.close(); } };
window.addEventListener('pagehide', () => socket.close());
