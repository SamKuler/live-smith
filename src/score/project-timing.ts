import Fraction from 'fraction.js';
import { MAX_STANDARD_MIDI_EVENTS } from '../attachments/midi.js';
import { createStorageId, isSafeStorageId } from '../storage/id.js';
import { isPlainJsonObject } from '../tools/parameters.js';
import { parseScoreOwnerEdits } from './commands.js';
import { midiTempoPeriod } from './global-controls.js';
import { midiMeter } from './meter-projection.js';
import { rational } from './rhythm-time.js';
import {
  ScoreError,
  type ProjectMeterEvent,
  type ProjectTempoEvent,
  type ScoreProjectTiming,
  type ScoreTimingEdit,
} from './types.js';

function invalid(message: string): never {
  throw new ScoreError('invalid-edit', message);
}

function beat(value: string) {
  const at = rational(value);
  if (at.compare(0) < 0) invalid('Choose a project beat at or after zero.');
  return at.toFraction();
}
export function tempoPeriod(bpm: number) {
  return midiTempoPeriod(bpm) ?? invalid('MIDI export cannot represent this MIDI tempo.');
}
function barLengthFields(at: string, duration: string | undefined) {
  return duration === undefined ? {} : at === '0' ? { pickup: duration } : { firstBarLength: duration };
}
export function relocateProjectMeter(event: ProjectMeterEvent, at: string): ProjectMeterEvent {
  const { pickup, firstBarLength, ...meter } = event;
  return { ...meter, at, ...barLengthFields(at, pickup ?? firstBarLength) };
}
function meterEvent(
  id: string,
  edit: Extract<ScoreTimingEdit, { type: 'set-project-meter' }>,
  previous?: ProjectMeterEvent
): ProjectMeterEvent {
  if (!midiMeter(edit.groups)) invalid('MIDI export cannot represent this meter.');
  const at = beat(edit.at);
  if (edit.pickup != null && at !== '0') invalid('Choose a pickup at the start of the project.');
  if (edit.firstBarLength != null && at === '0') invalid('Choose Pickup for the opening bar.');
  const full = edit.groups.reduce((extent, g) => extent.add(new Fraction(g.beats * 4, g.beatType)), new Fraction(0));
  const explicit = edit.pickup !== undefined ? edit.pickup : edit.firstBarLength;
  const inherited = previous?.pickup ?? previous?.firstBarLength;
  let duration: string | undefined;
  if (explicit != null) {
    const length = rational(explicit);
    if (length.compare(0) <= 0 || length.compare(full) >= 0)
      invalid('Choose a first bar shorter than its time signature.');
    duration = length.toFraction();
  } else if (explicit === undefined && inherited && rational(inherited).compare(full) < 0) {
    duration = inherited;
  }
  return {
    id,
    at,
    groups: edit.groups.map((g) => ({ ...g })),
    ...(edit.symbol ? { symbol: edit.symbol } : {}),
    ...barLengthFields(at, duration),
  };
}
function tempoEvent(id: string, edit: Extract<ScoreTimingEdit, { type: 'set-project-tempo' }>): ProjectTempoEvent {
  const at = beat(edit.at),
    { bpm, ramp } = edit;
  tempoPeriod(bpm);
  if (!ramp) return { id, at, bpm };
  const endAt = beat(ramp.endAt);
  tempoPeriod(ramp.endBpm);
  if (rational(endAt).compare(at) <= 0 || ramp.endBpm === bpm)
    invalid('Choose a later endpoint and a different ending tempo.');
  return { id, at, bpm, ramp: { endAt, endBpm: ramp.endBpm } };
}

function ordered<T extends ProjectTempoEvent | ProjectMeterEvent>(events: T[]): T[] {
  if (events.length > 4096) invalid('A project timing map accepts up to 4096 events of each kind.');
  events.sort((a, b) => rational(a.at).compare(b.at));
  for (const [i, event] of events.entries()) {
    const next = events[i + 1];
    if (
      next &&
      (event.at === next.at || ('ramp' in event && event.ramp && rational(event.ramp.endAt).compare(next.at) > 0))
    )
      invalid('Project timing events of the same kind must have distinct starts and non-overlapping spans.');
  }
  return events;
}
export function editProjectTiming(
  timing: ScoreProjectTiming | undefined,
  edit: ScoreTimingEdit
): ScoreProjectTiming | undefined {
  let meter = timing?.meter ?? [],
    tempo = timing?.tempo ?? [];
  if (edit.type === 'remove-project-timing') {
    if (![...meter, ...tempo].some((e) => e.id === edit.eventId)) invalid('Choose an existing project timing event.');
    meter = meter.filter((e) => e.id !== edit.eventId);
    tempo = tempo.filter((e) => e.id !== edit.eventId);
  } else {
    const group = edit.type === 'set-project-meter' ? meter : tempo;
    const existing = edit.eventId
      ? group.find((e) => e.id === edit.eventId)
      : group.find((e) => e.at === beat(edit.at));
    if (edit.eventId && !existing) invalid('Choose an existing project timing event.');
    const id = existing?.id ?? createStorageId('timing');
    if (edit.type === 'set-project-meter') {
      const old = meter.find((e) => e.id === id),
        event = meterEvent(id, edit, old);
      if (old?.midi) event.midi = { ...old.midi };
      const first = event.groups[0]!;
      if (
        !edit.symbol &&
        old?.symbol &&
        (old.symbol === 'normal' ||
          (event.groups.length === 1 &&
            (old.symbol === 'common'
              ? first.beats === 4 && first.beatType === 4
              : first.beats === 2 && first.beatType === 2)))
      )
        event.symbol = old.symbol;
      meter = ordered([...meter.filter((e) => e.id !== id), event]);
    } else tempo = ordered([...tempo.filter((e) => e.id !== id), tempoEvent(id, edit)]);
  }
  return meter.length || tempo.length
    ? { ...(meter.length ? { meter } : {}), ...(tempo.length ? { tempo } : {}) }
    : undefined;
}

