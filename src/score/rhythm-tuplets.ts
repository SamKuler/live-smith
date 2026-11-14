import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import type { IndexedScoreNote } from './index.js';
import { child, childElements, childText } from './xml.js';
import { durationBeats } from './rhythm-time.js';
import { ScoreError, type WrittenDuration } from './types.js';
import type { Change } from './rhythm-edit.js';
import { uiMessage } from '../i18n/ui-message.js';
export interface RhythmTuplet { start: Fraction; end: Fraction; template: Element; complete?: boolean }
const endOf = (note: IndexedScoreNote) => new Fraction(note.view.at).add(note.view.duration);
export function tupletAt(notes: IndexedScoreNote[], partId: string, voice: string, at: Fraction): RhythmTuplet | undefined {
  const events = notes.filter(note => note.view.partId === partId && note.view.voice === voice && !note.view.chord && !note.view.grace).sort((a, b) => new Fraction(a.view.at).compare(b.view.at));
  const selected = events.findIndex(note => new Fraction(note.view.at).compare(at) <= 0 && endOf(note).compare(at) > 0);
  if (selected < 0 || !child(events[selected]!.element, 'time-modification')) return;
  const template = child(events[selected]!.element, 'time-modification')!;
  const ratioKey = (note: IndexedScoreNote) => { const tm = child(note.element, 'time-modification'); return tm ? `${childText(tm, 'actual-notes')}/${childText(tm, 'normal-notes')}` : ''; };
  const key = ratioKey(events[selected]!);
  let first = selected, last = selected;
  const marks = (note: IndexedScoreNote) => childElements(note.element, 'notations').flatMap(value => childElements(value, 'tuplet'));
  const is = (note: IndexedScoreNote, type: string) => marks(note).some(mark => mark.getAttribute('type') === type);
  while (first > 0 && !is(events[first]!, 'start') && !is(events[first - 1]!, 'stop') && ratioKey(events[first - 1]!) === key && endOf(events[first - 1]!).equals(events[first]!.view.at)) first--;
  while (last + 1 < events.length && !is(events[last]!, 'stop') && !is(events[last + 1]!, 'start') && ratioKey(events[last + 1]!) === key && endOf(events[last]!).equals(events[last + 1]!.view.at)) last++;
  const group = events.slice(first, last + 1);
  const numbers = new Set(group.flatMap(note => marks(note).map(mark => mark.getAttribute('number') ?? '1')));
  if (numbers.size > 1 || group.some(note => marks(note).filter(mark => mark.getAttribute('type') === 'start').length > 1)) throw new ScoreError('unsupported-musicxml', 'Nested tuplets require a group-aware rhythm edit.');
  const start = new Fraction(events[first]!.view.at), end = endOf(events[last]!);
  if (!(is(events[first]!, 'start') && is(events[last]!, 'stop'))) {
    const normal = Number(childText(template, 'normal-notes')), actual = Number(childText(template, 'actual-notes'));
    const unit = childText(template, 'normal-type') ?? childText(events[first]!.element, 'type');
    if (!unit || !Number.isSafeInteger(normal) || !Number.isSafeInteger(actual) || normal <= 0 || actual <= 0 || !end.sub(start).equals(durationBeats({ value: unit as WrittenDuration['value'], dots: childElements(template, 'normal-dot').length }).mul(normal))) {
      throw new ScoreError('unsupported-musicxml', 'This tuplet needs complete, unambiguous group boundaries before changing its rhythm.');
    }
  }
  return { start, end, template };
}
export function ratioFor(tuplet: RhythmTuplet | undefined): Fraction {
  if (!tuplet) return new Fraction(1);
  const ratio = new Fraction(childText(tuplet.template, 'normal-notes')!).div(childText(tuplet.template, 'actual-notes')!);
  if (ratio.compare(0) <= 0) throw new ScoreError('unsupported-musicxml', 'This tuplet ratio is invalid.');
  return ratio;
}

export interface TupletTransform { source: RhythmTuplet; partId: string; voice: string; changes: Change[]; complete: boolean; target: RhythmTuplet; targetPartId: string; targetVoice: string; reuseTarget: boolean }
export function planTupletTransforms(changes: Change[], notes: IndexedScoreNote[], sourceNotes: IndexedScoreNote[] = notes): TupletTransform[] {
  const selected = new Set(changes.flatMap(c => c.originals.map(n => n.view.id))), groups = new Map<string, { source: RhythmTuplet; changes: Change[] }>();
  for (const change of changes) {
    if (!change.tuplet) continue;
    const root = change.originals[0]!, key = JSON.stringify([root.view.partId, root.view.voice, change.tuplet.start.toFraction(), change.tuplet.end.toFraction()]);
    const group = groups.get(key) ?? { source: change.tuplet, changes: [] }; group.changes.push(change); groups.set(key, group);
  }
  return [...groups.values()].map(({ source, changes: members }) => {
    const root = members[0]!.originals[0]!, all = sourceNotes.filter(n => n.view.partId === root.view.partId && n.view.voice === root.view.voice && !n.view.grace && new Fraction(n.view.at).compare(source.start) >= 0 && endOf(n).compare(source.end) <= 0);
    const complete = source.complete ?? all.every(n => selected.has(n.view.id)), first = members[0]!, delta = first.after.start.sub(first.before!.start);
    let target: RhythmTuplet, reuseTarget = false;
    if (complete) {
      if (members.some(c => c.partId !== first.partId || c.voice !== first.voice || !c.after.start.sub(c.before!.start).equals(delta))) throw new ScoreError('invalid-edit', uiMessage('Keep the complete tuplet in one destination voice.'));
      target = { ...source, start: source.start.add(delta), end: source.end.add(delta) };
      const destinations = new Map<string, RhythmTuplet>();
      for (const note of notes) if (note.view.partId === first.partId && note.view.voice === first.voice && !note.view.chord && !note.view.grace && child(note.element, 'time-modification') && new Fraction(note.view.at).compare(target.end) < 0 && endOf(note).compare(target.start) > 0) {
        const existing = tupletAt(notes, first.partId, first.voice, new Fraction(note.view.at))!;
        const members = notes.filter(n => n.view.partId === first.partId && n.view.voice === first.voice && !n.view.grace && new Fraction(n.view.at).compare(existing.start) >= 0 && endOf(n).compare(existing.end) <= 0);
        if (first.source === 'retain' && members.every(n => selected.has(n.view.id))) continue;
        destinations.set(`${existing.start.toFraction()}:${existing.end.toFraction()}`, existing);
      }
      if (destinations.size) {
        const existing = [...destinations.values()][0]!;
        if (destinations.size !== 1 || !ratioFor(existing).equals(first.ratio) || target.start.compare(existing.start) < 0 || target.end.compare(existing.end) > 0) throw new ScoreError('invalid-edit', uiMessage('Keep the transformed tuplet inside one compatible destination group.'));
        reuseTarget = true;
      }
    } else {
      const existing = tupletAt(notes, first.partId, first.voice, first.after.start);
      if (!existing || !ratioFor(existing).equals(first.ratio) || members.some(c => c.partId !== first.partId || c.voice !== first.voice || c.after.start.compare(existing.start) < 0 || c.after.end.compare(existing.end) > 0)) throw new ScoreError('invalid-edit', uiMessage('Select the complete tuplet, or choose an existing compatible destination tuplet.'));
      target = existing;
    }
    return { source, partId: root.view.partId, voice: root.view.voice, changes: members, complete, target, targetPartId: first.partId, targetVoice: first.voice, reuseTarget };
  });
}
