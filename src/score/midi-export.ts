import { performancePosition } from './annotation-time.js';
import { exportClipMidi } from './clip-midi-export.js';
import { snapshotScoreDocument } from './snapshot.js';
import { scorePerformanceView } from './performance-groups.js';
import { midiTickGrid } from './midi-tick-grid.js';
import Fraction from 'fraction.js';
import { uiMessage, type UiMessageDescriptor } from '../i18n/ui-message.js';
import { writeMidi, type MidiEvent } from 'midi-file';
import type { Element } from '@xmldom/xmldom';
import { MAX_MIDI_ATTACHMENT_BYTES } from '../attachments/contracts.js';
import { MAX_STANDARD_MIDI_EVENTS } from '../attachments/midi.js';
import { throwIfAborted, yieldToHost } from '../runtime/host.js';
import { indexMusicXml, type IndexedScoreMeasure, type IndexedScoreNote } from './index.js';
import { parseMusicXml, child, childElements, childText } from './xml.js';
import { ScoreError, type ScoreDocument } from './types.js';
import { writeMidiPerformance } from './midi-performance.js';
import { durationBeats } from './rhythm-time.js';
import { playbackMeasures } from './midi-export-repeat.js';
import { applyGraceTiming, type PlayedNote } from './midi-export-grace.js';
import { validatePlaybackMaps } from './midi-export-maps.js';
import { resolveSourceTimeline, validateSharedChannels, midiStateField, type SourceTimeline } from './midi-export-state.js';
import { exportMixedScoreMidi } from './midi-export-mixed.js';
import { projectedMeterMaps, scoreMeterEvent } from './meter-projection.js';

