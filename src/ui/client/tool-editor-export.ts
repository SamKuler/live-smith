import { createMusicXmlScoreFile } from './notation/export.js';
import { saveScoreFile } from './notation/save-file.js';
import { scoreFileName, type ScoreFile } from '../../score/export-contracts.js';
import type { ToolScoreFormat, ToolScoreSaveResult, ToolScoreState } from '../../tools/score-contract.js';
import { throwIfAborted } from '../../runtime/cancellation.js';

export interface ToolEditorExportRequest { editorId: string; draftId: string; expectedRevision: number; format: ToolScoreFormat; layoutId?: string }
export function isToolEditorExportRequest(value: unknown): value is ToolEditorExportRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const p = value as Record<string, unknown>;
  const scoped = Object.hasOwn(p, 'layoutId');
  if (scoped && (p.format === 'midi' || typeof p.layoutId !== 'string' || !p.layoutId)) return false;
  return Object.keys(p).sort().join(',') === (scoped ? 'draftId,editorId,expectedRevision,format,layoutId' : 'draftId,editorId,expectedRevision,format') && typeof p.editorId === 'string' && typeof p.draftId === 'string'
    && Number.isSafeInteger(p.expectedRevision) && (p.expectedRevision as number) >= 0 && ['musicxml', 'midi', 'pdf', 'svg'].includes(String(p.format));
}
export async function exportToolEditor(request: ToolEditorExportRequest, options: {
  state(): Promise<ToolScoreState>;
  midi(signal: AbortSignal): Promise<Uint8Array>;
  signal: AbortSignal;
  handoff(): void;
}): Promise<ToolScoreSaveResult> {
  try {
    await new Promise<void>(resolve => setTimeout(resolve, 0)); throwIfAborted(options.signal);
    const state = await options.state(); throwIfAborted(options.signal);
    const title = new DOMParser().parseFromString(state.workspace.document.xml, 'application/xml').querySelector('work-title,movement-title')?.textContent || 'Score';
    const file: ScoreFile = request.format === 'midi'
      ? { name: scoreFileName(title, 'midi'), format: 'midi', bytes: await options.midi(options.signal) }
      : await createMusicXmlScoreFile(state.workspace.document.xml, request.format, title, options.signal);
    throwIfAborted(options.signal); await options.state(); throwIfAborted(options.signal);
    options.handoff(); return await saveScoreFile(file);
  } catch (error) { if (options.signal.aborted) return 'cancelled'; throw error; }
}
