import type { Attr, Document, Element } from '@xmldom/xmldom';
import Fraction from 'fraction.js';
import { randomUUID } from 'node:crypto';
import { measureKey, measureTimeline } from './measure-timeline.js';
import { materializePartTime } from './measure-structure.js';
import { durationBeats, rational } from './rhythm-time.js';
import { indexMusicXml, type IndexedScoreNote } from './index.js';
import type { PlannedNote, SustainEffect } from './rhythm-edit.js';
import { captureNoteSpans, deleteSpan, reconcileRemovedNoteSpans, spanEndpoints } from './annotation-spans.js';
import type { SpanAnnotation } from './annotation-types.js';
import { entryRhythm } from './rhythm-tuplets.js';
import type { ScoreEventLane, ScorePosition, WrittenDuration } from './types.js';
import { removeGrace } from './note-symbols.js';
import { appendOrderedNoteChild, checkDiscardedContent, migrateEnd, notePrintAttributes } from './score-xml-structure.js';
import { assertCompleteSourceTies, indexScoreTies, requireTiedNotes } from './ties.js';
import { SCORE_ARTICULATIONS, ScoreError } from './types.js';
import { child, childElements } from './xml.js';

type RenderFragment = (note: IndexedScoreNote, from: Fraction, to: Fraction, keepAttack: boolean) => PlannedNote[];

const endOf = (note: IndexedScoreNote) => new Fraction(note.view.at).add(note.view.duration);
function tieMarks(note: Element, type: string) {
  return [
    ...childElements(note, 'tie'),
    ...childElements(note, 'notations').flatMap((el) => childElements(el, 'tied')),
  ].filter((el) => el.getAttribute('type') === type);
}
function moveTie(mark: Element, target: Element) {
  if (mark.localName === 'tie') target.replaceChild(mark, appendOrderedNoteChild(target, 'tie'));
  else (child(target, 'notations') ?? appendOrderedNoteChild(target, 'notations')).appendChild(mark);
}

/** Resolve a written entry on the shared clock, including sustained continuations across implicit gaps. */
export function inspectEntryWindow(
  original: ReturnType<typeof indexMusicXml>,
  position: ScorePosition,
  duration: WrittenDuration,
  overwrite: boolean
) {
  const clock = measureTimeline(original);
  const measure = clock.measureMap.get(measureKey(position.partId, position.measureIndex))!;
  const start = clock.start(measure).add(rational(position.offset)), through = start.add(durationBeats(duration));
  const sourceIds = new Map<string, string>();
  let index = original;
  const needsGap = original.measures.some(m => {
    if (m.partId !== position.partId) return false;
    const end = clock.start(m).add(m.span);
    return end.compare(through) <= 0 && end.compare(clock.rightBoundary(m)) < 0;
  });
  if (needsGap) {
    const scratch = measure.element.ownerDocument!.cloneNode(true) as Document;
    for (const segment of materializePartTime(() => `ls-note-${randomUUID()}`, scratch, position.partId, through))
      sourceIds.set(segment.noteId, segment.originalId);
    index = indexMusicXml(scratch);
  }

  const aligned = index === original ? clock : measureTimeline(index);
  const sharedStart = (note: IndexedScoreNote) => aligned.at(
    aligned.measureMap.get(measureKey(note.view.partId, note.view.measureIndex))!, new Fraction(note.view.at));
  const lane = (note: IndexedScoreNote) => note.view.partId === position.partId &&
    note.view.staff === position.staff && note.view.voice === position.voice && !note.view.grace;
  const paired = overwrite ? index.annotations.annotations.map(entry => entry.view).filter(
    (a): a is SpanAnnotation => a.kind === 'paired-tremolo' && a.position.partId === position.partId && a.position.voice === position.voice
  ) : [];
  const hits = (pair: SpanAnnotation, before: (at: Fraction) => boolean) => pair.endpoints.some(endpoint => {
    const note = index.notes.get(endpoint.noteId!)!;
    const at = sharedStart(note);
    return lane(note) && before(at) && at.add(note.view.duration).compare(start) > 0;
  });
  const atStart = paired.filter(pair => hits(pair, at => at.compare(start) <= 0));
  let timing = index;
  if (atStart.length) {
    const scratch = index.measures[0]!.element.ownerDocument!.cloneNode(true) as Document;
    for (const pair of atStart) deleteSpan(scratch, pair);
    timing = indexMusicXml(scratch);
  }
  const { end } = entryRhythm([...timing.notes.values()], position.partId, position.voice, start, duration, position.staff);
  const tremolos = paired.filter(pair => hits(pair, at => at.compare(end) < 0));
  const noteIds: string[] = [];
  for (const note of index.notes.values()) {
    if (!lane(note)) continue;
    const at = sharedStart(note);
    if (at.compare(end) < 0 && at.add(note.view.duration).compare(start) > 0)
      noteIds.push(sourceIds.get(note.view.id) ?? note.view.id);
  }
  return { start, end, tremolos, noteIds };
}

