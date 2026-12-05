import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import type { MidiEvent } from 'midi-file';
import type { IndexedScoreNote } from './index.js';
import type { Instrument, SourceEvent, TimedEvent } from './midi-export.js';
import { DEFAULT_SCORE_VELOCITY } from './playback-note.js';
import { child } from './xml.js';
import { ScoreError } from './types.js';
import { uiMessage } from '../i18n/ui-message.js';
import { comparePlaybackPoints, type PlaybackPoint } from './playback-traversal.js';

const fail = (message: string): never => { throw new ScoreError('unsupported-musicxml', message); };
export interface SourceNoteState { instrument: Instrument; velocity: number; explicitVelocity: boolean; routeOrigin?:SourceEvent }
export interface SourceTimeline {
  notes: Map<string, SourceNoteState>;
  controls: SourceEvent[];
  restore(point: PlaybackPoint): { event: MidiEvent; instrumentId: string; sourceControl?: SourceEvent }[];
}
export function midiStateField(event: MidiEvent): string | undefined {
  return event.type === 'programChange' ? `program:${event.channel}` : event.type === 'controller' ? `cc:${event.channel}:${event.controllerType}` : undefined;
}
function initialEvent(key: string): MidiEvent {
  const [kind, channelText, ccText] = key.split(':'), channel = Number(channelText), controllerType = Number(ccText);
  return kind === 'program' ? { type: 'programChange', deltaTime: 0, channel, programNumber: 0 }
    : { type: 'controller', deltaTime: 0, channel, controllerType, value: controllerType === 7 ? 100 : controllerType === 10 ? 64 : 0 };
}
/** Advance the same ordered source controls for an authored position or a played note. */
export function sourceStateCursor(events: SourceEvent[], declarations: Instrument[], applies: (event: SourceEvent) => boolean,
  applyInstrument: (element:Element, prior:Instrument) => Instrument, instrumentEvents: (value:Instrument) => MidiEvent[] = () => []) {
  const current = new Map(declarations.map(value => [value.id, value]));
  const controls: SourceEvent[] = [], routeOrigins = new Map<string,SourceEvent>();
  let sequence = 0, globalDynamic: { value: number; sequence: number } = { value: DEFAULT_SCORE_VELOCITY, sequence: -1 };
  const staffDynamics = new Map<number, { value: number; sequence: number }>();
  const applicable = events.filter(applies);
  let next = 0, work = 0;
  const consume = (event: SourceEvent): void => {
    if (event.instrumentPatch) {
      const id = event.instrumentPatch.getAttribute('id')!, prior = current.get(id);
      if (!prior) fail('A playback instrument change references an unknown instrument.');
      const value = applyInstrument(event.instrumentPatch, prior!); current.set(id, value);
      if (value.port !== prior!.port || value.channel !== prior!.channel || value.unpitched !== prior!.unpitched) routeOrigins.set(id,event);
      for (const midi of instrumentEvents(value)) controls.push({ ...event, event: midi, instrumentId: value.id });
    } else if (event.pedal) {
      for (const value of current.values()) {
        controls.push({ ...event, instrumentId: value.id, event: { type: 'controller', deltaTime: 0, channel: value.channel, controllerType: event.pedal.controller, value: event.pedal.value } });
      }
    } else if (event.dynamics !== undefined) {
      const state = { value: event.dynamics, sequence: sequence++ };
      if (event.staff === undefined) globalDynamic = state; else staffDynamics.set(event.staff, state);
    } else if (event.event) controls.push(event);
  };
  function* advance(position?:{at:Fraction;intervalIndex:number}): Generator<void> {
    while (next < applicable.length) {
      const event = applicable[next]!;
      if (position && (event.at.compare(position.at) > 0 || event.at.equals(position.at) && (event.intervalIndex ?? 0) > position.intervalIndex)) break;
      consume(event); next++;
      if (++work % 256 === 0) yield;
    }
  }
  function dynamicForStaff(staff: number) {
    const local = staffDynamics.get(staff);
    return local && local.sequence > globalDynamic.sequence ? local : globalDynamic;
  }
  function forNote(note:IndexedScoreNote): SourceNoteState {
    const id = !note.view.cue && child(note.element, 'instrument')?.getAttribute('id');
    if (!id && !note.view.cue && note.view.kind !== 'rest' && current.size > 1) fail('A part with multiple playback instruments requires explicit note instrument IDs.');
    const value = id ? current.get(id) : current.values().next().value;
    if (!value) fail('A note references an unknown playback instrument.');
    const dynamic = dynamicForStaff(note.view.staff);
    const routeOrigin = routeOrigins.get(value!.id);
    return { instrument: value!, velocity: dynamic.value, explicitVelocity: dynamic.sequence >= 0, ...(routeOrigin ? {routeOrigin} : {}) };
  }
  return {advance, forNote, dynamicForStaff, instruments:current, controls};
}

