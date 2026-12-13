import type { Element } from '@xmldom/xmldom';
import { declarationCopy } from './measure-declarations.js';
import { isClockMeter, isLocalMeter, markClockMeter, markLocalMeter } from './meter-scope.js';

/** Keep the original clock and display its signature until the promoted staff has one of its own.
 * A second voice can declare that meter after a backup to the same beat. */
export function promotedStaffMeters(staff: number, mode: 'layout' | 'delete') {
  let hasSignature = false;
  const clocks: Element[] = [];
  return {
    retainClock(time: Element, number: number) {
      if (number === staff && !isLocalMeter(time)) markLocalMeter(time);
      if (number === staff || number === 0 && !isClockMeter(time)) hasSignature = true;
      if (number !== 1 || isLocalMeter(time)) return false;
      clocks.push(time);
      return true;
    },
    finishBeat() {
      for (const clock of clocks) {
        if (!hasSignature) {
          if (mode === 'delete' || !clock.hasAttribute('id')) continue;
          // Keep native references on the clock. Its display copy has no editable source on this staff.
          const inherited = declarationCopy(clock);
          markLocalMeter(inherited);
          clock.parentNode!.insertBefore(inherited, clock.nextSibling);
        }
        markClockMeter(clock);
      }
      clocks.length = 0;
    },
  };
}
