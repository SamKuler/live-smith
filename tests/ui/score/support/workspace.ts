import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import type test from 'node:test';
import { JSDOM } from 'jsdom';
import { build } from 'esbuild';
import Fraction from 'fraction.js';
import { importScoreDocument, inspectScoreDocument } from '../../../../src/score/document.js';
import { contextAt, indexScoreView } from '../../../../src/score/index.js';
import { createScoreEditor } from '../../../../src/score/editor.js';
import type { ScoreDocument, ScoreOwnerEdit, ScorePosition } from '../../../../src/score/types.js';
import { scoreWorkspaceState, type ScoreWorkspaceState } from '../../../../src/score/workspace-state.js';
import type { createScoreWorkspace, ScoreWorkspaceActions, ScoreCanvasDecoration, ScoreCanvasInteractions, ScoreWorkspacePitchPreferences } from '../../../../src/ui/client/score/workspace.js';
import { annotatedScore } from '../../../score/support/musicxml.js';
import { serializeUiI18nData, uiCatalogs } from '../../../../src/ui/i18n/messages.js';
import { UiMessageError } from '../../../../src/i18n/ui-message.js';
import { workspaceWire } from './workspace-wire.js';

const bundle = (await build({ entryPoints: ['src/ui/client/score/workspace.ts'], bundle: true, platform: 'browser', format: 'iife', globalName: 'ScoreWorkspace', write: false })).outputFiles[0]!.text;
// Compile once and run in a fresh browser realm for each workspace.
const workspaceScript = new Script(bundle + '\nglobalThis.createWorkspace = ScoreWorkspace.createScoreWorkspace;', {filename: 'score-workspace.js'});

