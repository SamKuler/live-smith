import type { Document, Element } from '@xmldom/xmldom';
import type Fraction from 'fraction.js';
import { DEFAULT_PLAYBACK_TEMPO, performanceTempoBpm } from './global-controls.js';
import { directionOrder } from './annotation-xml.js';
import { performancePosition } from './annotation-time.js';
import { writtenPlaybackClock } from './project-written-window.js';
import { indexMusicXml, type IndexedScoreMeasure } from './index.js';
import { measureTimeline } from './measure-timeline.js';
import { tempoPeriod, tempoSamples, type TempoSample } from './project-timing.js';
import { decimalText } from './rhythm-time.js';
import {
  ensureInitialAttributes,
  measureDivisions,
  normalizeMeasureDivisions,
  restoreInheritedDivisions,
} from './rhythm-xml.js';
import { ScoreError, type ProjectTempoEvent } from './types.js';
import { appendElement, child, childElements, orderedChild } from './xml.js';

export function writeProjectTempo(
  xml: Document,
  events: ProjectTempoEvent[],
  glyphs: Record<string, string>,
  locate: (at: Fraction) => { at: Fraction; partId?: string },
  retained: ReadonlyMap<string,boolean>,
  missing?: (at:Fraction)=>void,
  preferredPart?: (at:Fraction)=>string | undefined,
  encodedBeats?: ReadonlyMap<string,Fraction>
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
      direction = type.parentNode! as Element;
    if (retained.has(direction.getAttribute('id')!)) continue;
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
  const authored = tempoSamples(events);
  const samples = encodedBeats ? authored.flatMap(sample => {
    const at = encodedBeats.get(sample.at.toFraction());
    return at ? [{...sample,at}] : [];
  }) : authored;
  if (missing) {
    const positions = tempoPositions(index,clock,missing,preferredPart);
    bindSourceControls(index,clock,positions.time, samples.map(sample => ({at:sample.at,period:tempoPeriod(sample.bpm)})),retained);
    writeTempoSamples(clock,samples,glyphs,positions.locate);
    return;
  }
  writeTempoSamples(clock, samples, glyphs, sample => {
    const point = locate(sample.at), part = point.partId ?? index.view.parts[0]!.id;
    const target = clock.locate(part, point.at, point.at.equals(clock.scoreEnd) ? 'end' : 'start');
    if (target.kind !== 'measure')
      throw new ScoreError('invalid-edit', 'Choose a tempo position within the written project.');
    return target;
  });
}

type Sample = TempoSample | { at:Fraction; bpm:number; visible:false };
type Target = {measure:IndexedScoreMeasure; offset:Fraction};

function tempoGlyphId(sampleId: string, suffix: string) {
  return 'ls·project·tempo·' + sampleId + suffix;
}

export function projectTempoStartMarkId(eventId: string) {
  return tempoGlyphId(eventId, '·mark');
}

