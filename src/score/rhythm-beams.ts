import Fraction from 'fraction.js';
import { hasBeamFlag } from './beam-flags.js';
import type { Element } from '@xmldom/xmldom';
import type { IndexedScoreNote } from './index.js';
import type { PlannedNote } from './rhythm-edit.js';
import { appendOrderedNoteChild, checkDiscardedContent } from './score-xml-structure.js';
import { durationBeats } from './rhythm-time.js';
import { timeModificationRatio } from './rhythm-tuplets.js';
import { NOTE_VALUES, ScoreError, type ScoreEventLane, type WrittenDuration } from './types.js';
import { child, childElements, childText, directText, replaceText } from './xml.js';

/** Written type determines beam count. MusicXML can omit it when divisions and dots already specify the note. */
export function beamDepth(element: Element, beats: Fraction, value = childText(element,'type')): number {
  const eighth = NOTE_VALUES.indexOf('eighth');
  if (value !== undefined) return NOTE_VALUES.indexOf(value.trim() as WrittenDuration['value']) - eighth + 1;
  const dots = childElements(element,'dot').length;
  if (dots > 3) return 0;
  const written = beats.div(timeModificationRatio(child(element,'time-modification')));
  return NOTE_VALUES.slice(eighth).findIndex(candidate => durationBeats({value:candidate,dots}).equals(written)) + 1;
}

export function beamLevel(beam: Element): number {
  return Number(beam.getAttribute('number') ?? 1);
}

/** A fan has an outgoing connection. Preserve its owner when rewriting or retiring a beam boundary. */
export function writeBeamValue(beam: Element, value: string | null): void {
  if (beam.hasAttribute('fan') && value !== 'begin' && value !== 'continue')
    throw new ScoreError('invalid-edit','Move the fanned beam before changing its boundary.');
  if (value !== null) {
    replaceText(beam,value);
    return;
  }
  checkDiscardedContent(beam);
  if (Array.from(beam.attributes).some(a=>!['number','color','id','repeater'].includes(a.name)) || childElements(beam).length)
    throw new ScoreError('invalid-edit','Move the attached MusicXML content before removing this beam.');
  beam.parentNode?.removeChild(beam);
}

/** A partial beam points into its supporting run. An interior note may retain either authored side. */
export function supportedHook(support: string, previous?: string): 'forward hook' | 'backward hook' {
  if (support === 'begin' || support === 'forward hook') return 'forward hook';
  if (support === 'end' || support === 'backward hook') return 'backward hook';
  return previous === 'begin' || previous === 'forward hook' ? 'forward hook' : 'backward hook';
}

interface BeamGroup {
  number: number;
  members: IndexedScoreNote[];
}
type WrittenBeamMember = ScoreEventLane & { explicitRest?: true; element: Element; at: Fraction; end: Fraction; value: string | undefined };
interface WrittenBeamGroup {
  number: number;
  members: WrittenBeamMember[];
}
const endOf = (note: IndexedScoreNote) => new Fraction(note.view.at).add(note.view.duration);

export function beamGroups(notes: IndexedScoreNote[]): BeamGroup[] {
  type Mark = { note: IndexedScoreNote; follows: boolean; continues: boolean };
  const onsets = new Map<string, { at: Fraction; number: number; marks: Mark[] }>();
  const key = (note: IndexedScoreNote, number: number, at: Fraction) =>
    JSON.stringify([note.view.partId, note.view.voice, note.view.cue, number, at.toFraction()]);
  for (const note of notes) {
    if (note.view.chord || note.view.grace) continue;
    for (const beam of childElements(note.element, 'beam')) {
      const at = new Fraction(note.view.at),
        number = beamLevel(beam),
        id = key(note, number, at);
      const onset = onsets.get(id) ?? { at, number, marks: [] };
      const type = directText(beam).trim();
      onset.marks.push({
        note,
        follows: type === 'continue' || type === 'end',
        continues: type === 'begin' || type === 'continue',
      });
      onsets.set(id, onset);
    }
  }

  const groups: BeamGroup[] = [],
    arriving = new Map<string, BeamGroup[]>();
  const lastStaff = (group: BeamGroup) => group.members.at(-1)!.view.staff;
  for (const [id, onset] of [...onsets].sort((a, b) => a[1].at.compare(b[1].at))) {
    const available = (arriving.get(id) ?? []).sort((a, b) => lastStaff(a) - lastStaff(b));
    const marks = onset.marks.sort((a, b) => a.note.view.staff - b.note.view.staff);
    // Pair simultaneous continuations on their own staff before assigning cross-staff continuations.
    const sameStaff = new Map<Mark, BeamGroup>();
    for (const mark of marks) {
      if (!mark.follows) continue;
      const index = available.findIndex((group) => lastStaff(group) === mark.note.view.staff);
      if (index >= 0) sameStaff.set(mark, available.splice(index, 1)[0]!);
    }
    for (const mark of marks) {
      let group = sameStaff.get(mark) ?? (mark.follows ? available.shift() : undefined);
      if (!group) {
        group = { number: onset.number, members: [] };
        groups.push(group);
      }
      group.members.push(mark.note);
      if (mark.continues) {
        const end = key(mark.note, onset.number, endOf(mark.note)),
          next = arriving.get(end) ?? [];
        next.push(group);
        arriving.set(end, next);
      }
    }
    arriving.delete(id);
  }
  return groups;
}

