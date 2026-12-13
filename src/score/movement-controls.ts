import { randomUUID } from 'node:crypto';
import Fraction from 'fraction.js';
import { indexMusicXml } from './index.js';
import { measureTimeline } from './measure-timeline.js';
import { authoredStateField, controllerCommand, initialControllerValue, MidiChannelState, notationMidiEvent } from './midi-channel-state.js';
import { NOTATION_CONTROL_PPQ, type ScoreControlTrack, type ScoreMidiControl } from './midi-control-types.js';
import { notationControlRoutes } from './notation-control-tracks.js';
import { pedalMidiValue, projectsInstrumentField } from './playback-control-specs.js';
import { instrument, partInstrumentDefinitions } from './playback-instruments.js';
import { ScoreError, type ScoreDocument } from './types.js';
import { controlOrder, writtenControls } from './written-window-state.js';
import { child, childElements, parseMusicXml } from './xml.js';

type Point = ScoreControlTrack['events'][number];
type State = MidiChannelState<ScoreMidiControl>;
const cc = (controller: number, value: number): ScoreMidiControl => ({ kind: 'cc', controller, value });
const field = (control: ScoreMidiControl) => authoredStateField(notationMidiEvent(control, 0));
const holdsNotes = (control: ScoreMidiControl) =>
  control.kind === 'cc' && (control.controller === 64 || control.controller === 66) && control.value >= 64;
const newId = () => 'control-' + randomUUID();

function exactTick(ticks: Fraction) {
  if (!ticks.divisible(1) || !Number.isSafeInteger(ticks.valueOf()))
    throw new ScoreError('invalid-edit', 'Choose a movement boundary on the MIDI control grid (960 ticks per quarter note).');
  return ticks.valueOf();
}

const byChannel = (points: Point[]) => Map.groupBy(points, point => point.channel);

/** Compare the state already supplied by MusicXML with the same receiver including the manual track. */
function boundary(score: ScoreDocument, at: Fraction, end = at) {
  const xml = parseMusicXml(score.xml), index = indexMusicXml(xml), clock = measureTimeline(index);
  const list = child(xml.documentElement!, 'part-list')!, routes = notationControlRoutes(list);
  const parts = new Map(childElements(list, 'score-part').map(part => [part.getAttribute('id'), part]));
  const changes = Map.groupBy(writtenControls(index.measures, clock)
    .filter(point => !point.alternate && point.at.compare(end) <= 0 && (point.specs.instruments.length || point.specs.pedals.length))
    .sort(controlOrder), point => point.measure.partId);

  function states(partId: string, channel: number, history: Point[], joinTick?: Fraction) {
    const route = routes.get(partId)!.get(channel)!;
    const definition = partInstrumentDefinitions(parts.get(partId)!).find(element => (element.getAttribute('id') ?? partId) === route.instrumentId)!;
    let voice = instrument(definition, {id: route.instrumentId, channel: channel - 1, port: route.port, explicit: false, program: 0}, true);
    const written = new MidiChannelState<ScoreMidiControl>(), manual = new MidiChannelState<ScoreMidiControl>();
    function send(control: ScoreMidiControl) {
      const event = notationMidiEvent(control, channel - 1);
      written.writeAuthored(event, control);
      manual.writeAuthored(event, control);
    }
    function patch(element?: typeof definition) {
      const sends = (name: string) => !element || projectsInstrumentField(element, name);
      if (voice.bank !== undefined && sends('midi-bank')) {
        send(cc(0, voice.bank >> 7));
        send(cc(32, voice.bank & 127));
      }
      if (sends('midi-program')) send({kind:'program-change', value:voice.program});
      if (voice.volume !== undefined && sends('volume')) send(cc(7, voice.volume));
      if (voice.pan !== undefined && sends('pan')) send(cc(10, voice.pan));
    }
    patch();
    let i = 0;
    function advance(until: number) {
      while (i < history.length && history[i]!.tick < until) {
        const { control } = history[i++]!;
        if (control.kind === 'cc' && controllerCommand(control.controller, true))
          throw new ScoreError('invalid-edit', 'The movement boundary cannot restore MIDI parameter or channel-mode commands.');
        manual.writeAuthored(notationMidiEvent(control, channel - 1), control);
      }
    }
    // At a join the left endpoint remains editable at the seam. It plays after the incoming XML.
    if (joinTick) advance(joinTick.ceil().valueOf());
    for (const change of changes.get(partId) ?? []) {
      if (change.at.compare(at) > 0) break;
      if (!joinTick) advance(change.at.mul(NOTATION_CONTROL_PPQ).ceil().valueOf());
      for (const element of change.specs.instruments) if (element.getAttribute('id') === route.instrumentId) {
        voice = instrument(element, voice, true);
        patch(element);
      }
      for (const pedal of change.specs.pedals) send(cc(pedal.controller, pedalMidiValue(pedal.value)));
    }
    advance(Infinity);
    return joinTick ? {from:manual, to:written} : {from:written, to:manual};
  }
  // A later written pedal owns its own release in the excerpt.
  function writtenPedalAfter(partId: string, controller: number, tick: number) {
    const last = at.add(new Fraction(tick, NOTATION_CONTROL_PPQ));
    return changes.get(partId)?.some(change => change.at.compare(last) > 0 && change.at.compare(end) < 0 &&
      change.specs.pedals.some(pedal => pedal.controller === controller));
  }
  return { end:clock.scoreEnd, states, writtenPedalAfter };
}

