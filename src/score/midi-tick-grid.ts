import Fraction from 'fraction.js';
import { roundTick } from './rhythm-time.js';
import { ScoreError } from './types.js';

/** SMF supports a 15-bit PPQN; finer rational timing uses a bounded nearest-tick conversion. */
export function midiTickGrid(positions: readonly Fraction[], end: Fraction, base = 480) {
  let ppqn = new Fraction(base).lcm(new Fraction(end.d)), quantized = ppqn.compare(32767) > 0;
  if (quantized) ppqn = new Fraction(32760);
  for (const at of positions) {
    if (at.compare(0) < 0 || at.compare(100000) > 0) throw new ScoreError('unsupported-musicxml', 'MIDI event timing is outside the supported 0–100000 quarter-note range.');
    if (!quantized) {
      ppqn = ppqn.lcm(new Fraction(at.d));
      if (ppqn.compare(32767) > 0) { ppqn = new Fraction(32760); quantized = true; }
    }
  }
  const division = ppqn.valueOf();
  return { division, tick: (at: Fraction) => roundTick(at.mul(division)) };
}
