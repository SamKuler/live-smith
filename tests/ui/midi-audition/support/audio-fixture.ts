import type { AuditionAudio } from '../../../../src/ui/client/midi-audition-audio.js';
export const AUDITION_TICK = .025;
interface Owner { disposed: boolean; notes: number; volume: number }
export interface AudioFixture { owners: Owner[]; holdResume?: boolean; holdClock?: boolean; resume?: () => void }
const browser = window as typeof window & { auditionFixture?: AudioFixture };
export function createAuditionAudio(): AuditionAudio {
  const fixture = browser.auditionFixture ??= { owners: [] };
  const owner = { disposed: false, notes: 0, volume: 0 }; fixture.owners.push(owner);
  let timer: number | undefined;
  return {
    now: () => performance.now() / 1000,
    resume: () => fixture.holdResume ? new Promise<void>(resolve => { fixture.resume = resolve; }) : Promise.resolve(),
    start(callback) { timer = window.setInterval(() => { if (!fixture.holdClock) callback(performance.now() / 1000 + .05); }, 25); return performance.now() / 1000 + .06; },
    note() { owner.notes++; },
    cut() {},
    volume(value) { owner.volume = value; },
    silence() {},
    dispose() { owner.disposed = true; if (timer !== undefined) window.clearInterval(timer); },
  };
}