interface Span { start: Fraction; end: Fraction }
export type OverwriteInterval = ScoreEventLane & Span;

function survivingSpans(original: Span, cuts: readonly Span[]): Span[] {
  const kept: Span[] = [];
  let cursor = original.start;
  for (const cut of cuts) {
    if (cut.start.compare(original.end) >= 0) break;
    if (cut.end.compare(cursor) <= 0) continue;
    if (cut.start.compare(cursor) > 0) kept.push({ start: cursor, end: cut.start });
    cursor = cut.end;
    if (cursor.compare(original.end) >= 0) break;
  }
  if (cursor.compare(original.end) < 0) kept.push({ start: cursor, end: original.end });
  return kept;
}

/** Remove the original tie across a boundary whose two written segments are now separated. */
function discardTies(note: IndexedScoreNote, type: 'start' | 'stop') {
  for (const mark of tieMarks(note.element, type)) {
    checkDiscardedContent(mark);
    mark.parentNode!.removeChild(mark);
  }
}

export function inspectOverwriteIntervals(index: ReturnType<typeof indexMusicXml>, cuts: readonly OverwriteInterval[]) {
  const laneKey = ({ partId, staff, voice }: ScoreEventLane) => JSON.stringify([partId, staff, voice]);
  const lanes = new Map<string, Span[]>();
  for (const cut of cuts) {
    const key = laneKey(cut), lane = lanes.get(key) ?? [];
    lane.push(cut);
    lanes.set(key, lane);
  }
  for (const lane of lanes.values()) lane.sort((a, b) => a.start.compare(b.start));

  const clipped = new Map<IndexedScoreNote, Span[]>();
  for (const note of index.notes.values()) {
    const lane = lanes.get(laneKey(note.view));
    if (!lane || note.view.grace) continue;
    const original = { start: new Fraction(note.view.at), end: endOf(note) };
    const kept = survivingSpans(original, lane);
    if (kept.length !== 1 || !kept[0]!.start.equals(original.start) || !kept[0]!.end.equals(original.end))
      clipped.set(note, kept);
  }

  return clipped;
}

export function overwriteIntervals(
  index: ReturnType<typeof indexMusicXml>,
  clipped: ReturnType<typeof inspectOverwriteIntervals>,
  peersFor: ((id: string) => readonly string[] | undefined) | undefined,
  render: RenderFragment
) {
  const plans: PlannedNote[] = [], effects: SustainEffect[] = [], retired: Element[] = [];
  const seen = new Set<IndexedScoreNote>();
  let ties: ReturnType<typeof indexScoreTies> | undefined;
  for (const note of clipped.keys()) {
    if (seen.has(note)) continue;
    const peers = note.view.kind === 'rest' ? [note] : peersFor?.(note.view.id)?.map(id => index.notes.get(id)!)
      ?? [...requireTiedNotes(ties ??= indexScoreTies(index.notes.values()), note.view.id)];
    peers.sort((a, b) => new Fraction(a.view.at).compare(b.view.at));
    assertCompleteSourceTies(peers);
    const members = peers.map(peer => {
      seen.add(peer);
      const original = { start: new Fraction(peer.view.at), end: endOf(peer) };
      return { peer, original, kept: clipped.get(peer) ?? [original] };
    });
    for (let i = 1; i < members.length; i++) {
      const left = members[i - 1]!, right = members[i]!;
      if (left.kept.at(-1)?.end.equals(left.original.end) && right.kept[0]?.start.equals(right.original.start)) continue;
      discardTies(left.peer, 'start');
      discardTies(right.peer, 'stop');
    }

    const runs: (Span & { ids: string[] })[] = [];
    for (const { peer, original, kept } of members) {
      const sound = peer.element;
      const pieces = kept.map(span => ({ ...span, ids: [peer.view.id] }));
      if (clipped.has(peer)) {
        const incoming = tieMarks(sound, 'stop'), outgoing = tieMarks(sound, 'start');
        for (const mark of [...incoming, ...outgoing]) mark.parentNode!.removeChild(mark);
        if (!kept.at(-1)?.end.equals(original.end)) sound.removeAttribute('release');
        if (!kept[0]?.start.equals(original.start)) retired.push(sound);
        // Move the original release to its surviving tail before rendering the head on the authored XML.
        for (const piece of [...pieces].reverse()) {
          const keepAttack = piece.start.equals(original.start);
          const written = render(peer, piece.start, piece.end, keepAttack);
          if (piece.end.equals(original.end)) {
            const last = written.at(-1)!.element;
            migrateEnd(sound, last);
            for (const mark of outgoing) moveTie(mark, last);
          }
          if (keepAttack) for (const mark of incoming) moveTie(mark, written[0]!.element);
          plans.push(...written);
          piece.ids = written.map(plan => plan.element.getAttribute('id')!);
        }
      }
      for (const piece of pieces) {
        const run = runs.at(-1);
        if (run?.end.equals(piece.start)) {
          run.ids.push(...piece.ids);
          run.end = piece.end;
        } else runs.push(piece);
      }
    }
    if (note.view.kind !== 'pitched') continue;
    const segmentIds = peers.map(peer => peer.view.id);
    for (const [i, run] of runs.entries()) {
      const edge = run.start.equals(members[0]!.original.start) ? 'attack'
        : run.end.equals(members.at(-1)!.original.end) ? 'release' : 'interior';
      effects.push({
        source: { kind: 'fragment', segmentIds, retain: i === 0, edge },
        segmentIds: run.ids,
        after: { start: run.start.toFraction(), end: run.end.toFraction() },
      });
    }
  }
  return { effects, plans, retired, rewritten: [...clipped.keys()] };
}

