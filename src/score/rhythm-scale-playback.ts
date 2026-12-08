import { hasNativeInstrumentRoute } from './native-instrument-route.js';
import Fraction from 'fraction.js';
import { rhythmPositionError } from './position-label.js';
import type { indexMusicXml, IndexedScoreNote } from './index.js';
import { measureTimeline } from './measure-timeline.js';
import { graceGroupTiming, graceTimingGroups, makeTimeClock, makeTimeInsertions } from './midi-export-grace.js';
import { playbackBinding, type PlaybackBinding } from './playback-bindings.js';
import { offsetPlaybackNote, occurrenceEdges, playbackHasTail, playbackNoteOccurrences, playbackRuns } from './playback-clock.js';
import { playbackFine } from './playback-fine.js';
import { hasPlaybackPitch, isSoundingPlaybackNote, playbackNoteContext, readPlaybackExpression } from './playback-note.js';
import { joinPlaybackTies } from './playback-ties.js';
import { playbackItinerary } from './playback-traversal.js';
import type { Change, PlannedNote } from './rhythm-edit.js';
import { writtenNoteBeat } from './section-note-beats.js';
import { recordedNotePlayback, sourceNoteProjector, type XmlPlayback } from './source-playback.js';
import { scopedNoteStates } from './note-playback-controls.js';
import { rhythmRouteTable, type RoutingSnapshot, type RoutedPeer } from './rhythm-scale-routes.js';
import type { PlaybackRoute } from './mixed-part-route.js';
import type { RecordedPlayback } from './source-sync.js';
import { tieNumber } from './ties.js';
import type { ScorePerformanceGroup } from './types.js';
import { child } from './xml.js';

type Index = ReturnType<typeof indexMusicXml>;
type ReadRecording = (id: string) => RecordedPlayback | undefined;
type RhythmMembers = ReadonlyMap<string, readonly string[]>;
interface Visits { timing: string[]; routes: string[] }

