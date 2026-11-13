import { assertCompleteSourceTies } from './ties.js';
import Fraction from 'fraction.js';
import type { indexMusicXml } from './index.js';
import { ScoreError } from './types.js';

export interface SourceSpan { start: string; end: string }

/** A performance occurrence owns one continuous event, including segments across staves. */
export function sourceSpans(bindings: readonly { noteId: string; sourceIds: string[] }[], index: ReturnType<typeof indexMusicXml>): Map<string, SourceSpan> {
  const bySource = new Map<string, ReturnType<typeof indexMusicXml>['view']['notes']>();
  for (const binding of bindings) for (const sourceId of binding.sourceIds) {
    const note = index.notes.get(binding.noteId);
    if (!note) throw new ScoreError('invalid-edit', 'A source binding refers to a missing score segment.');
    const notes = bySource.get(sourceId) ?? []; notes.push(note.view); bySource.set(sourceId, notes);
  }
  return new Map([...bySource].map(([id, notes]) => {
    const segments = notes.sort((a, b) => new Fraction(a.at).compare(b.at)), first = segments[0]!, last = segments.at(-1)!;
    for (let i = 1; i < segments.length; i++) {
      const previous = segments[i - 1]!, next = segments[i]!;
      if (next.partId !== first.partId || next.voice !== first.voice || next.midiPitch !== first.midiPitch || !new Fraction(previous.at).add(previous.duration).equals(next.at)) {
        throw new ScoreError('invalid-edit', 'A source must form one continuous score event.');
      }
    }
    assertCompleteSourceTies(segments.map(note => index.notes.get(note.id)!));
    return [id, { start: first.at, end: new Fraction(last.at).add(last.duration).toFraction() }];
  }));
}
