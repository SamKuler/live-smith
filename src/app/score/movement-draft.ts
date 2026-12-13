import { UiMessageError, uiMessage } from '../../i18n/ui-message.js';
import { extractMovement, joinMovements, movementScore } from '../../score/movements.js';
import type { ScoreOwnerDocument } from '../../score/project.js';
import { ScoreError } from '../../score/types.js';
import { isSafeStorageId } from '../../storage/id.js';
import { readScoreDraft, ScoreDraftRevisionError } from '../../storage/score-drafts.js';
import { hasExactKeys } from '../../tools/contracts.js';
import { isPlainJsonObject } from '../../tools/parameters.js';
import type { ScoreMovementRequest, ScoreMovementSource } from '../../ui/score-state.js';

function validSource(value: Record<string, unknown>, fields: string[]) {
  const keys = ['draftId', 'expectedRevision', ...fields];
  if (Object.hasOwn(value, 'sourceId')) keys.push('sourceId');
  return hasExactKeys(value, keys) && isSafeStorageId(value.draftId) && Number.isSafeInteger(value.expectedRevision)
    && (value.sourceId === undefined || isSafeStorageId(value.sourceId));
}

export function parseMovementRequest(value: unknown): ScoreMovementRequest {
  if (!isPlainJsonObject(value) || typeof value.title !== 'string' || !value.title.trim() || value.title.length > 240 ||
      ('append' in value
        ? !validSource(value, ['title', 'append']) || !isPlainJsonObject(value.append) || !validSource(value.append, [])
        : !validSource(value, ['title', 'first', 'last']) || !Number.isSafeInteger(value.first) || !Number.isSafeInteger(value.last)))
    throw new UiMessageError(uiMessage('Choose a valid score operation.'));
  return { ...value, title: value.title.trim() } as ScoreMovementRequest;
}

export async function readMovementDraft(directory: string, sessionId: string, source: ScoreMovementSource) {
  const { document } = await readScoreDraft(directory, sessionId, source.draftId);
  if (document.revision !== source.expectedRevision) throw new ScoreDraftRevisionError();
  return document;
}

export async function prepareMovement(directory: string, sessionId: string, current: ScoreOwnerDocument, input: ScoreMovementRequest) {
  const first = movementScore(current, input.sourceId);
  if (!('append' in input)) return extractMovement(first, input.first, input.last, input.title);
  const { append } = input, sameDraft = append.draftId === input.draftId;
  if (sameDraft && append.expectedRevision !== input.expectedRevision) throw new ScoreDraftRevisionError();
  if (sameDraft && append.sourceId === input.sourceId)
    throw new ScoreError('invalid-edit', 'Choose two different score sources to join.');
  const other = sameDraft ? current : await readMovementDraft(directory, sessionId, append);
  return joinMovements(first, movementScore(other, append.sourceId), input.title);
}
