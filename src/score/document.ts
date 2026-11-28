import type { InstrumentDefinitions } from './instrument-definition.js';
import { resolveScorePartTemplate, appendScorePartDeclaration, appendScorePartSetup, appendScoreMeasureRests, type ScorePartTemplateInput } from './part-template.js';
import { DOMImplementation } from '@xmldom/xmldom';
import { appendElement, MAX_SCORE_XML_ELEMENTS, parseMusicXml, serializeMusicXml } from './xml.js';
import { indexMusicXml, indexScoreView } from './index.js';
import { ScoreError, type ScoreDocument, type ScoreDocumentV1, type ScoreDocumentView, type ScoreIndex, type ScoreMeter } from './types.js';
export type { ScoreDocument, ScoreIndex, ScoreEdit, ScoreNote, WrittenPitch } from './types.js';

export function importScoreDocument(xml: string): ScoreDocumentV1 {
  const document = parseMusicXml(xml,'project-body'); indexMusicXml(document);
  return { format: 'musicxml', version: 1, revision: 0, xml: serializeMusicXml(document) };
}
export { indexScoreView } from './index.js';
export function inspectScoreDocument(score: Pick<ScoreDocumentView, 'xml' | 'rangeStatusOverrides'>): ScoreIndex {
  return indexScoreView(score).view;
}
export function exportScoreDocument(score: ScoreDocument): string { return score.xml; }
export function scoreDocumentView(score: ScoreDocument): ScoreDocumentView {
  return { format: score.format, version: 1, revision: score.revision, xml: score.xml };
}

export function createScoreDocument(options: {
  title: string; parts: ScorePartTemplateInput[];
  measures: number; meter: ScoreMeter; definitions?: InstrumentDefinitions;
}): ScoreDocumentV1 {
  if (!options.parts.length || !Number.isSafeInteger(options.measures) || options.measures < 1 ||
      !Number.isSafeInteger(options.meter.beats) || options.meter.beats < 1 || !Number.isSafeInteger(options.meter.beatType) || options.meter.beatType < 1) {
    throw new ScoreError('invalid-edit', 'Choose parts, a positive measure count and a valid meter.');
  }
  const parts = options.parts.map(input => resolveScorePartTemplate(input,options.definitions));
  // A single-staff rest measure uses five elements; a second staff adds two staff fields, a backup and another rest.
  const elementsPerMeasure = parts.reduce((total, part) => total + (part.clefs.length === 1 ? 5 : 13), 0);
  if (elementsPerMeasure * options.measures > MAX_SCORE_XML_ELEMENTS)
    throw new ScoreError('invalid-musicxml', 'MusicXML exceeds the document structure limit.');
  const document = new DOMImplementation().createDocument(null, 'score-partwise', null);
  const root = document.documentElement!; root.setAttribute('version', '4.0');
  appendElement(appendElement(root, 'work'), 'work-title', options.title);
  const list = appendElement(root, 'part-list');
  for (const part of parts) {
    appendScorePartDeclaration(list, part);
    const body = appendElement(root, 'part'); body.setAttribute('id', part.id);
    for (let index = 0; index < options.measures; index++) {
      const measure = appendElement(body, 'measure'); measure.setAttribute('number', String(index + 1));
      if (index === 0) {
        const attributes = appendElement(measure, 'attributes'); appendElement(attributes, 'divisions', String(options.meter.beatType));
        const time = appendElement(attributes, 'time'); appendElement(time, 'beats', String(options.meter.beats)); appendElement(time, 'beat-type', String(options.meter.beatType));
        appendScorePartSetup(attributes, part, 'written');
      }
      appendScoreMeasureRests(measure, part.clefs.length, String(options.meter.beats * 4));
    }
  }
  return importScoreDocument(serializeMusicXml(document));
}
