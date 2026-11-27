import Fraction from 'fraction.js';
import { roundTick } from './rhythm-time.js';
import { ScoreError } from './types.js';

function fitsDivision(positions:readonly Fraction[], base:number) {
  let division = new Fraction(base);
  for (const at of positions) {
    division = division.lcm(at.d);
    if (division.compare(32767)>0) return false;
  }
  return true;
}

/** Keep the usual resolution when it can encode every beat, otherwise give the music its own grid. */
export function preferredMidiDivision(positions:readonly Fraction[], base:number) {
  return base === 1 || fitsDivision(positions,base) ? base : 1;
}

export function notationMidiTickGrid(positions:readonly Fraction[], end:Fraction, tempo:readonly Fraction[],
  notes:readonly {start:Fraction; end:Fraction}[]) {
  const preferred = preferredMidiDivision([...positions,end],480);
  const music = midiTickGrid(positions,end,preferred);
  if (tempo.every(at=>at.mul(music.division).divisible(1)) || !fitsDivision(tempo,1)) return music;
  const conductor = midiTickGrid(positions,end,preferred,tempo);
  return notes.some(note=>conductor.tick(note.end)<=conductor.tick(note.start)) ? music : conductor;
}

/** SMF supports a 15-bit PPQN; finer rational timing uses a bounded nearest-tick conversion. */
export function midiTickGrid(
  positions: readonly Fraction[],
  end: Fraction,
  base = 480,
  required: readonly Fraction[] = []
) {
  let ppqn = new Fraction(base).lcm(new Fraction(end.d)),
    quantized = ppqn.compare(32767) > 0;
  if (quantized) ppqn = new Fraction(32760);
  for (const at of positions) {
    if (at.compare(0) < 0 || at.compare(100000) > 0)
      throw new ScoreError(
        'unsupported-musicxml',
        'MIDI event timing is outside the supported 0–100000 quarter-note range.'
      );
    if (!quantized) {
      ppqn = ppqn.lcm(new Fraction(at.d));
      if (ppqn.compare(32767) > 0) {
        ppqn = new Fraction(32760);
        quantized = true;
      }
    }
  }
  if (quantized && required.length) {
    let exact = new Fraction(1);
    for (const at of required) {
      exact = exact.lcm(at.d);
      if (exact.compare(32767) > 0)
        throw new ScoreError(
          'unsupported-musicxml',
          'Mixed MIDI export cannot preserve a source event on the available tick grid.'
        );
    }
    if (!ppqn.divisible(exact)) ppqn = exact.mul(Math.floor(32767 / exact.valueOf()));
  }
  const division = ppqn.valueOf();
  return { division, tick: (at: Fraction) => roundTick(at.mul(division)) };
}

/** Section markers may refine the SMF grid while every previously encoded musical tick keeps the same beat. */
export function sectionTickGrid(
  music: ReturnType<typeof midiTickGrid>,
  beats: readonly Fraction[],
  markers: readonly Fraction[]
) {
  let division = new Fraction(music.division);
  for (const marker of markers) {
    division = division.lcm(marker.d);
    if (division.compare(32767) > 0) break;
  }
  if (division.compare(32767) > 0) {
    division = new Fraction(1);
    for (const beat of beats) division = division.lcm(new Fraction(music.tick(beat), music.division).d);
    for (const marker of markers) {
      division = division.lcm(marker.d);
      if (division.compare(32767) > 0)
        throw new ScoreError(
          'unsupported-musicxml',
          'The MIDI tick grid cannot preserve this project section and the existing musical timing.'
        );
    }
  }
  return division.equals(music.division)
    ? music
    : {
        division: division.valueOf(),
        tick: (at: Fraction) => new Fraction(music.tick(at), music.division).mul(division).valueOf(),
      };
}

/** Fit interpolation to the remaining resolution after musical events, authored map points and sections have secured their ticks. */
export function sampledTempoGrid(
  music: ReturnType<typeof midiTickGrid>,
  beats: readonly Fraction[],
  samples: readonly Fraction[]
) {
  let desired = new Fraction(music.division);
  for (const at of samples) {
    desired = desired.lcm(at.d);
    if (desired.compare(32767) > 0) {
      desired = new Fraction(music.division * Math.floor(32767 / music.division));
      break;
    }
  }
  const division = desired.valueOf(),
    scale = division / music.division;
  const fixed = new Map(beats.map((beat) => [beat.toFraction(), music.tick(beat) * scale]));
  return { division, tick: (at: Fraction) => fixed.get(at.toFraction()) ?? roundTick(at.mul(division)) };
}
