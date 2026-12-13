import Fraction from 'fraction.js';
import { randomUUID } from 'node:crypto';
import type { Document, Element } from '@xmldom/xmldom';
import { contextAt, type indexMusicXml, type IndexedScoreMeasure, type IndexedScoreNote } from './index.js';
import { isEmptyScoreMark } from './note-ties.js';
import { preserveOverwriteReferences } from './overwrite-entry.js';
import { survivingSpans, type OverwriteSpan } from './overwrite-intervals.js';
import { rewriteMeasures, type PlannedNote } from './rhythm-edit.js';
import { decimalText, onWrittenGrid, spellDuration } from './rhythm-time.js';
import { measureDivisions, normalizeMeasureDivisions, restoreInheritedDivisions } from './rhythm-xml.js';
import { appendOrderedNoteChild } from './score-xml-structure.js';
import type { DistributionLane } from './staff-distribution-selection.js';
import { ScoreError } from './types.js';
import { plainVoiceSpace, writeVoice } from './voice-exchange.js';
import type { voiceDirectionContext } from './voice-exchange-directions.js';
import { captureReferenceTargets } from './xml-bookmarks.js';
import { appendElement, child, childElements, childText, replaceText } from './xml.js';

type Index = ReturnType<typeof indexMusicXml>;
type Lane = DistributionLane & { attacks: OverwriteSpan[]; occupied: OverwriteSpan[]; active: boolean; template?: Element };
const byStart = (a: OverwriteSpan, b: OverwriteSpan) => a.start.compare(b.start);
const attached = (): never => { throw new ScoreError('invalid-edit', 'Move the attached MusicXML before changing this chord or rest.'); };

function remainder(span: OverwriteSpan, cuts: OverwriteSpan[]) {
  const kept = survivingSpans(span, cuts);
  if (kept.length !== 1 || !kept[0]!.start.equals(span.start) || !kept[0]!.end.equals(span.end)) return kept;
}

/** Reuse the first surviving rest, with independent identities for additional metrical pieces. */
function restPlans(measure: IndexedScoreMeasure, lane: Lane, span: OverwriteSpan, source?: Element, reuse = true): PlannedNote[] {
  const start = span.start.sub(measure.start), end = span.end.sub(measure.start);
  const wholeMeasure = start.equals(0) && end.equals(measure.span);
  const pieces = !wholeMeasure && onWrittenGrid(start) && onWrittenGrid(end)
    ? spellDuration(start, end, measure.meterGroups)
    : [{ at: start, beats: end.sub(start) }];
  return pieces.map((piece, i) => {
    const element = reuse && !i && source ? source : measure.element.ownerDocument!.createElementNS(measure.element.namespaceURI, 'note');
    if (element !== source) {
      element.setAttribute('id', 'ls-note-' + randomUUID());
      appendElement(element, 'rest');
      if (source?.getAttribute('print-object') === 'no') element.setAttribute('print-object', 'no');
    } else if (!('value' in piece)) {
      for (const field of [...childElements(element, 'type'), ...childElements(element, 'dot')]) element.removeChild(field);
    }
    return { element, measure, voice: lane.voice, staff: lane.staff, group: String(lane.staff), leader: true,
      at: measure.start.add(piece.at), duration: piece.beats, ...('value' in piece ? { written: piece } : {}),
      ...(source ? { anchor: source } : {}) };
  });
}