/** A Program Change commits the pending bank. A bank write later on the same tick affects only the next program. */
function transition(from: State, to: State, opening: Point[], history: Point[]) {
  const immediate = new Map<number,ScoreMidiControl>();
  for (const {control} of opening) {
    const key = field(control);
    if ((key === 0 || key === 32) && immediate.has(0xc0)) continue;
    if (!immediate.has(key)) immediate.set(key, control);
  }
  const result: ScoreMidiControl[] = [];
  const program = !immediate.has(0xc0) && from.activePatch !== to.activePatch;
  const bank = to.bankAtProgram();
  function select(active: boolean) {
    for (const {field:key, amount, pending} of bank) {
      if (!active && immediate.has(key)) continue;
      const value = active ? amount : pending?.value ?? 0;
      if ((from.latestPoint(key)?.value ?? 0) !== value) {
        const control = cc(key, value);
        result.push(control);
        from.writeAuthored(notationMidiEvent(control, 0), control);
      }
    }
  }
  if (program) {
    select(true);
    result.push(to.program!);
  }
  select(false);
  const fields = new Set([...from.controls(false), ...to.controls(false)].map(field));
  for (const key of fields) {
    if (key === 0 || key === 32 || key === 0xc0) continue;
    let before = from.latestPoint(key);
    const after = to.latestPoint(key), first = immediate.get(key);
    if (before && holdsNotes(before) && (!first || holdsNotes(first))) {
      const last = history.findLast(point => field(point.control) === key);
      if (last && holdsNotes(last.control)) {
        result.push(cc(key, 0));
        before = undefined;
      }
    }
    if (first) continue;
    const initial = initialControllerValue(key);
    if ((before?.value ?? initial) !== (after?.value ?? initial))
      result.push(after ?? (key === 0xe0 ? {kind:'pitch-bend',value:0} : cc(key, initial)));
  }
  return result;
}

function entry(context: ReturnType<typeof boundary>, partId: string, history: Point[], present: Point[], joinTick?: Fraction) {
  const events: Point[] = [];
  const opening = byChannel(present.filter(point => point.tick === 0));
  for (const [channel, points] of byChannel(history)) {
    const {from, to} = context.states(partId, channel, points, joinTick);
    for (const control of transition(from, to, opening.get(channel) ?? [], joinTick ? points : []))
      events.push({eventId:newId(), tick:joinTick ? exactTick(joinTick) : 0, channel, control:{...control}});
  }
  return events;
}

export function extractMovementControls(score: ScoreDocument, start: Fraction, end: Fraction): ScoreControlTrack[] | undefined {
  if (!score.controlTracks) return;
  const context = boundary(score, start, end), naturalEnd = context.end.equals(end);
  const origin = start.mul(NOTATION_CONTROL_PPQ), first = origin.ceil().valueOf();
  const stop = end.mul(NOTATION_CONTROL_PPQ).ceil().valueOf();
  const tracks: ScoreControlTrack[] = [];
  for (const track of score.controlTracks) {
    const prior: Point[] = [], present: Point[] = [];
    for (const point of track.events) {
      if (point.tick < first) prior.push(point);
      else if (point.tick < stop || naturalEnd)
        present.push({...point, tick:point.tick - exactTick(origin), control:{...point.control}});
      else break;
    }
    const events = entry(context, track.partId, prior, present).concat(present);
    if (!naturalEnd) for (const [channel, points] of byChannel(events)) {
      for (const controller of [64,66]) {
        const last = points.findLast(point => field(point.control) === controller);
        if (last && holdsNotes(last.control) && !context.writtenPedalAfter(track.partId, controller, last.tick))
          events.push({eventId:newId(), tick:exactTick(end.sub(start).mul(NOTATION_CONTROL_PPQ)), channel, control:cc(controller, 0)});
      }
    }
    if (events.length) tracks.push({partId:track.partId, events});
  }
  return tracks.length ? tracks : undefined;
}

export function joinMovementControls(left: ScoreDocument, right: ScoreDocument, offset: Fraction, partIds: Map<string,string>): ScoreControlTrack[] | undefined {
  if (!left.controlTracks && !right.controlTracks) return;
  const position = offset.mul(NOTATION_CONTROL_PPQ), ids = new Set<string>();
  const prior = new Map(left.controlTracks?.map(track => [track.partId, track.events]));
  const next = new Map(right.controlTracks?.map(track => [track.partId, track.events]));
  const context = left.controlTracks && boundary(right, new Fraction(0));
  const tracks: ScoreControlTrack[] = [];
  for (const points of prior.values()) for (const point of points) ids.add(point.eventId);
  for (const [rightId, partId] of partIds) {
    const history = prior.get(partId) ?? [], present = next.get(rightId) ?? [];
    const events = history.map(point => ({...point, control:{...point.control}}));
    if (context) events.push(...entry(context, rightId, history, present, position));
    for (const point of present) events.push({...point, eventId:ids.has(point.eventId) ? newId() : point.eventId,
      tick:exactTick(position.add(point.tick)), control:{...point.control}});
    if (events.length) tracks.push({partId, events});
  }
  return tracks.length ? tracks : undefined;
}
