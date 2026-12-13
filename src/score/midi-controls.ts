import { checkSplitSysEx } from './midi-sysex.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Validator } from '@cfworker/json-schema';
import { MIDI_CONTROL_PAGE_SCHEMA } from './midi-control-schema.js';
import { NOTATION_CONTROL_GROUP, NOTATION_CONTROL_PPQ, type ScoreControlTrack, type ScoreMidiControl,
  type ScoreMidiControlEdit, type ScoreMidiControlInspection, type ScoreMidiControlQuery } from './midi-control-types.js';
import { authoredChannelControl, notationMidiEvent } from './midi-channel-state.js';
import { hasNotationControlTracks, notationControlLayout } from './notation-control-tracks.js';
import { carriesChannelAssociation, isMidiNoteOn, midiPortPrefix, midiTrackPortAt, MidiPerformanceError, writeMidiPerformance,
  type MidiPerformanceEvent, type MidiPerformanceTrack } from './midi-performance.js';
import { trackName } from './midi.js';
import { ScoreError, type MidiPerformanceGroup, type ScoreDocument, type ScorePerformanceGroup } from './types.js';

const queryValidator = new Validator(MIDI_CONTROL_PAGE_SCHEMA);
type ChannelEvent = Extract<MidiPerformanceEvent, {kind:'channel'}>;

function nativeMidi(group: ScorePerformanceGroup): group is MidiPerformanceGroup {
  return group.kind === 'midi' && !group.routing;
}

export function hasMidiTracks(document: ScoreDocument): boolean {
  if (!hasNotationControlTracks(document.groups)) return document.groups.some(nativeMidi);
  try { return notationControlLayout(document).parts.length > 0; }
  catch (error) {
    if (error instanceof ScoreError && error.code === 'unsupported-musicxml') return false;
    throw error;
  }
}

function isControl(event: MidiPerformanceEvent): event is ChannelEvent {
  if (event.kind !== 'channel') return false;
  const status = event.status & 0xf0;
  return status === 0xb0 || status === 0xc0 || status === 0xe0;
}

function readControl(event: ChannelEvent): ScoreMidiControl {
  const first = event.data[0]!, second = event.data[1]!;
  switch (event.status & 0xf0) {
    case 0xb0: return { kind: 'cc', controller: first, value: second };
    case 0xc0: return { kind: 'program-change', value: first };
    default: return { kind: 'pitch-bend', value: first + second * 128 - 8192 };
  }
}

type WriteControl = Exclude<ScoreMidiControlEdit, {type:'remove-midi-control'}>;

function channelEvent(id: string, edit: WriteControl): ChannelEvent {
  return { id, tick: edit.tick, ...authoredChannelControl(notationMidiEvent(edit.control, edit.channel - 1)) };
}

function* nativePoints(track: MidiPerformanceTrack) {
  let port = 0;
  for (const event of track.events) {
    port = midiPortPrefix(event) ?? port;
    if (isControl(event)) yield { eventId: event.id, tick: event.tick, channel: (event.status & 15) + 1, port, control: readControl(event) };
  }
}

function* notationPoints(track: ScoreControlTrack | undefined, channels: ReadonlyMap<number, { port: number }>) {
  for (const event of track?.events ?? []) {
    yield { ...event, port: channels.get(event.channel)!.port, control: { ...event.control } };
  }
}

function inspectNotation(document: ScoreDocument, query: ScoreMidiControlQuery) {
  const { parts, routes, endTick } = notationControlLayout(document);
  const tracks = parts.map((part, index) => ({
    groupId: NOTATION_CONTROL_GROUP, trackId: part.id, notation: true as const, index: index + 1, name: part.name.trim(),
    ticksPerQuarterNote: NOTATION_CONTROL_PPQ, endTick, channels: [...routes.get(part.id)!.keys()],
  }));
  const stored = new Map(document.controlTracks?.map(track => [track.partId, track]));
  const selected = query.groupId === undefined
    ? tracks.find(track => stored.has(track.trackId)) ?? tracks[0]
    : tracks.find(track => track.groupId === query.groupId && track.trackId === query.trackId);
  if (!selected) throw new ScoreError('invalid-edit', 'Choose a MIDI control track.');
  return { ...selected, tracks, points: notationPoints(stored.get(selected.trackId), routes.get(selected.trackId)!) };
}

