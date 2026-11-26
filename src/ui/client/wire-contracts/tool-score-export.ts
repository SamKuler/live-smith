import type { ToolScoreExportRequest } from '../tool-score-export.js';
import { isScoreView } from '../notation/export.js';
import { isScoreFileFormat } from '../../../score/export-contracts.js';

export function isToolScoreExportRequest(value: unknown): value is ToolScoreExportRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const data = value as Record<string, unknown>;
  return Object.keys(data).sort().join(',') === 'format,grid,inputId,partIndex,resultId,side,toolId,view'
    && typeof data.toolId === 'string' && data.toolId.length <= 200
    && (data.inputId === null || typeof data.inputId === 'string' && data.inputId.length <= 200)
    && (data.resultId === null || typeof data.resultId === 'string' && data.resultId.length <= 200)
    && (data.side === 'original' || data.side === 'result') && Number.isInteger(data.partIndex) && Number(data.partIndex) >= 0 && Number(data.partIndex) < 32
    && typeof data.view === 'string' && isScoreView(data.view)
    && typeof data.grid === 'string' && ['auto', '1/16', '1/32', 'triplet'].includes(data.grid)
    && isScoreFileFormat(data.format) && data.format !== 'midi';
}