/** Each effective condition set walks the sorted source once. Notes, emitted controls and
 * jump snapshots share this resolved state rather than rescanning controls. */
export function* sourceTimelineSteps(events: SourceEvent[], notes: IndexedScoreNote[], declarations: Instrument[], applies: (event: SourceEvent) => boolean,
  applyInstrument: (element: Element, prior: Instrument) => Instrument, instrumentEvents: (value: Instrument) => MidiEvent[], notePosition: (note: IndexedScoreNote) => {at:Fraction;intervalIndex:number}, eventPosition: (event: SourceEvent) => PlaybackPoint,
  {includeControl,hidden}: {includeControl?:((event:SourceEvent)=>boolean)|undefined; hidden?:boolean} = {}): Generator<void, SourceTimeline> {
  const cursor = sourceStateCursor(events,declarations,applies,applyInstrument,instrumentEvents);
  const controls = cursor.controls, resolved = new Map<string,SourceNoteState>();
  const ordered = notes.map(note => ({note,...notePosition(note)})).sort((a,b) => a.at.compare(b.at) || a.intervalIndex-b.intervalIndex);
  let work = 0;
  for (const {note,at,intervalIndex} of ordered) {
    yield* cursor.advance({at,intervalIndex});
    try { resolved.set(note.view.id,cursor.forNote(note)); }
    catch (error) {
      if (!hidden || !(error instanceof ScoreError)) throw error;
      // Other written heads can still own a known MIDI destination.
    }
    if (++work % 256 === 0) yield;
  }
  yield* cursor.advance();
  // Histories retain the exact author point and source of each effective state change.
  const histories = new Map<string, { field: string; instrumentId: string; initial?: MidiEvent; values: { point: PlaybackPoint; event: MidiEvent; sourceControl: SourceEvent }[] }>();
  const add = (event: MidiEvent, instrumentId?: string, sourceControl?: SourceEvent) => {
    const field = midiStateField(event); if (!field || !instrumentId) return;
    const key = JSON.stringify([instrumentId, field]), history = histories.get(key) ?? { field, instrumentId, values: [] };
    if (sourceControl) history.values.push({ point: eventPosition(sourceControl), event, sourceControl }); else history.initial = event;
    histories.set(key, history);
  };
  for (const declaration of declarations) for (const event of instrumentEvents(declaration)) add(event, declaration.id);
  for (const value of controls) { if (value.event && (!includeControl || includeControl(value))) add(value.event, value.instrumentId, value); if (++work % 256 === 0) yield; }
  for (const history of histories.values()) history.values.sort((a, b) => comparePlaybackPoints(a.point, b.point));
  return { notes: resolved, controls, restore(point) {
    const result: { event: MidiEvent; instrumentId: string; sourceControl?: SourceEvent }[] = [];
    for (const { field, instrumentId, initial, values } of histories.values()) {
      let low = 0, high = values.length;
      while (low < high) { const middle = Math.floor((low + high) / 2); if (comparePlaybackPoints(values[middle]!.point, point) < 0) low = middle + 1; else high = middle; }
      const prior = values[low - 1];
      result.push({ event: prior?.event ?? initial ?? initialEvent(field), instrumentId, ...(prior ? { sourceControl: prior.sourceControl } : {}) });
    }
    return result;
  } };
}

/** Track boundaries do not isolate channel state. Shared routes must express
 * the same effective program and controllers at every playback time. */
