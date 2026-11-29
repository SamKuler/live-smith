import Fraction from 'fraction.js';
import type { indexMusicXml, IndexedScoreMeasure, IndexedScoreNote } from '../../../score/index.js';
import { survivingSpans } from '../../../score/overwrite-intervals.js';
import { hasBeamFlag } from '../../../score/beam-flags.js';
import { beamDepth } from '../../../score/rhythm-beams.js';
import { measureDivisions, movement, normalizeMeasureDivisions, restoreInheritedDivisions } from '../../../score/rhythm-xml.js';
import { decimalText } from '../../../score/rhythm-time.js';
import { appendElement, child } from '../../../score/xml.js';

/** OSMD autobeams successive graphical entries even across a MusicXML forward.
 * Keep a timing-only rest in the disposable voice where two flaggable notes surround a gap. */
export function separatePassageBeamGaps(
  index: ReturnType<typeof indexMusicXml>,
  voices: ReadonlyMap<string, ReadonlyMap<number, string>>
) {
  const measures = new Map(index.measures.map((bar) => [bar.element, bar]));
  const byVoice = new Map<string, IndexedScoreNote[]>();
  for (const note of index.notes.values()) {
    if (note.view.grace) continue;
    const { partId, measureIndex, voice } = note.view;
    const nativeVoice = voices.get(partId)?.get(Number(voice));
    if (nativeVoice === undefined) continue;
    const key = JSON.stringify([partId, measureIndex, nativeVoice]),
      notes = byVoice.get(key) ?? [];
    notes.push(note);
    byVoice.set(key, notes);
  }
  type Gap = { next: IndexedScoreNote; start: Fraction; end: Fraction };
  const gaps = new Map<IndexedScoreMeasure, Gap[]>();
  const automatic = (n: IndexedScoreNote) =>
    n.view.kind !== 'rest' &&
    !child(n.element, 'beam') &&
    !hasBeamFlag(n.element) &&
    beamDepth(n.element, new Fraction(n.view.duration)) > 0;
  for (const notes of byVoice.values()) {
    const bar = measures.get(notes[0]!.element.parentNode as IndexedScoreNote['element'])!;
    const occupied = notes
      .map((note) => {
        const start = new Fraction(note.view.at);
        return { note, start, end: start.add(note.view.duration) };
      })
      .sort((a, b) => a.start.compare(b.start));
    const silence = survivingSpans({ start: bar.start, end: bar.start.add(bar.span) }, occupied);
    if (!silence.length) continue;
    // Each graphical staff/voice can autobeam its own adjacent stems. A change
    // of staff does not interrupt the musical voice occupying the interval.
    const previous = new Map<string, (typeof occupied)[number]>();
    for (const event of occupied) {
      const next = event.note;
      if (next.view.chord) continue;
      const lane = JSON.stringify([next.view.staff, next.view.voice]),
        left = previous.get(lane);
      previous.set(lane, event);
      if (!left || !automatic(left.note) || !automatic(next)) continue;
      const gap = silence.find((span) => span.start.compare(left.end) >= 0 && span.end.compare(event.start) <= 0);
      if (!gap) continue;
      const entries = gaps.get(bar) ?? [];
      entries.push({ next, start: gap.start.sub(bar.start), end: gap.end.sub(bar.start) });
      gaps.set(bar, entries);
    }
  }
  for (const [bar, entries] of gaps) {
    const divisions = measureDivisions(
      bar,
      entries.flatMap((g) => [g.start, g.end])
    );
    const following = index.measures.find((m) => m.partId === bar.partId && m.measureIndex === bar.measureIndex + 1);
    if (following) restoreInheritedDivisions(following);
    normalizeMeasureDivisions(bar, divisions);
    for (const { next, start, end } of entries) {
      const onset = new Fraction(next.view.at).sub(bar.start);
      movement(bar.element, next.element, onset, start, divisions);
      const spacer = bar.element.ownerDocument!.createElement('note');
      spacer.setAttribute('print-object', 'no');
      appendElement(spacer, 'rest');
      appendElement(spacer, 'duration', decimalText(end.sub(start).mul(divisions)));
      appendElement(spacer, 'voice', next.view.voice);
      appendElement(spacer, 'staff', String(next.view.staff));
      bar.element.insertBefore(spacer, next.element);
      movement(bar.element, next.element, end, onset, divisions);
    }
  }
}
