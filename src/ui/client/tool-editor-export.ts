import { isMeasureExcerpt, type MeasureExcerpt } from '../../score/measure-excerpt.js';
import { excerptFileTitle } from './notation/excerpt-form.js';
import { createMusicXmlScoreFile } from './notation/export.js';
import { saveScoreFile } from './notation/save-file.js';
import { isScoreFileFormat, scoreFileName, type ScoreFile } from '../../score/export-contracts.js';
import { isScorePitchView, type ScorePitchView } from '../../score/types.js';
import type { ToolScoreFormat, ToolScoreSaveResult, ToolScoreState } from '../../tools/score-contract.js';
import { throwIfAborted } from '../../runtime/cancellation.js';
import { hasOnlyWireKeys, isWireRecord, isWireStorageId } from './wire-contracts/primitives.js';

interface EditorRevision { editorId: string; draftId: string; expectedRevision: number }
export interface ToolEditorExportRequest extends EditorRevision { format: ToolScoreFormat; layoutId?: string; pitchView?: ScorePitchView; sourceId?:string; excerpt?:MeasureExcerpt }
export function isToolEditorExportRequest(p: unknown): p is ToolEditorExportRequest {
  if (!isWireRecord(p) || !hasOnlyWireKeys<ToolEditorExportRequest>(p, ['draftId', 'editorId', 'expectedRevision', 'format', 'layoutId', 'pitchView','sourceId','excerpt'])) return false;
  if (Object.hasOwn(p,'excerpt') && (p.format==='midi' || !isMeasureExcerpt(p.excerpt) || Object.hasOwn(p,'sourceId')===Object.hasOwn(p,'layoutId')) ||
      Object.hasOwn(p,'sourceId') && (!p.excerpt || !isWireStorageId(p.sourceId))) return false;
  if (Object.hasOwn(p, 'layoutId') && !isWireStorageId(p.layoutId)) return false;
  if (Object.hasOwn(p, 'pitchView') && (p.format === 'midi' || !isScorePitchView(p.pitchView))) return false;
  return typeof p.editorId === 'string' && typeof p.draftId === 'string'
    && Number.isSafeInteger(p.expectedRevision) && (p.expectedRevision as number) >= 0 && isScoreFileFormat(p.format);
}
export async function exportToolEditor(request: ToolEditorExportRequest, options: {
  state(params: Omit<ToolEditorExportRequest, 'format'> & { portable?: true }, signal: AbortSignal): Promise<ToolScoreState>;
  midi(params: EditorRevision & { layoutId?: string }, signal: AbortSignal): Promise<Uint8Array>;
  signal: AbortSignal;
  handoff(): void;
}): Promise<ToolScoreSaveResult> {
  const { format, ...target } = request;
  const params = format === 'midi'
    ? { editorId: target.editorId, draftId: target.draftId, expectedRevision: target.expectedRevision }
    : { ...target, ...(!target.excerpt && (format === 'musicxml' || format === 'mxl') ? { portable: true as const } : {}) };
  try {
    await new Promise<void>(resolve => setTimeout(resolve, 0)); throwIfAborted(options.signal);
    const state = await options.state(params, options.signal); throwIfAborted(options.signal);
    const workTitle = new DOMParser().parseFromString(state.workspace.document.xml, 'application/xml').querySelector('work-title,movement-title')?.textContent || 'Score';
    const title=request.excerpt?excerptFileTitle(workTitle,request.excerpt):workTitle;
    const file: ScoreFile = format === 'midi'
      ? { name: scoreFileName(title, 'midi'), format: 'midi', bytes: await options.midi(target, options.signal) }
      : await createMusicXmlScoreFile(state.workspace.document.xml, format, title, options.signal, undefined, state.workspace.document.frontMatter);
    throwIfAborted(options.signal); await options.state(params, options.signal); throwIfAborted(options.signal);
    options.handoff(); return await saveScoreFile(file);
  } catch (error) { if (options.signal.aborted) return 'cancelled'; throw error; }
}
