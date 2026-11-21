import { DOMImplementation, type Element } from '@xmldom/xmldom';
import { appendElement, parseMusicXml, serializeMusicXml } from './xml.js';
import { indexMusicXml, midiToPitch, STANDARD_GUITAR_TUNING } from './index.js';
import { ScoreError, type ScoreDocument, type ScoreDocumentV1, type ScoreDocumentView, type ScoreIndex, type ScoreMeter } from './types.js';
export type { ScoreDocument, ScoreIndex, ScoreEdit, ScoreNote, WrittenPitch } from './types.js';

export function importScoreDocument(xml: string): ScoreDocumentV1 {
  const document = parseMusicXml(xml,'project-body'); indexMusicXml(document);
  return { format: 'musicxml', version: 1, revision: 0, xml: serializeMusicXml(document) };
}
/** Projected setup can include inherited declarations with no editable source node. */
export function indexScoreView(score: Pick<ScoreDocument, 'xml'>, projected = false) {
  return indexMusicXml(parseMusicXml(score.xml, projected ? true : undefined));
}
export function inspectScoreDocument(score: Pick<ScoreDocument, 'xml'>): ScoreIndex {
  return indexScoreView(score).view;
}
export function exportScoreDocument(score: ScoreDocument): string { return score.xml; }
export function scoreDocumentView(score: ScoreDocument): ScoreDocumentView {
  return { format: score.format, version: 1, revision: score.revision, xml: score.xml };
}

export function createScoreDocument(options: {
  title: string; parts: Array<{ id: string; name: string; clef: 'treble' | 'bass' | 'tab' | 'grand' }>;
  measures: number; meter: ScoreMeter;
}): ScoreDocumentV1 {
  if (!options.parts.length || !Number.isSafeInteger(options.measures) || options.measures < 1 ||
      !Number.isSafeInteger(options.meter.beats) || options.meter.beats < 1 || !Number.isSafeInteger(options.meter.beatType) || options.meter.beatType < 1) {
    throw new ScoreError('invalid-edit', 'Choose parts, a positive measure count and a valid meter.');
  }
  const document = new DOMImplementation().createDocument(null, 'score-partwise', null);
  const root = document.documentElement!; root.setAttribute('version', '4.0');
  appendElement(appendElement(root, 'work'), 'work-title', options.title);
  const list = appendElement(root, 'part-list');
  for (const part of options.parts) {
    const declaration = appendElement(list, 'score-part'); declaration.setAttribute('id', part.id);
    appendElement(declaration, 'part-name', part.name);
    const body = appendElement(root, 'part'); body.setAttribute('id', part.id);
    for (let index = 0; index < options.measures; index++) {
      const measure = appendElement(body, 'measure'); measure.setAttribute('number', String(index + 1));
      if (index === 0) {
        const attributes = appendElement(measure, 'attributes'); appendElement(attributes, 'divisions', String(options.meter.beatType));
        appendElement(appendElement(attributes, 'key'), 'fifths', '0');
        const time = appendElement(attributes, 'time'); appendElement(time, 'beats', String(options.meter.beats)); appendElement(time, 'beat-type', String(options.meter.beatType));
        appendScoreTemplateAttributes(attributes, part.clef);
      }
      for (let staff = 1; staff <= (part.clef === 'grand' ? 2 : 1); staff++) {
        if (staff > 1) appendElement(appendElement(measure, 'backup'), 'duration', String(options.meter.beats * 4));
        const note = appendElement(measure, 'note'); appendElement(note, 'rest').setAttribute('measure', 'yes');
        appendElement(note, 'duration', String(options.meter.beats * 4)); appendElement(note, 'voice', String(staff));
        if (part.clef === 'grand') appendElement(note, 'staff', String(staff));
      }
    }
  }
  return importScoreDocument(serializeMusicXml(document));
}

/** Shared staff notation and tuning for newly created score parts. */
export function appendScoreTemplateAttributes(attributes: Element, clefType: 'treble' | 'bass' | 'tab' | 'grand'): void {
  const clefs = clefType === 'grand' ? ['treble', 'bass'] as const : [clefType];
  if (clefs.length > 1) appendElement(attributes, 'staves', String(clefs.length));
  for (const [index, sign] of clefs.entries()) {
    const clef = appendElement(attributes, 'clef');
    if (clefs.length > 1) clef.setAttribute('number', String(index + 1));
    appendElement(clef, 'sign', sign === 'tab' ? 'TAB' : sign === 'bass' ? 'F' : 'G');
    appendElement(clef, 'line', sign === 'tab' ? '5' : sign === 'bass' ? '4' : '2');
  }
  if (clefType === 'tab') {
    const details = appendElement(attributes, 'staff-details'); appendElement(details, 'staff-lines', '6');
    [...STANDARD_GUITAR_TUNING].reverse().forEach((value, index) => {
      const pitch = midiToPitch(value), tuning = appendElement(details, 'staff-tuning');
      tuning.setAttribute('line', String(index + 1));
      appendElement(tuning, 'tuning-step', pitch.step); appendElement(tuning, 'tuning-octave', String(pitch.octave));
    });
  }
}
