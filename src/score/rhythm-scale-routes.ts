import Fraction from 'fraction.js';
import type { MeasureTimeline } from './measure-timeline.js';
import { playbackContains, type PlaybackItinerary } from './playback-traversal.js';
import { occurrenceEdges, playbackContext, playbackHasTail, playbackNoteOccurrences, type PlaybackRun } from './playback-clock.js';
import { playbackPasses } from './global-controls.js';
import { hasDeclaredInstrumentControl } from './midi-export.js';
import { projectsInstrumentField, soundingPlaybackPoints } from './playback-control-specs.js';
import { joinPlaybackTies } from './playback-ties.js';
import { tieNumber } from './ties.js';
import { writtenNoteBeat } from './section-note-beats.js';
import { recordedVisitVelocities, scopedNoteStates } from './note-playback-controls.js';
import { playbackNoteContext, hasPlaybackPitch } from './playback-note.js';
import { child, childElements, childText } from './xml.js';
import type { indexMusicXml, IndexedScoreNote } from './index.js';
import { boundPartChannels, declaredDevicePorts, instrumentDevicePorts, logicalPartChannels, partInstruments, routedInstrument } from './playback-instruments.js';
import { clipNoteInterval, type ClipPlaybackExpression } from './clip-midi-export.js';
import { clipRational } from './clip-time.js';
import { readNotePlayback } from './note-playback.js';
import { recordedVisitPlays, sourceNoteProjector } from './source-playback.js';
import { makeTimeClock } from './midi-export-grace.js';
import { eventPorts, performanceNotes } from './midi-performance.js';
import { playbackBindingMembers, playbackBindingKey, playbackControlMembers, receivesPlaybackControl, type PlaybackBinding, type PlaybackControlScope } from './playback-bindings.js';
import { activeDefaultClipGroups, mixedPartRoutes, mixedRouteAllocation, reservePartRecordings, type PlaybackRoute } from './mixed-part-route.js';
import { finishPlayback } from './finish-playback.js';
import { ScoreError, type ClipScoreSource, type ScoreDocument, type ScorePerformanceGroup } from './types.js';

export interface RoutedPeer { route: PlaybackRoute; noteIds: string[] }
export type RoutingSnapshot = () => Pick<ScoreDocument, 'groups' | 'bindings'>;