export function fixedPassageBeams(groups: readonly BeamGroup[], selected: ReadonlySet<string>) {
  if (!groups.some(g => g.members.some(n => selected.has(n.view.id)))) return;
  function connections(groups: readonly BeamGroup[], original: (el: Element) => Element) {
    const edges = new Map<Element, {owner: Element; level: number; previous?: Element; next?: Element; value: string}>();
    for (const group of groups) for (const [i,note] of group.members.entries()) {
      if (selected.has(original(note.element).getAttribute('id')!)) continue;
      const previous = group.members[i-1], next = group.members[i+1];
      for (const mark of childElements(note.element,'beam').filter(mark => beamLevel(mark) === group.number))
        edges.set(mark, {owner: note.element, level: group.number, value: directText(mark),
          ...(previous ? {previous:original(previous.element)} : {}), ...(next ? {next:original(next.element)} : {})});
    }
    return edges;
  }
  const fixed = connections(groups, el => el);
  if (!fixed.size) return;
  return (notes: ReadonlyMap<string,IndexedScoreNote>, written: readonly PlannedNote[]) => {
    const sources = new Map(written.map(plan => [plan.element, plan.writtenFrom ?? plan.element]));
    const edges = connections(beamGroups([...notes.values()]), el => sources.get(el) ?? el);
    for (const [mark, old] of fixed) {
      const current = edges.get(mark);
      if (current?.owner !== old.owner || current.level !== old.level || current.value !== old.value || current.previous !== old.previous || current.next !== old.next)
        throw new ScoreError('invalid-edit','Select the complete beam group to reverse its connections.');
    }
  };
}

function plannedMember(plan: PlannedNote): WrittenBeamMember {
  return {
    partId: plan.measure.partId,
    voice: plan.voice,
    staff: plan.staff,
    element: plan.element,
    at: plan.at,
    end: plan.at.add(plan.duration),
    value: plan.written?.value ?? childText(plan.element, 'type'),
  };
}

// A replacement can span several original beam members, each occupying the replacement's lane.
function replacesBeamSlots(plan: WrittenBeamMember, group: BeamGroup): boolean {
  const first = group.members[0]!;
  return (
    first.view.partId === plan.partId &&
    first.view.voice === plan.voice &&
    first.view.cue === !!child(plan.element,'cue') &&
    plan.at.compare(first.view.at) >= 0 &&
    plan.end.compare(endOf(group.members.at(-1)!)) <= 0 &&
    group.members.every(
      (n) => n.view.staff === plan.staff || endOf(n).compare(plan.at) <= 0 || plan.end.compare(n.view.at) <= 0
    )
  );
}

export function projectBeams(
  groups: BeamGroup[],
  writtenByMember: ReadonlyMap<Element, PlannedNote[]>,
  target: { removed: ReadonlySet<string>; replacements: PlannedNote[] } | { copies: ReadonlyMap<string, Element> }
): WrittenBeamGroup[] {
  const result: WrittenBeamGroup[] = [];
  const affected = 'copies' in target ? target.copies : target.removed;
  const replacementSlots = 'replacements' in target ? target.replacements.map(plannedMember) : [];
  // Reconsider higher beams on unchanged notes when their supporting group is projected.
  const touched = new Map<number, Set<string>>();
  for (const group of [...groups].sort((a,b) => a.number - b.number)) {
    const level = group.number, below = touched.get(level - 1);
    if (!group.members.some(n => affected.has(n.view.id) || below?.has(n.view.id))) continue;
    if ('removed' in target) {
      const ids = touched.get(level) ?? new Set<string>();
      for (const member of group.members) ids.add(member.view.id);
      touched.set(level, ids);
    }
    const members = group.members.flatMap((n): WrittenBeamMember[] => {
      const owner = 'copies' in target ? target.copies.get(n.view.id) : n.element;
      if (!owner) return [];
      const written = writtenByMember.get(owner);
      const sourceRest = n.view.kind === 'rest' ? {explicitRest: true as const} : {};
      if (written) return written.map(plan => ({...plannedMember(plan), ...sourceRest}));
      if ('copies' in target || target.removed.has(n.view.id)) return [];
      return [
        {
          element: n.element, ...sourceRest,
          partId: n.view.partId,
          voice: n.view.voice,
          staff: n.view.staff,
          at: new Fraction(n.view.at),
          end: endOf(n),
          value: childText(n.element, 'type'),
        },
      ];
    });
    members.push(...replacementSlots.filter((p) => replacesBeamSlots(p, group)));
    result.push({ number: group.number, members });
  }
  return result;
}

