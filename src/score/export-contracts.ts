import { uiMessage, UiMessageError } from '../i18n/ui-message.js';
import { ScoreError, type ScoreDocumentView } from './types.js';

export type ScorePrintView = Pick<ScoreDocumentView, 'xml' | 'frontMatter' | 'pageOverrides' | 'measureSpacing'>;

export function scorePrintView({ xml, frontMatter, pageOverrides, measureSpacing }: ScorePrintView): ScorePrintView {
  return { xml, ...(frontMatter && { frontMatter }), ...(pageOverrides && { pageOverrides }), ...(measureSpacing && { measureSpacing }) };
}

export const MAX_SCORE_FILE_BYTES = 32 * 1024 * 1024;
export function assertScoreXmlExportSize(byteLength: number): void {
  if (byteLength > MAX_SCORE_FILE_BYTES) throw new ScoreError('unsupported-musicxml', 'The portable MusicXML file exceeds the 32 MiB import limit.');
}

export const notationExportFormats = ['pdf', 'svg', 'musicxml', 'mxl'] as const;
export type ScoreNotationFormat = typeof notationExportFormats[number];
export type ScoreFileFormat = 'midi' | ScoreNotationFormat;
export interface ScoreFile { name: string; format: ScoreFileFormat; bytes: Uint8Array }
export const scoreMediaTypes = { pdf: 'application/pdf', svg: 'image/svg+xml', musicxml: 'application/vnd.recordare.musicxml+xml', mxl: 'application/vnd.recordare.musicxml', midi: 'audio/midi' } as const;
export const isScoreFileFormat = (value: unknown): value is ScoreFileFormat => typeof value === 'string' && Object.hasOwn(scoreMediaTypes, value);

export function scoreFileName(title: string, format: ScoreFileFormat, layoutName = '', excerptSuffix = ''): string {
  const clean = (value: string) => value.normalize('NFC').replace(/[\p{Cc}\p{Cf}/\\:*?"<>|]/gu, '_').replace(/^[. ]+|[. ]+$/g, '');
  const work = [...(clean(title) || 'MIDI')], layout = layoutName ? [...(clean(layoutName) || '_')] : [];
  const separator = layout.length ? ' · ' : '';
  const available = 100 - separator.length - [...excerptSuffix].length;
  // Reserve the range, then share the remaining space between long work and layout names.
  const part = layout.slice(0, Math.max(available - work.length, Math.ceil(available / 2)));
  const stem = work.slice(0, available - part.length).join('') + separator + part.join('') + excerptSuffix;
  return `${stem}.${format === 'midi' ? 'mid' : format}`;
}

export function originalScoreFile(name: string, bytes: Uint8Array): ScoreFile {
  const position = name.lastIndexOf('.'), extension = name.slice(position + 1);
  const format = ['mid', 'midi'].includes(extension.toLowerCase()) ? 'midi' : ['xml', 'musicxml'].includes(extension.toLowerCase()) ? 'musicxml' : extension.toLowerCase() === 'mxl' ? 'mxl' : undefined;
  if (!format) throw new UiMessageError(uiMessage('The original score file format is unsupported.'));
  const clean = name.slice(0, position).replace(/[\p{Cc}\p{Cf}/\\:]/gu, '_') || 'MIDI';
  // The native bridge counts UTF-16 units; keep each Unicode code point intact.
  const maximumStemLength = 255 - extension.length - 1;
  let stem = '';
  for (const character of clean) {
    if (stem.length + character.length > maximumStemLength) break;
    stem += character;
  }
  return { name: `${stem}.${extension}`, format, bytes };
}
