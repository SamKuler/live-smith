import type { ScoreProjectionInput } from './types.js';
import { createStaffScorePage, StaffScoreError, type StaffScoreGrid, type StaffScorePage } from './score.js';
import type { ScoreView } from './musicxml.js';
import { throwIfAborted } from '../../runtime/cancellation.js';

const MAX_MEASURES = 1024;
const MAX_EVENTS = 65_536;
const tooLong = () => new StaffScoreError('This score is too long to export. Shorten the MIDI clip and try again.');
const nextTask = () => new Promise<void>(resolve => setTimeout(resolve, 0));

/** Collect complete source measures; logical preview pages never truncate a document. */
export async function completeScore(data: ScoreProjectionInput, options: { grid: StaffScoreGrid; view: ScoreView }, signal?: AbortSignal): Promise<StaffScorePage> {
  let combined: StaffScorePage | undefined, startBeat = 0, work = 0;
  do {
    throwIfAborted(signal);
    const page = createStaffScorePage(data, { startBeat, ...options, barCount: 8 });
    for (const measure of page.measures) for (const voice of measure.voices)
      for (const event of voice.events) work += 1 + event.pitches.length;
    if (!combined) combined = { ...page, measures: [...page.measures] };
    else combined.measures.push(...page.measures);
    if (combined.measures.length > MAX_MEASURES || work > MAX_EVENTS) throw tooLong();
    if (page.nextStartBeat === null) break;
    startBeat = page.nextStartBeat;
    await nextTask();
  } while (true);
  return { ...combined, previousStartBeat: null, nextStartBeat: null };
}