const fail = (message: string | UiMessageDescriptor): never => { throw new ScoreError('unsupported-musicxml', message); };
export interface Instrument { id: string; port: number; channel: number; explicit: boolean; program: number; unpitched?: number; bank?: number; volume?: number; pan?: number }
export interface SourceEvent { part: string; measure: number; at: Fraction; key: string; event?: MidiEvent; dynamics?: number; staff?: number | undefined; pass?: number[] | undefined; instrumentId?: string; instrumentPatch?: Element; pedal?: { controller: number; value: number } }
export interface TimedEvent { at: Fraction; event: MidiEvent; part: string; order: number; instrumentId?: string }
const number = (value: string, label: string): number => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) fail(uiMessage('MIDI export requires a finite {label}.', { label: uiMessage(label) }));
  return parsed;
};
const integer = (value: number, min: number, max: number, label: string): number => {
  if (!Number.isSafeInteger(value) || value < min || value > max) fail(uiMessage('MIDI export cannot represent this {label}.', { label: uiMessage(label) }));
  return value;
};
function percent(value: string): number { return Math.max(0, Math.min(127, Math.round(number(value, 'dynamic') * 0.9))); }
function passes(value: string | null): number[] | undefined {
  if (value === null) return undefined;
  const result = value.split(',').map(value => number(value.trim(), 'repeat pass'));
  if (result.some(value => !Number.isSafeInteger(value) || value < 1)) fail('MIDI export requires positive numeric playback passes.');
  return result;
}
function instrument(element: Element, fallback: Instrument): Instrument {
  const value = (name: string) => childText(element, name);
  const channel = value('midi-channel'), program = value('midi-program'), unpitched = value('midi-unpitched'), bank = value('midi-bank');
  if (value('elevation') !== undefined && number(value('elevation')!, 'elevation') !== 0) fail('MIDI 1.0 export does not represent spatial elevation.');
  return { ...fallback, id: element.getAttribute('id') ?? fallback.id,
    ...(channel === undefined ? {} : { channel: integer(Number(channel), 1, 16, 'MIDI channel') - 1, explicit: true }),
    ...(program === undefined ? {} : { program: integer(Number(program), 1, 128, 'MIDI program') - 1 }),
    ...(unpitched === undefined ? {} : { unpitched: integer(Number(unpitched), 1, 128, 'unpitched MIDI note') - 1 }),
    ...(bank === undefined ? {} : { bank: integer(Number(bank), 1, 16384, 'MIDI bank') - 1 }),
    ...(value('volume') === undefined ? {} : { volume: integer(Math.round(number(value('volume')!, 'volume') * 1.27), 0, 127, 'MIDI volume') }),
    ...(value('pan') === undefined ? {} : { pan: integer(Math.round((number(value('pan')!, 'pan') + 90) * 127 / 180), 0, 127, 'MIDI pan') }),
  };
}
function instrumentEvents(value: Instrument): MidiEvent[] {
  const channel = value.channel, result: MidiEvent[] = [];
  if (value.bank !== undefined) {
    result.push({ type: 'controller', deltaTime: 0, channel, controllerType: 0, value: value.bank >> 7 },
      { type: 'controller', deltaTime: 0, channel, controllerType: 32, value: value.bank & 127 });
  }
  result.push({ type: 'programChange', deltaTime: 0, channel, programNumber: value.program });
  for (const [controllerType, amount] of [[7, value.volume], [10, value.pan]] as const) if (amount !== undefined) {
    result.push({ type: 'controller', deltaTime: 0, channel, controllerType, value: amount });
  }
  return result;
}
function meterEvent(time: Element): MidiEvent | undefined {
  try { return scoreMeterEvent(time); } catch { return fail('MIDI export cannot represent this meter.'); }
}
async function sourceEvents(measures: IndexedScoreMeasure[], instruments: Map<string, Instrument[]>, signal?: AbortSignal, mapsOnly = false): Promise<SourceEvent[]> {
  const result: SourceEvent[] = [];
  let work = 0;
  for (const measure of measures) {
    throwIfAborted(signal);
    const add = (at: Fraction, key: string, event: MidiEvent, extra: Partial<SourceEvent> = {}) => result.push({ part: measure.partId, measure: measure.measureIndex, at, key, event, ...extra });
    for (const entry of measure.entries) {
      if (++work % 256 === 0) await yieldToHost(signal);
      if (entry.node.nodeType !== 1) continue;
      const element = entry.node as Element;
      if (element.namespaceURI !== measure.element.namespaceURI) continue;
      const base = measure.start.add(entry.before);
      if (element.localName === 'attributes') {
        for (const transpose of mapsOnly ? [] : childElements(element, 'transpose')) if (child(transpose, 'double')) fail('MIDI export does not yet interpret doubled instrument transposition.');
        const time = child(element, 'time');
        if (time) { const event = meterEvent(time); if (event) add(base, 'meter', event); }
        if (!mapsOnly && child(element, 'measure-style') && childElements(child(element, 'measure-style')!).some(value => ['measure-repeat', 'beat-repeat'].includes(value.localName ?? ''))) fail('MIDI export does not yet expand measure or beat repeat shorthand.');
      }
      if (element.localName !== 'sound' && element.localName !== 'direction') continue;
      const direction = element.localName === 'direction' ? element : undefined;
      const sound = direction ? child(direction, 'sound') : element;
      if (mapsOnly && !sound?.hasAttribute('tempo') && !direction?.getElementsByTagName('metronome').length) continue;
      const at = sound ? performancePosition(sound, base, entry.divisions, direction)
        : performancePosition(element, base, entry.divisions, direction);
      const staff = direction && childText(direction, 'staff') !== undefined ? Number(childText(direction, 'staff')) : undefined;
      const pass = passes(sound?.getAttribute('time-only') ?? null);
      const defaults = instruments.get(measure.partId) ?? [];
      const pedalValues = new Map<number, number[]>();
      if (sound) {
        for (let index = 0; index < sound.attributes.length; index++) {
          const attribute = sound.attributes.item(index)!;
          if (mapsOnly && attribute.name !== 'tempo') continue;
          switch (attribute.name) {
            case 'tempo': {
              const tempo = number(attribute.value, 'tempo');
              if (tempo <= 0) fail('MIDI export requires a positive explicit tempo.');
              add(at, 'tempo', { type: 'setTempo', deltaTime: 0, microsecondsPerBeat: integer(Math.round(60000000 / tempo), 1, 0xffffff, 'MIDI tempo') }, { pass }); break;
            }
            case 'dynamics': result.push({ part: measure.partId, measure: measure.measureIndex, at, key: `dynamics:${staff ?? '*'}`, dynamics: percent(attribute.value), staff, pass }); break;
            case 'damper-pedal': case 'soft-pedal': case 'sostenuto-pedal': {
              const controller = attribute.name === 'damper-pedal' ? 64 : attribute.name === 'soft-pedal' ? 67 : 66;
              const amount = attribute.value === 'yes' ? 127 : attribute.value === 'no' ? 0 : integer(Math.round(number(attribute.value, 'pedal percentage') * 1.27), 0, 127, 'pedal percentage');
              pedalValues.set(controller, [amount]); break;
            }
            case 'id': case 'divisions': case 'time-only': break;
            default: fail(uiMessage('MIDI export does not yet interpret the explicit sound attribute {attribute}.', { attribute: attribute.name }));
          }
        }
        for (const nested of mapsOnly ? [] : childElements(sound)) {
          if (nested.localName === 'offset') continue;
          if (nested.localName !== 'midi-instrument') fail(uiMessage('MIDI export does not yet interpret explicit sound {element}.', { element: nested.localName! }));
          const id = nested.getAttribute('id');
          if (!defaults.some(value => value.id === id)) fail('A playback instrument change references an unknown instrument.');
          result.push({ part: measure.partId, measure: measure.measureIndex, at, key: `instrument:${id}`, instrumentPatch: nested, pass });
        }
      }
      if (direction) for (const type of childElements(direction, 'direction-type')) for (const nested of childElements(type)) {
        if (!mapsOnly && nested.localName === 'octave-shift') fail('MIDI export does not yet interpret octave-shift playback.');
        if (nested.localName === 'metronome' && !sound?.hasAttribute('tempo')) {
          const unit = childText(nested, 'beat-unit'), perMinute = childText(nested, 'per-minute');
          if (!unit || !perMinute) fail('MIDI export requires a numeric metronome beat and rate.');
          const bpm = new Fraction(perMinute!).mul(durationBeats({ value: unit as Parameters<typeof durationBeats>[0]['value'], dots: childElements(nested, 'beat-unit-dot').length })).valueOf();
          add(at, 'tempo', { type: 'setTempo', deltaTime: 0, microsecondsPerBeat: integer(Math.round(60000000 / bpm), 1, 0xffffff, 'metronome tempo') });
        }
        if (!mapsOnly && nested.localName === 'pedal') {
          const type = nested.getAttribute('type');
          if (pedalValues.has(64)) {
            if (type === 'change') pedalValues.set(64, [0, ...pedalValues.get(64)!]);
            continue;
          }
          if (type === 'start' || type === 'resume') pedalValues.set(64, [127]);
          else if (type === 'stop' || type === 'discontinue') pedalValues.set(64, [0]);
          else if (type === 'change') pedalValues.set(64, [0, 127]);
          else if (type !== 'continue') fail('MIDI export does not yet interpret this pedal change.');
        }
      }
      for (const [controller, values] of pedalValues) for (const value of values) {
        result.push({ part: measure.partId, measure: measure.measureIndex, at, key: `pedal:${controller}`, pedal: { controller, value }, pass });
      }
    }
  }
  return result.sort((a, b) => a.at.compare(b.at));
}
function notePitch(note: IndexedScoreNote, value: Instrument): number | undefined {
  if (note.view.kind === 'rest' || child(note.element, 'cue')) return undefined;
  if (note.view.kind === 'unpitched') {
    if (value.unpitched === undefined) fail('Unpitched notes require an explicit MIDI instrument note mapping.');
    return value.unpitched;
  }
  return integer(note.view.midiPitch!, 0, 127, 'sounding MIDI pitch');
}
function mergeTies(notes: PlayedNote[]): PlayedNote[] {
  const sounding = notes.filter(note => note.pitch !== undefined && note.velocity > 0).sort((a, b) => a.start.compare(b.start));
  const active = new Map<string, PlayedNote[]>(), result: PlayedNote[] = [];
  const key = (note: PlayedNote) => JSON.stringify([note.part, note.source.view.voice, note.port, note.channel, note.pitch]);
  for (const note of sounding) {
    const ties = childElements(note.source.element, 'tie').filter(tie => {
      const only = passes(tie.getAttribute('time-only')); return !only || only.includes(note.pass);
    });
    const start = ties.some(tie => tie.getAttribute('type') === 'start'), stop = ties.some(tie => tie.getAttribute('type') === 'stop');
    const candidates = active.get(key(note)) ?? [];
    let origin = note;
    if (stop) {
      const matches = candidates.filter(value => value.end.equals(note.start));
      if (matches.length !== 1) fail('A sound tie has a missing or ambiguous contiguous note.');
      origin = matches[0]!; origin.end = note.end; origin.release = note.release;
      candidates.splice(candidates.indexOf(origin), 1);
    } else { result.push(note); if (result.length > 4096) fail('MIDI performance may contain at most 4096 notes.'); }
    if (start) candidates.push(origin);
    active.set(key(note), candidates);
  }
  if ([...active.values()].some(values => values.length)) fail('A sound tie has no contiguous stopping note in the playback sequence.');
  return result;
}

