import Fraction from 'fraction.js';
import type { Element, Node } from '@xmldom/xmldom';
import type { IndexedScoreMeasure, IndexedScoreNote, indexMusicXml } from './index.js';
import type { PlannedNote } from './rhythm-edit.js';
import { beamGroups, projectBeams, repairBeams } from './rhythm-beams.js';
import { markedTuplets } from './rhythm-tuplets.js';
import { movement, rescaleTimedElement } from './rhythm-xml.js';
import { removeChordMember } from './note-structure.js';
import { appendOrderedNoteChild, placeTupletBoundary } from './score-xml-structure.js';
import { mapStaffNumber, type ScoreStaffChange } from './staff-structure-types.js';
import { writtenTieBoundaries } from './ties.js';
import { child, childElements, replaceText } from './xml.js';
import { ScoreError } from './types.js';
import { uiMessage } from '../i18n/ui-message.js';

function failAt(note: IndexedScoreNote, reason: string): never {
  throw new ScoreError('invalid-edit',uiMessage('Part {part}, staff {staff}, measure {measure}: {reason}',{part:note.view.partId,staff:note.view.staff,measure:note.view.measureIndex+1,reason:uiMessage(reason)}));
}

function retireTie(note: IndexedScoreNote, edge: 'start' | 'stop') {
  for (const mark of [...childElements(note.element,'tie'), ...childElements(note.element,'notations').flatMap(n => childElements(n,'tied'))])
    if (mark.getAttribute('type') === edge) mark.parentNode!.removeChild(mark);
}

function cutTies(notes: IndexedScoreNote[], removed: Set<string>, bindings: ReadonlyMap<string, object>) {
  const bySource = new Map<object,IndexedScoreNote[]>();
  for (const note of notes) {
    const source = bindings.get(note.view.id);
    if (!source) continue;
    const group = bySource.get(source) ?? [];
    group.push(note);
    bySource.set(source,group);
  }
  const unbound = notes.filter(n => !bindings.has(n.view.id));
  const survives = (n: IndexedScoreNote) => !removed.has(n.view.id);
  for (const {starts,stops} of writtenTieBoundaries(unbound)) {
    if (!starts.length || !stops.length) continue;
    const left = starts.filter(survives), right = stops.filter(survives);
    if (left.length === starts.length && right.length === stops.length) continue;
    if (left.length && right.length)
      failAt([...starts,...stops].find(n=>!survives(n))!,'Resolve the ambiguous cross-staff tie before removing its endpoint.');
    for (const n of left) retireTie(n,'start');
    for (const n of right) retireTie(n,'stop');
  }
  for (const group of bySource.values()) {
    if (!group.some(n => removed.has(n.view.id))) continue;
    const ordered = [...group].sort((a,b) => new Fraction(a.view.at).compare(b.view.at));
    const kept = ordered.filter(n => !removed.has(n.view.id));
    if (!kept.length) continue;
    for (const [i,n] of ordered.entries()) {
      if (removed.has(n.view.id)) continue;
      if (i > 0 && removed.has(ordered[i-1]!.view.id)) retireTie(n,'stop');
      if (i+1 < ordered.length && removed.has(ordered[i+1]!.view.id)) retireTie(n,'start');
    }
  }

}

export function changeStaffNotes(index: ReturnType<typeof indexMusicXml>, measures: IndexedScoreMeasure[], change: ScoreStaffChange, bindings: ReadonlyMap<string,object>) {
  const notes = [...index.notes.values()].filter(n => n.view.partId === change.partId);
  const removed = new Set(notes.filter(n => mapStaffNumber(change,n.view.staff) === undefined).map(n => n.view.id));
  if (removed.size) {
    cutTies(notes,removed,bindings);
    const beams = beamGroups(notes);
    const tuplets = markedTuplets(notes);
    const promoted = new Map<Element,PlannedNote[]>();
    const chords = new Map<string,IndexedScoreNote[]>();
    for (const n of notes) {
      const members = chords.get(n.chordLeaderId) ?? [];
      members.push(n);
      chords.set(n.chordLeaderId,members);
    }
    const anchors = new Map(measures.flatMap(bar => bar.entries.map(e => [e.node,e] as const)));
    for (const [id,members] of chords) {
      const head = index.notes.get(id)!, bar = measures[head.view.measureIndex]!;
      for (const n of members) if (n !== head && removed.has(n.view.id)) bar.element.removeChild(n.element);
      if (!removed.has(id)) continue;
      const kept = members.filter(n => !removed.has(n.view.id));
      if (!kept.length) {
        const anchor = anchors.get(head.element)!;
        movement(bar.element,head.element,anchor.before,anchor.after,anchor.divisions);
        bar.element.removeChild(head.element);
      } else {
        // Keep the chord and its duration compensation in the old leader's stream slot.
        // Intervening directions and attributes then retain their original beat and units.
        let previous: Node = head.element;
        const adjacent = kept.map(n => {
          rescaleTimedElement(n.element,new Fraction(n.divisions),new Fraction(head.divisions));
          if (previous.nextSibling !== n.element) bar.element.insertBefore(n.element,previous.nextSibling);
          previous = n.element;
          return {...n,divisions:head.divisions};
        });
        const boundary = previous.nextSibling;
        removeChordMember(head,[head.element,...adjacent.map(n=>n.element)],[head,...adjacent]);
        const compensation = boundary ? boundary.previousSibling : bar.element.lastChild;
        if (compensation?.localName === 'forward') {
          for (const name of ['staff','voice']) for (const field of childElements(compensation,name)) compensation.removeChild(field);
        }
        const successor = adjacent.find(n => !child(n.element,'chord'))!;
        promoted.set(head.element,[{element:successor.element,measure:bar,at:new Fraction(head.view.at),duration:new Fraction(successor.view.duration),
          group:id,staff:successor.view.staff,voice:successor.view.voice,leader:true}]);
      }
    }
    repairBeams(projectBeams(beams,promoted,{removed,replacements:[]}),[]);
    for (const group of tuplets.values()) {
      if (!group.notes.some(n => removed.has(n.view.id))) continue;
      const kept = group.notes.filter(n => !removed.has(n.view.id));
      if (!kept.length) continue;
      const root = kept[0]!.element.ownerDocument!.documentElement!;
      const lostStart = !root.contains(group.start);
      const lostStop = group.stop && !root.contains(group.stop);
      if (!lostStart && !lostStop) continue;
      if (group.ambiguous || !group.stop) failAt(kept[0]!,'Resolve the tuplet bracket before removing its endpoint.');
      if (lostStart) placeTupletBoundary(group.start,kept[0]!.element);
      if (lostStop) placeTupletBoundary(group.stop!,kept.at(-1)!.element);
    }
  }
  for (const n of notes) {
    const mapped = mapStaffNumber(change,n.view.staff);
    if (mapped !== undefined && mapped !== n.view.staff)
      replaceText(child(n.element,'staff') ?? appendOrderedNoteChild(n.element,'staff'),String(mapped));
  }
  return removed;
}
