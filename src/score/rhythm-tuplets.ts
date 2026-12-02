import Fraction from 'fraction.js';
import type { Document, Element } from '@xmldom/xmldom';
import type { IndexedScoreNote } from './index.js';
import { appendElement, child, childElements, childText, orderedChild, replaceText } from './xml.js';
import { coversOverwriteIntervals } from './overwrite-intervals.js';
import { durationBeats } from './rhythm-time.js';
import { NOTE_VALUES, ScoreError, type WrittenDuration } from './types.js';
import type { Change, PlannedNote } from './rhythm-edit.js';
import { uiMessage } from '../i18n/ui-message.js';
export interface RhythmTuplet { start: Fraction; end: Fraction; template: Element; group?: MarkedTuplet; complete?: boolean; members?: readonly IndexedScoreNote[] }
export function assignedTupletStartId(mark: Element): string | undefined {
  if (mark.namespaceURI || mark.localName !== 'tuplet' || mark.getAttribute('type') !== 'start') return;
  const id = mark.getAttribute('id');
  return id && /^ls-tuplet-[1-9]\d*$/u.test(id) ? id : undefined;
}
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
function readTimeRatio(time:Element):Fraction|undefined {
  const actual = Number(childText(time,'actual-notes')), normal = Number(childText(time,'normal-notes'));
  if (![actual,normal].every(n=>Number.isSafeInteger(n) && n>0)) return;
  return new Fraction(normal,actual);
}

export function timeModificationRatio(time:Element|undefined):Fraction {
  if(!time)return new Fraction(1);
  const ratio=readTimeRatio(time);
  if(!ratio)throw new ScoreError('unsupported-musicxml','This tuplet ratio is invalid.');
  return ratio;
}

/** Marked groups own their endpoints; unmarked runs are inferred only within a single written lane. */
export function tupletAt(notes: IndexedScoreNote[], partId: string, voice: string, at: Fraction, staff: number, resolve?: ReturnType<typeof memberTuplets>): RhythmTuplet | undefined {
  const note = notes.find(n=>n.view.partId===partId && n.view.staff===staff && n.view.voice===voice && !n.view.chord && !n.view.grace &&
    new Fraction(n.view.at).compare(at)<=0 && endOf(n).compare(at)>0);
  if (note && child(note.element,'time-modification')) return (resolve??memberTuplets(notes))(note);
}
export function inferredTupletRuns(notes: Iterable<IndexedScoreNote>) {
  const lanes = new Map<string, IndexedScoreNote[]>();
  for (const note of notes) {
    if (note.view.chord || note.view.grace) continue;
    const key = JSON.stringify([note.view.partId, note.view.staff, note.view.voice]);
    const events = lanes.get(key) ?? [];
    events.push(note); lanes.set(key, events);
  }
  const locations = new Map<string, { events: IndexedScoreNote[]; selected: number }>();
  for (const events of lanes.values()) {
    events.sort((a,b) => new Fraction(a.view.at).compare(b.view.at));
    events.forEach((note,selected) => locations.set(note.view.id, {events, selected}));
  }
  const ratioKey = (note: IndexedScoreNote) => {
    const tm = child(note.element, 'time-modification');
    return tm ? `${childText(tm, 'actual-notes')}/${childText(tm, 'normal-notes')}` : '';
  };
  return (leader: IndexedScoreNote, available: (note: IndexedScoreNote) => boolean) => {
    const slot = locations.get(leader.view.id), template = child(leader.element,'time-modification');
    if (!slot || !template || !available(leader)) return;
    const {events, selected} = slot;
    const key = ratioKey(leader), is = (note: IndexedScoreNote, type: string) => tupletMarks(note).some(mark => mark.getAttribute('type') === type);
    let first = selected, last = selected;
    while (first > 0 && available(events[first - 1]!) && !is(events[first]!, 'start') && !is(events[first - 1]!, 'stop') && ratioKey(events[first - 1]!) === key && endOf(events[first - 1]!).equals(events[first]!.view.at)) first--;
    while (last + 1 < events.length && available(events[last + 1]!) && !is(events[last]!, 'stop') && !is(events[last + 1]!, 'start') && ratioKey(events[last + 1]!) === key && endOf(events[last]!).equals(events[last + 1]!.view.at)) last++;
    const group = events.slice(first, last + 1), initial = group[0]!, final = group.at(-1)!;
    const numbers = new Set(group.flatMap(note => tupletMarks(note).map(mark => mark.getAttribute('number') ?? '1')));
    const ambiguous = numbers.size > 1 || group.some(note => tupletMarks(note).filter(mark => mark.getAttribute('type') === 'start').length > 1);
    const start = new Fraction(initial.view.at), end = endOf(final), time = child(initial.element, 'time-modification')!;
    const normal = Number(childText(time, 'normal-notes')), actual = Number(childText(time, 'actual-notes'));
    const unit = childText(time, 'normal-type') ?? childText(initial.element, 'type');
    const complete = is(initial,'start') && is(final,'stop') || !!unit && Number.isSafeInteger(normal) && Number.isSafeInteger(actual) && normal > 0 && actual > 0 &&
      end.sub(start).equals(durationBeats({value:unit as WrittenDuration['value'], dots:childElements(time,'normal-dot').length}).mul(normal));
    return {start, end, template, group, ambiguous, complete};
  };
}