/** Derives a bounded MIDI 1.0 performance. Unspecified grace groups borrow 1/8
 * of the following note, capped at half a quarter. Timing stays rational until
 * SMF encoding; beyond exact 15-bit PPQN, 32760 PPQN rounds to the nearest tick
 * (maximum 1/65520 quarter), rejecting collapsed notes and map collisions. */
export async function exportScoreMidi(document: ScoreDocument, options: { signal?: AbortSignal } = {}): Promise<Uint8Array> {
  const { signal } = options;
  throwIfAborted(signal);
  if (document.clipSource) return exportClipMidi(snapshotScoreDocument(document).clipSource!, signal);
  if (document.midi) return writeMidiPerformance(document.midi.performance, options);
  if (document.version === 2 && document.groups.length === 1 && !document.groups[0]!.routing) {
    const index = indexMusicXml(parseMusicXml(document.xml)), bound = new Set(document.bindings.map(value => value.noteId));
    if ([...index.notes.values()].every(note => note.view.kind === 'rest' || note.view.kind === 'pitched' && bound.has(note.view.id))) {
      const validated = scorePerformanceView(snapshotScoreDocument(document));
      // The source-only writer is equivalent only when the score contributes no
      // remaining tempo or meter map. Projected import meters are filtered by the
      // same logic used by mixed export; authored maps must reach the output.
      const mapIndex = indexMusicXml(parseMusicXml(validated.xml));
      const mapEvents = await sourceEvents(mapIndex.measures, new Map(), signal, true);
      const playback = await preparePlaybackMaps(validated, mapIndex, mapEvents, true, signal);
      if (!playback.maps.length) {
        const group = validated.groups[0]!;
        if (group.kind === 'midi') return writeMidiPerformance(group.performance, options);
        return exportClipMidi({ sources: group.sources, sourceOrigin: group.sourceOrigin, endpointResiduals: group.endpointResiduals, bindings: [], partId: '' }, signal);
      }
    }
  }
  if (document.version === 2 && document.groups.length) return exportMixedScoreMidi(document, options);
  return exportXmlScoreMidi(document, options);
}

