import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import { beamGroups, beamLevel, repairBeams } from './rhythm-beams.js';
import { hasBeamFlag, setBeamFlag } from './beam-flags.js';
import { markedTuplets } from './rhythm-tuplets.js';
import type { IndexedScoreNote } from './index.js';
import { copyPassageField } from './passage-notation-fields.js';
import { appendOrderedNoteChild } from './score-xml-structure.js';
import { childElements, childText } from './xml.js';

/** Only complete source brackets contribute endpoints to an independent engraving. */
export function retainedPassageTuplets(
  notes: Iterable<IndexedScoreNote>,
  copies: ReadonlyMap<Element, Element>,
  selected: ReadonlyMap<string, Element>
) {
  const all = [...notes],
    selectedChords = new Set(all.filter((n) => selected.has(n.view.id)).map((n) => n.chordLeaderId));
  const retained = new Set<Element>(),
    members = new Map<string, Set<string>>();
  for (const group of markedTuplets(all).values()) {
    const included = group.notes.filter((note) => selected.has(note.view.id));
    if (!included.length) continue;
    const start = copies.get(group.start),
      stop = group.stop && copies.get(group.stop);
    // A detached eighth with a triplet duration would read as a straight eighth
    // once its numbered bracket was removed from the independent score.
    if (!start || !stop || group.ambiguous || !group.notes.every((note) => selectedChords.has(note.chordLeaderId))) {
      const changesDuration = group.localRatio ? !group.localRatio.equals(1) : group.view.actual !== group.view.normal;
      if (
        changesDuration &&
        group.start.getAttribute('show-number') !== 'none' &&
        group.start.getAttribute('print-object') !== 'no'
      )
        return;
      continue;
    }
    retained.add(start);
    retained.add(stop);
    members.set(start.getAttribute('id')!, new Set(included.map((note) => selected.get(note.view.id)!.getAttribute('id')!)));
  }
  return {
    retained,
    matches(projected: Iterable<IndexedScoreNote>) {
      const actual = markedTuplets(projected);
      return (
        actual.size === members.size &&
        [...actual].every(([id, group]) => {
          const expected = members.get(id);
          return group.stop && expected?.size === group.notes.length && group.notes.every((n) => expected!.has(n.view.id));
        })
      );
    }
  };
}

export interface PassageChordCarrier {
  element: Element;
  source: IndexedScoreNote;
}

/** Intersect each native beam group with the retained chord onsets before repairing its boundaries. */
export function writePassageBeams(notes: IndexedScoreNote[], carriers: ReadonlyMap<string, PassageChordCarrier>) {
  const written = beamGroups(notes)
    .map((group) => ({
      number: group.number,
      members: group.members.flatMap((member) => {
        const carrier = carriers.get(member.chordLeaderId);
        if (!carrier) return [];
        const { source, element } = carrier;
        // A surviving chord tone can become the carrier of the original chord's rhythm.
        if (member !== source)
          for (const beam of childElements(member.element, 'beam').filter((mark) => beamLevel(mark) === group.number)) {
            const old = childElements(element, 'beam').find((mark) => beamLevel(mark) === group.number);
            if (old) element.removeChild(old);
            const copy = copyPassageField(element, beam)!;
            element.replaceChild(copy, appendOrderedNoteChild(element, 'beam'));
          }
        const at = new Fraction(source.view.at);
        return [
          {
            partId: source.view.partId,
            staff: source.view.staff,
            voice: source.view.voice,
            element,
            at,
            end: at.add(source.view.duration),
            value: childText(element, 'type'),
            ...(source.view.kind === 'rest' ? { explicitRest: true as const } : {})
          }
        ];
      })
    }))
    .filter((group) => group.members.length);
  const repaired = repairBeams([], written);
  const signature = (level: number, ids: string[]) => JSON.stringify([level, ...ids]);
  const expected = new Set(
    repaired.map((group) =>
      signature(
        group.number,
        group.members.map((member) => member.element.getAttribute('id')!)
      )
    )
  );
  for (const group of written)
    if (group.number === 1)
      for (const member of group.members) {
        if (!childElements(member.element, 'beam').some((mark) => beamLevel(mark) === 1)) setBeamFlag(member.element, true);
      }
  for (const source of notes)
    if (!source.view.chord && hasBeamFlag(source.element)) {
      const carrier = carriers.get(source.view.id);
      if (carrier) setBeamFlag(carrier.element, true);
    }
  return (projected: IndexedScoreNote[]) => {
    const actual = beamGroups(projected);
    return (
      actual.length === expected.size &&
      actual.every((group) =>
        expected.has(
          signature(
            group.number,
            group.members.map((note) => note.view.id)
          )
        )
      )
    );
  };
}
