import { DOMImplementation } from '@xmldom/xmldom';
import { appendElement, parseMusicXml, serializeMusicXml } from './xml.js';
import { indexMusicXml, midiToPitch, STANDARD_GUITAR_TUNING } from './index.js';
import { ScoreError, type ScoreDocument, type ScoreIndex, type ScoreMeter } from './types.js';
export type { ScoreDocument, ScoreIndex, ScoreEdit, ScoreNote, WrittenPitch } from './types.js';

export function importScoreDocument(xml: string): ScoreDocument {
  const document = parseMusicXml(xml); indexMusicXml(document);
  return { format: 'musicxml', version: 1, revision: 0, xml: serializeMusicXml(document) };
}
export function inspectScoreDocument(score: ScoreDocument): ScoreIndex {
  return indexMusicXml(parseMusicXml(score.xml)).view;
}
export function exportScoreDocument(score: ScoreDocument): string { return score.xml; }

export function createScoreDocument(options: {
  title: string; parts: Array<{ id: string; name: string; clef: 'treble' | 'bass' | 'tab' }>;
  measures: number; meter: ScoreMeter;
}): ScoreDocument {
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
        const clef = appendElement(attributes, 'clef');
        appendElement(clef, 'sign', part.clef === 'tab' ? 'TAB' : part.clef === 'bass' ? 'F' : 'G');
        appendElement(clef, 'line', part.clef === 'tab' ? '5' : part.clef === 'bass' ? '4' : '2');
        if (part.clef === 'tab') {
          const details = appendElement(attributes, 'staff-details'); appendElement(details, 'staff-lines', '6');
          [...STANDARD_GUITAR_TUNING].reverse().forEach((value, index) => {
            const pitch = midiToPitch(value), tuning = appendElement(details, 'staff-tuning');
            tuning.setAttribute('line', String(index + 1));
            appendElement(tuning, 'tuning-step', pitch.step); appendElement(tuning, 'tuning-octave', String(pitch.octave));
          });
        }
      }
      const note = appendElement(measure, 'note'); appendElement(note, 'rest').setAttribute('measure', 'yes');
      appendElement(note, 'duration', String(options.meter.beats * 4)); appendElement(note, 'voice', '1');
    }
  }
  return importScoreDocument(serializeMusicXml(document));
}
