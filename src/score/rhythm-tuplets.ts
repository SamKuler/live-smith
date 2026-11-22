import Fraction from 'fraction.js';
import type { Document, Element } from '@xmldom/xmldom';
import type { IndexedScoreNote } from './index.js';
import { appendElement, child, childElements, childText } from './xml.js';
import { durationBeats } from './rhythm-time.js';
import { NOTE_VALUES, ScoreError, type WrittenDuration } from './types.js';
import type { Change } from './rhythm-edit.js';
import { uiMessage } from '../i18n/ui-message.js';
export interface RhythmTuplet { start: Fraction; end: Fraction; template: Element; complete?: boolean }
export function tupletRatio(actual: number, normal: number): Fraction {
  if (!Number.isSafeInteger(actual) || actual < 2 || actual > 32 || !Number.isSafeInteger(normal) || normal < 1 || normal > 32 || actual === normal) {
    throw new ScoreError('invalid-edit', 'Choose different tuplet counts with 2–32 actual and 1–32 normal notes.');
  }
  return new Fraction(normal, actual);
}

export function tupletTemplate(document: Document, actual: number, normal: number, unit: WrittenDuration) {
  const template = document.createElement('time-modification');
  appendElement(template,'actual-notes',String(actual));
  appendElement(template,'normal-notes',String(normal));
  appendElement(template,'normal-type',unit.value);
  for (let i=0;i<unit.dots;i++) appendElement(template,'normal-dot');
  return template;
}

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

export function entryRhythm(notes: IndexedScoreNote[], partId: string, voice: string, start: Fraction, duration: WrittenDuration) {
  const tuplet = tupletAt(notes, partId, voice, start), ratio = ratioFor(tuplet);
  return { tuplet, ratio, end: start.add(durationBeats(duration).mul(ratio)) };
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

export interface ScoreTupletGroup {
  id: string;
  partId: string;
  staff: number;
  voice: string;
  noteIds: string[];
  actual: number;
  normal: number;
  unit?: WrittenDuration;
  bracket: boolean | null;
  canReshape: boolean;
}
export interface MarkedTuplet {
  view: ScoreTupletGroup;
  start: Element;
  stop?: Element;
  notes: IndexedScoreNote[];
}

const tupletMarks = (note: IndexedScoreNote) => childElements(note.element,'notations').flatMap(container=>childElements(container,'tuplet'));
const number = (mark: Element) => mark.getAttribute('number') ?? '1';

/** A written bracket has its own MusicXML identity and covers whole rhythmic events, including chord heads. */
export function markedTuplets(notes: Iterable<IndexedScoreNote>): Map<string, MarkedTuplet> {
  const cohorts = new Map<string,IndexedScoreNote[]>();
  for (const note of notes) {
    const members=cohorts.get(note.chordLeaderId) ?? [];
    members.push(note); cohorts.set(note.chordLeaderId,members);
  }
  const groups=new Map<string,MarkedTuplet>(), duplicates=new Set<string>(), active=new Map<string,MarkedTuplet[]>(), nested=new Set<MarkedTuplet>();
  const events=[...cohorts.values()].map(members=>({ members, note:members[0]!, at:new Fraction(members[0]!.view.at) }))
    .sort((a,b)=>a.at.compare(b.at));
  for (const {members,note} of events) {
    const {partId,voice,staff}=note.view,lane=JSON.stringify([partId,voice]);
    let open=active.get(lane); if (!open) { open=[]; active.set(lane,open); }
    const marks=members.flatMap(tupletMarks);
    for (const mark of marks.filter(value=>value.getAttribute('type')==='start')) {
      const id=mark.getAttribute('id')!, time=child(note.element,'time-modification');
      const a=child(mark,'tuplet-actual'), n=child(mark,'tuplet-normal');
      const actual=Number(a&&childText(a,'tuplet-number') || time&&childText(time,'actual-notes'));
      const normal=Number(n&&childText(n,'tuplet-number') || time&&childText(time,'normal-notes'));
      const type=time&&childText(time,'normal-type') || childText(note.element,'type');
      const unit=NOTE_VALUES.includes(type as WrittenDuration['value']) ? {value:type as WrittenDuration['value'],
        dots:time&&child(time,'normal-type') ? childElements(time,'normal-dot').length : childElements(note.element,'dot').length } : undefined;
      const bracket=mark.getAttribute('bracket'), group:MarkedTuplet={start:mark,notes:[],view:{id,partId,voice,staff,noteIds:[],actual,normal,
        ...(unit ? {unit} : {}),bracket:bracket==='yes' ? true : bracket==='no' ? false : null,canReshape:false}};
      if (groups.has(id)) duplicates.add(id); else groups.set(id,group);
      open.push(group);
      if (open.length>1) for (const member of open) nested.add(member);
    }
    for (const group of open) for (const member of members) {
      group.notes.push(member); group.view.noteIds.push(member.view.id);
    }
    for (const mark of marks.filter(value=>value.getAttribute('type')==='stop')) {
      const index=open.findLastIndex(group=>number(group.start)===number(mark));
      if (index>=0) { open[index]!.stop=mark; open.splice(index,1); }
    }
  }
  for (const id of duplicates) groups.delete(id);
  for (const group of groups.values()) {
    const {unit,actual,normal,staff}=group.view, members=group.notes;
    if (!group.stop || nested.has(group) || !unit || unit.dots>3 || !Number.isSafeInteger(actual) || !Number.isSafeInteger(normal) || actual<2 || normal<1) continue;
    const leaders=members.filter(note=>!note.view.chord&&!note.view.grace), start=leaders[0] && new Fraction(leaders[0].view.at);
    if (!start || leaders.length!==actual) continue;
    const step=durationBeats(unit).mul(normal).div(actual);
    group.view.canReshape=leaders.every((note,i)=>start.add(step.mul(i)).equals(note.view.at)) && members.every(note=>{
      const time=child(note.element,'time-modification');
      return note.view.measureIndex===leaders[0]!.view.measureIndex && note.view.staff===staff && !note.view.grace && step.equals(note.view.duration) &&
        !!time && Number(childText(time,'actual-notes'))===actual && Number(childText(time,'normal-notes'))===normal;
    });
  }
  return groups;
}
