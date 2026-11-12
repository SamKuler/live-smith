export const GUITAR_OPEN_PITCHES = [64, 59, 55, 50, 45, 40] as const;
export const GUITAR_MAX_FRET = 24;

export interface GuitarSourceNote {
  pitch: number;
  startTime: number;
  duration: number;
}

export type GuitarMappedNote =
  | { note: GuitarSourceNote; index: number; position: { string: number; fret: number } }
  | { note: GuitarSourceNote; index: number; reason: 'range' | 'strings' };

interface Assignment {
  index: number;
  order: number;
  string: number;
  fret: number;
}

interface Fingering {
  assignments: Assignment[];
  fretCost: number;
  movementCost: number;
}

interface CandidateNote {
  index: number;
  order: number;
  positions: { string: number; fret: number }[];
}

function inWindow(fret: number, low: number, high: number): boolean {
  return fret === 0 || (fret >= low && fret <= high);
}

function matchingCount(entries: CandidateNote[], occupied: number, low: number, high: number): number {
  const masks = entries.map(entry => entry.positions.reduce((mask, position) =>
    inWindow(position.fret, low, high) ? mask | (1 << position.string) : mask, 0) & ~occupied);
  const assigned = Array<number>(6).fill(-1);
  let visited = 0;
  function augment(index: number): boolean {
    for (let string = 0; string < 6; string += 1) {
      const bit = 1 << string;
      if (!(masks[index]! & bit) || (visited & bit)) continue;
      visited |= bit;
      if (assigned[string] === -1 || augment(assigned[string]!)) {
        assigned[string] = index;
        return true;
      }
    }
    return false;
  }
  let count = 0;
  for (let index = 0; index < entries.length && count < 6; index += 1) {
    visited = 0;
    if (augment(index)) count += 1;
  }
  return count;
}

function bestInWindow(entries: CandidateNote[], occupied: number, previousFret: number,
  low: number, high: number): Fingering {
  let states: (Fingering | undefined)[] = Array(64);
  states[occupied] = { assignments: [], fretCost: 0, movementCost: 0 };
  // Inside a fixed fret window, future choices depend only on available strings.
  for (const { index, order, positions } of entries) {
    const next = states.slice();
    for (let mask = 0; mask < states.length; mask += 1) {
      const state = states[mask];
      if (!state) continue;
      for (const { string, fret } of positions) {
        if ((mask & (1 << string)) || !inWindow(fret, low, high)) continue;
        const candidate: Fingering = {
          assignments: [...state.assignments, { index, order, string, fret }],
          fretCost: state.fretCost + fret,
          movementCost: state.movementCost + Math.abs(fret - previousFret),
        };
        const nextMask = mask | (1 << string);
        if (preferred(candidate, next[nextMask])) next[nextMask] = candidate;
      }
    }
    states = next;
  }
  let best = states[occupied]!;
  for (const state of states) if (state && preferred(state, best)) best = state;
  return best;
}

function preferred(candidate: Fingering, current: Fingering | undefined): boolean {
  if (!current) return true;
  if (candidate.assignments.length !== current.assignments.length) {
    return candidate.assignments.length > current.assignments.length;
  }
  if (candidate.fretCost !== current.fretCost) return candidate.fretCost < current.fretCost;
  if (candidate.movementCost !== current.movementCost) return candidate.movementCost < current.movementCost;
  for (let index = 0; index < candidate.assignments.length; index += 1) {
    const left = candidate.assignments[index]!;
    const right = current.assignments[index]!;
    if (left.order !== right.order) return left.order < right.order;
    if (left.string !== right.string) return left.string < right.string;
  }
  return false;
}

/** Standard-tuning fingering reference with bounded matching at each onset. */
export function mapGuitarNotes(notes: readonly GuitarSourceNote[]): GuitarMappedNote[] {
  const ordered = notes.map((note, index) => ({ note, index })).sort((left, right) =>
    left.note.startTime - right.note.startTime
    || left.note.pitch - right.note.pitch
    || right.note.duration - left.note.duration
    || left.index - right.index);
  const mapped: GuitarMappedNote[] = notes.map((note, index) => ({ note, index, reason: 'strings' }));
  const stringEnds: number[] = GUITAR_OPEN_PITCHES.map(() => -Infinity);
  const stringFrets: number[] = GUITAR_OPEN_PITCHES.map(() => 0);
  let previousFret = 0;

  for (let first = 0; first < ordered.length;) {
    const onset = ordered[first]!.note.startTime;
    let end = first + 1;
    while (end < ordered.length && ordered[end]!.note.startTime === onset) end += 1;
    const occupied = stringEnds.reduce((mask, noteEnd, string) =>
      noteEnd > onset ? mask | (1 << string) : mask, 0);
    const entries: CandidateNote[] = [];
    const pitchCounts = new Map<number, number>();
    for (let order = first; order < end; order += 1) {
      const { note, index } = ordered[order]!;
      const positions = GUITAR_OPEN_PITCHES.flatMap((openPitch, string) => {
        const fret = note.pitch - openPitch;
        return fret >= 0 && fret <= GUITAR_MAX_FRET
          ? [{ string, fret }] : [];
      });
      if (positions.length === 0) {
        mapped[index] = { note, index, reason: 'range' };
        continue;
      }
      // Equal pitches have equal candidates and costs; six preferred copies
      // cover every possible string assignment while retaining overflow results.
      const count = pitchCounts.get(note.pitch) ?? 0;
      if (count < 6) entries.push({ index, order, positions });
      pitchCounts.set(note.pitch, count + 1);
    }
    const count = matchingCount(entries, occupied, 1, GUITAR_MAX_FRET);
    const held = stringFrets.filter((fret, string) => (occupied & (1 << string)) && fret > 0);
    const heldLow = held.length ? Math.min(...held) : GUITAR_MAX_FRET;
    const heldHigh = held.length ? Math.max(...held) : 1;
    const windows = (span: number) => {
      const result: number[] = [];
      for (let low = Math.max(1, heldHigh - span); low <= Math.min(heldLow, GUITAR_MAX_FRET - span); low += 1) result.push(low);
      return result;
    };
    let best: Fingering = { assignments: [], fretCost: 0, movementCost: 0 };
    if (count > 0) {
      // Feasibility is monotone in span. At most 24 bounded windows per search
      // step avoid carrying a separate min/max fret path for every note.
      let minimum = Math.max(0, heldHigh - heldLow), maximum = GUITAR_MAX_FRET - 1;
      while (minimum < maximum) {
        const span = Math.floor((minimum + maximum) / 2);
        if (windows(span).some(low => matchingCount(entries, occupied, low, low + span) === count)) maximum = span;
        else minimum = span + 1;
      }
      for (const low of windows(minimum)) {
        const candidate = bestInWindow(entries, occupied, previousFret, low, low + minimum);
        if (preferred(candidate, best)) best = candidate;
      }
    }
    for (const { index, string, fret } of best.assignments) {
      const note = notes[index]!;
      mapped[index] = { note, index, position: { string: string + 1, fret } };
      stringEnds[string] = note.startTime + note.duration;
      stringFrets[string] = fret;
    }
    if (best.assignments.length > 0) {
      previousFret = best.fretCost / best.assignments.length;
    }
    first = end;
  }
  return mapped;
}
