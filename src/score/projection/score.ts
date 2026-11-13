import type { ScoreView } from './musicxml.js';
import type { ScoreProjectionInput } from './types.js';
import { eventsForVoice, StaffScoreError, NOTATION_EPSILON, type StaffScoreEvent } from './rhythm.js';
import { assignNotationVoices } from './voices.js';
export { StaffScoreError, type StaffScoreEvent, type StaffScorePitch } from './rhythm.js';

export type StaffScoreGrid = 'auto' | '1/16' | '1/32' | 'triplet';
export const DEFAULT_SCORE_METER = Object.freeze({ numerator: 4, denominator: 4, length: 4 });
export interface StaffScoreMeasure {
  number: number;
  startBeat: number;
  endBeat: number;
  numerator: number;
  denominator: number;
  voices: StaffScoreVoice[];
}
export interface StaffScoreVoice {
  id: number;
  clef: 'treble' | 'bass';
  events: StaffScoreEvent[];
}
export interface StaffScorePage {
  measures: StaffScoreMeasure[];
  previousStartBeat: number | null;
  nextStartBeat: number | null;
  firstNoteBeat: number | null;
  grid: Exclude<StaffScoreGrid, 'auto'>;
  quantized: boolean;
  usesTreble: boolean;
  usesBass: boolean;
}

const EPSILON = NOTATION_EPSILON;
const DENSITY_ERROR = 'This notation page is too dense. Choose a coarser score resolution.';
interface Meter { start: number; numerator: number; denominator: number; length: number; number: number }

function meters(data: ScoreProjectionInput): Meter[] {
  const timing = data.notationTiming;
  const all = timing?.timeSignatures ?? [];
  const track = all.some(event => event.sourceTrackIndex === data.sourceTrackIndex) ? data.sourceTrackIndex
    : all.some(event => event.sourceTrackIndex === 0) ? 0 : all[0]?.sourceTrackIndex;
  // Conductor changes remain in the timeline; the selected track overrides
  // conductor events at equal ticks and otherwise takes effect at its own tick.
  const source = all.filter(event => event.sourceTrackIndex === track || event.sourceTrackIndex === 0)
    .slice().sort((a, b) => a.tick - b.tick
      || Number(a.sourceTrackIndex === track) - Number(b.sourceTrackIndex === track));
  const values: Meter[] = [{ start: 0, ...DEFAULT_SCORE_METER, number: 1 }];
  for (const [index, event] of source.entries()) {
    if (source[index + 1]?.tick === event.tick) continue;
    if (event.numerator < 1 || event.denominatorPower > 5) {
      throw new StaffScoreError('This time signature is outside the supported notation range (denominators 1 through 32).');
    }
    const start = event.tick / timing!.ticksPerQuarterNote;
    const denominator = 2 ** event.denominatorPower;
    const previous = values.at(-1)!;
    const value = { start, numerator: event.numerator, denominator, length: event.numerator * 4 / denominator,
      number: previous.number + Math.ceil((start - previous.start) / previous.length - EPSILON) };
    if (Math.abs(previous.start - start) < EPSILON) values[values.length - 1] = { ...value, number: previous.number };
    else if (previous.numerator !== value.numerator || previous.denominator !== value.denominator) values.push(value);
  }
  return values;
}

function chooseGrid(data: ScoreProjectionInput, requested: StaffScoreGrid, timing: Meter[]): StaffScorePage['grid'] {
  if (requested !== 'auto') return requested;
  let selected: StaffScorePage['grid'] = '1/16', error = Infinity;
  for (const [grid, quantum] of [['1/16', .25], ['1/32', .125], ['triplet', 1 / 3]] as const) {
    if (timing.some(meter => Math.abs(meter.start / quantum - Math.round(meter.start / quantum)) > EPSILON
        || Math.abs(meter.length / quantum - Math.round(meter.length / quantum)) > EPSILON
        || grid === 'triplet' && (Math.abs(meter.start - Math.round(meter.start)) > EPSILON
          || Math.abs(meter.length - Math.round(meter.length)) > EPSILON))) continue;
    let candidate = 0;
    for (const note of data.notes) {
      const start = Math.round(note.startTime / quantum) * quantum;
      const end = Math.max(start + quantum, Math.round((note.startTime + note.duration) / quantum) * quantum);
      candidate = Math.max(candidate, Math.abs(note.startTime - start), Math.abs(note.startTime + note.duration - end));
    }
    if (candidate < error - EPSILON) { selected = grid; error = candidate; }
  }
  return selected;
}

function measureAt(timing: Meter[], beat: number): Omit<StaffScoreMeasure, 'voices'> {
  let index = timing.length - 1;
  while (index > 0 && timing[index]!.start > beat + EPSILON) index -= 1;
  const meter = timing[index]!;
  const offset = Math.max(0, Math.floor((beat - meter.start) / meter.length + EPSILON));
  const startBeat = meter.start + offset * meter.length;
  return { number: meter.number + offset, startBeat,
    endBeat: Math.min(startBeat + meter.length, timing[index + 1]?.start ?? Infinity),
    numerator: meter.numerator, denominator: meter.denominator };
}