function writeTempoSamples(clock:ReturnType<typeof measureTimeline>, samples:readonly Sample[], glyphs:Record<string,string>,
  locate:(sample:Sample)=>Target | undefined) {
  const measures = new Map<IndexedScoreMeasure, { sample: Sample; offset: Fraction }[]>();
  for (const sample of samples) {
    const target = locate(sample);
    if (!target) continue;
    const values = measures.get(target.measure) ?? [];
    values.push({ sample, offset:target.offset });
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
      let direction:Element | undefined;
      if (sample.visible) {
        direction = appendElement(bar, 'direction');
        direction.setAttribute('placement', 'above');
        direction.setAttribute('system', 'only-top');
        const identify = (node: Element, suffix: string) => {
          const id = tempoGlyphId(sample.id, suffix);
          node.setAttribute('id', id);
          glyphs[id] = sample.eventId;
        };
        identify(direction, '·direction');
        if (sample.precedingEnd) {
          const end = sample.precedingEnd,
            mark = appendElement(appendElement(direction, 'direction-type'), 'metronome');
          const id = tempoGlyphId(end.eventId, '·end·mark');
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

type SourceTempo = {at:Fraction; period:number};
type Index = ReturnType<typeof indexMusicXml>;
type Clock = ReturnType<typeof measureTimeline>;

function tempoPositions(index:Index, clock:Clock, missing:(at:Fraction)=>void, preferredPart?:(at:Fraction)=>string|undefined) {
  const time = writtenPlaybackClock(index,clock);
  function locate(sample:Sample) {
    const beat = time.writtenControlBeat(sample.at);
    const preferred = preferredPart?.(sample.at), parts = index.view.parts.map(part=>part.id);
    if (preferred) parts.unshift(preferred);
    if (beat) for (const part of parts) {
      const target = clock.locate(part,beat,beat.equals(clock.scoreEnd) ? 'end' : 'start');
      if (target.kind === 'measure') return target;
      // Complete source controls may extend beyond the final note.
      if (beat.compare(clock.scoreEnd)>0 && target.before) return {measure:target.before,offset:beat.sub(clock.start(target.before))};
    }
    missing(sample.at);
  }
  return {time,locate};
}

/** A retained metronome must not infer a new playback tempo at its written position. */
function bindSourceControls(index:Index, clock:Clock, time:ReturnType<typeof writtenPlaybackClock>,
  points:readonly SourceTempo[], retained:ReadonlyMap<string,boolean>) {
  const positions = new Set(points.map(point => point.at.toFraction()));
  const covered = new Set<string>();
  const controls: {at:Fraction; direction:Element | undefined; sound:Element | undefined; useAnchor:boolean}[] = [];
  for (const measure of index.measures) for (const entry of measure.entries) {
    const element = entry.node as Element;
    if (element.namespaceURI !== measure.element.namespaceURI) continue;
    const direction = element.localName === 'direction' ? element : undefined;
    const sound = direction ? child(direction,'sound') : element.localName === 'sound' ? element : undefined;
    const hasMark = direction && childElements(direction,'direction-type').some(type => child(type,'metronome'));
    if (!hasMark && !sound?.hasAttribute('tempo')) continue;
    const useAnchor = !!direction && retained.get(direction.getAttribute('id')!) === true;
    const anchor = clock.start(measure).add(entry.before);
    const written = useAnchor ? anchor : performancePosition(sound ?? element,anchor,entry.divisions,direction);
    const at = time.mapTime(written,true);
    controls.push({at,direction:hasMark ? direction : undefined,sound,useAnchor});
  }
  let next = 0, period = DEFAULT_PLAYBACK_TEMPO;
  for (const control of controls.sort((a,b)=>a.at.compare(b.at))) {
    const {at,direction,useAnchor} = control, key = at.toFraction();
    while (next < points.length && points[next]!.at.compare(at) <= 0) period = points[next++]!.period;
    const sound = control.sound ?? orderedChild(direction!,'sound',directionOrder);
    if (direction || positions.has(key) || at.compare(time.end)>0) {
      sound.setAttribute('tempo',String(performanceTempoBpm(period)));
      if (useAnchor) orderedChild(sound,'offset',[]).textContent='0';
      if (!sound.hasAttribute('time-only')) covered.add(key);
    } else {
      sound.removeAttribute('tempo');
      if (!sound.attributes.length && childElements(sound).every(field => field.localName==='offset' && field.namespaceURI===sound.namespaceURI))
        sound.parentNode!.removeChild(sound);
    }
  }
  return covered;
}

export function writeSourceTempos(xml:Document, points:readonly SourceTempo[], retained:ReadonlyMap<string,boolean>, missing:(at:Fraction)=>void) {
  const index = indexMusicXml(xml), clock = measureTimeline(index), positions = tempoPositions(index,clock,missing);
  const covered = bindSourceControls(index,clock,positions.time,points,retained);
  const samples:Sample[] = points.filter(point => !covered.has(point.at.toFraction()))
    .map(point => ({at:point.at,bpm:performanceTempoBpm(point.period),visible:false}));
  writeTempoSamples(clock,samples,{},positions.locate);
}