/** Project the selected source identities at their current recorded endpoints and notation state. */
function rhythmVisits(index: Index, members: RhythmMembers, readRecording: ReadRecording | undefined,
  groups: readonly ScorePerformanceGroup[], defaults: ReadonlyMap<string, string>, current: RoutingSnapshot | undefined, validate: boolean,
  previousRoutes?: ReadonlyMap<string, PlaybackRoute>) {
  const result = new Map<string, Visits>();
  const owners = new Map<string, string>(), lanes = new Set<string>();
  const lane = (note: IndexedScoreNote) => JSON.stringify([note.view.partId, note.view.staff, note.view.voice]);
  const recorded = new Map<string, { binding: PlaybackBinding; note: RecordedPlayback['note']; groupId: string }>();
  const spans = new Map<string, { start: Fraction; duration: Fraction }>();
  const clock = measureTimeline(index);
  for (const [change, ids] of members) {
    const notes = ids.map(id => index.notes.get(id)!).sort((a, b) => new Fraction(a.view.at).compare(b.view.at));
    const first = notes[0]!, last = notes.at(-1)!;
    if (!notes.some(note => hasPlaybackPitch(note) && !note.alternate)) continue;
    const raw = readRecording?.(first.view.id);
    if (raw) {
      const binding = playbackBinding(notes, raw.sourceId ?? first.view.id);
      if (binding.alternate || binding.cue) continue;
      recorded.set(change, { binding, note: raw.note, groupId: raw.groupId });
    }
    const start = writtenNoteBeat(clock, first);
    spans.set(change, { start, duration: writtenNoteBeat(clock, last).add(last.view.duration).sub(start) });
    for (const note of notes) if (hasPlaybackPitch(note) && !note.alternate) {
      owners.set(note.view.id, change); lanes.add(lane(note));
    }
  }
  if (!owners.size) return { result, peers: new Map<string, RoutedPeer>() };
  const path = playbackItinerary(clock), runs = playbackRuns(path), fine = playbackFine(index, clock, path, runs.at(-1));
  const notes = [...index.notes.values()];
  const graceLanes = new Set(notes.filter(n => n.view.grace && !n.view.cue && !n.alternate && lanes.has(lane(n))).map(lane));
  const relevant = notes.filter(n => owners.has(n.view.id) || !n.alternate && (graceLanes.has(lane(n)) ||
    n.view.grace && !n.view.cue && child(n.element, 'grace')?.hasAttribute('make-time')));
  const occurrences = playbackNoteOccurrences(index, clock, path, relevant);
  const starts = new Set<string>(), ends = new Set<string>();
  const key = (note: IndexedScoreNote, at: Fraction) => JSON.stringify([lane(note), at.toFraction()]);
  for (const visit of occurrences) if (owners.has(visit.source.view.id)) {
    starts.add(key(visit.source, visit.start)); ends.add(key(visit.source, visit.end));
  }
  for (const group of graceTimingGroups(occurrences)) {
    const { source, start } = group[0]!, at = key(source, start);
    if (!starts.has(at) && !ends.has(at)) continue;
    const { make, before, after } = graceGroupTiming(group);
    if (starts.has(at) && (!!make || !!after || !before) || ends.has(at) && !!before)
      rhythmPositionError(index, source, 'Resolve the attached grace notes in {part}, staff {staff}, voice {voice}, {position}.');
  }
  const mapTime = makeTimeClock(makeTimeInsertions(occurrences));

  const selected = occurrences.filter(v => owners.has(v.source.view.id));
  const states = scopedNoteStates(index, clock, path, runs, selected, groups);
  const groupById = new Map(groups.map(g => [g.id, g]));
  const auto = groups.length > 0 && [...spans.keys()].some(change => {
    if (hasNativeInstrumentRoute(index.notes.get(change)!.element)) return true;
    const capture = recorded.get(change), source = capture && groupById.get(capture.groupId);
    if (source && !source.routing) return source.kind === 'clip';
    const address = defaults.get(index.notes.get(change)!.view.partId), owner = address && groupById.get(address);
    return !owner || owner.kind !== 'midi' || !!owner.routing;
  });
  const routes = rhythmRouteTable(index, groups, defaults, auto, current, clock, path, runs);
  const expressions: XmlPlayback['expressions'] = [];
  const events = selected.flatMap(visit => {
    const { source, runIndex, pass } = visit, run = runs[runIndex]!, change = owners.get(source.view.id)!;
    const state = readPlaybackExpression(playbackNoteContext(source, states.get(visit)!));
    const at = writtenNoteBeat(clock, source), { attack, release, ...ties } = occurrenceEdges(source, at, run, runIndex, playbackHasTail(path, run));
    const fineEnd = runIndex === runs.length - 1 ? fine?.ends.get(source.view.id) : undefined;
    const { start, end, startOffset, endOffset } = offsetPlaybackNote({ start: mapTime(visit.start), end: mapTime(fineEnd ?? visit.end, true) }, { ...visit, attack, release }, mapTime);
    if (recorded.has(change)) {
      expressions.push({
        note: source, traversal: runIndex, startOffset, endOffset,
        ...(state.authoredVelocity !== undefined ? { velocity: state.authoredVelocity } : {}),
        ...(state.instrument.explicit ? { channel: state.channel } : {}), ...(state.authoredRelease !== undefined ? { release: state.authoredRelease } : {})
      });
      return [];
    }
    if (!isSoundingPlaybackNote(state)) return [];
    const span = spans.get(change)!;
    const fraction = (beat: Fraction) => beat.sub(run.cursor).add(run.start).sub(span.start).div(span.duration);
    return [{
      source, change, runIndex, pass, start, end, ...ties, left: fraction(visit.start), right: fraction(visit.end),
      attackOffset: start.sub(visit.start), releaseOffset: end.sub(visit.end), state, routeAt: at.compare(run.start) < 0 ? run.start : at,
    }];
  });
  function append(change: string, traversal: number, pass: number | undefined, left: Fraction, right: Fraction,
    attackOffset: Fraction, releaseOffset: Fraction, route: string) {
    const visits = result.get(change) ?? { timing: [], routes: [] };
    visits.timing.push(JSON.stringify([traversal, pass, left.toFraction(), right.toFraction(), attackOffset.toFraction(), releaseOffset.toFraction()]));
    visits.routes.push(route); result.set(change, visits);
  }
  const joined = joinPlaybackTies(events,
    (event, edge) => JSON.stringify([event.change, event.runIndex, tieNumber(event.source, edge)]),
    (attack, release) => { attack.right = release.right; attack.releaseOffset = release.releaseOffset; });
  const invalid = 'The edited performance has an invalid endpoint in {part}, staff {staff}, voice {voice}, {position}.';
  for (const event of joined) {
    const { instrument, pitch, muted } = event.state;
    if (muted) continue;
    if (validate && (event.start.compare(0) < 0 || event.end.compare(event.start) <= 0)) rhythmPositionError(index, event.source, invalid);
    const address = routes.partRoute(event.source.view.partId, event.routeAt, instrument.id, instrument, hasNativeInstrumentRoute(event.source.element));
    const route = JSON.stringify([address.track, address.owner, address.port, address.channel, instrument.id, instrument.program, instrument.bank, pitch]);
    append(event.change, event.runIndex, event.pass, event.left, event.right, event.attackOffset, event.releaseOffset, route);
  }
  const project = sourceNoteProjector({ clock, runs, itinerary: path, expressions, mapTime });
  for (const [change, { binding, note, groupId }] of recorded) for (const [traversal, run] of runs.entries()) {
    const visit = project(binding, note.start, note.end, traversal);
    if (!visit || recordedNotePlayback(visit.attackNote, note).muted) continue;
    const velocity = note.velocity();
    if (validate && (visit.on.compare(0) < 0 || visit.off.compare(visit.on) <= 0)) rhythmPositionError(index, binding.notes[0]!, invalid);
    if (!(visit.velocity ?? velocity)) continue;
    const address = routes.recorded(groupId, !!groupById.get(groupId)?.routing, binding.notes, note.start, note.route);
    const prior = previousRoutes?.get(change);
    if (prior && (prior.owner !== address.owner || prior.track !== address.track || prior.port !== address.port ||
      visit.channel === undefined && prior.channel !== address.channel))
      rhythmPositionError(index, binding.notes[0]!, 'The instrument changes at the edited attack in {part}, staff {staff}, voice {voice}, {position}.');
    const duration = note.end.sub(note.start);
    const from = run.cursor.add(visit.start.sub(run.start)), to = run.cursor.add(visit.end.sub(run.start));
    append(change, traversal, undefined, visit.start.sub(note.start).div(duration), visit.end.sub(note.start).div(duration),
      visit.on.sub(from), visit.off.sub(to), JSON.stringify([address.owner, address.track, address.port, visit.channel ?? address.channel]));
  }
  return { result, peers: routes.peers };
}

