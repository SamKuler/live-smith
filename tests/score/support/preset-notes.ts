import { parseMidi } from 'midi-file';
import { exportScoreMidi } from '../../../src/score/midi-export.js';
import type { ScoreDocument, ScoreEdit, ScoreNoteInput } from '../../../src/score/types.js';

export function enterPresetNote(partId: string, note: ScoreNoteInput, staff = 1): Extract<ScoreEdit, { type: 'insert-event' }> {
  return { type: 'insert-event', position: { partId, measureIndex: 0, offset: '0', voice: String(staff), staff },
    duration: { value: 'quarter', dots: 0 }, content: { kind: 'chord', notes: [note] } };
}

export async function decodedProgramNotes(score: ScoreDocument) {
  const tracks = parseMidi(await exportScoreMidi(score)).tracks;
  return tracks.flatMap(track => {
    const programs = new Map<number, number>();
    return track.flatMap(event => {
      if (event.type === 'programChange') programs.set(event.channel, event.programNumber);
      return event.type === 'noteOn' && event.velocity > 0 ? [[programs.get(event.channel), event.noteNumber]] : [];
    });
  });
}