/** Resolve the bracket of a particular written note even when other staves sound at the same beat. */
export function memberTuplets(notes: IndexedScoreNote[], supplied?: ReadonlyMap<string,RhythmTuplet>, ownership:'inner'|'outer'='inner') {
  const owned = new Map<string,MarkedTuplet>(), byId=new Map(notes.map(n=>[n.view.id,n]));
  for (const group of markedTuplets(notes).values()) for (const member of group.notes) {
    const current=owned.get(member.view.id);
    if (!current || (ownership==='outer' ? group.view.depth<current.view.depth : group.view.depth>current.view.depth)) owned.set(member.view.id,group);
  }
  let infer: ReturnType<typeof inferredTupletRuns> | undefined;
  return (note:IndexedScoreNote):RhythmTuplet|undefined=>{
    const group=owned.get(note.view.id), foreign=supplied?.get(note.view.id);
    if (foreign) return group ? {...foreign,group,members:group.notes} : foreign;
    const leader=byId.get(note.chordLeaderId)??note, template=child(leader.element,'time-modification');
    if (!template) return;
    if (group?.stop) {
      if(group.ambiguous) throw new ScoreError('unsupported-musicxml','This tuplet needs complete, unambiguous group boundaries before changing its rhythm.');
      return {...groupBounds(group),group,template,members:group.notes};
    }
    // An open bracket in a clipboard selection needs an existing destination.
    if (supplied && group) return { ...groupBounds(group), members:group.notes, template, complete:false };
    infer ??= inferredTupletRuns(notes);
    const run = infer(leader, n => !owned.get(n.view.id)?.stop);
    if (!run) return;
    if (run.ambiguous || !run.complete && !supplied)
      throw new ScoreError('unsupported-musicxml','This tuplet needs complete, unambiguous group boundaries before changing its rhythm.');
    const leaders = new Set(run.group.map(n => n.chordLeaderId));
    const members = notes.filter(n => leaders.has(n.chordLeaderId));
    const {start, end, template: time} = run;
    if (!supplied) return {start, end, template:time, members};
    const complete = members.some(member => {
      const claim = supplied.get(member.view.id);
      return claim?.complete && claim.start.equals(start) && claim.end.equals(end);
    });
    return {start, end, template:time, members, complete};
  };
}
export function groupBounds(group:MarkedTuplet) {
  return {start:new Fraction(group.notes[0]!.view.at),end:group.notes.reduce((end,n)=>end.compare(endOf(n))<0?endOf(n):end,endOf(group.notes[0]!))};
}
export function ratioFor(tuplet: RhythmTuplet | undefined): Fraction {
  return timeModificationRatio(tuplet?.template);
}

export function entryRhythm(notes: IndexedScoreNote[], partId: string, voice: string, start: Fraction, duration: WrittenDuration, staff:number, exactBeats?: Fraction) {
  const tuplet = tupletAt(notes, partId, voice, start,staff), ratio = ratioFor(tuplet);
  return { tuplet, ratio, end: start.add(exactBeats ?? durationBeats(duration).mul(ratio)) };
}

/** Store each bracket's local written units when the note carries a cumulative ratio. */
export function writeGroupCounts(mark:Element,actual:number,normal:number,unit:WrittenDuration) {
  for(const [kind,count] of [['tuplet-actual',actual],['tuplet-normal',normal]] as const) {
    const display=orderedChild(mark,kind,['tuplet-actual','tuplet-normal']);
    replaceText(orderedChild(display,'tuplet-number',['tuplet-number','tuplet-type','tuplet-dot']),String(count));
    if (!child(display,'tuplet-type')) {
      appendElement(display,'tuplet-type',unit.value);
      for(let i=0;i<unit.dots;i++)appendElement(display,'tuplet-dot');
    }
  }
}

interface ProjectedTuplet {
  source: RhythmTuplet;
  members: Map<string,Change>;
  written: PlannedNote[];
}

/**
 * A fully covered destination group keeps its brackets when the written copy uses
 * its subdivision. Otherwise the entire independent group yields to the replacement.
 */
