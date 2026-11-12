import type { ScoreView } from './musicxml.js';
import { NOTATION_EPSILON, type DisplayNote } from './rhythm.js';

export interface NotationVoice {
  id: number;
  clef: 'treble' | 'bass';
  notes: DisplayNote[];
}

/** Infer bounded rhythmic streams from one part's display-quantized notes. */
export function assignNotationVoices(notes: DisplayNote[], view: ScoreView = 'staff'): NotationVoice[] | null {
  const result: NotationVoice[] = [];
  const clefs: Array<'treble' | 'bass'> = view === 'guitar-tab' ? ['treble'] : ['treble', 'bass'];
  for (const clef of clefs) {
    const chords = new Map<string, DisplayNote[]>();
    for (const note of notes) {
      if (view === 'staff' && (note.pitch >= 60 ? 'treble' : 'bass') !== clef) continue;
      const key = `${note.start}:${note.end}`;
      const chord = chords.get(key) ?? [];
      chord.push(note); chords.set(key, chord);
    }
    const groups = [...chords.values()].map(chord => ({
      notes: chord, start: chord[0]!.start, end: chord[0]!.end,
      center: chord.reduce((sum, note) => sum + note.pitch, 0) / chord.length,
    })).sort((a, b) => a.start - b.start || b.center - a.center || b.end - a.end);
    const voices: { voice: NotationVoice; end: number; center: number }[] = [];
    for (const group of groups) {
      let chosen = voices.filter(value => value.end <= group.start + NOTATION_EPSILON)
        .sort((a, b) => Math.abs(a.center - group.center) - Math.abs(b.center - group.center)
          || b.end - a.end || a.voice.id - b.voice.id)[0];
      if (!chosen) {
        if (voices.length >= (view === 'guitar-tab' ? 6 : 4)) return null;
        chosen = { voice: { id: result.length + 1, clef, notes: [] }, end: group.start, center: group.center };
        voices.push(chosen); result.push(chosen.voice);
      }
      chosen.voice.notes.push(...group.notes); chosen.end = group.end; chosen.center = group.center;
    }
  }
  if (result.length === 0) result.push({ id: 1, clef: 'treble', notes: [] });
  return result;
}