function writeMeasure(measure: IndexedScoreMeasure, notes: IndexedScoreNote[], assignments: ReadonlyMap<string, DistributionLane>,
  anchored: ReadonlySet<Element>, principals: ReadonlySet<string>, next?: IndexedScoreMeasure) {
  const lanes = new Map<string, Lane>(), plans: PlannedNote[] = [], carriers: PlannedNote[] = [], replaced = new Set<string>();
  const blank = new Map<number, Lane>(), vacated = new Map<number, Lane>();
  const key = (staff: number, voice: string) => JSON.stringify([staff, voice]);
  const laneFor = (staff: number, voice: string) => {
    const id = key(staff, voice), lane = lanes.get(id) ?? { staff, voice, attacks: [], occupied: [], active: false };
    lanes.set(id, lane);
    return lane;
  };
  for (const { view, element } of notes) {
    const destination = assignments.get(view.id);
    if (!destination) continue;
    const { staff, voice } = destination;
    if (view.grace) {
      if (voice !== view.voice) writeVoice(element, voice);
      if (staff !== view.staff) replaceText(child(element, 'staff') ?? appendOrderedNoteChild(element, 'staff'), String(staff));
      continue;
    }
    const chord = child(element, 'chord');
    if (chord && (anchored.has(chord) || chord.attributes.length || !isEmptyScoreMark(chord))) attached();
    const source = laneFor(view.staff, view.voice);
    const lane = laneFor(staff, voice), at = new Fraction(view.at), duration = new Fraction(view.duration);
    if (staff !== view.staff) {
      blank.set(staff, lane);
      vacated.set(view.staff, source);
    }
    lane.active = true;
    lane.attacks.push({ start: at, end: at.add(duration) });
    const target = principals.has(view.id) || child(element, 'beam') ? carriers : plans;
    target.push({ element, measure, at, duration, voice, staff, group: String(staff), leader: false, anchor: element });
    replaced.add(view.id);
  }
  // A silent staff owns one layer of padding, including when its template uses a different voice.
  for (const { view } of notes) {
    if (view.grace || view.kind === 'rest') continue;
    blank.delete(view.staff);
    vacated.delete(assignments.get(view.id)?.staff ?? view.staff);
  }
  for (const lane of vacated.values()) lane.active = true;
  for (const lane of lanes.values()) {
    let previous: OverwriteSpan | undefined;
    for (const attack of lane.attacks.sort(byStart)) {
      if (previous && !previous.start.equals(attack.start) && previous.end.compare(attack.start) > 0)
        throw new ScoreError('invalid-edit', 'Choose separate voices for overlapping attacks.');
      if (!previous || attack.end.compare(previous.end) > 0) previous = attack;
    }
    lane.occupied.push(...lane.attacks);
  }
  function retainSpace({ view, element }: IndexedScoreNote, lane: Lane, cuts: OverwriteSpan[]) {
    const start = new Fraction(view.at), span = { start, end: start.add(view.duration) };
    const kept = remainder(span, cuts);
    if (!kept) {
      if (view.kind !== 'rest') lane.active = true;
      else if (lane.voice !== view.voice && blank.has(view.staff)) writeVoice(element, lane.voice);
      lane.occupied.push(span);
      return;
    }
    if (view.kind !== 'rest')
      throw new ScoreError('invalid-edit', 'Select the notes occupying the destination voice or choose another voice.');
    if (anchored.has(element) || !plainVoiceSpace(element)) attached();
    replaced.add(view.id);
    for (const [i, piece] of kept.entries()) plans.push(...restPlans(measure, lane, piece, element, !i));
    lane.occupied.push(...kept);
  }
  const placeholders: { note: IndexedScoreNote; lane: Lane }[] = [];
  for (const note of notes) {
    const { view, element } = note;
    if (replaced.has(view.id) || view.grace) continue;
    const empty = vacated.get(view.staff);
    const lane = empty ?? lanes.get(key(view.staff, view.voice));
    if (empty && !anchored.has(element) && plainVoiceSpace(element)) {
      empty.template ??= element;
      replaced.add(view.id);
    } else if (lane) retainSpace(note, lane, lane.attacks);
    else {
      const target = blank.get(view.staff);
      if (target && !anchored.has(element) && plainVoiceSpace(element)) placeholders.push({ note, lane: target });
    }
  }

  // Retire plain padding on vacated voices while keeping addressed and decorated rests.
  for (const { view, element } of notes) {
    if (view.kind === 'rest' && lanes.get(key(view.staff, view.voice))?.active === false &&
        !anchored.has(element) && plainVoiceSpace(element)) replaced.add(view.id);
  }

  const divisions = measureDivisions(measure, []);
  if (next && !divisions.equals(next.divisions)) restoreInheritedDivisions(next);
  if (measure.entries.some(entry => !entry.divisions.equals(divisions))) normalizeMeasureDivisions(measure, divisions);
  // Bare cursor movements are regenerated from the surviving stream anchors. A voiced forward owns silence.
  measure.entries = measure.entries.flatMap(entry => {
    if (entry.node.nodeType !== 1 || entry.node.namespaceURI !== measure.element.namespaceURI) return [entry];
    const element = entry.node as Element;
    if (element.localName !== 'forward' && element.localName !== 'backup') return [entry];
    const voice = childText(element, 'voice');
    if (!voice) {
      if (element.attributes.length || child(element, 'staff') || !plainVoiceSpace(element) || anchored.has(element)) return [entry];
      measure.element.removeChild(element);
      return [];
    }
    const staff = Number(childText(element, 'staff') ?? 1);
    const lane = vacated.get(staff) ?? lanes.get(key(staff, voice));
    if (!lane) return [entry];
    const span = { start: measure.start.add(entry.before), end: measure.start.add(entry.after) };
    const kept = remainder(span, lane.attacks);
    lane.occupied.push(...kept ?? [span]);
    if (!kept) return [entry];
    if (anchored.has(element) || !plainVoiceSpace(element)) attached();
    if (!kept.length) measure.element.removeChild(element);
    return kept.map(({ start, end }, i) => {
      const node = i ? element.cloneNode(true) as Element : element;
      if (i) node.removeAttribute('id');
      replaceText(child(node, 'duration')!, decimalText(end.sub(start).mul(divisions)));
      return { node, before: start.sub(measure.start), after: end.sub(measure.start), divisions };
    });
  });

  // Keep uncovered rests from the blank staff after the destination voice's own rests and forwards.
  for (const { note, lane } of placeholders) retainSpace(note, lane, lane.occupied.sort(byStart));
  for (const lane of lanes.values()) {
    if (!lane.active) continue;
    const occupied = lane.occupied.sort(byStart);
    let reuse = true;
    const edges = [measure.start, ...measure.contexts.slice(1).filter((context, i) =>
      (context.staffCount >= lane.staff) !== (measure.contexts[i]!.staffCount >= lane.staff)
    ).map(context => measure.start.add(context.at)), measure.start.add(measure.span)];
    for (const [i, end] of edges.slice(1).entries()) {
      const start = edges[i]!;
      if (contextAt(measure, start.sub(measure.start), lane.staff).staffCount < lane.staff) continue;
      for (const gap of survivingSpans({ start, end }, occupied)) {
        plans.push(...restPlans(measure, lane, gap, lane.template, reuse));
        reuse = false;
      }
    }
  }
  // Prefer written grace principals and beamed stems as the stream anchor among equal-length heads.
  rewriteMeasures([measure], [...carriers, ...plans], replaced, divisions, notes);
}