export function retiredOverwriteTupletMembers(written: PlannedNote[], clipped: ReturnType<typeof import('./overwrite-intervals.js').inspectOverwriteIntervals>,
  destinationTuplet: (note: IndexedScoreNote) => RhythmTuplet | undefined) {
  const groups = new Map<string, { members: readonly IndexedScoreNote[]; matches: boolean; hasWritten: boolean }>();
  const covered = new Set([...clipped].filter(([, kept]) => !kept.length).map(([note]) => note.view.id));
  for (const note of clipped.keys()) {
    if (!covered.has(note.view.id) || !note.view.chord && !child(note.element, 'time-modification')) continue;
    const existing = destinationTuplet(note);
    if (!existing?.members?.length) continue;
    const {members} = existing;
    if (!members.every(member => covered.has(member.view.id))) continue;
    if (!existing.group && members.some(member => tupletMarks(member).length)) continue;
    const key = members[0]!.view.id;
    const candidate = groups.get(key) ?? { members, matches: true, hasWritten: false };
    groups.set(key, candidate);
    for (const plan of written) {
      if (note.view.partId !== plan.measure.partId || note.view.staff !== plan.staff || note.view.voice !== plan.voice ||
          endOf(note).compare(plan.at) <= 0 || new Fraction(note.view.at).compare(plan.at.add(plan.duration)) >= 0) continue;
      candidate.hasWritten = true;
      const copiedTime = child(plan.element, 'time-modification');
      if (!copiedTime || !timeModificationRatio(copiedTime).equals(ratioFor(existing))) candidate.matches = false;
    }
  }
  return new Set([...groups.values()].filter(group => !group.matches || !group.hasWritten).flatMap(group => group.members.map(note => note.view.id)));
}

function independentEnds(group: MarkedTuplet) {
  if (!group.stop || group.ambiguous || group.view.parentId || !group.notes.length) return;
  const ends = group.notes.flatMap(note => childElements(note.element, 'notations').flatMap(container =>
    childElements(container, 'tuplet').map(mark => ({ mark, note }))));
  if (ends.length !== 2) return;
  const start = ends.find(end => end.mark === group.start), stop = ends.find(end => end.mark === group.stop);
  if (!start || !stop) return;
  const startAt = new Fraction(start.note.view.at), stopAt = new Fraction(stop.note.view.at).add(stop.note.view.duration);
  let through = startAt;
  for (const { view } of group.notes) {
    if (startAt.compare(view.at) > 0 || through.compare(view.at) < 0) return;
    const release = new Fraction(view.at).add(view.duration);
    if (release.compare(through) > 0) through = release;
  }
  if (through.equals(stopAt)) return { start, stop, startAt, stopAt };
}

/** Pair the two marked endpoints only when this copy covers the same music on every written lane. */
function matchCopiedTuplet(source: RhythmTuplet, target: MarkedTuplet, delta: Fraction,
  members: ReadonlyMap<string, Change>, written: PlannedNote[]) {
  if (!source.group || source.group.notes.length !== members.size) return;
  const from = independentEnds(source.group), to = independentEnds(target);
  if (!from || !to || !from.startAt.equals(source.start) || !from.stopAt.equals(source.end) ||
      !from.startAt.add(delta).equals(to.startAt) || !from.stopAt.add(delta).equals(to.stopAt) ||
      !source.group.notes.every(n => members.has(n.view.id))) return;
  const placed = written.map(p => ({ partId: p.measure.partId, staff: p.staff, voice: p.voice,
    start: p.at, end: p.at.add(p.duration) }));
  const destination = target.notes.map(({view}) => ({ partId: view.partId, staff: view.staff, voice: view.voice,
    start: new Fraction(view.at), end: new Fraction(view.at).add(view.duration) }));
  if (!coversOverwriteIntervals(placed, destination) || !coversOverwriteIntervals(destination, placed)) return;
  const endpoints = [];
  for (const role of ['start', 'stop'] as const) {
    const { note, mark } = from[role];
    const owner = members.get(note.view.id)!.originals.find(n => n.view.id === note.view.id)!;
    const carriers = written.filter(p => p.writtenFrom === owner.element &&
      (role === 'start' ? p.at.equals(to.startAt) : p.at.add(p.duration).equals(to.stopAt)));
    if (carriers.length !== 1) return;
    endpoints.push({ source: mark, target: to[role].mark, carrier: carriers[0]!.element });
  }
  const {actual, normal, unit} = source.group.view;
  const writtenUnit = unit ?? written.find(plan => plan.leader && plan.at.equals(to.startAt))?.written;
  return { actual, normal, unit: writtenUnit, endpoints };
}

export type BoundaryCopy = NonNullable<ReturnType<typeof matchCopiedTuplet>>;

