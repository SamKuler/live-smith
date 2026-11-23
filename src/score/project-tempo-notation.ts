import type { Document, Element } from '@xmldom/xmldom';
import type Fraction from 'fraction.js';
import { indexMusicXml, type IndexedScoreMeasure } from './index.js';
import { measureTimeline } from './measure-timeline.js';
import { tempoSamples, type TempoSample } from './project-timing.js';
import { decimalText } from './rhythm-time.js';
import {
  ensureInitialAttributes,
  measureDivisions,
  normalizeMeasureDivisions,
  restoreInheritedDivisions,
} from './rhythm-xml.js';
import { ScoreError, type ProjectTempoEvent } from './types.js';
import { appendElement, childElements } from './xml.js';

export function writeProjectTempo(
  xml: Document,
  events: ProjectTempoEvent[],
  glyphs: Record<string, string>,
  locate: (at: Fraction) => { at: Fraction; partId?: string }
) {
  const root = xml.documentElement!;
  for (const sound of Array.from(root.getElementsByTagNameNS(root.namespaceURI, 'sound'))) {
    if (!sound.hasAttribute('tempo')) continue;
    sound.removeAttribute('tempo');
    if (
      !sound.attributes.length &&
      childElements(sound).every((e) => e.namespaceURI === sound.namespaceURI && e.localName === 'offset')
    )
      sound.parentNode!.removeChild(sound);
  }
  for (const mark of Array.from(root.getElementsByTagNameNS(root.namespaceURI, 'metronome'))) {
    const type = mark.parentNode!,
      direction = type.parentNode!;
    type.removeChild(mark);
    if (!childElements(type).length) {
      if (childElements(direction, 'direction-type').length > 1) direction.removeChild(type);
      else if (
        childElements(direction).every(
          (e) =>
            e.namespaceURI === mark.namespaceURI &&
            ['direction-type', 'staff', 'voice', 'offset'].includes(e.localName!)
        )
      )
        direction.parentNode!.removeChild(direction);
      else
        appendElement(type as Element, 'words', '').setAttribute('id', 'ls·project·scope·' + mark.getAttribute('id'));
    }
  }
  const index = indexMusicXml(xml),
    clock = measureTimeline(index);
  const measures = new Map<IndexedScoreMeasure, { sample: TempoSample; offset: Fraction }[]>();
  for (const sample of tempoSamples(events)) {
    const point = locate(sample.at),
      part = point.partId ?? index.view.parts[0]!.id;
    const target = clock.locate(part, point.at, point.at.equals(clock.scoreEnd) ? 'end' : 'start');
    if (target.kind !== 'measure')
      throw new ScoreError('invalid-edit', 'Choose a tempo position within the written project.');
    const values = measures.get(target.measure) ?? [];
    values.push({ sample, offset: target.offset });
    measures.set(target.measure, values);
  }
  for (const [measure, values] of measures) {
    const divisions = measureDivisions(
      measure,
      values.map((v) => v.offset)
    );
    const next = clock.measureMap.get(JSON.stringify([measure.partId, measure.measureIndex + 1]));
    if (next) restoreInheritedDivisions(next);
    normalizeMeasureDivisions(measure, divisions);
    const bar = measure.element,
      before = ensureInitialAttributes(bar).nextSibling;
    for (const { sample, offset } of values) {
      const prefix = 'ls·project·tempo·' + sample.id;
      const direction = sample.visible ? appendElement(bar, 'direction') : undefined;
      if (direction) {
        direction.setAttribute('placement', 'above');
        direction.setAttribute('system', 'only-top');
        const identify = (node: typeof direction, suffix: string) => {
          const id = prefix + suffix;
          node.setAttribute('id', id);
          glyphs[id] = sample.eventId;
        };
        identify(direction, '·direction');
        if (sample.precedingEnd) {
          const end = sample.precedingEnd,
            mark = appendElement(appendElement(direction, 'direction-type'), 'metronome');
          const id = 'ls·project·tempo·' + end.eventId + '·end·mark';
          mark.setAttribute('id', id);
          glyphs[id] = end.eventId;
          appendElement(mark, 'beat-unit', 'quarter');
          appendElement(mark, 'per-minute', String(end.bpm));
        }
        if (sample.label)
          identify(appendElement(appendElement(direction, 'direction-type'), 'words', sample.label), '·label');
        const metro = appendElement(appendElement(direction, 'direction-type'), 'metronome');
        identify(metro, '·mark');
        appendElement(metro, 'beat-unit', 'quarter');
        appendElement(metro, 'per-minute', String(sample.bpm));
        if (!offset.equals(0))
          appendElement(direction, 'offset', decimalText(offset.mul(divisions))).setAttribute('sound', 'yes');
      }
      const sound = appendElement(direction ?? bar, 'sound');
      sound.setAttribute('tempo', String(sample.bpm));
      if (!direction && !offset.equals(0)) appendElement(sound, 'offset', decimalText(offset.mul(divisions)));
      bar.insertBefore(direction ?? sound, before);
    }
  }
}
