import type { InstrumentDefinitions } from './instrument-definition.js';
import { resolveScorePartTemplate, appendScorePartDeclaration, appendScorePartSetup, appendScoreMeasureRests, type ScorePartTemplateInput } from './part-template.js';
import { DOMImplementation, type Element } from '@xmldom/xmldom';
import { appendElement, MAX_SCORE_XML_ELEMENTS, isDeclarationElement, parseMusicXml, serializeMusicXml } from './xml.js';
import { indexMusicXml, indexScoreView } from './index.js';
import { ScoreError, type ScoreDocument, type ScoreDocumentView, type ScoreIndex, type ScoreMeter } from './types.js';
export type { ScoreDocument, ScoreIndex, ScoreEdit, ScoreNote, WrittenPitch } from './types.js';

export function importScoreDocument(xml: string): ScoreDocument {
  const document = parseMusicXml(xml,'project-body'); indexMusicXml(document);
  return { format: 'musicxml', version: 2, groups: [], bindings: [], defaults: [], revision: 0, xml: serializeMusicXml(document) };
}
export { indexScoreView } from './index.js';
export function inspectScoreDocument(score: Pick<ScoreDocumentView, 'xml' | 'rangeStatusOverrides' | 'generatedSymbolIds'>): ScoreIndex {
  return indexScoreView(score).view;
}
export function exportScoreDocument(score: ScoreDocument): string { return score.xml; }
export function scoreDocumentView(score: Pick<ScoreDocument, 'format' | 'revision' | 'xml'>): ScoreDocumentView {
  return { format: score.format, version: 1, revision: score.revision, xml: score.xml };
}

export function createScoreDocument(options: {
  title: string; parts: ScorePartTemplateInput[];
  measures: number; meter: ScoreMeter; definitions?: InstrumentDefinitions;
}): ScoreDocument {
  const parts = options.parts.map(input => resolveScorePartTemplate(input,options.definitions));
  return buildEmptyScoreDocument(options, parts.map(part => ({
    id: part.id, staffCount: part.clefs.length,
    declare: list => appendScorePartDeclaration(list, part),
    setup: attributes => appendScorePartSetup(attributes, part, 'written'),
  })));
}

interface EmptyScorePart {
  id: string;
  staffCount: number;
  declare(list: Element): void;
  setup(attributes: Element): void;
  print?(measure: Element): void;
}

export function buildEmptyScoreDocument(options: {title: string; measures: number; meter: ScoreMeter}, parts: readonly EmptyScorePart[], engraving?: {
  defaults(root: Element): void;
  nextId(): string;
}): ScoreDocument {
  if (!parts.length || !Number.isSafeInteger(options.measures) || options.measures < 1 ||
      !Number.isSafeInteger(options.meter.beats) || options.meter.beats < 1 || !Number.isSafeInteger(options.meter.beatType) || options.meter.beatType < 1) {
    throw new ScoreError('invalid-edit', 'Choose parts, a positive measure count and a valid meter.');
  }
  const elementsPerMeasure = parts.reduce((total, part) => total + (part.staffCount <= 1 ? 5 : part.staffCount * 7 - 1), 0);
  if (elementsPerMeasure * options.measures > MAX_SCORE_XML_ELEMENTS)
    throw new ScoreError('invalid-musicxml', 'MusicXML exceeds the document structure limit.');
  const document = new DOMImplementation().createDocument(null, 'score-partwise', null);
  const root = document.documentElement!; root.setAttribute('version', '4.0');
  appendElement(appendElement(root, 'work'), 'work-title', options.title);
  engraving?.defaults(root);
  const list = appendElement(root, 'part-list');
  for (const part of parts) {
    part.declare(list);
    const body = appendElement(root, 'part'); body.setAttribute('id', part.id);
    for (let index = 0; index < options.measures; index++) {
      const measure = appendElement(body, 'measure'); measure.setAttribute('number', String(index + 1));
      if (index === 0) {
        part.print?.(measure);
        const attributes = appendElement(measure, 'attributes'); appendElement(attributes, 'divisions', String(options.meter.beatType));
        const time = appendElement(attributes, 'time');
        appendElement(time, 'beats', String(options.meter.beats)); appendElement(time, 'beat-type', String(options.meter.beatType));
        part.setup(attributes);
      }
      appendScoreMeasureRests(measure, part.staffCount, String(options.meter.beats * 4), engraving?.nextId);
    }
  }
  if (engraving) for (const node of Array.from(root.getElementsByTagName('*'))) {
    if (isDeclarationElement(node)) node.setAttribute('id',engraving.nextId());
  }
  return importScoreDocument(serializeMusicXml(document));
}
