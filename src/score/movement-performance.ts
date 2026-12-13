import { randomUUID } from 'node:crypto';
import Fraction from 'fraction.js';
import { createClipScoreTransaction } from './clip-sync.js';
import { clipExtent, clipRational } from './clip-time.js';
import { finishPlayback } from './finish-playback.js';
import { indexMusicXml } from './index.js';
import { measureTimeline } from './measure-timeline.js';
import { projectedMeterMaps, type MeterChange } from './meter-projection.js';
import { scorePerformanceSteps } from './midi-export-mixed.js';
import { extractMidiRecording, joinMidiRecordings } from './movement-performance-midi.js';
import { localGroupBindings } from './performance-groups.js';
import { sourceSpans } from './source-spans.js';
import { ScoreError, type ClipPerformanceGroup, type ScoreDocument } from './types.js';
import { parseMusicXml } from './xml.js';

type Performance = Pick<ScoreDocument, 'groups' | 'bindings' | 'defaults' | 'meterPlayback' | 'meterProjections'>;
type Index = ReturnType<typeof indexMusicXml>;

function clipRecording(group: ClipPerformanceGroup, bindings: ScoreDocument['bindings'], original: Index,
  retained: ScoreDocument['bindings'], result: Index, shift: Fraction, limit?: Fraction) {
  const local = localGroupBindings(bindings, group.id);
  const before = sourceSpans(local, original), after = sourceSpans(localGroupBindings(retained, group.id), result);
  const origin = clipRational(group.sourceOrigin).sub(shift);
  const backing = { ...group, sourceOrigin: origin.compare(0) > 0 ? '0' : origin.toFraction() };
  if (group.sourceEnd !== undefined) {
    const end = clipExtent(group.sourceEnd).add(shift);
    backing.sourceEnd = end.compare(0) < 0 ? '0' : limit && end.compare(limit) > 0 ? limit.toFraction() : end.toFraction();
  }
  const backend = createClipScoreTransaction(backing, local);
  const handles = new Map(local.map(({ noteId, sourceId }) => [sourceId, backend.bindings.get(noteId)!]));
  for (const [id, handle] of handles) {
    const span = after.get(id);
    if (!span) { backend.remove(handle); continue; }
    const old = before.get(id)!, endpoints = backend.endpoints(handle);
    const on = new Fraction(old.start).add(endpoints.startResidual).add(shift);
    const off = new Fraction(old.end).add(endpoints.endResidual).add(shift);
    const start = on.compare(0) < 0 ? new Fraction(0) : on;
    const end = limit && off.compare(limit) > 0 ? limit : off;
    if (end.compare(start) <= 0) throw new ScoreError('invalid-edit', 'Include the full recorded note in the movement.');
    backend.rearticulate(handle, span, { ...endpoints, startResidual: start.sub(span.start), endResidual: end.sub(span.end) });
  }
  return backend.finish(new Map()).group;
}

/** Only signatures still matching the imported notation represent projection baselines. */
function projectedChanges(score: ScoreDocument, start: Fraction, end?: Fraction) {
  if (!score.meterProjections?.length) return [];
  const current = projectedMeterMaps(score.xml);
  return score.meterProjections.map(projection => {
    const visible = new Set(current?.get(projection.partId)?.map(change => JSON.stringify(change)));
    const changes: MeterChange[] = [];
    for (const change of projection.changes) {
      if (!visible.has(JSON.stringify(change))) continue;
      const at = new Fraction(change.at);
      if (end && at.compare(end) >= 0) break;
      if (at.compare(start) <= 0) changes.length = 0;
      changes.push({ ...change, at: at.compare(start) < 0 ? '0' : at.sub(start).toFraction() });
    }
    return { ...projection, changes };
  });
}

export function extractMovementPerformance(score: ScoreDocument, xml: string, start: Fraction, end: Fraction): Performance {
  if (!score.groups.length) return { groups: [], bindings: [], defaults: [], ...(score.meterPlayback && { meterPlayback: score.meterPlayback }) };
  const original = indexMusicXml(parseMusicXml(score.xml)), result = indexMusicXml(parseMusicXml(xml));
  const bindings = score.bindings.filter(binding => result.notes.has(binding.noteId));
  const naturalEnd = end.equals(measureTimeline(original).scoreEnd);
  const groups = score.groups.map(group => group.kind === 'clip'
    ? clipRecording(group, score.bindings, original, bindings, result, start.neg(), naturalEnd ? undefined : end.sub(start))
    : extractMidiRecording(group, score.bindings, original, bindings, result, { start, end, naturalEnd }));
  const meterProjections = projectedChanges(score, start, end);
  return { groups, bindings, defaults: score.defaults,
    ...(score.meterPlayback && { meterPlayback: score.meterPlayback }),
    ...(meterProjections.length && { meterProjections }) };
}