/** Bounded display projection; source timing and notes remain unchanged. */
export function createStaffScorePage(data: ScoreProjectionInput,
  options: { view?: ScoreView; startBeat?: number | undefined; barCount: number; grid: StaffScoreGrid }): StaffScorePage {
  const timing = meters(data);
  const grid = chooseGrid(data, options.grid, timing);
  const quantum = grid === 'triplet' ? 1 / 3 : grid === '1/16' ? .25 : .125;
  let quantized = false;
  const notes = data.notes.map((note, index) => {
    const start = Math.max(0, Math.round(note.startTime / quantum) * quantum);
    const end = Math.max(start + quantum, Math.round((note.startTime + note.duration) / quantum) * quantum);
    if (Math.abs(start - note.startTime) > EPSILON || Math.abs(end - note.startTime - note.duration) > EPSILON) quantized = true;
    return { pitch: note.pitch, start, end, index };
  });
  const scoreEnd = Math.max(data.durationBeats, ...notes.map(note => note.end)) || measureAt(timing, 0).endBeat;
  const firstNoteBeat = notes.length ? Math.min(...notes.map(note => note.start)) : null;
  const first = measureAt(timing, Math.max(0, Math.min(options.startBeat ?? firstNoteBeat ?? 0, scoreEnd - EPSILON * 10)));
  const voices = assignNotationVoices(notes, options.view ?? 'staff');
  if (!voices) throw new StaffScoreError(options.view === 'guitar-tab'
    ? 'This MIDI part needs more than six independent guitar voices. Choose another part.'
    : 'This MIDI part needs more than four independent voices per staff. Choose another part.');
  interface ProjectedMeasure { measure: StaffScoreMeasure; work: number; outgoing: number }
  const projected = new Map<number, ProjectedMeasure>();
  function project(start: number): ProjectedMeasure {
    const previous = projected.get(start);
    if (previous) return previous;
    const meter = measureAt(timing, start);
    // An oversized bar remains a separate page boundary. Its projection is
    // rejected only when selected, so nearby readable pages stay navigable.
    const measure: StaffScoreMeasure = { ...meter, voices: [] };
    let work = 0, outgoing = 0;
    for (const voice of voices!) {
      const events = eventsForVoice(voice.notes, meter, quantum, grid === 'triplet', `voice-${voice.id}`);
      if (!events) { work = Infinity; measure.voices = []; break; }
      measure.voices.push({ id: voice.id, clef: voice.clef, events });
      for (const event of events) work += 1 + event.pitches.length + event.pitches.filter(pitch => pitch.tieFromPrevious).length;
      outgoing += events.at(-1)?.pitches.filter(pitch => pitch.tieToNext).length ?? 0;
    }
    const value = { measure, work, outgoing };
    projected.set(start, value);
    return value;
  }
  function stepBack(start: number, count: number): number {
    for (let index = 0; index < count && start > EPSILON; index += 1) start = measureAt(timing, start - EPSILON * 10).startBeat;
    return start;
  }
  function partition(start: number): ProjectedMeasure[][] {
    const pages: ProjectedMeasure[][] = [];
    let current: ProjectedMeasure[] = [], work = 0;
    for (let index = 0; index < options.barCount && start < scoreEnd - EPSILON; index += 1) {
      const value = project(start);
      if (current.length && work + value.work + value.outgoing > 4096) { pages.push(current); current = []; work = 0; }
      current.push(value); work += value.work;
      start = value.measure.endBeat;
    }
    if (current.length) pages.push(current);
    return pages;
  }
  // Fixed-size blocks bound the look-behind work and give budget-limited pages
  // the same boundaries in either navigation direction.
  const blockStart = stepBack(first.startBeat, (first.number - 1) % options.barCount);
  const pages = partition(blockStart);
  const pageIndex = pages.findIndex(page => page.some(value => value.measure.number === first.number));
  const selected = pages[pageIndex]!;
  const work = selected.reduce((total, value) => total + value.work, 0) + selected.at(-1)!.outgoing;
  if (work > 4096) throw new StaffScoreError(DENSITY_ERROR);
  const measures = selected.map(value => value.measure);
  const next = measures.at(-1)!.endBeat;
  const previousPage = pages[pageIndex - 1] ?? (blockStart > EPSILON ? partition(stepBack(blockStart, options.barCount)).at(-1) : undefined);
  return { measures, previousStartBeat: previousPage?.[0]?.measure.startBeat ?? null,
    nextStartBeat: next < scoreEnd - EPSILON ? next : null, firstNoteBeat, grid, quantized,
    usesTreble: voices.some(voice => voice.clef === 'treble'), usesBass: voices.some(voice => voice.clef === 'bass') };
}