function inspectNative(document: ScoreDocument, query: ScoreMidiControlQuery) {
  const sources = document.groups.filter(nativeMidi).flatMap(group =>
    group.performance.tracks.map((track, index) => ({ group, track, index: index + 1 })));
  const selected = query.groupId === undefined
    ? sources.find(({track}) => track.events.some(event => isMidiNoteOn(event) || isControl(event))) ?? sources[0]
    : sources.find(({group, track}) => group.id === query.groupId && track.id === query.trackId);
  if (!selected) throw new ScoreError('invalid-edit', 'Choose a MIDI control track.');
  const tracks = sources.map(({group, track, index}) => {
    const channels = new Set<number>();
    for (const event of track.events) if (event.kind === 'channel') channels.add((event.status & 15) + 1);
    return { groupId: group.id, trackId: track.id, index, name: trackName(group.performance, track.id).trim(),
      ticksPerQuarterNote: group.performance.ticksPerQuarterNote, endTick: track.events.at(-1)!.tick,
      channels: [...channels].sort((a,b) => a - b) };
  });
  return { groupId: selected.group.id, trackId: selected.track.id, tracks, points: nativePoints(selected.track) };
}

export function inspectMidiControls(document: ScoreDocument, query: ScoreMidiControlQuery): ScoreMidiControlInspection {
  if (!queryValidator.validate(query).valid) throw new ScoreError('invalid-edit', 'Choose a valid MIDI control filter and page.');
  const { groupId, trackId, tracks, points } = hasNotationControlTracks(document.groups)
    ? inspectNotation(document, query) : inspectNative(document, query);
  const { limit = 32 } = query;
  let offset = query.offset ?? 0, total = 0;
  let events: ScoreMidiControlInspection['events'] = [];
  let searchPage: typeof events | undefined = query.focusEventId === undefined ? undefined : [];
  for (const point of points) {
    if (query.tick !== undefined) {
      if (point.tick > query.tick) break;
      if (point.tick < query.tick) continue;
    }
    if (query.channel !== undefined && point.channel !== query.channel) continue;
    if (query.kind !== undefined && point.control.kind !== query.kind) continue;
    if (query.controller !== undefined && (point.control.kind !== 'cc' || point.control.controller !== query.controller)) continue;
    if (total >= offset && events.length < limit) events.push(point);
    if (searchPage) {
      if (total % limit === 0) searchPage.length = 0;
      searchPage.push(point);
      if (point.eventId === query.focusEventId) {
        offset = total - total % limit;
        events = searchPage;
        searchPage = undefined;
      }
    }
    total++;
  }
  if (offset > total) throw new ScoreError('invalid-edit', 'Score page is out of range.');
  return { groupId, trackId, tracks, offset, limit, total, events };
}

