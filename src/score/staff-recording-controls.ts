import { isDeepStrictEqual } from 'node:util';
import type { IndexedScoreNote, indexMusicXml } from './index.js';
import type { recordingControlSends } from './midi-export-mixed.js';
import { localPlaybackControlSpecs } from './playback-control-specs.js';
import { ScoreError, type SoundTieSource } from './types.js';
import { child } from './xml.js';

type Index = ReturnType<typeof indexMusicXml>;
export type StaffRecordingSnapshot = (partId: string) => ReturnType<typeof recordingControlSends>;

/** A staff pedal can reach a shared recording through several heads. Compare the sends on the actual receivers. */
export function captureStaffRecordingControls(index: Index, assignments: ReadonlyMap<string, { staff: number }>,
  sourceOf: (note: IndexedScoreNote) => SoundTieSource | undefined, current: StaffRecordingSnapshot) {
  const staves = new Set<number>();
  let partId: string | undefined;
  for (const [id, target] of assignments) {
    const note = index.notes.get(id)!;
    if (note.view.staff === target.staff || sourceOf(note) !== 'recorded') continue;
    partId = note.view.partId;
    staves.add(note.view.staff).add(target.staff);
  }
  if (!partId || !index.annotations.directions.some(({ view: { position }, element }) =>
    position.partId === partId && position.staff !== null && staves.has(position.staff) &&
    localPlaybackControlSpecs(element, child(element, 'sound')).pedals.length)) return;

  const before = current(partId);
  return () => {
    if (!isDeepStrictEqual(before, current(partId)))
      throw new ScoreError('invalid-edit', 'Moving these notes would change the MIDI controls sent to a recording. Keep the affected notes on their current staff.');
  };
}