export function joinMovementPerformance(left: ScoreDocument, right: ScoreDocument, offset: Fraction,
  partIds: Map<string, string>, ids: Map<string, string>, xml: string): Performance {
  let meterPlayback = left.meterPlayback ?? right.meterPlayback;
  if (!left.groups.length && !right.groups.length) return { groups: [], bindings: [], defaults: [], ...(meterPlayback && { meterPlayback }) };
  const root = parseMusicXml(xml);
  const original = indexMusicXml(parseMusicXml(right.xml)), result = indexMusicXml(root);
  // Source and event IDs are local to a performance group. Only the group namespace needs to change.
  const names = new Map(right.groups.map(group => [group.id, 'movement-' + randomUUID()]));
  const retained = right.bindings.map(binding => ({ ...binding, noteId: ids.get(binding.noteId)! }));
  const bindings = [...left.bindings, ...retained.map(({noteId, source}) => ({
    noteId, source: { ...source, groupId: names.get(source.groupId)! },
  }))];
  const defaults = [...left.defaults];
  const existing = new Map(defaults.map(route => [route.partId, left.groups.find(group => group.id === route.groupId)!]));
  const partClips = new Set<string>();
  for (const route of right.defaults) {
    const partId = partIds.get(route.partId)!, receiver = existing.get(partId);
    if (!receiver) defaults.push({ partId, groupId: names.get(route.groupId)! });
    // Successive Clips recorded for the same part share its receiver without
    // sharing note identities or allocating a new MIDI channel per movement.
    else if (receiver.kind === 'clip' && !receiver.routing) partClips.add(route.groupId);
  }
  const projections = new Map(projectedChanges(left, new Fraction(0)).map(value => [value.partId, value]));
  for (const value of projectedChanges(right, new Fraction(0))) {
    const partId = partIds.get(value.partId)!;
    const projection = projections.get(partId) ?? { partId, groupId: names.get(value.groupId)!, changes: [] };
    for (const change of value.changes) projection.changes.push({ ...change, at: offset.add(change.at).toFraction() });
    projections.set(partId, projection);
  }
  const midi = joinMidiRecordings(left, right, original, retained, result, offset, partIds);
  const groups = [...left.groups.map(group => group.kind === 'midi' ? midi.left.get(group.id)! : group),
    ...right.groups.map(group => {
      const shifted = group.kind === 'clip' ? clipRecording(group, right.bindings, original, retained, result, offset) : midi.right.get(group.id)!;
      const receive = shifted.kind === 'clip' && partClips.has(group.id);
      return { ...shifted, id: names.get(group.id)!, ...(receive && { routing: 'part' as const }) };
    })];
  // A written meter and an imported one need one owner at the seam, even if the
  // imported 4/4 is implicit and would otherwise be suppressed by its baseline.
  if (!meterPlayback && projections.size) {
    const primary = result.view.parts[0]!.id;
    const baseline = new Set(projections.get(primary)?.changes.map(value => JSON.stringify(value)));
    if (projectedMeterMaps(xml)?.get(primary)?.some(value => !baseline.has(JSON.stringify(value))))
      meterPlayback = 'primary-part';
  }
  const performance = { groups, bindings, defaults, ...(meterPlayback && { meterPlayback }),
    ...(projections.size && { meterProjections: [...projections.values()] }) };
  // Independently authored and recorded tempo streams have to agree throughout playback.
  const rawTempo = groups.some(group => group.kind === 'midi' && group.performance.tracks.some(track =>
    track.events.some(event => event.kind === 'meta' && event.metaType === 0x51)));
  const mixedTempo = rawTempo && (root.getElementsByTagName('metronome').length ||
    Array.from(root.getElementsByTagName('sound')).some(sound => sound.hasAttribute('tempo')));
  const deviceState = left.groups.some(group => group.kind === 'midi' && group.performance.tracks.some(track =>
    track.events.some(event => event.kind === 'sysex')));
  if (mixedTempo || deviceState) {
    const { tracks } = finishPlayback(scorePerformanceSteps({ format:'musicxml', version:2, revision:0, xml, ...performance }));
    if (deviceState) {
      // XML and Clip attacks can inherit a raw track's port only after the combined score is routed.
      const incoming = new Set(names.values()), incomingIds = new Set(ids.values());
      const ports = new Set(tracks.flatMap(track => track.events.flatMap(point =>
        point.event.kind === 'sysex' && !incoming.has(point.source) ? [point.port] : [])));
      for (const track of tracks) for (const note of track.notes) {
        if (!ports.has(note.on.port)) continue;
        if (note.xml ? incomingIds.has(note.xml.source.view.id) : incoming.has(note.groupId))
          throw new ScoreError('invalid-edit', 'Use a separate MIDI port for the next movement after device-specific messages.');
      }
    }
  }
  return performance;
}