export function planTupletTransforms(changes: Change[], notes: IndexedScoreNote[], written: PlannedNote[],
  destinationTuplet: (note:IndexedScoreNote) => RhythmTuplet | undefined, retired?: ReadonlySet<string>, reflectedSpan?: (members: readonly IndexedScoreNote[]) => {start: Fraction; end: Fraction}) {
  const selected = new Set<string>(), byElement = new Map<Element,ProjectedTuplet>();
  const groups = new Map<string,ProjectedTuplet>();
  for (const change of changes) for (const note of change.originals) {
    selected.add(note.view.id);
    const source = change.transform!.tuplets.get(note.view.id);
    if (!source) continue;
    const first = source.members?.[0]?.view;
    const key = JSON.stringify([note.view.partId, note.view.voice, first?.staff ?? note.view.staff, source.start.toFraction(), source.end.toFraction()]);
    let group = groups.get(key);
    if (!group) {
      group = { source, members:new Map(), written:[] };
      groups.set(key,group);
    }
    group.members.set(note.view.id,change);
    byElement.set(note.element,group);
  }

  const targets = notes.filter(n => !n.view.grace && (n.view.chord || child(n.element,'time-modification')))
    .map(note => ({ note, start:new Fraction(note.view.at), end:endOf(note) })).sort((a,b) => a.start.compare(b.start));
  const coverage = new Map<PlannedNote,Fraction>();
  const owners = new Map<ProjectedTuplet,Map<string,RhythmTuplet>>();
  const copyTargets = new Map<ProjectedTuplet, MarkedTuplet | null>();
  for (const plan of written) {
    const group = byElement.get(plan.writtenFrom!);
    group?.written.push(plan);
    const end = plan.at.add(plan.duration);
    for (const target of targets) {
      const { note } = target;
      if (plan.measure.partId !== note.view.partId || plan.voice !== note.view.voice || plan.staff !== note.view.staff ||
          target.start.compare(end) >= 0 || target.end.compare(plan.at) <= 0) continue;
      const existing = destinationTuplet(note);
      if (!existing || plan.transform!.source === 'retain' && existing.members?.every(member => selected.has(member.view.id))) continue;
      if (group && plan.transform!.source === 'copy') {
        const marked = existing.group ?? null;
        if (!copyTargets.has(group)) copyTargets.set(group, marked);
        else if (copyTargets.get(group) !== marked) copyTargets.set(group, null);
      }
      if (retired?.has(note.view.id)) continue;
      if (!group || !timeModificationRatio(child(plan.element,'time-modification')).equals(ratioFor(existing))) {
        throw new ScoreError('invalid-edit',uiMessage('Keep the transformed tuplet inside one compatible destination group.'));
      }
      const through = coverage.get(plan) ?? plan.at;
      if (target.start.compare(through) <= 0 && target.end.compare(through) > 0) coverage.set(plan,target.end);
      let destinations = owners.get(group);
      if (!destinations) { destinations = new Map(); owners.set(group,destinations); }
      destinations.set(JSON.stringify([existing.members?.[0]?.view.id,existing.start.toFraction(),existing.end.toFraction()]),existing);
    }
  }
  const projected = [...groups.values()].map(group => {
    const { source, members, written } = group;
    const first = members.values().next().value!, root = first.originals[0]!;
    const complete = source.complete ?? source.members!.every(note => selected.has(note.view.id));
    const destinations = owners.get(group), existing = destinations?.values().next().value;
    const compatible = destinations?.size === 1 && written.every(plan => (coverage.get(plan) ?? plan.at).compare(plan.at.add(plan.duration)) >= 0);
    let target: RhythmTuplet, correspondence: ReturnType<typeof matchCopiedTuplet>;
    if (complete) {
      const delta = first.after.start.sub(first.before!.start);
      if ([...members.values()].some(c => c.partId !== first.partId || c.voice !== first.voice || !first.retime && !c.after.start.sub(c.before!.start).equals(delta))) {
        throw new ScoreError('invalid-edit',uiMessage('Keep the complete tuplet in one destination voice.'));
      }
      target = { ...source, ...(reflectedSpan ? reflectedSpan(source.members!) :
        {start:first.retime?.(source.start) ?? source.start.add(delta), end:first.retime?.(source.end) ?? source.end.add(delta)}) };
      if (reflectedSpan && !source.group) {
        if (written.some(p => p.at.compare(target.start) < 0 || p.at.add(p.duration).compare(target.end) > 0))
          throw new ScoreError('invalid-edit', 'The sustained note and its tuplet need compatible reversed boundaries.');
        retainInferredTuplet(source, written, target);
      }
      if (existing && (!compatible || target.start.compare(existing.start) < 0 || target.end.compare(existing.end) > 0))
        throw new ScoreError('invalid-edit',uiMessage('Keep the transformed tuplet inside one compatible destination group.'));
      const marked = copyTargets.get(group);
      if (marked) correspondence = matchCopiedTuplet(source, marked, delta, members, written);
    } else {
      if (!existing || !compatible) throw new ScoreError('invalid-edit',uiMessage('Select the complete tuplet, or choose an existing compatible destination tuplet.'));
      target = existing;
    }
    return { ...group, correspondence, partId:root.view.partId, voice:root.view.voice, complete, target, existing, targetPartId:first.partId, targetVoice:first.voice, reuseTarget:complete && !!existing };
  });
  const counts = new Map<Element, number>();
  for (const { correspondence } of projected) if (correspondence) {
    const start = correspondence.endpoints[0]!.target;
    counts.set(start, (counts.get(start) ?? 0) + 1);
  }
  for (const group of projected) if (group.correspondence && counts.get(group.correspondence.endpoints[0]!.target)! > 1)
    group.correspondence = undefined;
  return projected;
}

function explicitTupletUnit(portion: Element | undefined, fallback: WrittenDuration | undefined) {
  const value = portion && childText(portion, 'tuplet-type');
  return value ? {value: value as WrittenDuration['value'], dots: childElements(portion!, 'tuplet-dot').length} : fallback;
}

