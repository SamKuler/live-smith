import Fraction from 'fraction.js';
import type { Document, Element } from '@xmldom/xmldom';
import type { IndexedScoreNote } from './index.js';
import { appendElement, child, childElements, childText, orderedChild, replaceText } from './xml.js';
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
function inferredTuplet(notes: IndexedScoreNote[], partId: string, voice: string, at: Fraction, staff:number, supplied?: ReadonlyMap<string,RhythmTuplet>): RhythmTuplet | undefined {
  const events = notes.filter(note => note.view.partId === partId && note.view.staff === staff && note.view.voice === voice && !note.view.chord && !note.view.grace).sort((a, b) => new Fraction(a.view.at).compare(b.view.at));
  const selected = events.findIndex(note => new Fraction(note.view.at).compare(at) <= 0 && endOf(note).compare(at) > 0);
  if (selected < 0 || !child(events[selected]!.element, 'time-modification')) return;
  const template = child(events[selected]!.element, 'time-modification')!;
  const ratioKey = (note: IndexedScoreNote) => { const tm = child(note.element, 'time-modification'); return tm ? `${childText(tm, 'actual-notes')}/${childText(tm, 'normal-notes')}` : ''; };
  const key = ratioKey(events[selected]!);
  let first = selected, last = selected;
  const is = (note: IndexedScoreNote, type: string) => tupletMarks(note).some(mark => mark.getAttribute('type') === type);
  while (first > 0 && !is(events[first]!, 'start') && !is(events[first - 1]!, 'stop') && ratioKey(events[first - 1]!) === key && endOf(events[first - 1]!).equals(events[first]!.view.at)) first--;
  while (last + 1 < events.length && !is(events[last]!, 'stop') && !is(events[last + 1]!, 'start') && ratioKey(events[last + 1]!) === key && endOf(events[last]!).equals(events[last + 1]!.view.at)) last++;
  const group = events.slice(first, last + 1);
  const numbers = new Set(group.flatMap(note => tupletMarks(note).map(mark => mark.getAttribute('number') ?? '1')));
  if (numbers.size > 1 || group.some(note => tupletMarks(note).filter(mark => mark.getAttribute('type') === 'start').length > 1)) throw new ScoreError('unsupported-musicxml', 'This tuplet needs complete, unambiguous group boundaries before changing its rhythm.');
  const start = new Fraction(events[first]!.view.at), end = endOf(events[last]!);
  if (!(is(events[first]!, 'start') && is(events[last]!, 'stop'))) {
    const normal = Number(childText(template, 'normal-notes')), actual = Number(childText(template, 'actual-notes'));
    const unit = childText(template, 'normal-type') ?? childText(events[first]!.element, 'type');
    if (!unit || !Number.isSafeInteger(normal) || !Number.isSafeInteger(actual) || normal <= 0 || actual <= 0 || !end.sub(start).equals(durationBeats({ value: unit as WrittenDuration['value'], dots: childElements(template, 'normal-dot').length }).mul(normal))) {
      if (!supplied) throw new ScoreError('unsupported-musicxml', 'This tuplet needs complete, unambiguous group boundaries before changing its rhythm.');
    }
  }
  const leaders=new Set(group.map(n=>n.chordLeaderId));
  const members = notes.filter(n => leaders.has(n.chordLeaderId));
  if (!supplied) return { start, end, template, members };
  // A fragment can establish an unmarked run's full extent through another selected attack.
  const complete = members.some(note => {
    const claim = supplied.get(note.view.id);
    return claim?.complete && claim.start.equals(start) && claim.end.equals(end);
  });
  return { start, end, template, members, complete };
}
/** Resolve the bracket of a particular written note even when other staves sound at the same beat. */
export function memberTuplets(notes: IndexedScoreNote[], supplied?: ReadonlyMap<string,RhythmTuplet>, ownership:'inner'|'outer'='inner') {
  const owned = new Map<string,MarkedTuplet>(), byId=new Map(notes.map(n=>[n.view.id,n]));
  for (const group of markedTuplets(notes).values()) for (const member of group.notes) {
    const current=owned.get(member.view.id);
    if (!current || (ownership==='outer' ? group.view.depth<current.view.depth : group.view.depth>current.view.depth)) owned.set(member.view.id,group);
  }
  return (note:IndexedScoreNote):RhythmTuplet|undefined=>{
    const group=owned.get(note.view.id), foreign=supplied?.get(note.view.id);
    if (foreign) return group ? {...foreign,members:group.notes} : foreign;
    const leader=byId.get(note.chordLeaderId)??note, template=child(leader.element,'time-modification');
    if (!template) return;
    if (group?.stop) {
      if(group.ambiguous) throw new ScoreError('unsupported-musicxml','This tuplet needs complete, unambiguous group boundaries before changing its rhythm.');
      return {...groupBounds(group),group,template,members:group.notes};
    }
    // An open bracket in a clipboard selection needs an existing destination.
    if (supplied && group) return { ...groupBounds(group), members:group.notes, template, complete:false };
    return inferredTuplet(notes,leader.view.partId,leader.view.voice,new Fraction(leader.view.at),leader.view.staff,supplied);
  };
}
export function groupBounds(group:MarkedTuplet) {
  return {start:new Fraction(group.notes[0]!.view.at),end:group.notes.reduce((end,n)=>end.compare(endOf(n))<0?endOf(n):end,endOf(group.notes[0]!))};
}
export function ratioFor(tuplet: RhythmTuplet | undefined): Fraction {
  return timeModificationRatio(tuplet?.template);
}