export interface MixedXmlContext { excluded: ReadonlySet<string>; parts: ReadonlySet<string>; maps?: SourceEvent[]; routes?: Map<string, { id: string; port: number; channel: number; explicit: boolean }[]>; trackParts?: string[] }
async function prepareXmlPlayback(document: ScoreDocument, options: { signal?: AbortSignal }, mixed: boolean, parts?: ReadonlySet<string>) {
  const { signal } = options;
  await yieldToHost(signal);
  const xml = parseMusicXml(document.xml), index = indexMusicXml(xml);
  const partList = child(xml.documentElement!, 'part-list')!;
  const instruments = new Map<string, Instrument[]>(), occupied = new Set<number>();
  for (const declaration of childElements(partList, 'score-part').filter(value => !parts || parts.has(value.getAttribute('id')!))) for (const value of childElements(declaration, 'midi-instrument')) {
    const channel = childText(value, 'midi-channel'); if (channel !== undefined) occupied.add(Number(channel) - 1);
  }
  for (const declaration of childElements(partList, 'score-part').filter(value => !parts || parts.has(value.getAttribute('id')!))) {
    const id = declaration.getAttribute('id')!, definitions = childElements(declaration, 'midi-instrument');
    const ports = childElements(declaration, 'midi-device').flatMap(device => device.hasAttribute('port') ? [integer(Number(device.getAttribute('port')), 1, 16, 'MIDI device port') - 1] : []);
    if (new Set(ports).size > 1) fail('MIDI export requires one explicit MIDI device port per part.');
    const port = ports[0] ?? 0;
    const values: Instrument[] = [];
    for (const definition of definitions.length ? definitions : [declaration]) {
      let channel = childText(definition, 'midi-channel') === undefined ? Array.from({ length: 16 }, (_, i) => i).find(value => value !== 9 && !occupied.has(value)) : Number(childText(definition, 'midi-channel')) - 1;
      if (channel === undefined) fail('MIDI export has exhausted the available instrument channels.');
      occupied.add(channel!);
      values.push(instrument(definition, { id: definition.getAttribute('id') ?? id, port, channel: channel!, explicit: false, program: 0 }));
    }
    instruments.set(id, values);
  }
  const events = await sourceEvents(index.measures.filter(measure => !parts || parts.has(measure.partId)), instruments, signal);
  if (parts) events.push(...await sourceEvents(index.measures.filter(measure => !parts.has(measure.partId)), instruments, signal, true));
  if (events.length > MAX_STANDARD_MIDI_EVENTS) fail('Score playback controls exceed the MIDI event processing budget.');
  const eventsByPart = new Map(index.view.parts.map(part => [part.id, events.filter(event => event.part === part.id)]));
  const { itinerary, measureMap, sourceStarts, spans, maps } = await preparePlaybackMaps(document, index, events, mixed, signal);
  return { index, instruments, events, eventsByPart, occupied, itinerary, measureMap, sourceStarts, spans, maps };
}

