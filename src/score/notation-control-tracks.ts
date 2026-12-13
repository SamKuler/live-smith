import { Validator } from '@cfworker/json-schema';
import type { Element } from '@xmldom/xmldom';
import { MAX_STANDARD_MIDI_EVENTS } from '../attachments/midi-limits.js';
import { indexMusicXml } from './index.js';
import { measureTimeline } from './measure-timeline.js';
import { NOTATION_CONTROL_TRACKS_SCHEMA } from './midi-control-schema.js';
import { NOTATION_CONTROL_PPQ, type ScoreControlTrack } from './midi-control-types.js';
import { automaticMidiChannel } from './mixed-part-route.js';
import { instrumentPort, partInstrumentDefinitions, playbackInteger } from './playback-instruments.js';
import { ScoreError, type ScoreDocument } from './types.js';
import { child, childElements, childText, parseMusicXml } from './xml.js';

type Index = ReturnType<typeof indexMusicXml>;
type Route = { port: number; instrumentId: string };
const validator = new Validator(NOTATION_CONTROL_TRACKS_SCHEMA);

export function hasNotationControlTracks(groups: ScoreDocument['groups']) {
  return groups.every(group => group.routing === 'part');
}

function partRoutes(part: Element) {
  const port = instrumentPort(part), used = new Set<string>(), routes = new Map<number, Route>();
  const definitions = partInstrumentDefinitions(part).map(element => {
    const value = childText(element, 'midi-channel');
    const channel = value === undefined ? undefined : playbackInteger(Number(value), 1, 16, 'MIDI channel') - 1;
    if (channel !== undefined) used.add(port + ':' + channel);
    return { instrumentId: element.getAttribute('id') ?? part.getAttribute('id')!, channel };
  });
  for (const definition of definitions) {
    const channel = definition.channel ?? automaticMidiChannel(port, used);
    if (channel === undefined) continue;
    used.add(port + ':' + channel);
    // A drum kit shares a single receiver across its key declarations.
    if (!routes.has(channel + 1)) routes.set(channel + 1, { port, instrumentId: definition.instrumentId });
  }
  return routes;
}

/** Local channel numbers stay independent of other parts and the export layout. */
export function notationControlRoutes(partList: Element) {
  const parts = new Map<string, Map<number, Route>>();
  for (const part of childElements(partList, 'score-part')) {
    try { parts.set(part.getAttribute('id')!, partRoutes(part)); }
    catch (error) {
      // An unsupported device or channel in one part leaves other parts available.
      if (!(error instanceof ScoreError) || error.code !== 'unsupported-musicxml') throw error;
    }
  }
  return parts;
}

function routesFor(root: Element, index?: Index) {
  const routes = notationControlRoutes(child(root, 'part-list')!);
  // Every control needs a written measure to locate its playback visits.
  if (index) for (const part of index.view.parts) if (!part.measures.length) routes.delete(part.id);
  return routes;
}

function notationEndTick(index: Index) {
  return measureTimeline(index).scoreEnd.mul(NOTATION_CONTROL_PPQ).floor().valueOf();
}

function readLayout(xml: string) {
  const parsed = parseMusicXml(xml), index = indexMusicXml(parsed);
  const routes = routesFor(parsed.documentElement!, index);
  const parts = index.view.parts.filter(part => routes.has(part.id)).map(({ id, name }) => ({ id, name }));
  return { xml, parts, routes, endTick: notationEndTick(index) };
}

// Keep the compact track list for menu, filters and edits without retaining the XML tree.
const layouts = new WeakMap<ScoreDocument, ReturnType<typeof readLayout>>();
export function notationControlLayout(document: ScoreDocument) {
  const cached = layouts.get(document);
  if (cached?.xml === document.xml) return cached;
  const layout = readLayout(document.xml);
  layouts.set(document, layout);
  return layout;
}

/** The snapshot has already taken a private JSON copy of the input. */
export function snapshotControlTracks(value: unknown, index: Index, groups: ScoreDocument['groups'], root: Element): ScoreControlTrack[] | undefined {
  if (value === undefined) return;
  const invalid = () => new ScoreError('invalid-edit', 'Invalid score document: invalid MIDI control tracks.');
  if (!hasNotationControlTracks(groups) || !validator.validate(value).valid) throw invalid();
  const tracks = value as ScoreControlTrack[], routes = routesFor(root, index), end = notationEndTick(index);
  const ids = new Set<string>();
  for (const track of tracks) {
    const channels = routes.get(track.partId);
    if (!channels || ids.size + track.events.length > MAX_STANDARD_MIDI_EVENTS) throw invalid();
    routes.delete(track.partId);
    let last = 0;
    for (const event of track.events) {
      if (ids.has(event.eventId) || !channels.has(event.channel) || event.tick < last || event.tick > end) throw invalid();
      ids.add(event.eventId);
      last = event.tick;
    }
  }
  return tracks;
}

/** Preserve instrument identity if an added declaration claims an automatic channel. */
export function reconcileControlTracks(previous: ScoreDocument, next: ScoreDocument, nextIndex?: Index) {
  if (!next.controlTracks || previous.xml === next.xml) return;
  const before = routesFor(parseMusicXml(previous.xml).documentElement!);
  const after = routesFor(nextIndex?.measures[0]?.element.ownerDocument!.documentElement ?? parseMusicXml(next.xml).documentElement!);
  const removed = () => new ScoreError('invalid-edit', 'This change would remove the instrument used by a MIDI control event.');
  next.controlTracks = next.controlTracks.map(track => {
    const oldRoutes = before.get(track.partId)!, routes = after.get(track.partId);
    if (!routes) throw removed();
    const channels = new Map([...routes].map(([channel, route]) => [route.instrumentId, channel]));
    const events = track.events.map(event => {
      const original = oldRoutes.get(event.channel)!;
      // An implicit part instrument gains a declaration on first use and can return to the implicit route.
      const channel = channels.get(original.instrumentId) ?? (original.instrumentId === track.partId
        ? routes.keys().next().value : oldRoutes.size === 1 ? channels.get(track.partId) : undefined);
      if (channel === undefined) throw removed();
      return event.channel === channel ? event : { ...event, channel };
    });
    return events.every((event, i) => event === track.events[i]) ? track : { ...track, events };
  });
}