/** Read receiving tracks and first-use channel reservations without projecting unrelated MIDI expressions. */
export function rhythmRouteTable(index: ReturnType<typeof indexMusicXml>, groups: readonly ScorePerformanceGroup[], defaults: ReadonlyMap<string, string>,
  auto: boolean, current: RoutingSnapshot | undefined, clock: MeasureTimeline, path: PlaybackItinerary, runs: PlaybackRun[]) {
  const first = index.measures[0]!.element;
  const list = childElements(first.ownerDocument!.documentElement!, 'part-list')[0]!;
  const declarations = new Map(childElements(list, 'score-part').map(part => [part.getAttribute('id')!, part]));
  const channels = boundPartChannels(groups);
  const devices = new Map<string, ReturnType<typeof declaredDevicePorts>>();
  function ports(partId: string, id: string | null) {
    let assignments = devices.get(partId);
    if (!assignments) {
      assignments = declaredDevicePorts(declarations.get(partId)!);
      devices.set(partId, assignments);
    }
    return instrumentDevicePorts(assignments, id);
  }
  function declared(partId: string, id?: string) {
    const part = declarations.get(partId)!, defs = childElements(part, 'midi-instrument');
    if (!id && defs.length > 1) return;
    const wanted = id ?? defs[0]?.getAttribute('id') ?? partId;
    return partInstruments(part, logicalPartChannels(part, channels.get(partId)), routedInstrument,
      new Set([wanted]), instrumentId => ports(partId, instrumentId)[0]!)[0];
  }
  if (!auto || !current) {
    const { partRoute, boundPartRoute } = mixedPartRoutes(groups, defaults, () => undefined, (part, id, resolved) => {
      const instrument = resolved ?? declared(part, id)!;
      return { owner: 'xml:' + part, track: 'xml:' + part, port: instrument.port, channel: instrument.channel };
    }, declared);
    return {
      partRoute, recorded: (_id: string, routed: boolean, notes: readonly IndexedScoreNote[], at: Fraction, raw: PlaybackRoute | undefined) =>
        routed ? boundPartRoute(notes, at).route : raw!, peers: new Map<string, RoutedPeer>()
    };
  }
  const snapshot = current(), bindings = playbackBindingMembers(snapshot.bindings, index);
  const addressed = new Map(snapshot.bindings.map(b => [b.noteId, playbackBindingKey(b.source.groupId, b.source.sourceId)]));
  // Reserve addresses from playing fragments. Selected sources and peers whose address changes
  // resolve their complete binding in rhythmVisits.
  function routingMembersFor(key: string) {
    return bindings.get(key)!.notes.filter(note => !note.alternate && !note.view.cue);
  }
  function routingMembers(groupId: string, sourceId: string) {
    return routingMembersFor(playbackBindingKey(groupId, sourceId));
  }
  const used = new Set<string>(), fixed = new Set<string>();
  function reserve(partId: string, id: string | null, channel: number) {
    for (const port of ports(partId, id)) fixed.add(port + ':' + channel);
  }
  const receiving = new Set<string>(), clipRows = new Map<string, ClipScoreSource[]>();
  const writtenControls = index.measures.flatMap(measure => measure.entries.flatMap(entry =>
    soundingPlaybackPoints(measure, entry, clock).flatMap(point =>
      point.specs.instruments.length || point.specs.pedals.length || point.sound?.hasAttribute('dynamics') ? [{ measure, ...point }] : [])));
  const playbackBindings = new Map<string, PlaybackBinding>();
  for (const key of bindings.keys()) {
    const notes = routingMembersFor(key);
    if (notes.length) playbackBindings.set(key, { notes, cue: false, alternate: false });
  }
  const visits = playbackNoteOccurrences(index, clock, path, [...playbackBindings.values()].flatMap(binding => binding.notes));
  const expressions = recordedVisitVelocities(index, clock, path, runs, visits);
  const projectNote = sourceNoteProjector({ clock, itinerary: path, runs, expressions, mapTime: makeTimeClock([]) });
  let extentWork = 0;
  function reserveRecording(key: string, interval: () => { start: Fraction; end: Fraction }, recorded: ClipPlaybackExpression = {}) {
    const binding = playbackBindings.get(key);
    if (!binding) return false;
    const {start, end} = interval();
    const plays = runs.some((_, traversal) => {
      if (++extentWork > 400000) throw new ScoreError('unsupported-musicxml', 'Playback state resolution exceeds the 400000-step MIDI processing budget.');
      return recordedVisitPlays(projectNote(binding, start, end, traversal), recorded);
    });
    if (plays) receiving.add(key);
    return plays;
  }
  for (const group of snapshot.groups) {
    if (group.kind === 'clip') {
      const origin = clipRational(group.sourceOrigin);
      const rows = group.sources.filter(source => routingMembers(group.id, source.id).length);
      for (const source of rows) reserveRecording(playbackBindingKey(group.id, source.id), () => clipNoteInterval(source, origin), source);
      clipRows.set(group.id, rows);
    } else {
      const ppq = group.performance.ticksPerQuarterNote, excluded = new Set<string>();
      for (const note of performanceNotes(group.performance)) {
        const key = playbackBindingKey(group.id, note.id);
        if (bindings.has(key) && !reserveRecording(key, () => ({ start: new Fraction(note.startTick, ppq), end: new Fraction(note.endTick, ppq) }))) {
          excluded.add(note.onEventId); excluded.add(note.offEventId);
        }
      }
      if (group.routing) continue;
      for (const track of group.performance.tracks) {
        const ports = eventPorts(track.events);
        for (const event of track.events) if (event.kind === 'channel' && !excluded.has(event.id))
          used.add(ports.get(event.id) + ':' + (event.status & 15));
      }
    }
  }
  const independentControls: PlaybackControlScope[] = [];
  const explicitByPart = new Map<string, Map<string, number>>();
  for (const [partId, part] of declarations) {
    const explicit = new Map<string, number>();
    for (const def of childElements(part, 'midi-instrument')) {
      const instrumentId = def.getAttribute('id')!, controls = hasDeclaredInstrumentControl(def);
      if (controls) independentControls.push({ partId, instrumentId });
      const channel = childText(def, 'midi-channel');
      if (channel === undefined) continue;
      const address = Number(channel) - 1;
      explicit.set(instrumentId, address);
      if (controls) reserve(partId, instrumentId, address);
    }
    if (explicit.size) explicitByPart.set(partId, explicit);
  }
  for (const key of receiving) for (const note of routingMembersFor(key)) {
    const explicit = explicitByPart.get(note.view.partId), id = child(note.element, 'instrument')?.getAttribute('id');
    const definitions = childElements(note.partDeclaration, 'midi-instrument');
    const instrumentId = id ?? (definitions.length === 1 ? definitions[0]!.getAttribute('id')! : '');
    const channel = explicit?.get(instrumentId);
    if (channel !== undefined) reserve(note.view.partId, instrumentId, channel);
  }

  // Explicit channel changes carry MIDI state; initial channel declarations need a playing note or independent control.
  const changed = new Map<string, Set<string>>();
  for (const {measure, at, sound, direction, pass, specs} of writtenControls) {
    const patches = specs.instruments.filter(patch => projectsInstrumentField(patch));
    if (!patches.length && !specs.pedals.length) continue;
    const sourceBeat = clock.at(measure, at), point = path.point(measure, sourceBeat, direction ?? sound);
    const applies = playbackPasses(pass, false);
    const played = runs.some(run =>
      (playbackContains(run, point) || playbackHasTail(path, run) && sourceBeat.compare(run.end) >= 0) &&
      path.applies(applies, point, playbackContext(run, point)));
    const explicit = explicitByPart.get(measure.partId), staffText = direction && childText(direction, 'staff');
    const control = { partId: measure.partId, staff: staffText ? Number(staffText) : undefined };
    for (const patch of patches) {
      const id = patch.getAttribute('id')!, raw = childText(patch, 'midi-channel');
      if (raw !== undefined) {
        const ids = changed.get(measure.partId) ?? new Set<string>();
        changed.set(measure.partId, ids); ids.add(id);
      }
      const channel = raw === undefined ? explicit?.get(id) : Number(raw) - 1;
      if (played) {
        independentControls.push({ partId: control.partId, instrumentId: id });
        if (channel !== undefined) reserve(measure.partId, id, channel);
      }
    }
    if (played && specs.pedals.length) {
      independentControls.push(control);
      if (explicit) for (const [id, channel] of explicit) reserve(measure.partId, id, channel);
    }
  }

  const candidates = [...index.notes.values()].filter(note => {
    if (addressed.has(note.view.id) || note.alternate || !hasPlaybackPitch(note)) return false;
    const part = note.view.partId, id = child(note.element, 'instrument')?.getAttribute('id');
    const base = explicitByPart.get(part), patches = changed.get(part);
    return id ? base?.has(id) || patches?.has(id) : base?.size || patches?.size;
  });
  if (candidates.length) {
    const visits = playbackNoteOccurrences(index, clock, path, candidates), states = scopedNoteStates(index, clock, path, runs, visits, groups, 0);
    const timed = visits.flatMap(visit => {
      const {source, runIndex} = visit, run = runs[runIndex]!;
      const {instrument, velocity, pitch} = playbackNoteContext(source, states.get(visit)!);
      if (!velocity || pitch === undefined) return [];
      const {attack, release, ...ties} = occurrenceEdges(source, writtenNoteBeat(clock, source), run, runIndex, playbackHasTail(path, run), false);
      return [{...visit, ...ties, start: visit.start.add(attack), end: visit.end.add(release), instrument, pitch}];
    });
    const joined = joinPlaybackTies(timed, (note, edge) => JSON.stringify([note.part, note.source.view.voice, tieNumber(note.source, edge),
      note.instrument.port, note.instrument.channel, note.pitch, note.runIndex]), () => {}, undefined, () => {});
    for (const {source, instrument} of joined)
      if (instrument.explicit && !readNotePlayback(source.element).muted) reserve(source.view.partId, instrument.id, instrument.channel);
  }
  let controlMembers: ReturnType<typeof playbackControlMembers> | undefined;
  const activeClip = finishPlayback(activeDefaultClipGroups(snapshot.groups, id => clipRows.get(id)!,
    (id, sourceId) => receiving.has(playbackBindingKey(id, sourceId)), independentControls, (id, control) => {
      controlMembers ??= playbackControlMembers(snapshot.bindings, index.notes);
      return controlMembers(id, control.partId)?.some(({note}) => !note.view.cue && receivesPlaybackControl(note, control)) === true;
    }));
  const allocation = mixedRouteAllocation(snapshot.groups, defaults, used, fixed, id => activeClip.has(id), declared);
  const peers = reservePartRecordings(snapshot.groups, (group, id) =>
    receiving.has(playbackBindingKey(group, id)) ? routingMembers(group, id) : undefined, allocation.boundPartRoute, true);
  const receivers = new Map([...peers].map(([id, value]) => [id, { route: value.route, noteIds: bindings.get(id)!.notes.map(n => n.view.id) }]));
  for (const group of snapshot.groups) {
    const route = allocation.clipRoutes.get(group.id);
    if (group.kind !== 'clip' || !route) continue;
    for (const source of group.sources) {
      const key = playbackBindingKey(group.id, source.id);
      if (receiving.has(key)) receivers.set(key, { route, noteIds: bindings.get(key)!.notes.map(n => n.view.id) });
    }
  }
  return {
    partRoute: allocation.partRoute, recorded: (id: string, routed: boolean, notes: readonly IndexedScoreNote[], _at: Fraction, raw: PlaybackRoute | undefined) =>
      routed ? peers.get(addressed.get(notes[0]!.view.id)!)!.route : raw ?? allocation.clipRoutes.get(id)!,
    peers: receivers
  };
}