/** Assign copied connections before filling the available destination slots at each beam level. */
export function repairBeams(targets: WrittenBeamGroup[], copies: WrittenBeamGroup[], writeMark = writeBeamValue): WrittenBeamGroup[] {
  const repaired: WrittenBeamGroup[] = [];
  const owners = new Map<number, Map<Element, WrittenBeamMember[]>>();
  const byLevel = new Map<number, WrittenBeamGroup[]>();
  for (const group of [...copies,...targets]) {
    const groups = byLevel.get(group.number) ?? [];
    groups.push(group);
    byLevel.set(group.number,groups);
  }
  for (const [level,groups] of [...byLevel].sort(([a],[b]) => a-b)) {
    const parent = owners.get(level-1), owned = new Map<Element,WrittenBeamMember[]>();
    owners.set(level,owned);
    const originals = new Map<Element,Element>();
    const isolated = new Map<Element,WrittenBeamMember>();
    function write(run: WrittenBeamMember[], hook?: string) {
      for (const [i,note] of run.entries()) {
        const original = originals.get(note.element);
        const slot = appendOrderedNoteChild(note.element,'beam');
        const beam = original ?? slot;
        if (original) note.element.replaceChild(original,slot);
        else beam.setAttribute('number',String(level));
        writeMark(beam,hook ?? (i === 0 ? 'begin' : i === run.length-1 ? 'end' : 'continue'));
        owned.set(note.element,run);
      }
      repaired.push({number:level,members:run});
    }
    function hookFor(note: WrittenBeamMember, previous?: string) {
      const support = childElements(note.element,'beam').find(mark => beamLevel(mark) === level-1)!;
      return supportedHook(directText(support).trim(),previous);
    }
    for (const group of groups) {
      const events = group.members.filter(note => !owned.has(note.element)).sort(
        (a,b) => a.partId.localeCompare(b.partId) || a.voice.localeCompare(b.voice) || a.at.compare(b.at)
      );
      let run: WrittenBeamMember[] = [];
      const flush = () => {
        if (run.length > 1) write(run);
        else if (run.length) {
          const note = run[0]!, mark = originals.get(note.element);
          const previous = mark && directText(mark).trim();
          if (previous === 'forward hook' || previous === 'backward hook')
            write(run,level === 1 ? previous : hookFor(note,previous));
          else if (level > 1) isolated.set(note.element,note);
        }
        run = [];
      };
      for (const note of events) {
        for (const beam of childElements(note.element,'beam')) if (beamLevel(beam) === level) {
          originals.set(note.element,beam);
          note.element.removeChild(beam);
        }
        const previous = run.at(-1);
        if (previous && (previous.partId !== note.partId || previous.voice !== note.voice || !previous.end.equals(note.at) ||
            parent?.get(previous.element) !== parent?.get(note.element))) flush();
        const supported = beamDepth(note.element,note.end.sub(note.at),note.value);
        if (!hasBeamFlag(note.element) && supported >= level && (level === 1 || parent?.has(note.element)) &&
            (child(note.element,'pitch') || child(note.element,'unpitched') || note.explicitRest)) run.push(note);
        else flush();
      }
      flush();
    }
    // A copied fragment may lose its original partners and join an existing destination beam.
    // Give connected runs both opportunities before writing the remaining isolated partials.
    for (const [element,note] of isolated) if (!owned.has(element)) {
      const original = originals.get(element);
      write([note],hookFor(note,original && directText(original).trim()));
    }
    for (const beam of originals.values()) if (!beam.parentNode) writeMark(beam,null);
  }
  return repaired;
}