/** The callback reads candidate recordings after the source transaction has updated their timing. */
export function captureRhythmPlayback(index: Index, changes: Change[], readRecording: ReadRecording | undefined,
  groups: readonly ScorePerformanceGroup[], defaults: ReadonlyMap<string, string>, current?: RoutingSnapshot) {
  const original = rhythmVisits(index, new Map(changes.map(change => [change.originals[0]!.view.id, change.originals.map(note => note.view.id)])), readRecording, groups, defaults, current, false);
  return (next: Index, written: readonly PlannedNote[]) => {
    const members = new Map<string, string[]>();
    for (const plan of written) {
      const key = plan.transform!.originals[0]!.view.id, ids = members.get(key) ?? []; ids.push(plan.element.getAttribute('id')!); members.set(key, ids);
    }
    const candidate = rhythmVisits(next, members, readRecording, groups, defaults, current, true);
    for (const change of changes) {
      const source = next.notes.get(change.originals[0]!.view.id)!, before = original.result.get(source.view.id), after = candidate.result.get(source.view.id);
      if (JSON.stringify(before?.timing) !== JSON.stringify(after?.timing)) rhythmPositionError(next, source, 'The edited note changes its playback visit in {part}, staff {staff}, voice {voice}, {position}.');
      if (JSON.stringify(before?.routes) !== JSON.stringify(after?.routes)) rhythmPositionError(next, source, 'The instrument changes at the edited attack in {part}, staff {staff}, voice {voice}, {position}.');
    }
    const changedPeers = new Map<string, string[]>(), previousRoutes = new Map<string, PlaybackRoute>();
    for (const [id, before] of original.peers) {
      const after = candidate.peers.get(id);
      if (!after || members.has(after.noteIds[0]!) || JSON.stringify(before.route) === JSON.stringify(after.route)) continue;
      changedPeers.set(after.noteIds[0]!, after.noteIds);
      previousRoutes.set(after.noteIds[0]!, before.route);
    }
    if (changedPeers.size) rhythmVisits(next, changedPeers, readRecording, groups, defaults, current, false, previousRoutes);
  };
}
