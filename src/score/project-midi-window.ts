import { isMidiKeyPressure } from './midi-performance.js';
import { orderedPlaybackSends } from './playback-send-order.js';
import { midiWindowState } from './midi-window-patch.js';
import Fraction from 'fraction.js';
import { yieldPlayback } from './playback-steps.js';
import { uiMessage } from '../i18n/ui-message.js';
import { hasUniqueStorageIds } from '../storage/id.js';
import { comparePlaybackEvents, initialPlaybackState, isEnd, playbackPatchField, playbackStateKey, restorePlaybackPatch, type PlaybackEvent, type PlaybackNote, type PlaybackTrack, type XmlPlayback } from './source-playback.js';
import { channelStateField, controllerCommand, type MidiChannelState } from './midi-channel-state.js';
import { visitSourceWindow, type OccurrenceVisit } from './occurrence-playback.js';
import { ScoreError } from './types.js';

const channel = (point: PlaybackEvent) => point.event.kind === 'channel' ? point.port + ':' + (point.event.status & 15) : undefined;
const isControl = (point: PlaybackEvent, controller: number) => point.event.kind === 'channel' && (point.event.status & 0xf0) === 0xb0 && point.event.data[0] === controller;
const down = (point: PlaybackEvent) => point.event.kind === 'channel' && point.event.data[1]! >= 64;

type PlaybackWindow = { start: Fraction; end: Fraction; naturalEnd: boolean };

export interface ProjectPlaybackRun {
  id: string;
  owner: string;
  first: OccurrenceVisit;
  at: Fraction;
  visits: { at: Fraction; id: string }[];
  window: PlaybackWindow & { terminal: Fraction; padded: boolean } | undefined;
}

/** Resolve split siblings together while they still touch on both clocks. Each loop jump keeps its visit number. */
export function projectPlaybackRuns(visits: readonly OccurrenceVisit[]) {
  const runs: ProjectPlaybackRun[] = [];
  const lanes = new Map<string, { run: ProjectPlaybackRun; ordinal: number }>();
  const ordered = visits.map(visit => ({ visit, at: new Fraction(visit.at ?? 0) })).sort((a,b) => a.at.compare(b.at));
  for (const { visit, at } of ordered) {
    const lane = visit.laneId ?? visit.id, prior = lanes.get(lane), range = visitSourceWindow(visit);
    const window = range && { ...range, terminal: at.add(visit.playLength ?? range.end.sub(range.start)),
      padded: !!visit.playLength, naturalEnd: !!visit.naturalEnd };
    const entry = { at, id: visit.id };
    const previous = prior?.run.window;
    const adjacent = window && prior && previous && visit.continuityId && prior.run.first.continuityId === visit.continuityId &&
      prior.run.first.sourceId === visit.sourceId && !previous.padded && previous.terminal.equals(at);
    if (adjacent && previous.end.equals(window.start)) {
      prior.run.window = { ...window, start: previous.start };
      prior.run.visits.push(entry);
    } else {
      const owner = adjacent ? prior.run.owner : visit.persistentId;
      const ordinal = adjacent ? prior.ordinal + 1 : visit.visit;
      const id = visit.playbackId ?? (ordinal ? owner + ':' + ordinal : owner);
      const run = { id, owner, first: visit, at, visits: [entry], window };
      lanes.set(lane, { run, ordinal });
      runs.push(run);
    }
  }
  if (!hasUniqueStorageIds(runs)) throw new ScoreError('invalid-edit', 'The score project contains an invalid source or occurrence.');
  return runs;
}

/** A partition covering the complete source retains its terminal events and original track ends. */
export function playbackRunWindow({ window }: ProjectPlaybackRun, end: Fraction, notesOnly = false) {
  if (!window?.naturalEnd) return window;
  // Controls can extend beyond the last beat of the independent Clip note projection.
  if (!window.end.equals(end) && !(notesOnly && window.end.compare(end) > 0)) return { ...window, naturalEnd: false };
  return window.start.equals(0) ? undefined : window;
}

