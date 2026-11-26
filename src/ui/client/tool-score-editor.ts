import { createScoreActionMenu } from './score/action-menu.js';
import { createScoreWorkspace, type ScoreWorkspaceActions } from './score/workspace.js';
import { createScoreCanvas } from './score/canvas.js';
import { createScoreExportMenu, editorExportChoices, editorExportLabel, editorExportTarget, type EditorExportChoice } from './notation/export-menu.js';
import type { ToolScoreEditor, ToolScoreFormat, ToolScoreMountOptions, ToolScoreSaveResult, ToolScoreState, ToolScoreUpdate } from '../../tools/score-contract.js';
import type { ScoreClipboardInspection } from '../../score/clipboard-inspect.js';

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
export function createToolScoreEditor(options: {
  source: ToolScoreMountOptions;
  call(method: string, params: unknown, signal?: AbortSignal): Promise<unknown>;
  subscribe(editorId: string, listener: (state: ToolScoreState) => void): () => void;
  opened(): void;
  release(editorId: string): void;
  clipboard?: boolean;
}) {
  const element = document.createElement('div'); element.className = 'tool-score-editor';
  const controls = document.createElement('div'); controls.className = 'score-file-controls';
  const error = document.createElement('p'); error.className = 'score-error'; error.setAttribute('role', 'alert'); error.hidden = true;
  const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;
  const button = (label: string) => { const node = document.createElement('button'); node.type = 'button'; node.className = 'secondary'; node.dataset.label = label; node.textContent = t(label); return node; };
  const publish = button('Save version'), save = button('Retry save'), reload = button('Reload saved score'), cancel = button('Cancel export');
  const status = document.createElement('output');
  let state: ToolScoreState | undefined, workspace: ReturnType<typeof createScoreWorkspace> | undefined;
  let disposed = false, disconnected = false, unsubscribe: (() => void) | undefined, exporting: AbortController | undefined, busy = false;
  const listeners = new Set<(state: ToolScoreState) => void>();
  const showError = (reason: unknown) => { if (!disposed) { error.hidden = false; error.textContent = t(reason instanceof Error ? reason.message : String(reason)); } };
  const exportButton = button('Export score');
  exportButton.setAttribute('aria-haspopup', 'menu');
  const fileMenu = createScoreActionMenu('File', [publish, save, reload, 'separator', exportButton]);
  const menu = createScoreExportMenu<EditorExportChoice>(editorExportChoices(), choice => {
    const { format, layoutId } = editorExportTarget(choice, workspace?.layoutId);
    void exportFile(format, state!.workspace.document.revision, layoutId ? { layoutId } : undefined).catch(showError);
  }, choice => editorExportLabel(choice, workspace?.layoutId), fileMenu.button);
  exportButton.addEventListener('click', () => menu.open());
  const fileControl = document.createElement('div'); fileControl.className = 'score-file-control';
  fileControl.append(fileMenu.element, menu.element); controls.append(cancel, status); element.append(error);
  function sourceParams() { return workspace?.sourceId ? { sourceId: workspace.sourceId } : {}; }
  function translate() {
    for (const node of controls.querySelectorAll<HTMLElement>('[data-label]')) node.textContent = t(node.dataset.label!);
    exportButton.textContent = t('Export score');
    fileMenu.translate(); menu.update(Boolean(exporting)); workspace?.translate(); refresh();
  }
  function refresh() {
    reload.dataset.label = state?.saveState === 'unsaved' ? 'Discard changes and reload' : 'Reload saved score'; reload.textContent = t(reload.dataset.label);
    fileMenu.button.disabled = !state; fileMenu.setBusy(busy);
    save.hidden = state?.saveState !== 'unsaved'; save.disabled = publish.disabled = reload.disabled = busy || !state;
    exportButton.disabled = busy || !state || !!exporting;
    cancel.hidden = !exporting; menu.update(Boolean(exporting), editorExportChoices(workspace?.layoutId));
    status.textContent = state?.saveState === 'unsaved' ? t('Unsaved changes') : state?.published?.documentRevision === state?.workspace.document.revision && state?.published ? `${t('Saved')} · v${state.published.version.number}` : '';
  }
  function apply(next: ToolScoreState) {
    if (disposed || disconnected || next.workspace.sourceId || state && next.sequence <= state.sequence) return;
    const rebuild = !workspace || state && next.workspace.document.revision < state.workspace.document.revision;
    state = clone(next);
    if (rebuild) {
      workspace?.dispose();
      const draftId = state.draftId;
      workspace = createScoreWorkspace({ initial: state.workspace, onLayoutChange: refresh, canvas: createScoreCanvas, toolbar: controls, fileMenu: fileControl,
        actions: {
          async sourceView(sourceId, expectedRevision) {
            const result = await options.call('scoreSourceView', { editorId: state!.editorId, draftId, expectedRevision, sourceId }) as ToolScoreState;
            return result.workspace;
          },
          async edit(edits, revision) { const next = await command('scoreEdit', { ...sourceParams(), edits, expectedRevision: revision }); return { ...(next.workspace.sourceId ? next.workspace : state!.workspace),
            ...(next.workspace.document.revision === state!.workspace.document.revision && next.edit ? { edit: next.edit } : {}) }; },
          async history(direction, revision) { const next = await command('scoreHistory', { ...sourceParams(), direction, expectedRevision: revision }); return next.workspace; },
          ...(options.clipboard ? { clipboard: {
            async write(ticket) {
              await options.call('clipboard_write', { ...sourceParams(), draftId, expectedRevision: ticket.revision, noteIds: ticket.noteIds, anchorNoteId: ticket.anchorNoteId });
            },
            async cut({ revision: expectedRevision, ...selection }) {
              if (disposed || disconnected) throw new Error('Copied, but the score was not cut.');
              const next = await options.call('clipboard_cut', { ...selection, ...sourceParams(), draftId, expectedRevision }) as ToolScoreUpdate;
              apply(next); return { ...(next.workspace.sourceId ? next.workspace : state!.workspace), ...(next.edit ? { edit: next.edit } : {}) };
            },
            async read() { return await options.call('clipboard_read', {}) as string | undefined; },
            async inspect(text, target, expectedRevision, lanes) {
              return await options.call('clipboard_inspect', { ...sourceParams(), draftId: state!.draftId, expectedRevision, text, target, ...(lanes ? { lanes } : {}) }) as ScoreClipboardInspection;
            },
            async paste(text, target, expectedRevision, lanes) {
              const next = await options.call('clipboard_paste', { ...sourceParams(), draftId: state!.draftId, expectedRevision, text, target, ...(lanes ? { lanes } : {}) }) as ToolScoreUpdate;
              apply(next); return { ...(next.workspace.sourceId ? next.workspace : state!.workspace), ...(next.edit ? { edit: next.edit } : {}) };
            },
          } satisfies NonNullable<ScoreWorkspaceActions['clipboard']> } : {}),
        } });
      element.replaceChildren(workspace.element, error);
    } else workspace!.update(state.workspace);
    refresh(); for (const listener of listeners) { try { listener(clone(state)); } catch (reason) { showError(reason); } }
  }
  async function command(method: string, params: Record<string, unknown>) {
    await ready; if (disposed) throw new Error('The score editor has been disposed.');
    const current = state!;
    try {
      const next = await options.call(method, { editorId: current.editorId, draftId: current.draftId, ...params }) as ToolScoreUpdate;
      apply(next); refresh(); return clone(next);
    } catch (reason) { refresh(); showError(reason); throw reason; }
  }
  async function exportFile(format: ToolScoreFormat, expectedRevision: number, extra?: { signal?: AbortSignal; layoutId?: string }): Promise<ToolScoreSaveResult> {
    await ready;
    if (disposed) throw new Error('The score editor has been disposed.');
    if (exporting) throw new Error('A score export is already in progress.');
    const controller = new window.AbortController(); exporting = controller;
    const abort = () => controller.abort(extra?.signal?.reason); extra?.signal?.addEventListener('abort', abort, { once: true });
    if (extra?.signal?.aborted) abort();
    refresh();
    try { return await options.call('scoreExport', { editorId: state!.editorId, draftId: state!.draftId, expectedRevision, format, ...(extra?.layoutId !== undefined ? { layoutId: extra.layoutId } : {}) }, controller.signal) as ToolScoreSaveResult; }
    finally { extra?.signal?.removeEventListener('abort', abort); exporting = undefined; if (!disposed) refresh(); }
  }
  const ready = options.call('scoreOpen', options.source).then(value => {
    const next = value as ToolScoreState;
    if (disposed) { options.release(next.editorId); throw new Error('The score editor has been disposed.'); }
    unsubscribe = options.subscribe(next.editorId, apply); apply(next); return clone(next);
  }).finally(options.opened);
  void ready.catch(showError);
  const handle: ToolScoreEditor = {
    element, ready: () => ready.then(clone),
    getState() { if (!state) throw new Error('Await the score editor ready() first.'); return clone(state); },
    onStateChange(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async getSourceView(sourceId, expectedRevision) { return (await command('scoreSourceView', { sourceId, expectedRevision })).workspace.document; },
    async edit(edits, expectedRevision, sourceId) { const next = await command('scoreEdit', { edits, expectedRevision, ...(sourceId !== undefined ? { sourceId } : {}) });
      if (!disposed && workspace?.sourceId === sourceId && state?.workspace.document.revision === next.workspace.document.revision && next.edit) workspace?.update({ ...next.workspace, edit: next.edit }); return next; },
    history: (direction, expectedRevision) => command('scoreHistory', { direction, expectedRevision }),
    save: expectedRevision => command('scoreSave', { expectedRevision }),
    reload: () => { workspace?.cancelDraft(); return command('scoreReload', {}); },
    async saveVersion(expectedRevision) { const next = await command('scoreSaveVersion', { expectedRevision }); if (!next.published) throw new Error('The score version could not be saved.'); return clone(next.published); },
    export: exportFile,
    dispose() { if (disposed) return; disposed = true; exporting?.abort(); unsubscribe?.(); if (state) options.release(state.editorId);
      listeners.clear(); fileMenu.dispose(); menu.dispose(); workspace?.dispose(); element.remove(); },
  };
  const action = (operation: () => Promise<unknown>) => { if (busy || disposed) return; busy = true; error.hidden = true; refresh();
    void (async () => { fileMenu.close(); await workspace?.whenIdle(); await operation(); })().catch(showError).finally(() => { busy = false; if (!disposed) refresh(); }); };
  publish.addEventListener('click', () => action(() => handle.saveVersion(state!.workspace.document.revision)));
  save.addEventListener('click', () => action(() => handle.save(state!.workspace.document.revision)));
  reload.addEventListener('click', () => action(() => handle.reload())); cancel.addEventListener('click', () => exporting?.abort());
  return { handle: Object.freeze(handle), translate, cancelDraft() { workspace?.cancelDraft(); }, disconnect() {
    if (disposed || disconnected) return; disconnected = true; exporting?.abort(); controls.inert = true;
    workspace?.setReadOnly(true); if (workspace) workspace.element.inert = true;
    showError(new Error('The score editor has disconnected. Reopen it to continue.'));
  } };
}