export async function scoreWorkspaceHarness(t: test.TestContext, initial: ScoreDocument = importScoreDocument(annotatedScore), existingEditor?: Awaited<ReturnType<typeof createScoreEditor>>, options?: ({ locale?: 'en' | 'zh-CN' } | { workspace: ScoreWorkspaceState; actions: ScoreWorkspaceActions; pitchPreferences?: ScoreWorkspacePitchPreferences }) & {liveLinked?(): boolean}) {
  const dom = new JSDOM('<!doctype html><html lang="en"><body></body></html>', { runScripts: 'outside-only' });
  if (options && 'locale' in options && options.locale) {
    const script = readFileSync(new URL('../../../../src/ui/client/i18n.script.html', import.meta.url), 'utf8').replace('__UI_I18N__', serializeUiI18nData());
    dom.window.eval(`${script}\nwindow.LiveSmithI18n.configure(${JSON.stringify(options.locale)});`);
  } else Object.defineProperty(dom.window, 'LiveSmithI18n', { value: { t: (text: string, values: Record<string, string> = {}) => Object.entries(values).reduce((result, [key, value]) => result.replaceAll(`{${key}}`, value), dom.window.document.documentElement.lang === 'zh-CN' ? uiCatalogs['zh-CN'][text] ?? text : text) } });
  const editor = existingEditor ?? await createScoreEditor(initial), calls: { edits: readonly ScoreOwnerEdit[]; revision: number }[] = [];
  function wireError(reason: unknown) {
    const error = new dom.window.Error((reason as Error).message);
    if (reason instanceof UiMessageError) Object.assign(error, { displayMessage: reason.displayMessage });
    return error;
  }
  const snapshot = (): ScoreWorkspaceState => scoreWorkspaceState(editor);
  let decoration: ScoreCanvasDecoration = {}, interactions: ScoreCanvasInteractions | undefined;
  let gate: Promise<void> | undefined, replyGate: Promise<void> | undefined, renderGate: Promise<void> | undefined, failure = false, unresolved: string[] = [], pushBeforeReply = false, failureAfterCommit = false;
  let unfoldGate: Promise<void> | undefined, onUnfold: (() => void) | undefined;
  const reveals: ScorePosition[] = [];
  let previewRefreshes = 0, renderedXml = '';
  workspaceScript.runInContext(dom.getInternalVMContext());
  const factory = workspaceWire(dom.window, (dom.window as unknown as { createWorkspace: typeof createScoreWorkspace }).createWorkspace);
  const workspace = options && 'workspace' in options ? options : undefined;
  const view = factory({ initial: workspace ? workspace.workspace : snapshot(), ...(workspace?.pitchPreferences ? {pitchPreferences:workspace.pitchPreferences} : {}), ...(options?.liveLinked ? {liveLinked: options.liveLinked} : {}), actions: workspace?.actions ?? {
    async sourceView(id, _revision, pitchView, layoutId) {
      try { return scoreWorkspaceState(editor, id, pitchView, layoutId); }
      catch (reason) { throw wireError(reason); }
    },
    async edit(edits, revision, pitchView,layoutId) {
      calls.push({ edits, revision }); await gate;
      try {
        if (failure) throw new Error('Rejected');
        const result = await editor.apply(JSON.parse(JSON.stringify(edits)), revision, {...(pitchView?{pitchView}:{}),...(layoutId?{layoutId}:{})});
        if (pushBeforeReply || failureAfterCommit) view.update(snapshot());
        await replyGate;
        if (failureAfterCommit) throw new Error('Reply lost');
        const selection = result.selection ?? (result.createdCommentIds ? [] : undefined);
        return { ...snapshot(), ...(selection || result.staffChanges ? { edit: { ...(selection === undefined ? {} : {selection}), ...(result.staffChanges ? {staffChanges:result.staffChanges} : {}),...(result.createdCommentIds?{createdCommentIds:result.createdCommentIds}:{}), ...(result.cursor ? { cursor: result.cursor } : {}), ...(result.annotationSelection ? { annotationSelection: result.annotationSelection } : {}), ...(result.declarationSelection ? { declarationSelection: result.declarationSelection } : {}), ...(result.tupletSelection ? { tupletSelection: result.tupletSelection } : {}) } } : {}) };
      } catch (reason) {
        throw wireError(reason);
      }
    },
    async history(direction, revision) { await editor[direction](revision); if (pushBeforeReply) view.update(snapshot()); return snapshot(); },
  }, canvas(onSelect, canvasInteractions) {
    interactions = canvasInteractions;
    const element = dom.window.document.createElement('div'); element.tabIndex = 0; element.dataset.canvas = 'true';
    let xml = '';
    return { element, async update(document: ScoreDocument, selected: readonly string[], nextDecoration: ScoreCanvasDecoration = {}) {
      await renderGate;
      decoration = JSON.parse(JSON.stringify(nextDecoration));
      renderedXml = document.xml;
      if (xml !== document.xml) {
        xml = document.xml; element.replaceChildren();
        const { view: score, measures } = indexScoreView(document);
        for (const note of score.notes) {
          const button = dom.window.document.createElement('button'); button.textContent = note.id; button.dataset.noteId = note.id;
          button.addEventListener('click', event => onSelect({ noteId: note.id, additive: event.metaKey || event.ctrlKey, range: event.shiftKey })); element.append(button);
        }
        for (const declaration of score.declarations) {
          const shared = declaration.kind === 'time-signature' && declaration.staff === null;
          const count = shared ? contextAt(measures.find(m => m.partId === declaration.partId && m.measureIndex === declaration.measureIndex)!, new Fraction(declaration.offset), 1).staffCount : 1;
          for (let staff = 1; staff <= count; staff++) {
            const button = dom.window.document.createElement('button'); button.textContent = declaration.id; button.dataset.declarationId = declaration.id;
            if (shared) button.dataset.declarationStaff = String(staff);
            button.addEventListener('click', () => onSelect({ declarationIds: [declaration.id], ...(shared ? { staff } : {}) })); element.append(button);
          }
        }
        for (const annotation of score.annotations) {
          const button = dom.window.document.createElement('button'); button.textContent = annotation.id; button.dataset.annotationId = annotation.id;
          button.addEventListener('click', () => onSelect({ annotationIds: [annotation.id] })); element.append(button);
        }
      }
      for (const button of element.querySelectorAll<HTMLButtonElement>('[data-note-id]')) button.setAttribute('aria-pressed', String(selected.includes(button.dataset.noteId!)));
    }, unfoldPosition() { onUnfold?.(); return unfoldGate; }, refreshEntry() { previewRefreshes++; }, revealPosition(position) { reveals.push(JSON.parse(JSON.stringify(position))); }, unresolvedNotes() { return xml ? inspectScoreDocument({xml}).notes.filter(note => unresolved.includes(note.id)) : []; }, focusNote(id) { const node = [...element.querySelectorAll<HTMLButtonElement>('[data-note-id]')].find(value => value.dataset.noteId === id); (node ?? element).focus(); }, dispose() { element.remove(); } };
  } });
  dom.window.document.body.append(view.element);
  t.after(() => { view.dispose(); dom.window.close(); });
  const clickNote = async (id: string, flags: { shiftKey?: boolean; ctrlKey?: boolean } = {}) => {
    const note = view.element.querySelector<HTMLElement>(`[data-note-id="${id}"]`)!;
    note.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, ...flags })); await view.whenIdle();
  };
  const clickAnnotation = async (id:string) => {
    const button = [...view.element.querySelectorAll<HTMLButtonElement>('[data-annotation-id]')].find(node => node.dataset.annotationId === id)!;
    button.click(); await view.whenIdle();
  };
  const control = (label: string) => label === 'Apply annotation' || label === 'Cancel annotation' ? view.element.querySelector<HTMLButtonElement>(`[data-score-action="${label === 'Apply annotation' ? 'apply-annotation' : 'cancel-annotation'}"]`)! : view.element.querySelector<HTMLButtonElement>(`button[data-label="${label}"],button[data-icon-label="${label}"]`) ?? view.element.querySelector<HTMLElement>(`button > span[data-label="${label}"]`)!.closest('button')!;
  const key = async (key: string, flags: { ctrlKey?: boolean; shiftKey?: boolean } = {}) => {
    view.element.querySelector<HTMLElement>('[data-canvas]')!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, key, ...flags })); await view.whenIdle();
  };
  return { dom, editor, view, calls, reveals, snapshot, renderedXml: () => renderedXml, setUnfoldGate(value?: Promise<void>, started?: () => void) { unfoldGate = value; onUnfold = started; }, previewRefreshes: () => previewRefreshes, setRenderGate(value?: Promise<void>) { renderGate = value; }, interactions: () => interactions!, decoration: () => decoration, clickNote, clickAnnotation, control, key, setUnresolved(ids: string[]) { unresolved = ids; }, setGate(value?: Promise<void>) { gate = value; }, setReplyGate(value?: Promise<void>) { replyGate = value; }, reject() { failure = true; }, pushBeforeReply() { pushBeforeReply = true; }, failAfterCommit() { failureAfterCommit = true; } };
}