export function* sharedChannelChecks(timed: TimedEvent[], declarations: Map<string, Instrument[]>, partLabel: (id: string) => string = id => id): Generator<void> {
  const owners = new Map<string, Set<string>>(), ports = new Map<string, number>();
  for (const [part, values] of declarations) {
    ports.set(part, values[0]!.port);
    for (const value of values) {
      const key = `${value.port}:${value.channel}`, parts = owners.get(key) ?? new Set<string>(); parts.add(JSON.stringify([part, value.id])); owners.set(key, parts);
    }
  }
  // Include routes introduced by explicit playback instrument changes.
  for (const value of timed) if ('channel' in value.event && value.instrumentId) {
    const key = `${value.port ?? ports.get(value.part)}:${value.event.channel}`, parts = owners.get(key) ?? new Set<string>(); parts.add(JSON.stringify([value.part, value.instrumentId])); owners.set(key, parts);
  }
  const shared = new Map([...owners].filter(([, parts]) => parts.size > 1));
  if (!shared.size) return;
  const states = new Map<string, Map<string, Map<string, number>>>();
  const events = timed.filter(value => value.event.type === 'programChange' || value.event.type === 'controller').sort((a, b) => a.at.compare(b.at) || (a.traversal ?? 0) - (b.traversal ?? 0) || (a.phase ?? 0) - (b.phase ?? 0));
  for (const [route, parts] of shared) states.set(route, new Map([...parts].map(part => [part, new Map([['program', 0], ['cc:0', 0], ['cc:32', 0], ['cc:7', 100], ['cc:10', 64], ['cc:64', 0], ['cc:66', 0], ['cc:67', 0]])])));
  let work = 0;
  for (let first = 0; first < events.length;) {
    let last = first;
    const changed = new Set<string>();
    const transitions = new Map<string, Map<string, Map<string, number[]>>>();
    while (last < events.length && events[last]!.at.equals(events[first]!.at) && (events[last]!.traversal ?? 0) === (events[first]!.traversal ?? 0) && (events[last]!.phase ?? 0) === (events[first]!.phase ?? 0)) {
      const value = events[last++]!, event = value.event;
      if (event.type !== 'programChange' && event.type !== 'controller') continue;
      const route = `${value.port ?? ports.get(value.part)}:${event.channel}`, parts = states.get(route);
      if (parts) {
        const owner = JSON.stringify([value.part, value.instrumentId]);
        const field = event.type === 'programChange' ? 'program' : `cc:${event.controllerType}`, amount = event.type === 'programChange' ? event.programNumber : event.value;
        let fields = transitions.get(route); if (!fields) { fields = new Map(); transitions.set(route, fields); }
        let paths = fields.get(field);
        if (!paths) { paths = new Map([...parts].map(([part, state]) => [part, [state.get(field) ?? 0]])); fields.set(field, paths); }
        const path = paths.get(owner)!; if (path.at(-1) !== amount) path.push(amount);
        parts.get(owner)!.set(field, amount); changed.add(route);
      }
      if (++work % 256 === 0) yield;
    }
    for (const route of changed) {
      for (const paths of transitions.get(route)!.values()) {
        const signatures = new Set([...paths.values()].map(path => JSON.stringify(path)));
        if (signatures.size > 1) throw new ScoreError('unsupported-musicxml', uiMessage('Parts {parts} have conflicting shared MIDI channel state transitions on port {port}, channel {channel}, at beat {beat}.', {
          parts: [...new Set([...paths.keys()].map(owner => { const [part, instrument] = JSON.parse(owner) as [string, string]; return `${partLabel(part)} (${part}, ${instrument})`; }))].join(', '),
          port: Number(route.split(':')[0]) + 1, channel: Number(route.split(':')[1]) + 1, beat: events[first]!.at.toFraction(),
        }));
      }
      const parts = [...states.get(route)!.values()], reference = parts[0]!;
      if (parts.slice(1).some(state => new Set([...reference.keys(), ...state.keys()]).size !== reference.size || [...reference].some(([key, value]) => state.get(key) !== value))) fail('Playback instruments sharing a MIDI routing have conflicting shared MIDI channel state.');
    }
    first = last;
  }
}
