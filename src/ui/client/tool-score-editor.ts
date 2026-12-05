import type { MeasureExcerpt } from '../../score/measure-excerpt.js';
import type { ScoreFileFormat } from '../../score/export-contracts.js';
import type { ScorePitchView } from '../../score/types.js';
import type { ScoreShortcutPreferences } from '../../score/shortcuts.js';
import { createScoreActionMenu } from './score/action-menu.js';
import { createScoreWorkspace, type ScoreWorkspaceActions } from './score/workspace.js';
import { createScoreCanvas } from './score/canvas.js';
import { createScoreExportMenu, editorExportChoices, editorExportLabel, editorExportTarget, type EditorExportChoice } from './notation/export-menu.js';
import type { ToolScoreEditor, ToolScoreMountOptions, ToolScoreSaveResult, ToolScoreState, ToolScoreUpdate } from '../../tools/score-contract.js';
import type { ScoreClipboardInspection } from '../../score/clipboard-inspect.js';
import type { ScoreStaffRoleInspection, ScoreStaffRolePosition, ScoreStaffRoleScope } from '../../score/staff-role-types.js';
import type { ScoreStaffTuningInspection } from '../../score/staff-tuning-types.js';
import { waitForPromiseWithSignal } from '../../runtime/cancellation.js';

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
  let shortcutPreferences: ScoreShortcutPreferences | undefined;
  let state: ToolScoreState | undefined, workspace: ReturnType<typeof createScoreWorkspace> | undefined;
  let disposed = false, disconnected = false, unsubscribe: (() => void) | undefined, exporting: AbortController | undefined, busy = false;
  const listeners = new Set<(state: ToolScoreState) => void>();
  const showError = (reason: unknown) => { if (!disposed) { error.hidden = false; error.textContent = t(reason instanceof Error ? reason.message : String(reason)); } };
  const exportButton = button('Export score');
  exportButton.setAttribute('aria-haspopup', 'menu');
  const fileMenu = createScoreActionMenu('File', [publish, save, reload, 'separator', exportButton]);
  const menu = createScoreExportMenu<EditorExportChoice>(editorExportChoices(), choice => {
    if (!workspace || !state) return;
    const { format, ...notation } = editorExportTarget(choice, workspace);
    void exportFile(format, state.workspace.document.revision, notation).catch(showError);
  }, choice => editorExportLabel(choice, workspace), fileMenu.button, ()=>{
    const target=workspace?.excerptTarget(); if (!target || disconnected || !state) return;
    return {...target,save:(format,excerpt)=>{void exportFile(format,target.revision,{...target.scope,excerpt,signal:target.downloadSignal()},target.current).catch(showError);}};
  });
  exportButton.addEventListener('click', () => menu.open());
  const fileControl = document.createElement('div'); fileControl.className = 'score-file-control';
  fileControl.append(fileMenu.element, menu.element); controls.append(cancel, status); element.append(error);
  function sourceParams() { return workspace?.sourceId ? { sourceId: workspace.sourceId } : {}; }
  type StaffReadMethod = 'scoreStaffTuning' | 'scoreStaffRole';
  function staffReader<Result>(method: StaffReadMethod, { editorId, draftId }: ToolScoreState) {
    return async (position: ScoreStaffRolePosition, expectedRevision: number, scope?: ScoreStaffRoleScope) =>
      await options.call(method, { ...scope, editorId, draftId, expectedRevision, position }) as Result;
  }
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
    cancel.hidden = !exporting; menu.update(Boolean(exporting), editorExportChoices(workspace));
    status.textContent = state?.saveState === 'unsaved' ? t('Unsaved changes') : state?.published?.documentRevision === state?.workspace.document.revision && state?.published ? `${t('Saved')} · v${state.published.version.number}` : '';
  }
  function apply(next: ToolScoreState) {
    if (disposed || disconnected || next.workspace.sourceId || state && next.sequence <= state.sequence) return;
    const sameDraft = next.draftId === state?.draftId;
    const rebuild = !workspace || !sameDraft || next.workspace.document.revision < (state?.workspace.document.revision ?? 0);
    state = clone(next);
    if (rebuild) {
      exporting?.abort();
      const pitchPreferences = sameDraft ? workspace?.pitchPreferences : undefined;
      workspace?.dispose();
      const { draftId, editorId } = state;
      workspace = createScoreWorkspace({ initial: state.workspace, ...(shortcutPreferences ? { shortcutPreferences } : {}), ...(pitchPreferences ? { pitchPreferences } : {}), onLayoutChange: refresh, canvas: createScoreCanvas, toolbar: controls, fileMenu: { element: fileControl, actions: fileMenu, refresh: menu.refreshOpenExcerpt },
        actions: {
          async sourceView(sourceId, expectedRevision, pitchView, layoutId) {
            const result = await options.call('scoreSourceView', {
              editorId, draftId, expectedRevision, ...(sourceId !== undefined ? { sourceId } : {}), ...(pitchView !== undefined ? { pitchView } : {}),
              ...(layoutId !== undefined ? { layoutId } : {}),
            }) as ToolScoreState;
            return result.workspace;
          },
          inspectStaffTuning: staffReader<ScoreStaffTuningInspection>('scoreStaffTuning', state),
          inspectStaffRole: staffReader<ScoreStaffRoleInspection>('scoreStaffRole', state),
          async edit(edits, revision, pitchView, layoutId) {
            const next = await command('scoreEdit', { ...sourceParams(), edits, expectedRevision: revision, ...(pitchView !== undefined ? { pitchView } : {}), ...(layoutId !== undefined ? { layoutId } : {}) });
            const current = state!, receipt = next.workspace, latest = current.workspace;
            // Current source projections are resolved by the workspace from the canonical subscription.
            if (next.draftId !== current.draftId || receipt.document.revision !== latest.document.revision ||
                receipt.sourceId !== workspace?.sourceId || !receipt.sourceId && receipt.document.xml !== latest.document.xml) return {...latest, superseded:true};
            return { ...(receipt.sourceId ? receipt : latest), ...(next.edit ? { edit: next.edit } : {}) };
          },
          async history(direction, revision) { const next = await command('scoreHistory', { ...sourceParams(), direction, expectedRevision: revision }); return next.workspace; },
          ...(options.clipboard ? { clipboard: {
            async write(ticket) {
              await options.call('clipboard_write', { ...sourceParams(), draftId, expectedRevision: ticket.revision, noteIds: ticket.noteIds, anchorNoteId: ticket.anchorNoteId, ...(ticket.layoutId ? { layoutId: ticket.layoutId } : {}) });
            },
            async cut({ revision: expectedRevision, ...selection }) {
              if (disposed || disconnected) throw new Error('Copied, but the score was not cut.');
              const next = await options.call('clipboard_cut', { ...selection, ...sourceParams(), draftId, expectedRevision }) as ToolScoreUpdate;
              apply(next); return { ...(next.workspace.sourceId ? next.workspace : state!.workspace), ...(next.edit ? { edit: next.edit } : {}) };
            },
            async read() { return await options.call('clipboard_read', {}) as string | undefined; },
            async inspect(text, target, expectedRevision, lanes, scope) {
              return await options.call('clipboard_inspect', { ...sourceParams(), draftId: state!.draftId, expectedRevision, text, target, ...scope, ...(lanes ? { lanes } : {}) }) as ScoreClipboardInspection;
            },
            async paste(text, target, expectedRevision, lanes, scope) {
              const next = await options.call('clipboard_paste', { ...sourceParams(), draftId: state!.draftId, expectedRevision, text, target, ...scope, ...(lanes ? { lanes } : {}) }) as ToolScoreUpdate;
              apply(next); return { ...(next.workspace.sourceId ? next.workspace : state!.workspace), ...(next.edit ? { edit: next.edit } : {}) };
            },
          } satisfies NonNullable<ScoreWorkspaceActions['clipboard']> } : {}),
        } });
      element.replaceChildren(workspace.element, error);
    } else workspace!.update(state.workspace);
    refresh(); for (const listener of listeners) { try { listener(clone(state)); } catch (reason) { showError(reason); } }
  }
  async function command(method: string, params: Record<string, unknown>) {
    const requested = state;
    await ready; if (disposed) throw new Error('The score editor has been disposed.');
    const current = requested ?? state!;
    try {
      const next = await options.call(method, { editorId: current.editorId, draftId: current.draftId, ...params }) as ToolScoreUpdate;
      if (method !== 'scoreSourceView') { apply(next); refresh(); }
      return clone(next);
    } catch (reason) { if (method !== 'scoreSourceView') { refresh(); showError(reason); } throw reason; }
  }
  async function exportFile(format: ScoreFileFormat, expectedRevision:number, extra?:{signal?:AbortSignal;layoutId?:string;pitchView?:ScorePitchView;sourceId?:string;excerpt?:MeasureExcerpt}, current?:()=>boolean):Promise<ToolScoreSaveResult> {
    const clicked = state, clickedWorkspace = workspace, { signal, layoutId, pitchView } = extra ?? {};
    await ready;
    if (disposed) throw new Error('The score editor has been disposed.');
    if (exporting) throw new Error('A score export is already in progress.');
    const controller = new window.AbortController(); exporting = controller;
    const abort = () => controller.abort(signal?.reason); signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const { editorId, draftId } = clicked ?? state!;
    refresh();
    try {
      if (clickedWorkspace) {
        try { await waitForPromiseWithSignal(clickedWorkspace.whenIdle(), controller.signal); }
        catch (reason) { if (!controller.signal.aborted) throw reason; }
        if (controller.signal.aborted) return 'cancelled';
      }
      if (current && !current()) return 'cancelled';
      return await options.call('scoreExport', {
        editorId, draftId, expectedRevision, format, ...(extra?.excerpt ? {excerpt:extra.excerpt,...(extra.sourceId?{sourceId:extra.sourceId}:{})} : {}), ...(layoutId !== undefined ? { layoutId } : {}), ...(pitchView !== undefined ? { pitchView } : {}),
      }, controller.signal) as ToolScoreSaveResult;
    } finally { signal?.removeEventListener('abort', abort); exporting = undefined; if (!disposed) refresh(); }
  }
  const ready = options.call('scoreOpen', options.source).then(value => {
    const next = value as ToolScoreState;
    if (disposed) { options.release(next.editorId); throw new Error('The score editor has been disposed.'); }
    unsubscribe = options.subscribe(next.editorId, apply); apply(next); return clone(next);
  }).finally(options.opened);
  void ready.catch(showError);
  const getView: ToolScoreEditor['getView'] = async (expectedRevision, { sourceId, pitchView, layoutId } = {}) =>
    (await command('scoreSourceView', {
      expectedRevision, ...(sourceId !== undefined ? { sourceId } : {}), ...(pitchView !== undefined ? { pitchView } : {}),
      ...(layoutId !== undefined ? { layoutId } : {}),
    })).workspace.document;
  function getStaff<Result>(method: StaffReadMethod) {
    return async (position: ScoreStaffRolePosition, expectedRevision: number, scope?: ScoreStaffRoleScope) => {
      const requested = state;
      await ready;
      if (disposed) throw new Error('The score editor has been disposed.');
      if (disconnected) throw new Error('The score editor has disconnected. Reopen it to continue.');
      return staffReader<Result>(method, requested ?? state!)(position, expectedRevision, scope);
    };
  }
  function captureEditReceipt(revision: number) {
    const origin = workspace, resolveReceipt = origin?.captureEditReceipt(revision);
    return (next: ToolScoreUpdate) => {
      apply(next);
      if (origin && origin === workspace && state?.workspace.document.revision === next.workspace.document.revision) {
        const edit = resolveReceipt?.({...next.workspace, ...(next.edit ? {edit:next.edit} : {})});
        if (edit) origin.update({...(next.workspace.sourceId ? next.workspace : state.workspace), edit});
      }
    };
  }
  const handle: ToolScoreEditor = {
    element, ready: () => ready.then(clone),
    getState() { if (!state) throw new Error('Await the score editor ready() first.'); return clone(state); },
    onStateChange(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    getView,
    getSourceView(sourceId, expectedRevision) { return getView(expectedRevision, { sourceId }); },
    getStaffTuning: getStaff<ScoreStaffTuningInspection>('scoreStaffTuning'),
    getStaffRole: getStaff<ScoreStaffRoleInspection>('scoreStaffRole'),
    async edit(edits, expectedRevision, sourceId, pitchView, layoutId) {
      const applyReceipt = captureEditReceipt(expectedRevision);
      const next = await command('scoreEdit', { edits, expectedRevision, ...(sourceId !== undefined ? { sourceId } : {}), ...(pitchView !== undefined ? { pitchView } : {}), ...(layoutId !== undefined ? { layoutId } : {}) });
      applyReceipt(next);
      return next;
    },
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
  return {
    captureEditReceipt,
    updateShortcutPreferences(next: ScoreShortcutPreferences) {
      if (shortcutPreferences && next.revision <= shortcutPreferences.revision) return;
      shortcutPreferences = next; workspace?.updateShortcutPreferences(next);
    }, handle: Object.freeze(handle), translate, cancelDraft() { workspace?.cancelDraft(); }, disconnect() {
    if (disposed || disconnected) return; disconnected = true; exporting?.abort(); controls.inert = true;
    workspace?.setReadOnly(true); if (workspace) workspace.element.inert = true;
    showError(new Error('The score editor has disconnected. Reopen it to continue.'));
  } };
}
