import { Buffer } from 'node:buffer';
import Fraction from 'fraction.js';
import TinyQueue from 'tinyqueue';
import { MAX_MIDI_ATTACHMENT_BYTES } from '../attachments/contracts.js';
import { MAX_STANDARD_MIDI_EVENTS } from '../attachments/midi.js';
import { throwIfAborted } from '../runtime/host.js';
import { exportClipMidi } from './clip-midi-export.js';
import { indexMusicXml } from './index.js';
import { exportXmlScoreMidi, type MixedXmlContext } from './midi-export.js';
import { midiTickGrid } from './midi-tick-grid.js';
import { parseMidiPerformance, performanceNotes, writeMidiPerformance, type MidiPerformanceEvent, type MidiPerformanceState } from './midi-performance.js';
import { snapshotScoreDocument } from './snapshot.js';
import { child, parseMusicXml } from './xml.js';
import { ScoreError, type ScoreDocumentV2 } from './types.js';

const fail = (message: string): never => { throw new ScoreError('unsupported-musicxml', message); };
type Timed = { event: MidiPerformanceEvent; at: Fraction; exact: boolean };
type MapValue = { source: string; stream: string; kind: 'tempo' | 'meter'; at: Fraction; value: string };

/** Combine existing performance writers on one bounded, rational time grid. */
export async function exportMixedScoreMidi(document: ScoreDocumentV2, options: { signal?: AbortSignal }): Promise<Uint8Array> {
  const validated = snapshotScoreDocument(document);
  if (validated.version !== 2) return fail('Mixed MIDI export requires a grouped score.');
  const targetXml = parseMusicXml(validated.xml), index = indexMusicXml(targetXml), excluded = new Set(validated.bindings.map(value => value.noteId));
  const unboundParts = new Set([...index.notes.values()].filter(note => !excluded.has(note.view.id) && note.view.kind !== 'rest').map(note => note.view.partId));
  const xmlParts = new Set(unboundParts);
  for (const binding of validated.bindings) {
    const group = validated.groups.find(value => value.id === binding.source.groupId);
    if (!group?.routing) continue;
    const part = index.notes.get(binding.noteId)!.view.partId, defaultId = validated.defaults.find(value => value.partId === part)?.groupId;
    const owner = validated.groups.find(value => value.id === defaultId);
    if (!(owner?.kind === 'midi' && !owner.routing)) xmlParts.add(part);
  }
  const mixed: MixedXmlContext = { excluded, parts: xmlParts };
  const xmlBytes = await exportXmlScoreMidi(validated, options, mixed);
  const xmlState = parseMidiPerformance(xmlBytes, options), maps: MapValue[] = [], tracks: Timed[][] = [];
  const expectedPairs: { on: string; off: string }[] = [];
  const recordPairs = (state: MidiPerformanceState, trackId: string, trackIndex: number) => {
    const track = state.tracks.find(value => value.id === trackId)!;
    const ids = new Map(track.events.map((event, order) => [event.id, `mixed-${trackIndex}-${order}`]));
    for (const note of performanceNotes(state)) if (note.trackId === trackId) expectedPairs.push({ on: ids.get(note.onEventId)!, off: ids.get(note.offEventId)! });
  };
  type Owner = { group: string; hasControl: boolean; notes: { pitch: number; start: Fraction; end: Fraction }[] };
  const route = (port: number, channel: number) => `${port}:${channel}`;
  const usedChannels = new Set<string>(), midiOwners = new Map<string, Owner[]>();
  const portsFor = (track: MidiPerformanceState['tracks'][number]) => {
    let port = 0; const ports = new Map<string, number>();
    for (const event of track.events) {
      if (event.kind === 'meta' && event.metaType === 0x21) {
        const data = Buffer.from(event.dataBase64, 'base64');
        port = data[0]!;
      }
      ports.set(event.id, port);
    }
    return ports;
  };
  const addOwner = (port: number, channel: number, owner: Owner) => {
    const key = route(port, channel), values = midiOwners.get(key) ?? [];
    values.push(owner); midiOwners.set(key, values); usedChannels.add(key);
  };
  for (const group of validated.groups) if (group.kind === 'midi' && !group.routing) {
    const notes = performanceNotes(group.performance), owners = new Map<string, Owner>();
    for (const track of group.performance.tracks) {
      const ports = portsFor(track), ppq = group.performance.ticksPerQuarterNote;
      const ensure = (port: number, channel: number) => {
        const key = route(port, channel), owner = owners.get(key) ?? { group: group.id, hasControl: false, notes: [] };
        owners.set(key, owner); return owner;
      };
      for (const note of notes.filter(note => note.trackId === track.id)) {
        const port = ports.get(note.onEventId)!;
        if (port !== ports.get(note.offEventId)) fail('A MIDI note crosses a source port change.');
        ensure(port, note.channel - 1).notes.push({ pitch: note.pitch, start: new Fraction(note.startTick, ppq), end: new Fraction(note.endTick, ppq) });
      }
      const pairedEvents = new Set(notes.filter(note => note.trackId === track.id).flatMap(note => [note.onEventId, note.offEventId]));
      for (const event of track.events) if (event.kind === 'channel') {
        const owner = ensure(ports.get(event.id)!, event.status & 15);
        if (!pairedEvents.has(event.id) && !((event.status & 0xf0) === 0xc0 && event.data[0] === 0)) owner.hasControl = true;
      }
    }
    for (const [key, owner] of owners) {
      const [port, channel] = key.split(':').map(Number); addOwner(port!, channel!, owner);
    }
  }
  const allocate = (port: number) => {
    const channel = Array.from({ length: 16 }, (_, i) => i).find(value => value !== 9 && !usedChannels.has(route(port, value)));
    if (channel === undefined) return fail('Mixed MIDI export has exhausted available channels.');
    usedChannels.add(route(port, channel)); return channel;
  };
  const xmlChannels = new Map<string, number>();
  const partRoutes = new Map<string, { port: number; channel: number; context: string; trackId?: string }>();
  const sharedTracks = new Map<string, Set<number>>(), contextTracks = new Set<number>();
  const routeKey = (value: { port: number; channel: number; context: string }) => JSON.stringify([value.context, value.port, value.channel]);
  const share = (key: string, track: number) => { const group = sharedTracks.get(key) ?? new Set<number>(); group.add(track); sharedTracks.set(key, group); };
  const partRoute = (partId: string, instrumentId?: string) => {
    const cacheKey = JSON.stringify([partId, instrumentId ?? null]);
    const cached = partRoutes.get(cacheKey); if (cached) return cached;
    const defaultId = validated.defaults.find(value => value.partId === partId)?.groupId;
    const owner = validated.groups.find(value => value.id === defaultId);
    let result: { port: number; channel: number; context: string; trackId?: string };
    if (owner?.kind === 'midi' && !owner.routing) {
      const part = owner.parts.find(value => value.partId === partId)!;
      const track = owner.performance.tracks.find(value => value.id === part.trackId)!;
      const eventPorts = portsFor(track), ports = new Set<number>();
      let currentPort = 0, previousTick = 0;
      for (const event of track.events) {
        // The current state applies throughout every positive-duration interval.
        if (event.tick > previousTick) ports.add(currentPort);
        previousTick = event.tick;
        if (event.kind === 'meta' && event.metaType === 0x21) currentPort = eventPorts.get(event.id)!;
        else if (event.kind === 'channel' || event.kind === 'sysex') ports.add(currentPort);
      }
      // The state after the last event also applies to later pasted notes.
      ports.add(currentPort);
      if (ports.size !== 1) return fail('The destination MIDI route changes port over time.');
      result = { port: [...ports][0]!, channel: part.channel - 1, context: owner.id, trackId: part.trackId };
    } else {
      const routes = mixed.routes?.get(partId) ?? [];
      const chosen = instrumentId ? routes.find(value => value.id === instrumentId) : routes.length === 1 ? routes[0] : undefined;
      if (!chosen) return fail('Choose an unambiguous destination instrument for MIDI playback.');
      const { port, channel: original, explicit } = chosen, key = route(port, original);
      let channel = xmlChannels.get(key);
      if (channel === undefined) {
        if (original === 9 || explicit) {
          if (usedChannels.has(key)) return fail('The destination XML and MIDI source have independent control state on one channel.');
          channel = original; usedChannels.add(key);
        } else channel = allocate(port);
        xmlChannels.set(key, channel);
      }
      result = { port, channel, context: `xml:${key}` };
    }
    partRoutes.set(cacheKey, result); return result;
  };
  const addPartOwner = (_partId: string, state: MidiPerformanceState, trackId: string, routeValue: { port: number; channel: number; context: string }) => {
    const notes = performanceNotes(state).filter(note => note.trackId === trackId);
    addOwner(routeValue.port, routeValue.channel, { group: routeValue.context, hasControl: false, notes: notes.map(note => ({ pitch: note.pitch, start: new Fraction(note.startTick, state.ticksPerQuarterNote), end: new Fraction(note.endTick, state.ticksPerQuarterNote) })) });
  };
  for (const binding of validated.bindings) {
    const owner = validated.groups.find(group => group.id === binding.source.groupId);
    if (owner?.routing) { const note = index.notes.get(binding.noteId)!; partRoute(note.view.partId, child(note.element, 'instrument')?.getAttribute('id') ?? undefined); }
  }
  for (const group of validated.groups) {
    throwIfAborted(options.signal);
    if (group.kind === 'midi' && group.routing) {
      const notes = performanceNotes(group.performance), ppq = group.performance.ticksPerQuarterNote;
      const routed = new Map<string, { destination: ReturnType<typeof partRoute>; notes: typeof notes }>();
      for (const note of notes) {
        const bound = validated.bindings.filter(binding => binding.source.groupId === group.id && binding.source.sourceId === note.id);
        const destinations = bound.map(binding => { const entry = index.notes.get(binding.noteId)!; return partRoute(entry.view.partId, child(entry.element, 'instrument')?.getAttribute('id') ?? undefined); });
        if (!destinations.length || new Set(destinations.map(routeKey)).size !== 1) return fail('A sustained note needs one destination instrument.');
        const destination = destinations[0]!, key = routeKey(destination), entry = routed.get(key) ?? { destination, notes: [] };
        entry.notes.push(note); routed.set(key, entry);
      }
      for (const { destination, notes: selected } of routed.values()) {
        const ids = new Set(selected.flatMap(note => [note.onEventId, note.offEventId]));
        const sourceEvents = group.performance.tracks.flatMap(track => track.events.filter(event => ids.has(event.id))).sort((a, b) => a.tick - b.tick);
        const sourceState: MidiPerformanceState = { version: 1, format: 0, ticksPerQuarterNote: ppq, nextNoteId: 1, tracks: [{ id: 'fragment', events: [...sourceEvents, { id: 'fragment-end', tick: sourceEvents.at(-1)?.tick ?? 0, kind: 'meta', metaType: 0x2f, dataBase64: '' }] }] };
        const reconstructed = new Map(performanceNotes(sourceState).map(note => [note.onEventId, note.offEventId]));
        if (selected.some(note => reconstructed.get(note.onEventId) !== note.offEventId)) return fail('Merging destination routes changes source note pairing.');
        recordPairs(sourceState, 'fragment', tracks.length); addPartOwner('', sourceState, 'fragment', destination); share(routeKey(destination), tracks.length);
        const values: Timed[] = sourceState.tracks[0]!.events.map(event => ({ event: event.kind === 'channel' ? { ...event, status: (event.status & 0xf0) | destination.channel } : event, at: new Fraction(event.tick, ppq), exact: true }));
        if (destination.port) values.push({ at: new Fraction(0), exact: true, event: { id: `port-${group.id}-${tracks.length}`, tick: 0, kind: 'meta', metaType: 0x21, dataBase64: Buffer.from([destination.port]).toString('base64') } });
        tracks.push(values);
      }
    } else if (group.kind === 'midi') {
      const ppq = group.performance.ticksPerQuarterNote;
      for (const track of group.performance.tracks) {
        recordPairs(group.performance, track.id, tracks.length);
        const values: Timed[] = [];
        for (const routeValue of partRoutes.values()) if (routeValue.context === group.id && routeValue.trackId === track.id) { share(routeKey(routeValue), tracks.length); contextTracks.add(tracks.length); }
        for (const event of track.events) {
          const at = new Fraction(event.tick, ppq);
          values.push({ event, at, exact: true });
          if (event.kind === 'meta' && (event.metaType === 0x51 || event.metaType === 0x58)) {
            const data = Buffer.from(event.dataBase64, 'base64');
            if (event.metaType === 0x51 && data.length === 3) maps.push({ source: `group:${group.id}`, stream: track.id, kind: 'tempo', at, value: String(data.readUIntBE(0, 3)) });
            if (event.metaType === 0x58 && data.length >= 2) maps.push({ source: `group:${group.id}`, stream: track.id, kind: 'meter', at, value: `${data[0]}/${2 ** data[1]!}` });
          }
        }
        tracks.push(values);
      }
    } else if (group.routing) {
      const routed = new Map<string, { destination: ReturnType<typeof partRoute>; sourceIds: Set<string> }>(), sourceRoutes = new Map<string, string>();
      for (const binding of validated.bindings.filter(value => value.source.groupId === group.id)) {
        const note = index.notes.get(binding.noteId)!, destination = partRoute(note.view.partId, child(note.element, 'instrument')?.getAttribute('id') ?? undefined), key = routeKey(destination);
        const previous = sourceRoutes.get(binding.source.sourceId); if (previous && previous !== key) return fail('A sustained note needs one destination instrument.');
        sourceRoutes.set(binding.source.sourceId, key);
        const entry = routed.get(key) ?? { destination, sourceIds: new Set<string>() }; entry.sourceIds.add(binding.source.sourceId); routed.set(key, entry);
      }
      for (const { destination, sourceIds } of routed.values()) {
        const bytes = await exportClipMidi({ sources: group.sources.filter(note => sourceIds.has(note.id)), sourceOrigin: group.sourceOrigin, endpointResiduals: group.endpointResiduals.filter(value => sourceIds.has(value.sourceId)), bindings: [], partId: '' }, options.signal);
        const state = parseMidiPerformance(bytes, options);
        for (const track of state.tracks) {
          recordPairs(state, track.id, tracks.length); addPartOwner('', state, track.id, destination); share(routeKey(destination), tracks.length);
          const values: Timed[] = track.events.map(event => ({ event: event.kind === 'channel' ? { ...event, status: (event.status & 0xf0) | destination.channel } : event, at: new Fraction(event.tick, state.ticksPerQuarterNote), exact: false }));
          if (destination.port) values.push({ at: new Fraction(0), exact: false, event: { id: `port-${group.id}-${track.id}`, tick: 0, kind: 'meta', metaType: 0x21, dataBase64: Buffer.from([destination.port]).toString('base64') } });
          tracks.push(values);
        }
      }
    } else {
      const bytes = await exportClipMidi({ sources: group.sources, sourceOrigin: group.sourceOrigin, endpointResiduals: group.endpointResiduals, bindings: [], partId: '' }, options.signal);
      const state = parseMidiPerformance(bytes, options);
      const hasNotes = state.tracks.some(track => track.events.some(event => event.kind === 'channel'));
      if (!hasNotes) continue;
      const channel = allocate(0);
      for (const track of state.tracks) {
        recordPairs(state, track.id, tracks.length);
        tracks.push(track.events.map(event => ({ event: event.kind === 'channel' ? { ...event, status: (event.status & 0xf0) | channel } : event,
        at: new Fraction(event.tick, state.ticksPerQuarterNote), exact: false })));
      }
    }
  }
  const xmlNotes = performanceNotes(xmlState);
  for (const [trackIndex, track] of xmlState.tracks.entries()) {
    const partId = mixed.trackParts?.[trackIndex] || undefined;
    const contextRoutes = partId ? [...partRoutes.entries()].filter(([key, value]) => JSON.parse(key)[0] === partId && value.context.startsWith('xml:')).map(([, value]) => value) : [];
    const contextRoute = contextRoutes[0];
    if (trackIndex > 0 && !unboundParts.has(partId ?? '') && !contextRoutes.length) continue;
    for (const value of contextRoutes) { share(routeKey(value), tracks.length); contextTracks.add(tracks.length); }
    const events: Timed[] = [], ports = portsFor(track), drumOwners = new Map<number, Owner>();
    for (const note of xmlNotes.filter(note => note.trackId === track.id && note.channel === 10)) {
      const port = ports.get(note.onEventId)!;
      if (port !== ports.get(note.offEventId)) fail('A MIDI note crosses a source port change.');
      const owner = drumOwners.get(port) ?? { group: contextRoute?.context ?? `xml:${track.id}`, hasControl: false, notes: [] };
      owner.notes.push({ pitch: note.pitch, start: new Fraction(note.startTick, xmlState.ticksPerQuarterNote), end: new Fraction(note.endTick, xmlState.ticksPerQuarterNote) });
      drumOwners.set(port, owner);
    }
    const paired = new Set(xmlNotes.filter(note => note.trackId === track.id).flatMap(note => [note.onEventId, note.offEventId]));
    for (const event of track.events) {
      if (event.kind === 'meta' && (event.metaType === 0x51 || event.metaType === 0x58)) continue;
      let mapped = event;
      if (event.kind === 'channel') {
        const original = event.status & 15, port = ports.get(event.id)!, key = route(port, original);
        if (original === 9) {
          const owner = drumOwners.get(port) ?? { group: contextRoute?.context ?? `xml:${track.id}`, hasControl: false, notes: [] };
          if (!paired.has(event.id) && !((event.status & 0xf0) === 0xc0 && event.data[0] === 0)) owner.hasControl = true;
          drumOwners.set(port, owner); usedChannels.add(key);
        } else {
          if (!xmlChannels.has(key)) xmlChannels.set(key, allocate(port));
          mapped = { ...event, status: (event.status & 0xf0) | xmlChannels.get(key)! };
        }
      }
      events.push({ event: mapped, at: new Fraction(event.tick, xmlState.ticksPerQuarterNote), exact: false });
    }
    for (const [port, owner] of drumOwners) addOwner(port, 9, owner);
    if (events.some(value => value.event.kind !== 'meta' || value.event.metaType !== 0x2f)) {
      recordPairs(xmlState, track.id, tracks.length); tracks.push(events);
    }
  }
  for (const owners of midiOwners.values()) if (owners.length > 1) {
    if (new Set(owners.map(owner => owner.group)).size > 1 && owners.some(owner => owner.hasControl)) fail('MIDI source groups sharing a channel have independent control state.');
    for (let i = 0; i < owners.length; i++) for (let j = i + 1; j < owners.length; j++) {
      for (const left of owners[i]!.notes) for (const right of owners[j]!.notes) {
        if (left.pitch === right.pitch && (owners[i]!.group === owners[j]!.group ? left.start.compare(right.end) < 0 && right.start.compare(left.end) < 0 : left.start.compare(right.end) <= 0 && right.start.compare(left.end) <= 0))
          fail('MIDI source groups sharing a channel have ambiguous same-pitch note identities.');
      }
    }
  }
  const mapTrack: Timed[] = [];
  for (const map of mixed.maps ?? []) {
    const event = map.event;
    if (event?.type === 'setTempo') {
      const bytes = Buffer.alloc(3); bytes.writeUIntBE(event.microsecondsPerBeat, 0, 3);
      maps.push({ source: `xml:${map.part}`, stream: map.part, kind: 'tempo', at: map.at, value: String(event.microsecondsPerBeat) });
      mapTrack.push({ at: map.at, exact: false, event: { id: `xml-map-${mapTrack.length}`, tick: 0, kind: 'meta', metaType: 0x51, dataBase64: bytes.toString('base64') } });
    } else if (event?.type === 'timeSignature') {
      const data = Buffer.from([event.numerator, Math.log2(event.denominator), event.metronome, event.thirtyseconds]);
      maps.push({ source: `xml:${map.part}`, stream: map.part, kind: 'meter', at: map.at, value: `${event.numerator}/${event.denominator}` });
      mapTrack.push({ at: map.at, exact: false, event: { id: `xml-map-${mapTrack.length}`, tick: 0, kind: 'meta', metaType: 0x58, dataBase64: data.toString('base64') } });
    }
  }
  if (mapTrack.length) tracks.push(mapTrack);
  if (!tracks.length) tracks.push([]);
  const positions = tracks.flatMap(track => track.map(value => value.at));
  const end = positions.reduce((maximum, at) => at.compare(maximum) > 0 ? at : maximum, new Fraction(0));
  validateMaps(maps, end);
  const grid = midiTickGrid(positions, end, 1);
  for (const owners of midiOwners.values()) for (let i = 0; i < owners.length; i++) for (let j = i + 1; j < owners.length; j++) {
    for (const left of owners[i]!.notes) for (const right of owners[j]!.notes) {
      if (left.pitch === right.pitch && (owners[i]!.group === owners[j]!.group ? grid.tick(left.start) < grid.tick(right.end) && grid.tick(right.start) < grid.tick(left.end) : grid.tick(left.start) <= grid.tick(right.end) && grid.tick(right.start) <= grid.tick(left.end)))
        fail('MIDI source groups sharing a channel have ambiguous same-pitch note identities.');
    }
  }
  if (positions.length + tracks.length > MAX_STANDARD_MIDI_EVENTS) fail('Mixed MIDI export exceeds track or event limits.');
  const parent = tracks.map((_, i) => i);
  const find = (i: number): number => parent[i] === i ? i : (parent[i] = find(parent[i]!));
  for (const group of sharedTracks.values()) {
    const values = [...group];
    for (const value of values.slice(1)) parent[find(value)] = find(values[0]!);
  }
  const components = new Map<number, number[]>();
  tracks.forEach((_, i) => { const root = find(i), values = components.get(root) ?? []; values.push(i); components.set(root, values); });
  if (components.size > 32) fail('Mixed MIDI export exceeds track or event limits.');
  const output = [...components.values()].map((indexes, trackIndex) => {
    const streams = indexes.map(sourceIndex => tracks[sourceIndex]!.map(({ event, at, exact }, order) => {
      if (exact && !at.mul(grid.division).equals(grid.tick(at))) fail('Mixed MIDI export cannot preserve a source event on the available tick grid.');
      return { ...event, id: `mixed-${sourceIndex}-${order}`, tick: grid.tick(at), syntheticPort: event.id.startsWith('port-') };
    }).sort((a, b) => a.tick - b.tick || Number(b.syntheticPort) - Number(a.syntheticPort)));
    const ownEnd = Math.max(0, ...streams.flatMap(stream => stream.filter(event => event.kind === 'meta' && event.metaType === 0x2f).map(event => event.tick)));
    const pending = streams.map(stream => stream.filter(event => !(event.kind === 'meta' && event.metaType === 0x2f)));
    const events: MidiPerformanceEvent[] = [], cursors = pending.map(() => 0);
    const priority = (i: number) => { const event = pending[i]![cursors[i]!]!; return event.kind === 'channel' && ((event.status & 0xf0) === 0x80 || (event.status & 0xf0) === 0x90 && event.data[1] === 0) ? 0 : contextTracks.has(indexes[i]!) || event.syntheticPort ? 1 : 2; };
    const before = (a: number, b: number) => pending[a]![cursors[a]!]!.tick - pending[b]![cursors[b]!]!.tick || priority(a) - priority(b) || a - b;
    const heap = new TinyQueue<number>([], before);
    pending.forEach((stream, i) => { if (stream.length) heap.push(i); });
    while (heap.length) {
      const index = heap.pop()!, event = pending[index]![cursors[index]!]!;
      const { syntheticPort: _syntheticPort, ...outputEvent } = event; events.push(outputEvent);
      cursors[index]!++; if (cursors[index]! < pending[index]!.length) heap.push(index);
    }
    events.push({ kind: 'meta', metaType: 0x2f, dataBase64: '', id: `mixed-${trackIndex}-end`, tick: Math.max(ownEnd, events.at(-1)?.tick ?? 0) });
    return { id: `mixed-${trackIndex}`, events };
  });
  const state: MidiPerformanceState = { version: 1, format: 1, ticksPerQuarterNote: grid.division, nextNoteId: 1, tracks: output };
  const actualPairs = new Map(performanceNotes(state).map(note => [note.onEventId, note.offEventId]));
  if (expectedPairs.some(pair => actualPairs.get(pair.on) !== pair.off)) fail('Mixed MIDI tick rounding changes source note pairing.');
  const bytes = writeMidiPerformance(state, options);
  if (bytes.byteLength > MAX_MIDI_ATTACHMENT_BYTES) fail('Mixed MIDI output exceeds 8 MiB.');
  return bytes;
}

function validateMaps(maps: MapValue[], endTime: Fraction) {
  for (const kind of ['tempo', 'meter'] as const) {
    const values = maps.filter(map => map.kind === kind).sort((a, b) => a.at.compare(b.at));
    const active = new Map<string, string>();
    for (let i = 0; i < values.length;) {
      let end = i + 1; while (end < values.length && values[end]!.at.equals(values[i]!.at)) end++;
      const point = values.slice(i, end), streams = new Map<string, Map<string, string>>();
      for (const map of point) { const values = streams.get(map.source) ?? new Map<string, string>(); values.set(map.stream, map.value); streams.set(map.source, values); }
      for (const [source, streamValues] of streams) {
        const set = new Set(streamValues.values());
        if (set.size > 1) fail('Simultaneous MIDI tempo or meter changes are ambiguous.');
        active.set(source, [...set][0]!);
      }
      if (values[i]!.at.compare(endTime) < 0 && new Set(active.values()).size > 1) fail('Mixed sources have conflicting effective tempo or meter.');
      i = end;
    }
  }
}