/** Parse the canonical tempo and meter timeline without assigning MIDI channels. */
async function preparePlaybackMaps(document: ScoreDocument, index: ReturnType<typeof indexMusicXml>, events: SourceEvent[], mixed: boolean, signal?: AbortSignal) {
  const measureCount = Math.max(...index.view.parts.map(part => part.measures.length));
  const itinerary = playbackMeasures(index.measures, measureCount, signal);
  if (mixed && (itinerary.length !== measureCount || itinerary.some((value, i) => value.index !== i || value.pass !== 1))) fail('Mixed performance export does not yet expand repeats or playback jumps.');
  const spans = Array.from({ length: measureCount }, () => new Fraction(0));
  for (const measure of index.measures) if (measure.span.compare(spans[measure.measureIndex]!) > 0) spans[measure.measureIndex] = measure.span;
  const measureMap = new Map(index.measures.map(measure => [JSON.stringify([measure.partId, measure.measureIndex]), measure]));
  const sourceStarts: Fraction[] = [];
  let sourceCursor = new Fraction(0);
  for (const span of spans) { sourceStarts.push(sourceCursor); sourceCursor = sourceCursor.add(span); }
  let maps = events.filter(value => value.event?.type === 'setTempo' || value.event?.type === 'timeSignature').map(value => ({
    ...value, at: sourceStarts[value.measure]!.add(value.at.sub(measureMap.get(JSON.stringify([value.part, value.measure]))!.start)),
  })).sort((a, b) => a.at.compare(b.at));
  if (mixed && document.version === 2 && document.meterProjections?.length) {
    const current = projectedMeterMaps(document.xml);
    const projections = new Set(document.meterProjections.filter(value => current && JSON.stringify(current.get(value.partId)) === JSON.stringify(value.changes)).map(value => value.partId));
    maps = maps.filter(value => value.key !== 'meter' || !projections.has(value.part));
  }
  await validatePlaybackMaps(maps, signal);
  return { itinerary, measureMap, sourceStarts, spans, maps };
}

