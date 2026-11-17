import type { ScoreProjectionInput } from './types.js';
import { createStaffScorePage, StaffScoreError, type StaffScoreGrid, type StaffScorePage } from './score.js';
import type { ScoreView } from './musicxml.js';
import { throwIfAborted } from '../../runtime/cancellation.js';

const MAX_MEASURES = 1024;
const MAX_EVENTS = 65_536;
const tooLong = () => new StaffScoreError('This score is too long to export. Shorten the MIDI clip and try again.');
const nextTask = () => new Promise<void>(resolve => setTimeout(resolve, 0));

/** Collect complete source measures; logical preview pages never truncate a document. */
export function* completeScorePages(data: ScoreProjectionInput, options: { grid: StaffScoreGrid; view: ScoreView }, signal?: AbortSignal) {
  let startBeat = 0, count = 0, work = 0;
  do {
    throwIfAborted(signal);
    const page = createStaffScorePage(data, { startBeat, ...options, barCount: 8 });
    for (const measure of page.measures) for (const voice of measure.voices)
      for (const event of voice.events) work += 1 + event.pitches.length;
    count += page.measures.length;
    if (count > MAX_MEASURES || work > MAX_EVENTS) throw tooLong();
    yield page;
    if (page.nextStartBeat === null) break;
    startBeat = page.nextStartBeat;
  } while (true);
}

export async function completeScore(data: ScoreProjectionInput, options: { grid: StaffScoreGrid; view: ScoreView }, signal?: AbortSignal): Promise<StaffScorePage> {
  let combined: StaffScorePage | undefined;
  for (const page of completeScorePages(data, options, signal)) {
    if (!combined) combined = { ...page, measures: [...page.measures] };
    else combined.measures.push(...page.measures);
    if (page.nextStartBeat !== null) await nextTask();
  }
  return { ...combined!, previousStartBeat: null, nextStartBeat: null };
}