/** At a shared beat a jump belongs to the newly entered visit. */
export function playbackRunVisit({ visits }: ProjectPlaybackRun, at: Fraction) {
  if (visits.length === 1) return visits[0]!;
  const index = playbackMapIndex(visits, at);
  return visits[index]?.at.equals(at) ? visits[index]! : visits[index - 1]!;
}

export function playbackMapIndex(points: readonly {at:Fraction}[], at: Fraction): number {
  let low = 0, high = points.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (points[mid]!.at.compare(at) < 0) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function windowPlaybackMap(points: PlaybackEvent[], start: Fraction, end: Fraction) {
  const first = playbackMapIndex(points, start), state = points[first - 1];
  const kept = points.slice(first, playbackMapIndex(points, end)).map(point => ({ ...point, at: point.at.sub(start) }));
  if (state && !kept[0]?.at.equals(0)) kept.unshift({ ...state, at: new Fraction(0) });
  return kept;
}

/** Tracks at one SMF timestamp have no ordering relative to each other. A receiver needs its
 * entry controls before the first attack on every participating track. */
export class PlaybackEntry {
  private readonly attacks = new Set<PlaybackTrack>();
  private readonly prefixes = new Map<PlaybackTrack,Set<number>>();
  private readonly writes = new Map<PlaybackTrack,PlaybackEvent[]>();

  constructor(readonly fallback: PlaybackTrack) {}

  observe(output: PlaybackTrack, point: PlaybackEvent) {
    const event = point.event;
    if (event.kind !== 'channel') return;
    if ((event.status & 0xf0) === 0x90 && event.data[1]) { this.attacks.add(output); return; }
    const field = channelStateField(event);
    if (field === undefined) return;
    const writes = this.writes.get(output) ?? [];
    writes.push(point); this.writes.set(output,writes);
    if (this.attacks.has(output)) return;
    const prefix = this.prefixes.get(output) ?? new Set<number>();
    if (playbackPatchField(point) === undefined || !prefix.has(0xc0)) prefix.add(field);
    this.prefixes.set(output,prefix);
  }

  /** Elide only writes that are guaranteed on every track before it sounds. */
  immediate() {
    const targets = this.attacks.size ? [...this.attacks] : [this.fallback];
    const fields = new Set(this.prefixes.get(targets[0]!));
    for (const target of targets.slice(1)) for (const field of fields) {
      if (!this.prefixes.get(target)?.has(field)) fields.delete(field);
    }
    return fields;
  }

  outputs(changes: PlaybackEvent[], reject: () => never) {
    if (!changes.length) return [];
    const targets = this.attacks.size ? [...this.attacks] : [this.fallback];
    const restored = new Map<number,number[]>();
    for (const point of changes) {
      if (point.event.kind !== 'channel') continue;
      const field = channelStateField(point.event)!;
      // A second copy of the Program could commit a pending bank written by the first copy.
      if (targets.length > 1 && (field === 0 || field === 32) && restored.has(0xc0)) reject();
      restored.set(field,point.event.data);
    }
    for (const [track,points] of this.writes) {
      if (targets.length === 1 && track === targets[0]) continue;
      for (const point of points) {
        if (point.event.kind !== 'channel') continue;
        const field = channelStateField(point.event)!, value = restored.get(field);
        if (value && (value[0] !== point.event.data[0] || value[1] !== point.event.data[1])) reject();
        if (!value && (field === 0 || field === 32) && restored.has(0xc0)) reject();
        if (!value && field === 0xc0 && (restored.has(0) || restored.has(32))) reject();
      }
    }
    return targets;
  }
}

/** A recorded channel can receive controllers, Bank Select and Program Change from separate tracks. */
export function* restoreSourceControls(raw: PlaybackTrack[], tracks: ReadonlyMap<string,PlaybackTrack>,
  xml: Pick<XmlPlayback,'runs' | 'mapTime'>, countWork: (steps:number) => void) {
  const controls = new Map<string,PlaybackEvent[]>(), owners = new Map<PlaybackEvent,PlaybackTrack>();
  for (const {track,point} of orderedPlaybackSends(raw)) {
    if (point.event.kind !== 'channel' || channelStateField(point.event) === undefined) continue;
    const route = channel(point)!, points = controls.get(route) ?? [];
    points.push(point); controls.set(route,points); owners.set(point,track);
  }
  if (!controls.size) return 0;
  const destinations = new Map<string,PlaybackEntry>();
  for (const {track,point} of orderedPlaybackSends(tracks.values())) {
    if (!point.traversal || point.event.kind !== 'channel') continue;
    const field = channelStateField(point.event);
    if (field === undefined && ((point.event.status & 0xf0) !== 0x90 || !point.event.data[1])) continue;
    const key = point.traversal + ':' + channel(point);
    const entry = destinations.get(key) ?? new PlaybackEntry(track);
    destinations.set(key,entry);
    if (point.at.equals(xml.mapTime(xml.runs[point.traversal]!.cursor,true))) entry.observe(track,point);
  }
  let added = 0;
  for (const [route,points] of controls) {
    const cache = new Map<number,MidiChannelState<PlaybackEvent>>();
    const fallback = tracks.get(owners.get(points[0]!)!.id)!;
    function unavailable(beat: Fraction, field: string): never {
      throw new ScoreError('unsupported-musicxml',uiMessage('Source {source}, beat {beat}: a playback jump cannot restore MIDI state {field}.',
        {source:fallback.id,beat:beat.toFraction(),field}));
    }
    function* stateAt(index: number, beat: Fraction) {
      const existing = cache.get(index);
      if (existing) return existing;
      countWork(index);
      const prefix = points.slice(0,index), trackOf = (point: PlaybackEvent) => owners.get(point)!;
      const {state,known} = yield* midiWindowState(prefix,new Set(),trackOf);
      if (!known || !definiteControls(prefix,trackOf)) unavailable(beat,route);
      cache.set(index,state);
      return state;
    }
    for (let traversal=1; traversal<xml.runs.length; traversal++) {
      const prior = xml.runs[traversal-1]!, run = xml.runs[traversal]!;
      let exit = playbackMapIndex(points,prior.end);
      if (prior.start.equals(prior.end)) while (points[exit]?.at.equals(prior.end)) exit++;
      const entry = playbackMapIndex(points,run.start);
      if (entry === exit) continue;
      const source = yield* stateAt(exit,prior.end), target = yield* stateAt(entry,run.start);
      const destination = destinations.get(traversal + ':' + route) ?? new PlaybackEntry(fallback);
      const immediate = destination.immediate();
      const changes = restorePlaybackPatch(source,target,immediate);
      const fields = new Set<number>();
      for (const point of [...source.controls(false),...target.controls(false)]) {
        if (point.event.kind !== 'channel' || playbackPatchField(point) !== undefined) continue;
        const field = channelStateField(point.event)!;
        if (fields.has(field) || immediate.has(field)) continue;
        fields.add(field);
        const current = source.latestPoint(field);
        const next = target.latestPoint(field) ?? initialPlaybackState(point);
        if (!next) unavailable(run.start,playbackStateKey(point.event,point.port)!);
        if (current?.event.kind !== 'channel' || next.event.kind !== 'channel' ||
          current.event.data[0] !== next.event.data[0] || current.event.data[1] !== next.event.data[1]) changes.push(next);
      }
      const outputs = destination.outputs(changes,() => unavailable(run.start,route));
      countWork(outputs.length * changes.length);
      for (const output of outputs) for (const control of changes) {
        const event = {...control.event,id:control.event.id + '@' + traversal};
        output.events.push({...control,event,at:xml.mapTime(run.cursor,true),traversal,intervalIndex:run.firstInterval,order:-2});
        added++;
      }
    }
  }
  return added;
}

type WindowTrack = { recordingLimits?: NonNullable<PlaybackTrack['recordingLimits']>; id: string; onsets: PlaybackEvent[]; releases: PlaybackEvent[]; events: PlaybackEvent[]; notes: PlaybackNote[] };
type RecordingIssueAt = (part: string, instrument: string, port: number, channel: number, at: Fraction) => ScoreError | undefined;
type ChannelHistory = { prior: PlaybackEvent[]; present: PlaybackEvent[]; notes: PlaybackNote[]; outputs: Set<WindowTrack> };

/** Only the last write on each track can win at the most recent timestamp for a field. */
function definiteControls(points: PlaybackEvent[], trackOf: (point: PlaybackEvent) => PlaybackTrack) {
  const latest = new Map<number,{at: Fraction; tracks:Set<PlaybackTrack>; data:number[]}>();
  for (let i=points.length-1; i>=0; i--) {
    const point = points[i]!, event = point.event;
    if (event.kind !== 'channel' || playbackPatchField(point) !== undefined) continue;
    const field = channelStateField(event)!, last = latest.get(field);
    if (!last) latest.set(field,{at:point.at,tracks:new Set([trackOf(point)]),data:event.data});
    else if (last.at.equals(point.at) && !last.tracks.has(trackOf(point))) {
      if (last.data[0] !== event.data[0] || last.data[1] !== event.data[1]) return false;
      last.tracks.add(trackOf(point));
    }
  }
  return true;
}

export function playbackWindowSteps(projection: boolean) {
  // Each projected track set already reflects its visible part selection.
  const crops = projection ? new WeakMap<PlaybackTrack[], Map<string, PlaybackTrack[]>>() : undefined;
  let scanWork = 0;
  return function* (tracks: PlaybackTrack[], window: PlaybackWindow, source: string, recordingIssueAt?: RecordingIssueAt) {
    const key = JSON.stringify([window.start.toFraction(), window.end.toFraction(), window.naturalEnd]);
    const windows = crops?.get(tracks);
    const cached = windows?.get(key);
    if (cached) return cached;
    if (crops) {
      // One event scan finds the terminal traversal. The crop visits each note and event once.
      for (const track of tracks) scanWork += 2 * track.events.length + track.notes.length;
      if (scanWork > 400000) throw new ScoreError('unsupported-musicxml', 'Playback state resolution exceeds the 400000-step MIDI processing budget.');
    }
    const result = yield* cropPlaybackTracks(tracks, window, source, recordingIssueAt);
    if (windows) windows.set(key, result);
    else crops?.set(tracks, new Map([[key, result]]));
    return result;
  };
}

export function createPlaybackWindowProjector(projection: boolean, signal?: AbortSignal) {
  const crop = playbackWindowSteps(projection);
  return (tracks: PlaybackTrack[], start: Fraction, end: Fraction, source: string, recordingIssueAt?: RecordingIssueAt) =>
    yieldPlayback(crop(tracks,{start,end,naturalEnd:false},source,recordingIssueAt),signal);
}

/** Crop paired endpoints after resolving the source's passes, expression and real clock. */
function* cropPlaybackTracks(tracks: PlaybackTrack[], {start,end,naturalEnd}: PlaybackWindow, source: string, recordingIssueAt?: RecordingIssueAt) {
  const span = end.sub(start);
  const pastEnd = (at: Fraction) => naturalEnd ? at.compare(end) > 0 : at.compare(end) >= 0;
  let lastTraversal = 0, work = 0;
  const sends = new Map<PlaybackEvent,{track:PlaybackTrack; order:number}>();
  const pressure = new Map<string, PlaybackEvent>();
  const key = (point: PlaybackEvent) => point.event.kind === 'channel' ? channel(point) + ':' + point.event.data[0] : '';
  for (const {track,point} of orderedPlaybackSends(tracks)) {
    if (++work % 256 === 0) yield;
    sends.set(point,{track,order:sends.size});
    if (isMidiKeyPressure(point.event) && point.at.compare(start) < 0) pressure.set(key(point), point);
    lastTraversal = Math.max(lastTraversal, point.traversal);
  }
  const order = (a: PlaybackEvent,b: PlaybackEvent) => sends.get(a)!.order-sends.get(b)!.order;
  const mayPrecede = (a: PlaybackEvent,b: PlaybackEvent) => a.at.equals(b.at) && sends.get(a)!.track !== sends.get(b)!.track || order(a,b)<0;
  const terminal = lastTraversal + 3;
  const routes = new Map<string, ChannelHistory>(), opaquePorts = new Set<number>();
  const routeFor = (route: string) => {
    let history = routes.get(route);
    if (!history) { history = { prior: [], present: [], notes: [], outputs: new Set() }; routes.set(route, history); }
    return history;
  };
  const reject = (reason: string): never => {
    throw new ScoreError('unsupported-musicxml', uiMessage('Source {source}, beat {beat}: {reason}',
      { source, beat: start.toFraction(), reason: uiMessage(reason) }));
  };
  function copy(point: PlaybackEvent, at: Fraction, traversal = point.traversal + 2) {
    return { ...point, at: at.sub(start), traversal };
  }
  // Restore the selected MIDI bytes with the source instrument state at this boundary.
  function restoreControl(point: PlaybackEvent, at: Fraction, traversal: number) {
    const restored = copy(point,at,traversal), check = point.recordingCheck;
    delete restored.beforeAttack; delete restored.copiedControl; delete restored.laneStream;
    if (recordingIssueAt && check?.authored?.instrumentId && point.event.kind === 'channel')
      restored.recordingCheck = {...check,instrumentIssue:recordingIssueAt(check.authored.part,check.authored.instrumentId,point.port,point.event.status & 15,at)};
    return restored;
  }
  const outputs: WindowTrack[] = [];
  for (const track of tracks) {
    const origins = new Map<PlaybackEvent, PlaybackEvent>();
    const output: WindowTrack = { id: track.id, onsets: [], releases: [], events: [], notes: [] };
    if (track.recordingLimits) output.recordingLimits = track.recordingLimits
      .filter(limit => limit.at.compare(start) >= 0 && !pastEnd(limit.at))
      .map(limit => ({...limit,at:limit.at.sub(start)}));
    const paired = new Set<PlaybackEvent>(), attacks = new Map<PlaybackEvent,PlaybackEvent>();
    for (const note of track.notes) {
      if (++work % 256 === 0) yield;
      paired.add(note.on); paired.add(note.off);
      const history = routeFor(channel(note.on)!); history.notes.push(note);
      if (note.off.at.compare(start) <= 0 || note.on.at.compare(end) >= 0) continue;
      history.outputs.add(output);
      const clippedOn = note.on.at.compare(start) < 0, clippedOff = pastEnd(note.off.at);
      const on = copy(note.on, clippedOn ? start : note.on.at, clippedOn ? 1 : undefined);
      const off = copy(note.off, clippedOff ? end : note.off.at, clippedOff ? terminal - 1 : undefined);
      attacks.set(note.on,on);
      origins.set(on, note.on); origins.set(off, note.off);
      if (clippedOn) output.onsets.push(on);
      else output.events.push(on);
      if (clippedOff) output.releases.push(off);
      else output.events.push(off);
      output.notes.push({ ...note, on, off, ...(clippedOn || note.off.at.compare(end) > 0 ? {clipped:true as const} : {}) });
    }
    for (const point of track.events) {
      if (++work % 256 === 0) yield;
      if (paired.has(point) || isEnd(point.event) || pastEnd(point.at)) continue;
      const before = point.at.compare(start) < 0;
      if (point.event.kind === 'sysex' && before) opaquePorts.add(point.port);
      const route = channel(point);
      if (route) {
        const history = routeFor(route);
        if (playbackStateKey(point.event, point.port)) (before ? history.prior : history.present).push(point);
        if (!before) history.outputs.add(output);
      }
      if (!before && !(point.event.kind === 'meta' && point.event.metaType === 0x21)) {
        const kept = copy(point,point.at);
        if (point.beforeAttack) kept.beforeAttack = attacks.get(point.beforeAttack);
        output.events.push(kept);
      }
    }
    // Preserve original attack/release chronology even when several points collapse onto one crop boundary.
    for (const points of [output.onsets, output.releases]) {
      points.sort((a,b) => order(origins.get(a)!, origins.get(b)!));
      for (const [i, point] of points.entries()) {
        point.order = i; point.intervalIndex = 0; output.events.push(point);
      }
    }
    // Key pressure belongs to the sounding key. Restore it after the clipped attacks
    // and before any subsequent pressure or release at the entry beat.
    if (pressure.size && output.onsets.length) {
      const held = new Set<PlaybackEvent>();
      for (const on of output.onsets) {
        const value = pressure.get(key(on));
        if (value && mayPrecede(origins.get(on)!, value)) held.add(value);
      }
      for (const value of held) output.events.push({ ...restoreControl(value, start, 1), intervalIndex:1, source:'window-pressure' });
    }
    outputs.push(output);
  }
  for (const [route, history] of routes) {
    const sustained = new Set(history.notes.filter(note=>note.on.at.compare(start)<0 && note.off.at.compare(start)>0).map(note=>note.on));
    history.prior.sort(order);
    const points = sustained.size ? [...history.prior,...sustained].sort(order) : history.prior;
    const trackOf = (point: PlaybackEvent) => sends.get(point)!.track;
    const {state,known,sustainsPatch} = yield* midiWindowState(points,sustained,trackOf);
    const entry = state.controls(true);
    if (history.outputs.size && (!known || entry.length && history.outputs.size > 1 || !definiteControls(history.prior,trackOf))) {
      reject('MIDI tracks share channel state at the window entry. Assign independent channels.');
    }
    for (const value of entry) {
      if (!(isControl(value,64) || isControl(value,66)) || !down(value)) continue;
      const number = isControl(value,64) ? 64 : 66;
      const lastLift = history.prior.findLastIndex(point => isControl(point,number) && !down(point));
      const beginning = history.prior.find((point,i) => i > lastLift && isControl(point,number) && down(point))!;
      if (number === 66 && history.notes.some(note => mayPrecede(note.on,beginning) && mayPrecede(beginning,note.off))) {
        reject('The MIDI window starts while the sostenuto pedal is holding a previous capture.');
      }
      if (number === 64 && history.notes.some(note => note.off.at.compare(start) <= 0 && mayPrecede(beginning,note.off))) {
        reject('The MIDI window starts with released notes held by the sustain pedal.');
      }
    }
    if (!history.outputs.size) continue;
    const port = Number(route.split(':', 1)[0]);
    if (opaquePorts.has(port)) reject('The MIDI window cannot restore earlier device-specific messages on this port.');
    const output = history.outputs.values().next().value!;
    if (history.prior.some(({event,notationControl}) => event.kind === 'channel' && (event.status & 0xf0) === 0xb0 &&
      controllerCommand(event.data[0]!,notationControl))) {
      reject('The MIDI window cannot restore earlier parameter selection or channel-mode commands.');
    }
    if (!sustainsPatch) reject('The MIDI window starts after a program change while notes still sound with an earlier patch.');
    const entryStream = 'window-entry:' + route;
    for (const [order, point] of entry.entries()) {
      output.events.push({ ...restoreControl(point,start,0), source:entryStream, controlOwner:entryStream, intervalIndex: 0, order,
        ...(point.writtenPedal ? {writtenPedal:{...point.writtenPedal,origin:'entry'}} : {}) });
    }
    if (naturalEnd) continue;
    for (const point of history.present.sort(order)) state.write(point.event,point);
    for (const point of state.controls(false)) if ((isControl(point,64) || isControl(point,66)) && down(point)) {
      output.events.push({ ...restoreControl(initialPlaybackState(point)!,end,terminal), source: 'window-end:' + route, intervalIndex: 0, order: 0,
        ...(point.writtenPedal ? {writtenPedal:{...point.writtenPedal,origin:'exit'}} : {}) });
    }
  }
  return outputs.map(({ id, events, notes, recordingLimits }): PlaybackTrack => {
    events.push({ event: { id: 'window-end', kind: 'meta', tick: 0, metaType: 0x2f, dataBase64: '' },
      at: span, order: 0, intervalIndex: 0, traversal: terminal, port: 0, exact: false, source: 'window-end' });
    return { id, notes, events: events.sort(comparePlaybackEvents), ...(recordingLimits?.length ? {recordingLimits} : {}) };
  });
}