/** Remove the indexed attack-owned marks before checking the remaining unassigned XML. */
export function discardOverwrittenAttack(note: Element, owned: ReadonlySet<Element>) {
  checkDiscardedContent(note);
  for (const attribute of ['time-only', 'dynamics', 'end-dynamics', 'pizzicato', ...notePrintAttributes]) note.removeAttribute(attribute);
  function detach(parent: Element) {
    for (const el of childElements(parent)) {
      if (
        owned.has(el) ||
        (parent.localName === 'articulations' && SCORE_ARTICULATIONS.some((mark) => mark === el.localName)) ||
        (parent === note && ['cue', 'accidental', 'stem', 'notehead', 'beam'].includes(el.localName!))
      )
        parent.removeChild(el);
      else {
        detach(el);
        if (
          ['ornaments', 'articulations'].includes(el.localName!) &&
          !el.attributes.length &&
          !el.textContent?.trim() &&
          !childElements(el).length
        )
          parent.removeChild(el);
      }
    }
  }
  detach(note);
}

/** Retire ornament attacks together with their principal; keep each surviving grace at its original beat. */
export function removeOverwrittenGraces(index: ReturnType<typeof indexMusicXml>, attacks: ReadonlySet<string>) {
  if (!attacks.size) return false;
  const graces = index.annotations.annotations.filter(
    (entry) => entry.view.kind === 'grace' && entry.view.noteId && attacks.has(entry.view.noteId)
  );
  for (const grace of graces) {
    const note = grace.note!.element;
    checkDiscardedContent(note);
    if (!grace.note!.view.cue && child(note, 'grace')!.hasAttribute('make-time'))
      throw new ScoreError(
        'unsupported-musicxml',
        'Move the grace note with explicit playback time before overwriting its principal.'
      );
    removeGrace(note.ownerDocument!, grace);
  }
  return graces.length > 0;
}

export function localReferenceId(attribute: Attr): string | undefined {
  if (attribute.name === 'startid' || attribute.name === 'endid') return attribute.value;
  if (attribute.localName !== 'href' || !attribute.value.startsWith('#')) return;
  try { return decodeURIComponent(attribute.value.slice(1)); }
  catch { return; }
}

function bookmarkTarget(bookmark: Element) {
  for (let next = bookmark.nextSibling; next; next = next.nextSibling) {
    if (next.nodeType !== 1) continue;
    const owner = next as Element;
    if (owner.namespaceURI === bookmark.namespaceURI && ['link','bookmark'].includes(owner.localName!)) continue;
    const name = bookmark.getAttribute('element');
    if (!name) return owner;
    const position = Number(bookmark.getAttribute('position') ?? 1);
    return owner.getElementsByTagNameNS(bookmark.namespaceURI, name)[position - 1];
  }
}

export function preserveOverwriteReferences(doc: Document) {
  const root = doc.documentElement!, elements = Array.from(root.getElementsByTagName('*'));
  const references = elements.flatMap(el => Array.from(el.attributes).flatMap(attribute => {
    const id = localReferenceId(attribute);
    return id && doc.getElementById(id) ? [{ el, id }] : [];
  }));
  const bookmarks = elements.filter(el => el.namespaceURI === root.namespaceURI && el.localName === 'bookmark' && bookmarkTarget(el));
  return () => {
    if (references.some(({el,id}) => root.contains(el) && !doc.getElementById(id)) ||
        bookmarks.some(el => root.contains(el) && !bookmarkTarget(el)))
      throw new ScoreError(
        'unsupported-musicxml',
        'Move the MusicXML reference to a surviving note or marking before overwriting this interval.'
      );
  };
}

export function retireOverwriteTremolos(document: Document, pairs: readonly SpanAnnotation[]) {
  for (const pair of pairs) {
    for (const endpoint of spanEndpoints(document, pair)) checkDiscardedContent(endpoint.element);
    deleteSpan(document, pair);
  }
}

export function reconcileOverwriteSpans(document: Document, spans: ReturnType<typeof captureNoteSpans>) {
  if (!spans.length) return;
  reconcileRemovedNoteSpans(document, spans);
  for (const endpoint of spans) {
    if (!document.documentElement!.contains(endpoint.element)) checkDiscardedContent(endpoint.element);
  }
}
