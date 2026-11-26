import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import type { IndexedScoreNote } from './index.js';
import type { PlannedNote } from './rhythm-edit.js';
import { appendOrderedNoteChild, checkDiscardedContent } from './score-xml-structure.js';
import { NOTE_VALUES, type ScoreEventLane, type WrittenDuration } from './types.js';
import { child, childElements, childText, directText, replaceText } from './xml.js';

interface BeamGroup {
  number: string;
  members: IndexedScoreNote[];
}
type WrittenBeamMember = ScoreEventLane & { element: Element; at: Fraction; end: Fraction; value: string | undefined };
interface WrittenBeamGroup {
  number: string;
  members: WrittenBeamMember[];
}
const endOf = (note: IndexedScoreNote) => new Fraction(note.view.at).add(note.view.duration);

export function beamGroups(notes: IndexedScoreNote[]): BeamGroup[] {
  type Mark = { note: IndexedScoreNote; follows: boolean; continues: boolean };
  const onsets = new Map<string, { at: Fraction; number: string; marks: Mark[] }>();
  const key = (note: IndexedScoreNote, number: string, at: Fraction) =>
    JSON.stringify([note.view.partId, note.view.voice, number, at.toFraction()]);
  for (const note of notes) {
    if (note.view.chord || note.view.grace) continue;
    for (const beam of childElements(note.element, 'beam')) {
      const at = new Fraction(note.view.at),
        number = beam.getAttribute('number') ?? '1',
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
  for (const group of [...groups].sort((a,b) => Number(a.number) - Number(b.number))) {
    const level = Number(group.number), below = touched.get(level - 1);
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
      if (written) return written.map(plannedMember);
      if ('copies' in target || target.removed.has(n.view.id)) return [];
      return [
        {
          element: n.element,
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
export function repairBeams(targets: WrittenBeamGroup[], copies: WrittenBeamGroup[]): WrittenBeamGroup[] {
  const repaired: WrittenBeamGroup[] = [];
  const owners = new Map<number, Map<Element, WrittenBeamMember[]>>();
  for (const group of [...copies, ...targets].sort((a, b) => Number(a.number) - Number(b.number))) {
    const level = Number(group.number), parent = owners.get(level - 1);
    const owned = owners.get(level) ?? new Map<Element, WrittenBeamMember[]>();
    owners.set(level, owned);
    const events = group.members.filter(note => !owned.has(note.element)).sort(
      (a, b) => a.partId.localeCompare(b.partId) || a.voice.localeCompare(b.voice) || a.at.compare(b.at)
    );
    const prior = new Map<string, Element>();
    for (const note of events)
      for (const beam of childElements(note.element, 'beam'))
        if ((beam.getAttribute('number') ?? '1') === group.number) {
          prior.set(note.element.getAttribute('id')!, beam);
          note.element.removeChild(beam);
        }
    let run: typeof events = [];
    const emit = () => {
      if (run.length > 1) {
        repaired.push({ number: group.number, members: run });
        for (const [i, note] of run.entries()) {
          owned.set(note.element, run);
          const beam = prior.get(note.element.getAttribute('id')!) ?? note.element.ownerDocument!.createElement('beam');
          beam.setAttribute('number', group.number);
          const type = i === 0 ? 'begin' : i === run.length - 1 ? 'end' : 'continue';
          replaceText(beam, type);
          note.element.replaceChild(beam, appendOrderedNoteChild(note.element, 'beam'));
        }
      } else if (run.length === 1) {
        const note = run[0]!,
          hook = prior.get(note.element.getAttribute('id')!);
        if ((level === 1 || parent?.has(note.element)) && hook && ['forward hook', 'backward hook'].includes(directText(hook).trim())) {
          note.element.replaceChild(hook, appendOrderedNoteChild(note.element, 'beam'));
          owned.set(note.element, run);
          repaired.push({ number: group.number, members: run });
        }
      }
      run = [];
    };
    for (const note of events) {
      const supported = NOTE_VALUES.indexOf(note.value as WrittenDuration['value']) - NOTE_VALUES.indexOf('eighth') + 1;
      if (
        run.length &&
        (run.at(-1)!.partId !== note.partId || run.at(-1)!.voice !== note.voice || !run.at(-1)!.end.equals(note.at) ||
         parent?.get(run.at(-1)!.element) !== parent?.get(note.element))
      )
        emit();
      if (supported >= level && (level === 1 || parent?.has(note.element)) && (child(note.element, 'pitch') || child(note.element, 'unpitched')))
        run.push(note);
      else emit();
    }
    emit();
    for (const beam of prior.values()) if (!beam.parentNode) checkDiscardedContent(beam);
  }
  return repaired;
}