function carrierTupletValues(mark: Element, carrier: Element) {
  const time = child(carrier, 'time-modification'), actualSide = child(mark, 'tuplet-actual'), normalSide = child(mark, 'tuplet-normal');
  const normalType = time && childText(time, 'normal-type');
  const type = (normalType ?? childText(carrier, 'type')) as WrittenDuration['value'] | undefined;
  const inherited = type && {value:type, dots: normalType ? childElements(time!, 'normal-dot').length : childElements(carrier, 'dot').length};
  const unit = explicitTupletUnit(actualSide, inherited);
  return {
    actual: Number(actualSide && childText(actualSide, 'tuplet-number') || time && childText(time, 'actual-notes')),
    normal: Number(normalSide && childText(normalSide, 'tuplet-number') || time && childText(time, 'normal-notes')),
    unit: unit && NOTE_VALUES.includes(unit.value) ? unit : undefined,
    normalUnit: explicitTupletUnit(normalSide, unit),
  };
}

function tupletUnit(plan: PlannedNote) {
  const time = child(plan.element, 'time-modification');
  const normal = time && childText(time, 'normal-type');
  return normal ? { value: normal, dots: childElements(time!, 'normal-dot').length } : plan.written;
}

/** Preserve the normal unit of a bracketless run when its first note changes. */
function retainInferredTuplet(source: RhythmTuplet, written: readonly PlannedNote[], target: {start: Fraction; end: Fraction}) {
  const head = written.find(p => p.at.equals(target.start) && p.leader) ?? written.find(p => p.at.equals(target.start));
  const original = source.members!.find(n => source.start.equals(n.view.at) && !n.view.chord)!;
  const sourceTime = child(original.element, 'time-modification')!;
  const normal = childText(sourceTime, 'normal-type') ?? childText(original.element, 'type');
  const dots = childElements(sourceTime, 'normal-dot').length, current = head && tupletUnit(head);
  if (!head || !normal || current?.value === normal && current.dots === dots) return;
  const time = child(head.element, 'time-modification')!;
  if (!child(time, 'normal-type')) {
    replaceText(orderedChild(time, 'normal-type', ['actual-notes', 'normal-notes', 'normal-type', 'normal-dot']), normal);
    for (let i = childElements(time, 'normal-dot').length; i < dots; ++i) appendElement(time, 'normal-dot');
  }
}

/** A bracket keeps its two authored endpoints when its members exchange places. */
export function reflectedTupletMarks(groups: ReadonlyMap<string, MarkedTuplet>, written: ReadonlyMap<Element, PlannedNote[]>,
  reflectedSpan: (members: readonly IndexedScoreNote[]) => {start: Fraction; end: Fraction}) {
  const marks = new Map<Element,Element>();
  for (const group of groups.values()) {
    const plans = group.notes.flatMap(note => written.get(note.element) ?? []);
    if (!plans.length || !plans.some(p => p.transform)) continue;
    const span = reflectedSpan(group.notes);
    const atStart = plans.filter(p => p.at.equals(span.start)), atEnd = plans.filter(p => p.at.add(p.duration).equals(span.end));
    const head = atStart.find(p => p.leader) ?? atStart[0], tail = atEnd.find(p => p.leader) ?? atEnd[0];
    if (!head || !tail || !group.stop || plans.some(p => p.at.compare(span.start) < 0 || p.at.add(p.duration).compare(span.end) > 0))
      throw new ScoreError('invalid-edit', 'The sustained note and its tuplet need compatible reversed boundaries.');
    marks.set(group.start,head.element); marks.set(group.stop,tail.element);
  }
  return marks;
}