async function deriveXmlPlayback(document: ScoreDocument, options: { signal?: AbortSignal }, mixed?: MixedXmlContext, projection = false) {
  const { signal } = options;
  const { index, instruments, events, eventsByPart, occupied, itinerary, measureMap, sourceStarts, spans, maps } = await prepareXmlPlayback(document, options, !!mixed, mixed?.parts);
  if (mixed) { mixed.maps = maps; mixed.routes = new Map([...instruments].map(([part, values]) => [part, values.map(({ id, port, channel, explicit }) => ({ id, port, channel, explicit }))])); }
  const notesByMeasure = new Map<string, IndexedScoreNote[]>();
  for (const note of index.notes.values()) {
    const key = JSON.stringify([note.view.partId, note.view.measureIndex]), values = notesByMeasure.get(key) ?? [];
    values.push(note); notesByMeasure.set(key, values);
  }
  const notesByPart = new Map<string, IndexedScoreNote[]>(index.view.parts.map(part => [part.id, []]));
  for (const note of index.notes.values()) notesByPart.get(note.view.partId)!.push(note);
  const conditionalPasses = new Map([...eventsByPart].map(([part, values]) => [part, new Set(values.flatMap(value => value.pass ?? []))]));
  const timelines = new Map<string, { timeline: SourceTimeline; byMeasure: Map<number, SourceEvent[]> }>();
  let stateWork = 0;
  const timelineFor = async (part: string, pass: number) => {
    const category = conditionalPasses.get(part)!.has(pass) ? pass : 0, key = JSON.stringify([part, category]);
    let cached = timelines.get(key);
    if (!cached) {
      const sourceNotes = notesByPart.get(part)!, sourceEvents = eventsByPart.get(part)!;
      stateWork += sourceNotes.length + sourceEvents.length;
      if (stateWork > 400000) fail('Playback state resolution exceeds the 400000-step MIDI processing budget.');
      const timeline = await resolveSourceTimeline(sourceEvents, sourceNotes, instruments.get(part)!, category, instrument, instrumentEvents, signal);
      const byMeasure = new Map<number, SourceEvent[]>();
      for (const event of timeline.controls) { const values = byMeasure.get(event.measure) ?? []; values.push(event); byMeasure.set(event.measure, values); }
      cached = { timeline, byMeasure }; timelines.set(key, cached);
    }
    return cached;
  };
  const played: PlayedNote[] = [], timed: TimedEvent[] = [];
  const explicitChannels = new Set<number>();
  for (const event of events) if (event.instrumentPatch) {
    const channel = childText(event.instrumentPatch, 'midi-channel');
    if (channel !== undefined) { explicitChannels.add(Number(channel) - 1); occupied.add(Number(channel) - 1); }
  }
  for (const [part, values] of instruments) {
    timed.push({ at: new Fraction(0), event: { type: 'portPrefix', deltaTime: 0, port: values[0]!.port }, part, order: 0 });
    for (const value of values) {
      if (value.explicit) explicitChannels.add(value.channel);
      for (const event of instrumentEvents(value)) timed.push({ at: new Fraction(0), event, part, order: 0, instrumentId: value.id });
    }
  }
  if (!mixed) timed.push({ at: new Fraction(0), event: { type: 'setTempo', deltaTime: 0, microsecondsPerBeat: 500000 }, part: '', order: 0 });
  let cursor = new Fraction(0), previous = -1;
  for (const occurrence of itinerary) {
    await yieldToHost(signal);
    if (cursor.compare(100000) > 0) fail('Expanded MIDI playback exceeds 100000 quarter notes.');
    if (previous !== occurrence.index - 1) {
      const restoreMaps = new Map<string, SourceEvent>();
      for (const map of maps) if (map.at.compare(sourceStarts[occurrence.index]!) < 0 && (!map.pass || map.pass.includes(occurrence.pass))) restoreMaps.set(map.key, map);
      if (!restoreMaps.has('tempo')) timed.push({ at: cursor, event: { type: 'setTempo', deltaTime: 0, microsecondsPerBeat: 500000 }, part: '', order: 0 });
      for (const map of restoreMaps.values()) timed.push({ at: cursor, event: map.event!, part: '', order: 0 });
    }
    for (const part of index.view.parts) {
      if (!instruments.has(part.id)) continue;
      const measure = measureMap.get(JSON.stringify([part.id, occurrence.index]));
      if (!measure) continue;
      const { timeline, byMeasure } = await timelineFor(part.id, occurrence.pass);
      if (previous !== occurrence.index - 1) {
        const immediate = new Set((byMeasure.get(occurrence.index) ?? []).filter(value => value.at.equals(measure.start) && value.event).map(value => JSON.stringify([value.instrumentId, midiStateField(value.event!)])));
        for (const restored of timeline.restore(measure.start)) if (!immediate.has(JSON.stringify([restored.instrumentId, midiStateField(restored.event)]))) timed.push({ at: cursor, event: restored.event, part: part.id, order: 0, instrumentId: restored.instrumentId });
      }
      for (const event of byMeasure.get(occurrence.index) ?? []) {
        if (event.event) timed.push({ at: cursor.add(event.at.sub(measure.start)), event: event.event, part: part.id, order: 0, ...(event.instrumentId ? { instrumentId: event.instrumentId } : {}) });
      }
      let noteWork = 0;
      for (const source of notesByMeasure.get(JSON.stringify([part.id, occurrence.index])) ?? []) {
        throwIfAborted(signal);
        if (++noteWork % 256 === 0) await yieldToHost(signal);
        if (!projection && mixed?.excluded.has(source.view.id)) continue;
        const element = source.element, at = new Fraction(source.view.at);
        const only = passes(element.getAttribute('time-only')); if (only && !only.includes(occurrence.pass)) continue;
        if (child(element, 'play') || element.getAttribute('pizzicato') === 'yes') fail('MIDI export does not yet interpret explicit note playback techniques.');
        const state = timeline.notes.get(source.view.id)!;
        const value = state.instrument;
        let velocity = state.velocity;
        if (element.hasAttribute('dynamics')) velocity = percent(element.getAttribute('dynamics')!);
        const start = cursor.add(at.sub(measure.start));
        if (played.length >= 200000) fail('Expanded score exceeds the MIDI event processing budget.');
        played.push({ source, start, end: start.add(source.view.duration),
          part: part.id, pass: occurrence.pass, pitch: notePitch(source, value!), port: value!.port, channel: value!.channel, velocity,
          release: element.hasAttribute('end-dynamics') ? percent(element.getAttribute('end-dynamics')!) : 64 });
      }
    }
    cursor = cursor.add(spans[occurrence.index]!); previous = occurrence.index;
  }
  if (projection && mixed && played.some(note => note.source.view.grace) && played.some(note => mixed.excluded.has(note.source.view.id))) fail('Grace timing with bound notes cannot be projected to the linked Clip.');
  await validateSharedChannels(timed, instruments, signal);
  const mapTime = applyGraceTiming(played, signal);
  for (const value of timed) value.at = mapTime(value.at, true);
  for (const note of played) {
    note.start = note.start.add(new Fraction(note.source.element.getAttribute('attack') ?? '0').div(note.source.divisions));
    note.end = note.end.add(new Fraction(note.source.element.getAttribute('release') ?? '0').div(note.source.divisions));
  }
  cursor = mapTime(cursor, true);
  if (cursor.compare(100000) > 0) fail('Expanded MIDI playback exceeds 100000 quarter notes.');
  const notes = mergeTies(played);
  if (notes.length > 4096) fail('MIDI performance may contain at most 4096 notes.');
  return { notes, timed, cursor, occupied, explicitChannels };
}