export function entryRhythm(notes: IndexedScoreNote[], partId: string, voice: string, start: Fraction, duration: WrittenDuration, staff:number) {
  const tuplet = tupletAt(notes, partId, voice, start,staff), ratio = ratioFor(tuplet);
  return { tuplet, ratio, end: start.add(durationBeats(duration).mul(ratio)) };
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

export function planTupletTransforms(changes: Change[], notes: IndexedScoreNote[], written: PlannedNote[],
  destinationTuplet: (note:IndexedScoreNote) => RhythmTuplet | undefined) {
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

  const targets = notes.filter(n => !n.view.grace && !n.view.chord && child(n.element,'time-modification'))
    .map(note => ({ note, start:new Fraction(note.view.at), end:endOf(note) })).sort((a,b) => a.start.compare(b.start));
  const coverage = new Map<PlannedNote,Fraction>();
  const owners = new Map<ProjectedTuplet,Map<string,RhythmTuplet>>();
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
  return [...groups.values()].map(group => {
    const { source, members, written } = group;
    const first = members.values().next().value!, root = first.originals[0]!;
    const complete = source.complete ?? source.members!.every(note => selected.has(note.view.id));
    const destinations = owners.get(group), existing = destinations?.values().next().value;
    const compatible = destinations?.size === 1 && written.every(plan => (coverage.get(plan) ?? plan.at).compare(plan.at.add(plan.duration)) >= 0);
    let target: RhythmTuplet;
    if (complete) {
      const delta = first.after.start.sub(first.before!.start);
      if ([...members.values()].some(c => c.partId !== first.partId || c.voice !== first.voice || !c.after.start.sub(c.before!.start).equals(delta))) {
        throw new ScoreError('invalid-edit',uiMessage('Keep the complete tuplet in one destination voice.'));
      }
      target = { ...source, start:source.start.add(delta), end:source.end.add(delta) };
      if (existing && (!compatible || target.start.compare(existing.start) < 0 || target.end.compare(existing.end) > 0))
        throw new ScoreError('invalid-edit',uiMessage('Keep the transformed tuplet inside one compatible destination group.'));
    } else {
      if (!existing || !compatible) throw new ScoreError('invalid-edit',uiMessage('Select the complete tuplet, or choose an existing compatible destination tuplet.'));
      target = existing;
    }
    return { ...group, partId:root.view.partId, voice:root.view.voice, complete, target, targetPartId:first.partId, targetVoice:first.voice, reuseTarget:complete && !!existing };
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

/** A written bracket has its own MusicXML identity and covers whole rhythmic events, including chord heads. */
export function markedTuplets(notes: Iterable<IndexedScoreNote>): Map<string, MarkedTuplet> {
  const cohorts = new Map<string,IndexedScoreNote[]>();
  for (const note of notes) {
    const members=cohorts.get(note.chordLeaderId) ?? [];
    members.push(note); cohorts.set(note.chordLeaderId,members);
  }
  const ends=new Map<MarkedTuplet,Fraction>();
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
      const id=mark.getAttribute('id')!, time=child(note.element,'time-modification');
      const a=child(mark,'tuplet-actual'), n=child(mark,'tuplet-normal');
      const actual=Number(a&&childText(a,'tuplet-number') || time&&childText(time,'actual-notes'));
      const normal=Number(n&&childText(n,'tuplet-number') || time&&childText(time,'normal-notes'));
      const type=a&&childText(a,'tuplet-type') || time&&childText(time,'normal-type') || childText(note.element,'type');
      const unit=NOTE_VALUES.includes(type as WrittenDuration['value']) ? {value:type as WrittenDuration['value'],
        dots:a&&child(a,'tuplet-type') ? childElements(a,'tuplet-dot').length : time&&child(time,'normal-type') ? childElements(time,'normal-dot').length : childElements(note.element,'dot').length } : undefined;
      const bracket=mark.getAttribute('bracket'), group:MarkedTuplet={start:mark,notes:[],view:{id,partId,voice,staff,noteIds:[],actual,normal,
        ...(unit ? {unit} : {}),bracket:bracket==='yes' ? true : bracket==='no' ? false : null,canReshape:false,depth:0}};
      const normalType=n&&childText(n,'tuplet-type');
      const normalUnit=normalType ? {value:normalType as WrittenDuration['value'],dots:childElements(n!,'tuplet-dot').length} : unit;
      if(unit && normalUnit && NOTE_VALUES.includes(normalUnit.value) && normalUnit.dots<=3 && unit.dots<=3 && [actual,normal].every(x=>Number.isSafeInteger(x)&&x>0))
        group.localRatio=durationBeats(normalUnit).mul(normal).div(durationBeats(unit).mul(actual));
      if (groups.has(id)) duplicates.add(id); else groups.set(id,group);
      open.push(group);

    }
    const slots=new Map<string,MarkedTuplet[]>();
    const at=new Fraction(note.view.at);
    for(const group of open){
      const end=ends.get(group);
      const closing=marks.some(mark=>mark.getAttribute('type')==='stop' && number(mark)===number(group.start));
      const previousStaff=group.notes.at(-1)?.view.staff;
      if(previousStaff!==undefined && previousStaff!==staff && !closing && activeStaves.get(JSON.stringify([partId,voice,note.view.at]))?.has(previousStaff))continue;
      if(end && (end.compare(at)>0 || !closing && (!end.equals(at)||!child(note.element,'time-modification'))))continue;
      const key=number(group.start),matches=slots.get(key)??[];
      matches.push(group);slots.set(key,matches);
    }
    const owners=[...slots.values()].map(matches=>matches.find(g=>!g.notes.length) ??
      matches.find(g=>g.notes.at(-1)!.view.staff===staff) ?? matches.at(-1)!);

    for(const group of owners){
      for(const member of members){group.notes.push(member);group.view.noteIds.push(member.view.id);}
      ends.set(group,endOf(note));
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
    group.view.canReshape=
      leaders.every((n,i)=>!i || endOf(leaders[i-1]!).equals(n.view.at)) &&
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
