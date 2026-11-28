import type Fraction from 'fraction.js';
import type { Document, Element } from '@xmldom/xmldom';
import type { indexMusicXml, IndexedScoreMeasure } from '../../../score/index.js';
import { measureKey } from '../../../score/measure-timeline.js';
import { decimalText } from '../../../score/rhythm-time.js';
import { measureDivisions, movement, normalizeMeasureDivisions, restoreInheritedDivisions } from '../../../score/rhythm-xml.js';
import { appendElement, child, childElements, directText, xmlAddressOwners } from '../../../score/xml.js';

export interface ScoreSpacingAnchor {
  measure: IndexedScoreMeasure;
  staff: number;
  offset: Fraction;
  carrier: Element;
  after: Fraction;
}

/** The final, voice-normalized engraving copy receives invisible timing entries.
 * Native notes, public indices and saved MusicXML retain their own identities. */
export function addScoreSpacingAnchors(document: Document, index: ReturnType<typeof indexMusicXml>, anchors: readonly ScoreSpacingAnchor[]): void {
  const measures = new Map(index.measures.map(measure => [measureKey(measure.partId, measure.measureIndex), measure]));
  const onsets = new Set(index.view.notes.filter(note => !note.grace).map(note => JSON.stringify([note.partId, note.measureIndex, note.staff, note.at])));
  const pending = new Map<IndexedScoreMeasure, Map<number, Map<string, ScoreSpacingAnchor>>>();
  for (const anchor of anchors) {
    const { measure, offset, staff } = anchor;
    if (offset.compare(0) <= 0 || offset.compare(measure.span) >= 0 || onsets.has(JSON.stringify([
      measure.partId, measure.measureIndex, staff, measure.start.add(offset).toFraction(),
    ]))) continue;
    const staves = pending.get(measure) ?? new Map<number, Map<string, ScoreSpacingAnchor>>();
    const entries = staves.get(staff) ?? new Map<string, ScoreSpacingAnchor>(), key = offset.toFraction(), previous = entries.get(key);
    if (!previous || measure.entries.findIndex(entry => entry.node === anchor.carrier) >= measure.entries.findIndex(entry => entry.node === previous.carrier)) entries.set(key, anchor);
    staves.set(staff, entries); pending.set(measure, staves);
  }
  if (!pending.size) return;
  const usedIds = xmlAddressOwners(Array.from(document.getElementsByTagName('*')));
  const lastVoice = new Map<string, number>(), staffVoices = new Map<string, string>();
  for (const part of childElements(document.documentElement!, 'part')) {
    const id = part.getAttribute('id')!;
    for (const voice of Array.from(part.getElementsByTagName('voice'))) lastVoice.set(id, Math.max(lastVoice.get(id) ?? 0, Number(directText(voice))));
  }
  let sequence = 0;
  for (const measure of index.measures) {
    const staves = pending.get(measure); if (!staves) continue;
    const offsets = [...staves.values()].flatMap(entries => [...entries.values()].flatMap(anchor => [anchor.offset, anchor.after]));
    const next = measures.get(measureKey(measure.partId, measure.measureIndex + 1));
    if (next) restoreInheritedDivisions(next);
    const divisions = measureDivisions(measure, offsets);
    normalizeMeasureDivisions(measure, divisions);
    for (const [staff, entries] of staves) {
      const key = JSON.stringify([measure.partId, staff]);
      let voice = staffVoices.get(key);
      if (!voice) { const value = (lastVoice.get(measure.partId) ?? 0) + 1; lastVoice.set(measure.partId, value); voice = String(value); staffVoices.set(key, voice); }
      const ordered = [...entries.values()].sort((a, b) => a.offset.compare(b.offset));
      for (const [i, anchor] of ordered.entries()) {
        const end = ordered[i + 1]?.offset ?? measure.span;
        const duration = decimalText(end.sub(anchor.offset).mul(divisions));
        const note = document.createElementNS(measure.element.namespaceURI, 'note'); note.setAttribute('print-object', 'no');
        let id: string; do { id = `ls-spacing-anchor-${++sequence}`; } while (usedIds.has(id));
        note.setAttribute('id', id); usedIds.set(id, note);
        appendElement(note, 'rest'); appendElement(note, 'duration', duration);
        appendElement(note, 'voice', voice); appendElement(note, 'staff', String(staff));
        // Attributes and directions can separate chord members without breaking
        // their leader. Insert only after the complete native chord group.
        let carrier = anchor.carrier, after = anchor.after;
        for (const entry of measure.entries.slice(measure.entries.findIndex(entry => entry.node === carrier) + 1)) {
          if (entry.node.nodeType !== 1 || entry.node.namespaceURI !== measure.element.namespaceURI) continue;
          const element = entry.node as Element;
          if (['backup', 'forward'].includes(element.localName!) || element.localName === 'note' && !child(element, 'chord')) break;
          if (element.localName === 'note') { carrier = element; after = entry.after; }
        }
        const before = carrier.nextSibling;
        movement(measure.element, before, after, anchor.offset, divisions);
        measure.element.insertBefore(note, before);
        movement(measure.element, before, end, after, divisions);
      }
    }
  }
}