/** Shared rational playback before MIDI channel allocation and tick quantization. */
export async function projectXmlPlayback(document: ScoreDocument, partId: string, excluded: ReadonlySet<string>, signal?: AbortSignal) {
  const mixed: MixedXmlContext = { excluded, parts: new Set([partId]) };
  const result = await deriveXmlPlayback(document, signal ? { signal } : {}, mixed, true);
  return result.notes.filter(note => !excluded.has(note.source.view.id));
}

export async function exportXmlScoreMidi(document: ScoreDocument, options: { signal?: AbortSignal } = {}, mixed?: MixedXmlContext): Promise<Uint8Array> {
  const { signal } = options;
  const { notes, timed, cursor, occupied, explicitChannels } = await deriveXmlPlayback(document, options, mixed);
  const laneEnds = new Map<string, Fraction>();
  const extraLanes = new Map<string, number[]>();
  for (const note of notes) {
    throwIfAborted(signal);
    const key = JSON.stringify([note.port, note.channel, note.pitch]);
    const end = laneEnds.get(key);
    if (end && end.compare(note.start) > 0) {
      if (explicitChannels.has(note.channel)) fail('Overlapping unison notes on an explicit MIDI channel have ambiguous independent note lifetimes.');
      const laneKey = JSON.stringify([note.part, note.port, note.channel]);
      const lanes = extraLanes.get(laneKey) ?? [];
      let channel = lanes.find(channel => !laneEnds.has(JSON.stringify([note.port, channel, note.pitch])) || laneEnds.get(JSON.stringify([note.port, channel, note.pitch]))!.compare(note.start) <= 0);
      if (channel === undefined) {
        channel = Array.from({ length: 16 }, (_, i) => i).find(value => value !== 9 && !occupied.has(value));
        if (channel === undefined) fail('Independent unison playback has exhausted MIDI channels.');
        occupied.add(channel!); lanes.push(channel!); extraLanes.set(laneKey, lanes);
        const original = note.channel;
        for (const event of timed.filter(value => value.part === note.part && 'channel' in value.event && value.event.channel === original && value.event.type !== 'noteOn' && value.event.type !== 'noteOff')) {
          timed.push({ ...event, event: { ...event.event, channel } as MidiEvent });
        }
      }
      note.channel = channel!;
    }
    laneEnds.set(JSON.stringify([note.port, note.channel, note.pitch]), note.end);
    if (note.start.compare(0) < 0 || note.end.compare(note.start) <= 0) fail('MIDI note attack, release or grace timing produces an invalid endpoint.');
    timed.push({ at: note.start, part: note.part, order: 2, event: { type: 'noteOn', deltaTime: 0, channel: note.channel, noteNumber: note.pitch!, velocity: note.velocity } },
      { at: note.end, part: note.part, order: 1, event: { type: 'noteOff', deltaTime: 0, channel: note.channel, noteNumber: note.pitch!, velocity: note.release } });
  }
  const { division, tick } = midiTickGrid(timed.map(value => value.at), cursor);
  for (const note of notes) if (tick(note.end) <= tick(note.start)) fail('The MIDI tick grid collapses a positive note duration.');
  const tracks = new Map<string, { at: Fraction; tick: number; event: MidiEvent; order: number }[]>([['', []]]);
  for (const value of timed) {
    const key = value.event.type === 'setTempo' || value.event.type === 'timeSignature' ? '' : value.part;
    const track = tracks.get(key) ?? []; track.push({ ...value, tick: tick(value.at) }); tracks.set(key, track);
  }
  if (tracks.size > 32) fail('MIDI performance supports at most 32 tracks.');
  if (timed.length + tracks.size > MAX_STANDARD_MIDI_EVENTS) fail('MIDI performance may contain at most 200000 events.');
  const encoded: MidiEvent[][] = [];
  if (mixed) mixed.trackParts = [...tracks.keys()];
  for (const track of tracks.values()) {
    await yieldToHost(signal);
    track.sort((a, b) => a.tick - b.tick || a.order - b.order || a.at.compare(b.at));
    let previousTick = 0;
    const seen = new Map<string, { at: Fraction; tick: number; event: string }>();
    const output: MidiEvent[] = [];
    for (const value of track) {
      throwIfAborted(signal);
      if (value.event.type === 'setTempo' || value.event.type === 'timeSignature') {
        const key = value.event.type, prior = seen.get(key), identity = JSON.stringify(value.event);
        if (prior?.tick === value.tick && !prior.at.equals(value.at) && prior.event !== identity) fail('The MIDI tick grid collapses distinct tempo or meter changes.');
        if (prior?.tick === value.tick && prior.event === identity) continue;
        seen.set(key, { at: value.at, tick: value.tick, event: identity });
      }
      output.push({ ...value.event, deltaTime: integer(value.tick - previousTick, 0, 0x0fffffff, 'MIDI event delta') }); previousTick = value.tick;
    }
    const end = Math.max(previousTick, tick(cursor));
    output.push({ type: 'endOfTrack', deltaTime: integer(end - previousTick, 0, 0x0fffffff, 'MIDI track end') }); encoded.push(output);
  }
  const bytes = Uint8Array.from(writeMidi({ header: { format: 1, numTracks: encoded.length, ticksPerBeat: division }, tracks: encoded }));
  if (bytes.byteLength > MAX_MIDI_ATTACHMENT_BYTES) fail('MIDI performance output exceeds 8 MiB.');
  throwIfAborted(signal);
  return bytes;
}
