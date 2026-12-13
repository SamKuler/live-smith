import { clearNativeInstrumentRoute } from './native-instrument-route.js';
import { pitchDecimalText } from './pitch-arithmetic.js';
import Fraction from 'fraction.js';
import { DOMParser, type Element } from '@xmldom/xmldom';
import type { ScoreClipboardFragment } from './clipboard-fragment.js';
import { indexMusicXml } from './index.js';
import { appendElement, child, childElements, parseMusicXml } from './xml.js';
import { decimalText, rational } from './rhythm-time.js';
import { movement } from './rhythm-xml.js';
import { appendOrderedNoteChild } from './score-xml-structure.js';
import { ScoreError } from './types.js';
import type { RhythmTuplet } from './rhythm-tuplets.js';

/** Rebuild a temporary source index from fragment-owned notes and contexts. */
export function clipboardSourceDocument(fragment: ScoreClipboardFragment) {
  const document = parseMusicXml('<score-partwise><part-list/></score-partwise>');
  const partList = child(document.documentElement!, 'part-list')!;
  const lanes = new Map(fragment.lanes.map(lane => [lane.id, lane]));
  const segments = fragment.events.flatMap(event => event.segments.map(segment => ({ event, segment, lane: lanes.get(segment.lane)! })));
  const tuningSnapshots = new Map<Element, readonly (number | undefined)[]>();
  const times = segments.map(({ segment }) => rational(segment.at));
  for (const relation of fragment.fixedRelations) for (const fixed of relation.fixed) times.push(rational(fixed.at));
  for (const event of fragment.events) if (event.tuplet) times.push(rational(event.tuplet.start));
  const shift = times.reduce((minimum, time) => time.compare(minimum) < 0 ? time : minimum, new Fraction(0)).neg();
  let common = new Fraction(1);
  for (const value of [...times, ...segments.map(({ segment }) => rational(segment.duration))]) { common = common.lcm(new Fraction(value.d)); if (common.n.toString().length > 128) throw new ScoreError('invalid-edit', 'The fragment exceeds the exact rhythm arithmetic budget.'); }
  const importElement = (source: string) => document.importNode(new DOMParser().parseFromString(source, 'application/xml').documentElement!, true) as Element;
  for (const part of fragment.parts) {
    const declaration = appendElement(partList, 'score-part'); declaration.setAttribute('id', part.id); appendElement(declaration, 'part-name', part.name);
    for (const value of [...part.players, ...part.instruments]) declaration.appendChild(importElement(value));
    const body = appendElement(document.documentElement!, 'part'); body.setAttribute('id', part.id);
    const measure = appendElement(body, 'measure'); measure.setAttribute('number', '1');
    const selected = segments.filter(value => value.lane.part === part.id);
    const attrs = appendElement(measure, 'attributes'); appendElement(attrs, 'divisions', common.toFraction());
    appendElement(attrs, 'staves', String(Math.max(1, ...selected.map(value => value.lane.staff))));
    const groups = new Map<string, typeof selected>();
    for (const item of selected) {
      const key = JSON.stringify([item.segment.at, item.event.chord]);
      const group = groups.get(key) ?? []; group.push(item); groups.set(key, group);
    }
    const points = [...groups.values()].map(group => ({ at: rational(group[0]!.segment.at).add(shift), group })).sort((a, b) => a.at.compare(b.at));
    let cursor = new Fraction(0), divisions = common;
    for (const point of points) {
      const div = appendElement(measure, 'attributes'); appendElement(div, 'divisions', decimalText(common)); divisions = common;
      movement(measure, null, cursor, point.at, divisions); cursor = point.at;
      const ordered = point.group.sort((a, b) => rational(b.segment.duration).compare(rational(a.segment.duration)));
      for (const { segment, lane } of ordered) {
        const context = appendElement(measure, 'attributes');
        const transpose = appendElement(context, 'transpose'); transpose.setAttribute('number', String(lane.staff));
        if (segment.context.transposeDiatonic !== undefined) appendElement(transpose, 'diatonic', String(segment.context.transposeDiatonic));
        appendElement(transpose, 'chromatic', pitchDecimalText(segment.context.transpose));
        if (segment.context.clef !== undefined) { const clef = appendElement(context, 'clef'); clef.setAttribute('number', String(lane.staff)); appendElement(clef, 'sign', segment.context.clef); }
        const tuning = segment.context.tuning;
        if (tuning) {
          const details = appendElement(context, 'staff-details');
          details.setAttribute('number', String(lane.staff));
          appendElement(details, 'staff-lines', String(tuning.length));
          tuningSnapshots.set(details, Object.freeze(tuning.map(open => open ?? undefined)));
        }
      }
      for (const { segment } of ordered) for (const column of segment.figuredBass ?? []) {
        const units = rational(column.divisions);
        if (!units.equals(divisions)) {
          appendElement(appendElement(measure, 'attributes'), 'divisions', decimalText(units));
          divisions = units;
        }
        measure.appendChild(importElement(column.xml));
      }
      for (const [i, { segment }] of ordered.entries()) {
        const sourceDivisions = rational(segment.divisions);
        const attr = appendElement(measure, 'attributes'); appendElement(attr, 'divisions', decimalText(sourceDivisions)); divisions = sourceDivisions;
        const note = importElement(segment.xml), chord = child(note, 'chord');
        clearNativeInstrumentRoute(note);
        if (chord) note.removeChild(chord);
        if (i) appendOrderedNoteChild(note, 'chord');
        measure.appendChild(note);
        if (!i) cursor = cursor.add(segment.duration);
      }
    }
    // Wavy continuations have a real source barline at their relative beat.
    for (const relation of fragment.fixedRelations) {
      const first = segments.find(value => value.segment.id === relation.endpoints[0]);
      if (first?.lane.part !== part.id) continue;
      for (const fixed of relation.fixed) {
        const div = appendElement(measure, 'attributes'); appendElement(div, 'divisions', decimalText(common)); divisions = common;
        const at = rational(fixed.at).add(shift); movement(measure, null, cursor, at, divisions); cursor = at;
        const barline = appendElement(measure, 'barline'); barline.setAttribute('location', 'middle'); barline.appendChild(importElement(fixed.xml));
      }
    }
    if (!childElements(measure, 'note').length) throw new ScoreError('invalid-edit', 'Every fragment part needs a selected note.');
  }
  const index = indexMusicXml(document, tuningSnapshots), tuplets = new Map<string, RhythmTuplet>();
  for (const event of fragment.events) if (event.tuplet) {
    const span = { start: rational(event.tuplet.start).add(shift), end: rational(event.tuplet.end).add(shift), complete: event.tuplet.complete };
    for (const segment of event.segments) {
      const note = index.notes.get(segment.id)!, at = new Fraction(note.view.at);
      const time = child(note.element,'time-modification');
      if (time && at.compare(span.start) >= 0 && at.add(note.view.duration).compare(span.end) <= 0) tuplets.set(segment.id,{...span,template:time});
    }
  }
  return { document, index, anchor: fragment.anchor, shift, tuplets };
}