/** Preserve each effective local ratio as its start moves between nested subdivisions. */
export function retainReflectedTupletValues(before: ReadonlyMap<string, MarkedTuplet>, moved: ReadonlyMap<Element,Element>,
  notes: ReadonlyMap<string, IndexedScoreNote>) {
  if (!moved.size) return;
  let after = markedTuplets(notes.values()), changedDepth: number | undefined;
  const sameUnit = (a: WrittenDuration | undefined, b: WrittenDuration | undefined) => a?.value === b?.value && a?.dots === b?.dots;
  const groups = [...before.values()].filter(group => moved.has(group.start)).sort((a,b) => a.view.depth - b.view.depth);
  for (const group of groups) {
    const {id, depth} = group.view;
    if (changedDepth !== undefined && depth > changedDepth) {
      // Implicit child counts use their parent's effective ratio.
      after = markedTuplets(notes.values());
      changedDepth = undefined;
    }
    const current = after.get(id);
    if (!current || current.start !== group.start || current.stop !== group.stop)
      throw new ScoreError('invalid-edit','The sustained note and its tuplet need compatible reversed boundaries.');
    const {actual, normal, unit} = group.view;
    const normalUnit = explicitTupletUnit(child(group.start, 'tuplet-normal'), unit);
    if (current.view.actual === actual && current.view.normal === normal && sameUnit(current.view.unit, unit) &&
      sameUnit(explicitTupletUnit(child(current.start, 'tuplet-normal'), current.view.unit), normalUnit)) continue;
    const owner = notes.get(group.start.parentElement!.parentElement!.getAttribute('id')!)!;
    const carrier = notes.get(owner.chordLeaderId)!.element;
    for (const side of ['actual', 'normal'] as const) {
      // The normal unit inherits the effective actual unit after any newly explicit declaration.
      const fallback = carrierTupletValues(group.start, carrier);
      const desired = side === 'actual' ? unit : normalUnit, count = side === 'actual' ? actual : normal;
      const unitChanged = desired && !sameUnit(side === 'actual' ? fallback.unit : fallback.normalUnit, desired);
      const countChanged = Number.isSafeInteger(count) && count > 0 && fallback[side] !== count;
      if (!countChanged && !unitChanged) continue;
      changedDepth = depth;
      const target = orderedChild(group.start, 'tuplet-' + side, ['tuplet-actual','tuplet-normal']);
      const fields = ['tuplet-number','tuplet-type','tuplet-dot'];
      if (countChanged) replaceText(orderedChild(target,'tuplet-number',fields),String(count));
      if (unitChanged && desired) {
        const dots = childElements(target, 'tuplet-dot');
        if (dots.length > desired.dots) throw new ScoreError('invalid-edit','The sustained note and its tuplet need compatible reversed boundaries.');
        replaceText(orderedChild(target,'tuplet-type',fields),desired.value);
        for (let i=dots.length; i<desired.dots; i++) appendElement(target,'tuplet-dot');
      }
    }
  }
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
  parentId?: string;
  depth:number;
}
export interface MarkedTuplet {
  view: ScoreTupletGroup;
  start: Element;
  stop?: Element;
  localRatio?: Fraction;
  effectiveRatio?: Fraction;
  ambiguous?: boolean;
  notes: IndexedScoreNote[];
}

export function isTupletMark(element:Element):boolean {
  return element.localName==='tuplet' && element.namespaceURI===element.parentNode?.namespaceURI && element.parentNode?.localName==='notations';
}
const tupletMarks = (note: IndexedScoreNote) => childElements(note.element,'notations').flatMap(container=>childElements(container).filter(isTupletMark));
const number = (mark: Element) => mark.getAttribute('number') ?? '1';

/** Follow a short chord head's written subdivisions while the longer carrier still sounds. */
function includeChordSubdivisions(groups: ReadonlyMap<string, MarkedTuplet>, cohorts: ReadonlyMap<string, IndexedScoreNote[]>,
  owners: Map<string, MarkedTuplet[]>) {
  const slotKey = (note: IndexedScoreNote, at: string) => JSON.stringify([note.view.partId, note.view.voice, note.view.staff, at]);
  let starts: Map<string, IndexedScoreNote[] | null> | undefined;
  function onsets() {
    if (starts) return starts;
    starts = new Map();
    for (const members of cohorts.values()) for (const note of members) {
      if (note.view.grace) continue;
      const key = slotKey(note, note.view.at);
      if (!starts.has(key)) starts.set(key, members);
      else if (starts.get(key) !== members) starts.set(key, null);
    }
    return starts;
  }

  let infer: ReturnType<typeof inferredTupletRuns> | undefined;
  for (const group of groups.values()) {
    if (!group.stop) continue;
    const added = new Set<IndexedScoreNote>();
    for (const head of group.notes) {
      if (!head.view.chord) continue;
      const carrier = cohorts.get(head.chordLeaderId)![0]!, limit = endOf(carrier);
      const time = child(head.element, 'time-modification') ?? child(carrier.element, 'time-modification');
      const ratio = time && readTimeRatio(time);
      let next = endOf(head);
      while (ratio && next.compare(limit) < 0) {
        const members = onsets().get(slotKey(head, next.toFraction()));
        if (!members) break;
        const lead = members[0]!, written = child(lead.element, 'time-modification');
        if (!written || !readTimeRatio(written)?.equals(ratio) || endOf(lead).compare(limit) > 0 ||
            members.some(n => owners.get(n.view.id)?.some(other => !other.view.noteIds.includes(head.view.id)))) break;
        if (!owners.has(lead.view.id)) {
          infer ??= inferredTupletRuns([...cohorts.values()].map(chord => chord[0]!));
          const run = infer(lead, n => !added.has(n) && !owners.get(n.view.id)?.some(owner => owner.stop));
          if (run?.complete || run?.ambiguous) break;
        }
        for (const member of members) if (!group.view.noteIds.includes(member.view.id)) added.add(member);
        next = endOf(lead);
      }
    }
    if (!added.size) continue;
    group.notes.push(...added);
    group.notes.sort((a,b) => new Fraction(a.view.at).compare(b.view.at));
    group.view.noteIds = group.notes.map(n => n.view.id);
    for (const note of added) {
      const list = owners.get(note.view.id) ?? [];
      list.push(group); owners.set(note.view.id, list);
    }
  }
}

