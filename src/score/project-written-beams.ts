import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import { setBeamFlag } from './beam-flags.js';
import type { indexMusicXml } from './index.js';
import { measureKey, type MeasureTimeline } from './measure-timeline.js';
import { beamGroups, beamLevel, projectBeams, repairBeams } from './rhythm-beams.js';
import type { PlannedNote } from './rhythm-edit.js';
import { child, childElements, directText, replaceText } from './xml.js';

type Index = ReturnType<typeof indexMusicXml>;

/** Intersect authored beams with one written visit before joining visits or applying project barlines. */
export function projectWrittenBeams(before: Index, after: Index, clock: MeasureTimeline, sourceId: (id: string) => string | undefined) {
  const groups = beamGroups([...before.notes.values()]);
  if (!groups.length) return;
  const affected = new Set(groups.flatMap(group => group.members.map(note => note.view.id)));
  const written = new Map<Element, PlannedNote[]>(), mirrors = new Map<Element, Element[]>();
  for (const view of after.view.notes) {
    const id = sourceId(view.id);
    if (!id) continue;
    const { element } = after.notes.get(view.id)!;
    const original = before.notes.get(id)!;
    const leader = before.notes.get(original.chordLeaderId)!;
    if (!child(leader.element, 'beam')) continue;
    if (child(element, 'chord')) {
      for (const mark of childElements(element, 'beam')) {
        const main = childElements(leader.element, 'beam').find(b => beamLevel(b) === beamLevel(mark));
        if (!main || directText(mark).trim() !== directText(main).trim()) continue;
        const copies = mirrors.get(main) ?? [];
        copies.push(mark);
        mirrors.set(main, copies);
      }
      continue;
    }
    if (view.id === leader.view.id && view.duration === leader.view.duration) affected.delete(view.id);
    const plans = written.get(leader.element) ?? [];
    plans.push({ element, measure: clock.measureMap.get(measureKey(view.partId, view.measureIndex))!,
      at: new Fraction(view.at), duration: new Fraction(view.duration), voice: view.voice, staff: view.staff, group: leader.view.id, leader: true });
    written.set(leader.element, plans);
  }
  const runs = projectBeams(groups, written, { removed: affected, replacements: [] });
  // The source retains the complete mark, including a fan whose outgoing edge is outside this visit.
  repairBeams(runs, [], (beam, value) => {
    for (const mark of [beam, ...(mirrors.get(beam) ?? [])]) {
      if (value === null) mark.parentNode?.removeChild(mark);
      else {
        if (value !== 'begin' && value !== 'continue') mark.removeAttribute('fan');
        replaceText(mark, value);
      }
    }
  });
  for (const run of runs) if (run.number === 1) {
    for (const { element } of run.members) if (!child(element, 'beam')) setBeamFlag(element, true);
  }
}
