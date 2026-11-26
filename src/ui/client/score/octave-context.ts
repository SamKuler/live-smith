import Fraction from 'fraction.js';
import type { ScoreIndex, ScorePosition, WrittenPitch } from '../../../score/types.js';

type Position = Pick<ScorePosition, 'partId' | 'measureIndex' | 'offset'>;
type OctaveEvent = { at: Fraction | null; delta: number; shift: number | undefined };
type OctaveState = { at: Fraction | null; shift: number | undefined };
type StaffLines = Map<number | null, OctaveState[]>;
const scoreLines = new WeakMap<ScoreIndex, Map<string, StaffLines>>();

function absoluteBeat(index: ScoreIndex, position: Position): Fraction {
  const measures = index.parts.find(part => part.id === position.partId)!.measures;
  const measure = measures[position.measureIndex] ?? measures.at(-1)!;
  return new Fraction(measure.at).add(position.measureIndex === measures.length ? measure.duration : position.offset);
}

// A null start denotes an open line entering the score. An undefined shift denotes ambiguous notation.
function indexOctaveLines(index: ScoreIndex) {
  const events = new Map<string, Map<number | null, OctaveEvent[]>>();
  for (const mark of index.annotations) {
    if (mark.kind !== 'octave-shift' && !(mark.kind === 'endpoint' && mark.spanKind === 'octave-shift')) continue;
    const { partId, staff } = mark.position;
    let part = events.get(partId);
    if (!part) events.set(partId, part = new Map());
    let lane = part.get(staff);
    if (!lane) part.set(staff, lane = []);
    if (mark.kind === 'endpoint') {
      const at = absoluteBeat(index, mark.position);
      if (mark.type === 'stop') lane.push({at: null, delta: 1, shift: undefined});
      lane.push({at, delta: mark.type === 'stop' ? -1 : 1, shift: undefined});
    } else if (!('noteId' in mark.start) && !('noteId' in mark.end)) {
      const start = absoluteBeat(index, mark.start), end = absoluteBeat(index, mark.end);
      if (start.compare(end) >= 0) continue;
      const shift = (mark.size === 8 || mark.size === 15) && mark.shift
        ? (mark.shift === 'down' ? 1 : -1) * (mark.size === 15 ? 2 : 1) : undefined;
      lane.push({at: start, delta: 1, shift}, {at: end, delta: -1, shift});
    }
  }
  const result = new Map<string, StaffLines>();
  for (const [partId, lanes] of events) {
    const staves: StaffLines = new Map(); result.set(partId, staves);
    for (const [staff, changes] of lanes) {
      const states: OctaveState[] = []; staves.set(staff, states);
      let active = 0, unknown = 0, octaves = 0;
      changes.sort((a, b) => a.at && b.at ? a.at.compare(b.at) : a.at ? 1 : b.at ? -1 : 0);
      for (const {at, delta, shift} of changes) {
        active += delta;
        if (shift === undefined) unknown += delta; else octaves += delta * shift;
        states.push({at, shift: active > 1 || unknown ? undefined : octaves});
      }
    }
  }
  scoreLines.set(index, result);
  return result;
}

function shiftAt(states: readonly OctaveState[] | undefined, time: Fraction): number | undefined {
  if (!states) return 0;
  let low = 0, high = states.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2), at = states[mid]!.at;
    if (!at || at.compare(time) <= 0) low = mid + 1;
    else high = mid;
  }
  return low ? states[low - 1]!.shift : 0;
}

/** MusicXML stores the pitch before an octave line changes its displayed octave. */
export function octaveLineOffset(index: ScoreIndex, position: Position & Pick<ScorePosition, 'staff'>): number | undefined {
  const lanes = (scoreLines.get(index) ?? indexOctaveLines(index)).get(position.partId);
  if (!lanes) return 0;
  const time = absoluteBeat(index, position);
  const part = shiftAt(lanes.get(null), time), staff = shiftAt(lanes.get(position.staff), time);
  if (part === undefined || staff === undefined || part && staff) return undefined;
  return part || staff;
}

export function displayedScorePitch(index: ScoreIndex, position: Position & Pick<ScorePosition, 'staff'>, pitch: WrittenPitch): WrittenPitch | undefined {
  const offset = octaveLineOffset(index, position);
  return offset === undefined ? undefined : { ...pitch, octave: pitch.octave - offset };
}