/** A written bracket has its own MusicXML identity and covers whole rhythmic events, including chord heads. */
export function markedTuplets(notes: Iterable<IndexedScoreNote>): Map<string, MarkedTuplet> {
  const cohorts = new Map<string,IndexedScoreNote[]>();
  for (const note of notes) {
    const members=cohorts.get(note.chordLeaderId) ?? [];
    members.push(note); cohorts.set(note.chordLeaderId,members);
  }
  const carriers=new Map<MarkedTuplet,IndexedScoreNote>();
  const groups=new Map<string,MarkedTuplet>(), duplicates=new Set<string>(), active=new Map<string,MarkedTuplet[]>();
  const events=[...cohorts.values()].map(members=>({ members, note:members[0]!, at:new Fraction(members[0]!.view.at) }))
    .sort((a,b)=>a.at.compare(b.at));
  const activeStaves=new Map<string,Set<number>>();
  for(const {note} of events) if(!note.view.grace && child(note.element,'time-modification')){
    const key=JSON.stringify([note.view.partId,note.view.voice,note.view.at]), staves=activeStaves.get(key)??new Set<number>();
    staves.add(note.view.staff);activeStaves.set(key,staves);
  }
  for (const {members,note} of events) {
    if (note.view.grace) continue;
    const {partId,voice,staff}=note.view,lane=JSON.stringify([partId,voice]);
    let open=active.get(lane); if (!open) { open=[]; active.set(lane,open); }
    const marks=members.flatMap(tupletMarks);
    for (const mark of marks.filter(value=>value.getAttribute('type')==='start')) {
      const id=mark.getAttribute('id')!;
      const {actual, normal, unit, normalUnit} = carrierTupletValues(mark, note.element);
      const bracket=mark.getAttribute('bracket'), group:MarkedTuplet={start:mark,notes:[],view:{id,partId,voice,staff,noteIds:[],actual,normal,
        ...(unit ? {unit} : {}),bracket:bracket==='yes' ? true : bracket==='no' ? false : null,canReshape:false,depth:0}};
      if(unit && normalUnit && NOTE_VALUES.includes(normalUnit.value) && normalUnit.dots<=3 && unit.dots<=3 && [actual,normal].every(x=>Number.isSafeInteger(x)&&x>0))
        group.localRatio=durationBeats(normalUnit).mul(normal).div(durationBeats(unit).mul(actual));
      if (groups.has(id)) duplicates.add(id); else groups.set(id,group);
      open.push(group);

    }
    const slots=new Map<string,MarkedTuplet[]>();
    const at=new Fraction(note.view.at);
    for(const group of open){
      const carrier=carriers.get(group), end=carrier && endOf(carrier);
      const closing=marks.some(mark=>mark.getAttribute('type')==='stop' && number(mark)===number(group.start));
      const previousStaff=carrier?.view.staff;
      if(previousStaff!==undefined && previousStaff!==staff && !closing && activeStaves.get(JSON.stringify([partId,voice,note.view.at]))?.has(previousStaff))continue;
      if(end && (end.compare(at)>0 || !closing && (!end.equals(at)||!child(note.element,'time-modification'))))continue;
      const key=number(group.start),matches=slots.get(key)??[];
      matches.push(group);slots.set(key,matches);
    }
    const owners=[...slots.values()].map(matches=>matches.find(g=>!g.notes.length) ??
      matches.find(g=>carriers.get(g)?.view.staff===staff) ?? matches.at(-1)!);

    for(const group of owners){
      for(const member of members){group.notes.push(member);group.view.noteIds.push(member.view.id);}
      carriers.set(group,note);
    }
    for(const mark of marks.filter(value=>value.getAttribute('type')==='stop')){
      const owner=owners.findLast(group=>number(group.start)===number(mark));
      if(owner){owner.stop=mark;open.splice(open.indexOf(owner),1);}
    }
  }
  for (const id of duplicates) groups.delete(id);
  const owners=new Map<string,MarkedTuplet[]>();
  for(const group of groups.values()) for(const id of group.view.noteIds) {
    const list=owners.get(id)??[]; list.push(group); owners.set(id,list);
  }
  includeChordSubdivisions(groups, cohorts, owners);
  const ordered=[...groups.values()].sort((a,b)=>b.notes.length-a.notes.length);
  for(const group of ordered) {
    const leaders=group.notes.filter(n=>!n.view.chord);
    if(!leaders.length)continue;
    const containers=owners.get(leaders[0]!.view.id)!.filter(g=>g!==group && g.notes.length>=group.notes.length &&
      group.notes.every(n=>owners.get(n.view.id)!.includes(g)));
    const parent=containers.sort((a,b)=>a.notes.length-b.notes.length)[0];
    if(parent && parent.notes.length!==group.notes.length) {
      group.view.parentId=parent.view.id;
      group.view.depth=parent.view.depth+1;
    }
    const related=new Set(group.notes.flatMap(n=>owners.get(n.view.id)!));
    group.ambiguous=!!parent && parent.notes.length===group.notes.length || [...related].some(other=>
      other!==group && !containers.includes(other) && !other.notes.every(n=>owners.get(n.view.id)!.includes(group)));
    if(!group.stop || group.ambiguous)continue;
    const inherited = parent ? parent.effectiveRatio : new Fraction(1);
    if(!inherited)continue;
    // With implicit local counts, a member outside deeper brackets supplies this layer's sounding ratio.
    if(related.size>1 && !child(group.start,'tuplet-actual') && !child(group.start,'tuplet-normal')) {
      const direct=leaders.find(n=>owners.get(n.view.id)!.every(owner=>owner===group || containers.includes(owner)));
      const time=direct && child(direct.element,'time-modification');
      const ratio=time && readTimeRatio(time);
      const value=time && (childText(time,'normal-type') ?? childText(direct!.element,'type')) as WrittenDuration['value']|undefined;
      if(!ratio || !value || !NOTE_VALUES.includes(value))continue;
      const dots=child(time!,'normal-type') ? childElements(time!,'normal-dot').length : childElements(direct!.element,'dot').length;
      if(dots>3)continue;
      const unit={value,dots},bounds=groupBounds(group),actual=bounds.end.sub(bounds.start).div(durationBeats(unit)).div(ratio);
      const localRatio=ratio.div(inherited),normal=actual.mul(localRatio);
      if(actual.d!==1n || normal.d!==1n || ![actual,normal].every(n=>Number.isSafeInteger(n.valueOf()) && n.compare(0)>0))continue;
      group.view.actual=actual.valueOf(); group.view.normal=normal.valueOf();
      group.view.unit=unit; group.localRatio=localRatio;
    }
    if(group.localRatio)group.effectiveRatio=inherited.mul(group.localRatio);
  }
  for(const group of ordered) {
    if(!group.effectiveRatio || !group.view.unit)continue;
    const leaders=group.notes.filter(n=>!n.view.chord);
    let through = new Fraction(leaders[0]!.view.at);
    group.view.canReshape=
      leaders.every(n => {
        if (through.compare(n.view.at) < 0) return false;
        const end = endOf(n);
        if (end.compare(through) > 0) through = end;
        return true;
      }) &&
      group.notes.every(n=>{
        const time=child(n.element,'time-modification'), chain=owners.get(n.view.id)!;
        return !!time && chain.every(g=>g.effectiveRatio) &&
          !!readTimeRatio(time)?.equals(chain.reduce((r,g)=>r.mul(g.localRatio!),new Fraction(1)));
      });
  }
  return groups;
}

