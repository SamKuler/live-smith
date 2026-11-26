import type { ScoreArtifactSummary } from '../../../storage/score-artifacts.js';
import { isScorePitchView, type ScoreDocumentView } from '../../../score/types.js';
import { MAX_SCORE_XML_CHARACTERS } from '../../../score/xml.js';

const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown, minimum = 0): value is number => Number.isSafeInteger(value) && Number(value) >= minimum;
const text = (value: unknown, maximum: number): value is string => typeof value === 'string' && value.length <= maximum;

export function isScoreDocumentView(value: unknown): value is ScoreDocumentView {
  if (!object(value)) return false;
  const hasPitchView = Object.hasOwn(value, 'pitchView');
  return Object.keys(value).length === (hasPitchView ? 5 : 4) && (!hasPitchView || isScorePitchView(value.pitchView)) &&
    value.format === 'musicxml' && value.version === 1 &&
    integer(value.revision) && text(value.xml, MAX_SCORE_XML_CHARACTERS) && value.xml.length > 0;
}

export function isScoreArtifactSummary(value: unknown): value is ScoreArtifactSummary {
  return object(value) && text(value.title, 1024) && integer(value.partCount, 1) && integer(value.measureCount) &&
    integer(value.noteCount) && integer(value.documentRevision) && (value.original === undefined || object(value.original) &&
      text(value.original.name, 1024) && text(value.original.mediaType, 256) && integer(value.original.byteLength, 1) &&
      typeof value.original.sha256 === 'string' && /^[a-f0-9]{64}$/u.test(value.original.sha256));
}

export function isScoreArtifactPreview(value: unknown, requireDocument = false): value is ScoreArtifactSummary & { document?: ScoreDocumentView } {
  return isScoreArtifactSummary(value) && object(value) && (value.document === undefined ? !requireDocument :
    isScoreDocumentView(value.document) && value.document.revision === value.documentRevision);
}
