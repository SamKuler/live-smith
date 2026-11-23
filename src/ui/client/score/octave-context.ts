import Fraction from 'fraction.js';
import type { ScoreIndex, ScorePosition, WrittenPitch } from '../../../score/types.js';

/** MusicXML stores the pitch before an octave line changes its displayed octave. */
export function octaveLineOffset(index: ScoreIndex, position: Pick<ScorePosition, 'partId' | 'measureIndex' | 'offset' | 'staff'>): number | undefined {
  const at = (where: { partId: string; measureIndex: number; offset: string }) => {
    const measures = index.parts.find(part => part.id === where.partId)!.measures, measure = measures[where.measureIndex] ?? measures.at(-1)!;
    return new Fraction(measure.at).add(where.measureIndex === measures.length ? measure.duration : where.offset);
  };
  const time = at(position);
  const owned = index.annotations.filter(value => value.position.partId === position.partId && (value.position.staff === null || value.position.staff === position.staff));
  if (owned.some(value => value.kind === 'endpoint' && value.spanKind === 'octave-shift'
    && (value.type === 'stop' ? time.compare(at(value.position)) < 0 : time.compare(at(value.position)) >= 0))) return;
  const active = owned.filter(value => value.kind === 'octave-shift' && !('noteId' in value.start) && !('noteId' in value.end)
    && time.compare(at(value.start)) >= 0 && time.compare(at(value.end)) < 0);
  if (!active.length) return 0;
  if (active.length !== 1) return;
  const shift = active[0]!;
  if (shift.kind !== 'octave-shift' || ![8, 15].includes(shift.size ?? 0) || !shift.shift) return;
  return (shift.shift === 'down' ? 1 : -1) * (shift.size === 15 ? 2 : 1);
}

export function displayedScorePitch(index: ScoreIndex, position: Pick<ScorePosition, 'partId' | 'measureIndex' | 'offset' | 'staff'>, pitch: WrittenPitch): WrittenPitch | undefined {
  const offset = octaveLineOffset(index, position);
  return offset === undefined ? undefined : { ...pitch, octave: pitch.octave - offset };
}