/** Locate the neighbouring written subdivisions on a staff, using local part beats. */
export function tupletEntryGrid(notes: Iterable<IndexedScoreNote>, groups: Iterable<MarkedTuplet>) {
  const owners = new Map<string, { depth: number; origin: Fraction }>();
  for (const group of groups) {
    if (!group.stop || group.ambiguous) continue;
    const owner = { depth: group.view.depth, origin: groupBounds(group).start };
    for (const id of group.view.noteIds) {
      if ((owners.get(id)?.depth ?? -1) < owner.depth) owners.set(id, owner);
    }
  }

  type Region = { start: Fraction; end: Fraction; origin: Fraction; ratio: Fraction };
  const lanes = new Map<string, Region[]>();
  const key = (partId: string, staff: number, voice: string) => JSON.stringify([partId, staff, voice]);
  const measured = [...notes].flatMap(note => {
    if (note.view.grace || note.view.chord) return [];
    const time = child(note.element, 'time-modification'), ratio = time && readTimeRatio(time);
    return ratio ? [{ note, ratio, start: new Fraction(note.view.at) }] : [];
  }).sort((a, b) => a.start.compare(b.start));
  for (const { note, ratio, start } of measured) {
    const { partId, staff, voice, id } = note.view;
    const laneKey = key(partId, staff, voice), lane = lanes.get(laneKey) ?? [], previous = lane.at(-1);
    const continues = previous && previous.end.equals(start) && previous.ratio.equals(ratio);
    const origin = owners.get(id)?.origin ?? (continues ? previous.origin : start);
    if (continues && previous.origin.equals(origin)) previous.end = endOf(note);
    else lane.push({ start, end: endOf(note), origin, ratio });
    lanes.set(laneKey, lane);
  }

  return (partId: string, staff: number, voice: string, at: Fraction, writtenStep: Fraction, direction: 'left' | 'right' | 'nearest') => {
    const region = lanes.get(key(partId, staff, voice))?.find(r => direction === 'left'
      ? r.start.compare(at) < 0 && r.end.compare(at) >= 0
      : r.start.compare(at) <= 0 && r.end.compare(at) > 0);
    if (!region) return;
    const step = writtenStep.mul(region.ratio), relative = at.sub(region.origin).div(step);
    const leftIndex = direction === 'left' ? relative.ceil().sub(1) : relative.floor();
    const rightIndex = direction === 'right' ? relative.floor().add(1) : relative.ceil();
    const earlier = region.origin.add(leftIndex.mul(step)), later = region.origin.add(rightIndex.mul(step));
    return {
      earlier: earlier.compare(region.start) < 0 ? region.start : earlier,
      later: later.compare(region.end) > 0 ? region.end : later,
    };
  };
}