export function snapshotProjectTiming(value: unknown): ScoreProjectTiming | undefined {
  if (value === undefined) return undefined;
  if (!isPlainJsonObject(value) || Object.keys(value).some((k) => k !== 'tempo' && k !== 'meter'))
    invalid('Choose a valid project timing map.');
  const ids = new Set<string>(),
    meter: ProjectMeterEvent[] = [],
    tempo: ProjectTempoEvent[] = [];
  for (const kind of ['meter', 'tempo'] as const) {
    const entries = value[kind];
    if (entries === undefined) continue;
    if (!Array.isArray(entries) || entries.length > 4096) invalid('Choose a valid project timing map.');
    for (const entry of entries) {
      if (!isPlainJsonObject(entry)) invalid('Choose a valid project timing event.');
      const { id, midi, ...fields } = entry;
      if (
        midi !== undefined &&
        (kind !== 'meter' ||
          !isPlainJsonObject(midi) ||
          Object.keys(midi).length !== 2 ||
          ![midi.metronome, midi.thirtyseconds].every(
            (n) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 255
          ))
      )
        invalid('Choose valid MIDI metronome fields.');
      if (!isSafeStorageId(id) || ids.has(id) || 'type' in fields || 'eventId' in fields)
        invalid('Choose a unique project timing event ID.');
      ids.add(id);
      const edit = parseScoreOwnerEdits([{ ...fields, type: 'set-project-' + kind }])[0]!;
      if (edit.type === 'set-project-meter') {
        // Older saved owners could carry their opening pickup field through a project shift.
        const { pickup, firstBarLength, ...fields } = edit;
        const shortBar = barLengthFields(beat(edit.at), pickup ?? firstBarLength ?? undefined);
        meter.push({
          ...meterEvent(id, { ...fields, ...shortBar }),
          ...(midi ? { midi: { metronome: Number(midi.metronome), thirtyseconds: Number(midi.thirtyseconds) } } : {}),
        });
      }
      if (edit.type === 'set-project-tempo') tempo.push(tempoEvent(id, edit));
    }
  }
  return meter.length || tempo.length
    ? { ...(meter.length ? { meter: ordered(meter) } : {}), ...(tempo.length ? { tempo: ordered(tempo) } : {}) }
    : undefined;
}

export function effectiveMeters(events: ProjectMeterEvent[]): ProjectMeterEvent[] {
  return events[0]?.at === '0' ? events : [{ id: '', at: '0', groups: [{ beats: 4, beatType: 4 }] }, ...events];
}

export interface TempoSample {
  at: Fraction;
  bpm: number;
  id: string;
  eventId: string;
  label?: 'accel.' | 'rit.';
  visible: boolean;
  precedingEnd?: { eventId: string; bpm: number };
}
/** Linear BPM in quarter-note time. Dyadic subdivisions preserve the endpoint grid and bound the SMF event count. */
export function tempoSamples(events: ProjectTempoEvent[]): TempoSample[] {
  const samples = new Map<string, TempoSample>();
  function put(sample: TempoSample) {
    const position = sample.at.toFraction(),
      prior = samples.get(position);
    if (prior?.visible) sample.precedingEnd = { eventId: prior.eventId, bpm: prior.bpm };
    samples.set(position, sample);
    if (samples.size > MAX_STANDARD_MIDI_EVENTS) invalid('Project tempo sampling exceeds the MIDI event limit.');
  }
  if (events[0]?.at !== '0') put({ at: new Fraction(0), bpm: 120, id: 'default', eventId: '', visible: false });
  for (const { id, at, bpm, ramp } of events) {
    const start = rational(at);
    put({
      id,
      eventId: id,
      at: start,
      bpm,
      visible: true,
      ...(ramp ? { label: ramp.endBpm > bpm ? 'accel.' : 'rit.' } : {}),
    });
    if (!ramp) continue;
    const length = rational(ramp.endAt).sub(start);
    const count = Math.min(512, 2 ** Math.max(1, Math.ceil(Math.log2(length.valueOf() * 32))));
    for (let i = 1; i <= count; i++)
      put({
        id: id + '·' + (i === count ? 'end' : i),
        eventId: id,
        at: start.add(length.mul(i).div(count)),
        bpm: i === count ? ramp.endBpm : bpm + ((ramp.endBpm - bpm) * i) / count,
        visible: i === count,
      });
  }
  return [...samples.values()];
}