function firstAtOrAfter(events: {tick: number}[], tick: number) {
  let low = 0, high = events.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (events[mid]!.tick < tick) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** A control uses the final route at its tick. Only an attack on that receiver needs to follow it. */
function insertionIndex(events: MidiPerformanceEvent[], prefixes: MidiPerformanceEvent[], tick: number, channel: number) {
  let low = firstAtOrAfter(events, tick);
  let port = midiTrackPortAt(prefixes, tick - 1);
  const destination = midiTrackPortAt(prefixes, tick);
  let position: number | undefined;
  // Note-only overrides are temporary. A control still needs an insertion point on its own port.
  while (low < events.length - 1 && events[low]!.tick === tick) {
    const event = events[low]!;
    if (port === destination) position = low;
    if (position !== undefined && event.kind === 'channel' && isMidiNoteOn(event)
      && (event.status & 15) + 1 === channel && (event.notePort ?? port) === destination) return position;
    port = midiPortPrefix(event) ?? port;
    low++;
  }
  return low;
}

// A channel message ends FF20. Prefixes and metadata keep their relative order, so only the reset can change.
function prefixedEvents(events: MidiPerformanceEvent[]) {
  const associated: MidiPerformanceEvent[] = [];
  let active = false;
  for (const event of events) {
    if (event.kind === 'channel') active = false;
    else if (event.kind === 'meta' && event.metaType === 0x20) active = true;
    else if (active && carriesChannelAssociation(event)) associated.push(event);
  }
  return associated;
}

function sameEvent(a: MidiPerformanceEvent, b: MidiPerformanceEvent) {
  return a === b || a.id === b.id && a.tick === b.tick && a.kind === 'channel' && b.kind === 'channel'
    && a.status === b.status && a.data[0] === b.data[0] && a.data[1] === b.data[1];
}

function editControls<Event extends {tick: number}, Control extends Event>(
  events: Event[], controls: Map<string, Control>, edits: ScoreMidiControlEdit[], end: number,
  write: (id: string, edit: WriteControl) => Control, position: (edit: WriteControl) => number, same: (a: Control, b: Control) => boolean,
) {
  const relocated = new Set<string>();
  for (const edit of edits) {
    const original = edit.type === 'insert-midi-control' ? undefined : controls.get(edit.eventId);
    if (edit.type !== 'insert-midi-control' && !original) throw new ScoreError('invalid-edit', 'Choose a control event on the selected MIDI track.');
    if (edit.type === 'remove-midi-control') {
      events.splice(events.indexOf(original!), 1);
      controls.delete(edit.eventId);
      relocated.delete(edit.eventId);
      continue;
    }
    if (edit.tick > end) throw new ScoreError('invalid-edit', 'Choose a tick within the selected MIDI track.');
    const id = edit.type === 'insert-midi-control' ? 'control-' + randomUUID() : edit.eventId;
    let event = write(id, edit);
    if (original?.tick === edit.tick && edit.beforeEventId === undefined) {
      if (same(original, event)) continue;
      events[events.indexOf(original)] = event;
    } else {
      const previous = original ? events.indexOf(original) : -1;
      if (original) events.splice(previous, 1);
      let index: number;
      if (edit.beforeEventId !== undefined) {
        const anchor = controls.get(edit.beforeEventId);
        if (!anchor || anchor === original || anchor.tick !== edit.tick) {
          throw new ScoreError('invalid-edit', 'Choose a different control event at the same tick on this track.');
        }
        index = events.indexOf(anchor);
      } else index = position(edit);
      if (!original || index !== previous || original.tick !== event.tick) relocated.add(id);
      else if (same(event, original)) event = original;
      events.splice(index, 0, event);
    }
    controls.set(id, event);
  }
  return relocated;
}

function editTrack(track: MidiPerformanceTrack, edits: ScoreMidiControlEdit[], placed: Set<string>): MidiPerformanceTrack {
  const events = track.events.slice(), end = events.at(-1)!.tick;
  const controls = new Map<string, ChannelEvent>(), prefixes: MidiPerformanceEvent[] = [];
  for (const event of events) {
    if (isControl(event)) controls.set(event.id, event);
    else if (event.kind === 'meta' && event.metaType === 0x21) prefixes.push(event);
  }
  const relocated = editControls(events, controls, edits, end, channelEvent,
    edit => insertionIndex(events, prefixes, edit.tick, edit.channel), sameEvent);
  if (events.length === track.events.length && events.every((event, i) => sameEvent(event, track.events[i]!))) return track;
  if (edits.length > 1 && edits.some(edit => edit.type === 'update-midi-control')) {
    // Compare surviving events only. A move is undone when the same events still precede it at the original tick.
    const previous = new Map<string, {event: MidiPerformanceEvent; order: number}>();
    for (const event of track.events) {
      if (isControl(event) && !controls.has(event.id)) continue;
      previous.set(event.id, {event, order:previous.size});
    }
    let order = 0, latest = -1;
    for (const [index,event] of events.entries()) {
      const prior = previous.get(event.id);
      if (!prior) continue;
      if (prior.order === order && latest < order && prior.event.tick === event.tick) relocated.delete(event.id);
      if (!relocated.has(event.id) && sameEvent(event, prior.event)) events[index] = prior.event;
      latest = Math.max(latest, prior.order);
      order++;
    }
  }
  for (const id of relocated) placed.add(id);
  const before = prefixedEvents(track.events), after = prefixedEvents(events);
  if (before.length !== after.length || before.some((event, i) => event !== after[i])) {
    throw new ScoreError('invalid-edit', 'This edit would change the MIDI channel prefix for metadata or SysEx events.');
  }
  return { ...track, events };
}

function editNotation(document: ScoreDocument, edits: readonly ScoreMidiControlEdit[]) {
  const { routes, endTick } = notationControlLayout(document);
  const pending = new Map<string, ScoreMidiControlEdit[]>();
  for (const edit of edits) {
    const channels = routes.get(edit.trackId);
    if (edit.groupId !== NOTATION_CONTROL_GROUP || !channels) throw new ScoreError('invalid-edit', 'Choose a MIDI control track.');
    if (edit.type !== 'remove-midi-control' && !channels.has(edit.channel))
      throw new ScoreError('invalid-edit', 'Choose a MIDI channel assigned to this part.');
    const batch = pending.get(edit.trackId) ?? [];
    batch.push(edit);
    pending.set(edit.trackId, batch);
  }
  const tracks = new Map(document.controlTracks?.map(track => [track.partId, track]));
  let changed = false, midiControlSelection: string | undefined;
  for (const [partId, batch] of pending) {
    const previous = tracks.get(partId)?.events ?? [];
    const events = previous.slice(), controls = new Map(events.map(event => [event.eventId, event]));
    const relocated = editControls(events, controls, batch, endTick,
      (eventId, { tick, channel, control }) => ({ eventId, tick, channel, control: { ...control } }),
      edit => firstAtOrAfter(events, edit.tick + 1), isDeepStrictEqual);
    const single = edits.length === 1 ? edits[0] : undefined;
    if (single?.type === 'insert-midi-control') midiControlSelection = relocated.values().next().value;
    if (single?.type === 'update-midi-control') midiControlSelection = single.eventId;
    if (isDeepStrictEqual(previous, events)) continue;
    changed = true;
    if (events.length) tracks.set(partId, { partId, events });
    else tracks.delete(partId);
  }
  if (changed) {
    document = { ...document };
    if (tracks.size) document.controlTracks = [...tracks.values()];
    else delete document.controlTracks;
  }
  return { document, ...(midiControlSelection && { midiControlSelection }) };
}

export function applyMidiControlEdits(document: ScoreDocument, edits: readonly ScoreMidiControlEdit[]) {
  const placedControls = new Map<ScorePerformanceGroup, ReadonlySet<string>>();
  if (hasNotationControlTracks(document.groups)) return { ...editNotation(document, edits), placedControls };
  const single = edits.length === 1 ? edits[0] : undefined;
  let midiControlSelection = single?.type === 'update-midi-control' ? single.eventId : undefined;
  const pending = new Map<MidiPerformanceTrack, ScoreMidiControlEdit[]>();
  for (const edit of edits) {
    const group = document.groups.find(item => item.id === edit.groupId);
    const track = group && nativeMidi(group) && group.performance.tracks.find(item => item.id === edit.trackId);
    if (!track) throw new ScoreError('invalid-edit', 'Choose a MIDI control track.');
    const batch = pending.get(track) ?? [];
    batch.push(edit);
    pending.set(track, batch);
  }
  const groups = document.groups.map(group => {
    if (!nativeMidi(group)) return group;
    const placed = new Set<string>();
    const tracks = group.performance.tracks.map(track => {
      const batch = pending.get(track);
      return batch ? editTrack(track, batch, placed) : track;
    });
    if (tracks.every((track, i) => track === group.performance.tracks[i])) return group;
    checkSplitSysEx(tracks, placed);
    if (single?.type === 'insert-midi-control') midiControlSelection = placed.values().next().value;
    const performance = { ...group.performance, tracks };
    // Moving/removing a control can join two deltas beyond SMF's VLQ limit. Also enforce file and event budgets.
    try { writeMidiPerformance(performance); }
    catch (error) {
      if (error instanceof MidiPerformanceError) throw new ScoreError('invalid-edit', error.displayMessage);
      throw error;
    }
    const next = { ...group, performance };
    if (placed.size) placedControls.set(next, placed);
    return next;
  });
  return {
    placedControls,
    document: groups.every((group, i) => group === document.groups[i]) ? document : { ...document, groups },
    ...(midiControlSelection && { midiControlSelection }),
  };
}
