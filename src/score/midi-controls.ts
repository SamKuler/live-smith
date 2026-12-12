import { checkSplitSysEx } from './midi-sysex.js';
import { randomUUID } from 'node:crypto';
import { Validator } from '@cfworker/json-schema';
import { MIDI_CONTROL_PAGE_SCHEMA } from './midi-control-schema.js';
import type { ScoreMidiControl, ScoreMidiControlEdit, ScoreMidiControlInspection, ScoreMidiControlQuery } from './midi-control-types.js';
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
  return document.groups.some(nativeMidi);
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

function channelEvent(id: string, edit: Exclude<ScoreMidiControlEdit, {type:'remove-midi-control'}>): ChannelEvent {
  const { tick, control } = edit, channel = edit.channel - 1;
  const event = { kind: 'channel' as const, id, tick };
  switch (control.kind) {
    case 'cc': return { ...event, status: 0xb0 | channel, data: [control.controller, control.value] };
    case 'program-change': return { ...event, status: 0xc0 | channel, data: [control.value] };
    case 'pitch-bend': {
      const value = control.value + 8192;
      return { ...event, status: 0xe0 | channel, data: [value & 127, value >> 7] };
    }
  }
}

export function inspectMidiControls(document: ScoreDocument, query: ScoreMidiControlQuery): ScoreMidiControlInspection {
  if (!queryValidator.validate(query).valid) throw new ScoreError('invalid-edit', 'Choose a valid MIDI control filter and page.');
  const sources = document.groups.filter(nativeMidi).flatMap(group =>
    group.performance.tracks.map((track, index) => ({ group, track, index: index + 1 })));
  const selected = query.groupId === undefined
    ? sources.find(({track}) => track.events.some(event => isMidiNoteOn(event) || isControl(event))) ?? sources[0]
    : sources.find(({group, track}) => group.id === query.groupId && track.id === query.trackId);
  if (!selected) throw new ScoreError('invalid-edit', 'Choose an imported MIDI track.');
  const tracks = sources.map(({group, track, index}) => {
    const channels = new Set<number>();
    for (const event of track.events) if (event.kind === 'channel') channels.add((event.status & 15) + 1);
    return { groupId: group.id, trackId: track.id, index, name: trackName(group.performance, track.id).trim(),
      ticksPerQuarterNote: group.performance.ticksPerQuarterNote, endTick: track.events.at(-1)!.tick,
      channels: [...channels].sort((a,b) => a - b) };
  });
  const { limit = 32 } = query;
  let offset = query.offset ?? 0, total = 0, port = 0;
  let events: ScoreMidiControlInspection['events'] = [];
  let searchPage: typeof events | undefined = query.focusEventId === undefined ? undefined : [];
  for (const event of selected.track.events) {
    port = midiPortPrefix(event) ?? port;
    if (query.tick !== undefined) {
      if (event.tick > query.tick) break;
      if (event.tick < query.tick) continue;
    }
    if (!isControl(event)) continue;
    const channel = (event.status & 15) + 1;
    if (query.channel !== undefined && channel !== query.channel) continue;
    const control = readControl(event);
    if (query.kind !== undefined && control.kind !== query.kind) continue;
    if (query.controller !== undefined && (control.kind !== 'cc' || control.controller !== query.controller)) continue;
    const point = { eventId: event.id, tick: event.tick, channel, port, control };
    if (total >= offset && events.length < limit) events.push(point);
    if (searchPage) {
      if (total % limit === 0) searchPage.length = 0;
      searchPage.push(point);
      if (event.id === query.focusEventId) {
        offset = total - total % limit;
        events = searchPage;
        searchPage = undefined;
      }
    }
    total++;
  }
  if (offset > total) throw new ScoreError('invalid-edit', 'Score page is out of range.');
  return { groupId: selected.group.id, trackId: selected.track.id, tracks, offset, limit, total, events };
}

/** A control uses the final route at its tick. Only an attack on that receiver needs to follow it. */
function insertionIndex(events: MidiPerformanceEvent[], prefixes: MidiPerformanceEvent[], tick: number, channel: number) {
  let low = 0, high = events.length - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (events[mid]!.tick < tick) low = mid + 1;
    else high = mid;
  }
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

function editTrack(track: MidiPerformanceTrack, edits: ScoreMidiControlEdit[], placed: Set<string>): MidiPerformanceTrack {
  const events = track.events.slice(), end = events.at(-1)!.tick;
  const controls = new Map<string, ChannelEvent>(), prefixes: MidiPerformanceEvent[] = [];
  const relocated = new Set<string>();
  for (const event of events) {
    if (isControl(event)) controls.set(event.id, event);
    else if (event.kind === 'meta' && event.metaType === 0x21) prefixes.push(event);
  }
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
    let event = channelEvent(original?.id ?? 'control-' + randomUUID(), edit);
    if (original?.tick === edit.tick && edit.beforeEventId === undefined) {
      if (sameEvent(original, event)) continue;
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
      } else index = insertionIndex(events, prefixes, edit.tick, edit.channel);
      if (!original || index !== previous || original.tick !== event.tick) relocated.add(event.id);
      else if (sameEvent(event, original)) event = original;
      events.splice(index, 0, event);
    }
    controls.set(event.id, event);
  }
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

export function applyMidiControlEdits(document: ScoreDocument, edits: readonly ScoreMidiControlEdit[]) {
  const single = edits.length === 1 ? edits[0] : undefined;
  let midiControlSelection = single?.type === 'update-midi-control' ? single.eventId : undefined;
  const pending = new Map<MidiPerformanceTrack, ScoreMidiControlEdit[]>();
  for (const edit of edits) {
    const group = document.groups.find(item => item.id === edit.groupId);
    const track = group && nativeMidi(group) && group.performance.tracks.find(item => item.id === edit.trackId);
    if (!track) throw new ScoreError('invalid-edit', 'Choose an imported MIDI track.');
    const batch = pending.get(track) ?? [];
    batch.push(edit);
    pending.set(track, batch);
  }
  const placedControls = new Map<ScorePerformanceGroup, ReadonlySet<string>>();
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