export function writeDistributedMeasures(document: Document, index: Index, assignments: ReadonlyMap<string, DistributionLane>,
  directions: ReturnType<typeof voiceDirectionContext>, principals: ReadonlySet<string>) {
  const root = document.documentElement!;
  const refs = captureReferenceTargets(root), anchored = new Set(refs.targets.values());
  const verifyReferences = preserveOverwriteReferences(document, anchored);
  for (const id of principals) anchored.add(index.notes.get(id)!.element);
  for (const owners of directions.owners.values()) for (const note of owners) anchored.add(note.element);
  for (const target of anchored) {
    if (target.parentElement && ['note', 'backup', 'forward'].includes(target.parentElement.localName!)) anchored.add(target.parentElement);
  }
  const byMeasure = new Map<Element, IndexedScoreNote[]>();
  for (const note of index.notes.values()) {
    const parent = note.element.parentElement!, notes = byMeasure.get(parent) ?? [];
    notes.push(note);
    byMeasure.set(parent, notes);
  }
  for (const [i, measure] of index.measures.entries()) {
    const notes = byMeasure.get(measure.element);
    if (!notes?.some(n => assignments.has(n.view.id))) continue;
    const next = index.measures[i + 1];
    writeMeasure(measure, notes, assignments, anchored, principals, next?.partId === measure.partId ? next : undefined);
  }
  refs.restore();
  verifyReferences();
}
