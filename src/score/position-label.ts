import Fraction from 'fraction.js';
import { formatUiMessage, uiMessage, type UiMessage } from '../i18n/ui-message.js';
import { effectiveScoreDeclaration, readMeterGroups } from './declaration-index.js';
import type { ScoreDeclarationPosition } from './declaration-types.js';
import type { IndexedScoreNote, indexMusicXml } from './index.js';
import { ScoreError, type ScoreIndex, type ScoreMeter, type ScoreNote, type ScorePart, type ScorePosition } from './types.js';

/** A collision gives the complete visible choice set unique order prefixes. */
export function disambiguateScoreLabels(labels: readonly string[]): readonly string[] {
  return new Set(labels).size === labels.length ? labels : labels.map((label, index) => `${index + 1} · ${label}`);
}

export function partLabelMessage(parts: readonly ScorePart[], id: string, format: (label: UiMessage) => string = formatUiMessage): UiMessage {
  const names = parts.map((part, i) => part.name.trim() ? part.name : uiMessage('Part {number}', { number: i + 1 }));
  const i = parts.findIndex(part => part.id === id);
  return new Set(names.map(format)).size === names.length ? names[i]! : uiMessage('{number} · {name}', { number: i + 1, name: names[i]! });
}

/** Mixed-denominator and unmetered measures use an explicit quarter-note unit. */
export function meterBeatType(groups?: readonly ScoreMeter[] | null) {
  return groups?.length && groups.every(group => group.beatType === groups[0]!.beatType) ? groups[0]!.beatType : undefined;
}

export function noteViewPosition(index: ScoreIndex, note: ScoreNote): ScorePosition {
  const measure = index.parts.find(part => part.id === note.partId)!.measures[note.measureIndex]!;
  return { partId: note.partId, measureIndex: note.measureIndex, offset: new Fraction(note.at).sub(measure.at).toFraction(), voice: note.voice, staff: note.staff };
}

export function printedBeat(index: ReturnType<typeof indexMusicXml>, position: ScoreDeclarationPosition): UiMessage {
  const measures = index.view.parts.find(part => part.id === position.partId)!.measures;
  const printed = measures[position.measureIndex]?.number;
  const bar = position.measureIndex === measures.length ? uiMessage('After the last measure')
    : printed ? uiMessage('Measure {measure}', { measure: printed }) : uiMessage('Bar in score order {number}', { number: position.measureIndex + 1 });
  const time = effectiveScoreDeclaration(index.view.declarations, 'time-signature', position);
  // The native primary meter remains readable when its full declaration requires a read-only form.
  const native = time && index.declarations.find(entry => entry.view === time)!;
  const unit = meterBeatType(native && readMeterGroups(native.element));
  const beat = new Fraction(position.offset).mul(unit ?? 4).div(4).add(1).toFraction();
  return uiMessage('{bar} · {beat}', { bar, beat: unit ? uiMessage('Beat {beat} (1/{unit})', { beat, unit }) : uiMessage('Quarter beat {beat}', { beat }) });
}

export function rhythmPositionError(index: ReturnType<typeof indexMusicXml>, note: IndexedScoreNote, message: string): never {
  const { partId, staff, voice } = note.view;
  throw new ScoreError('invalid-edit', uiMessage(message, { part: partLabelMessage(index.view.parts, partId), staff, voice,
    position: printedBeat(index, noteViewPosition(index.view, note.view)) }));
}
