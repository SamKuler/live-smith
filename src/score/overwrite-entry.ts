import { bookmarkTarget } from './xml-bookmarks.js';
export { bookmarkTarget } from './xml-bookmarks.js';
import type { Document, Element } from '@xmldom/xmldom';
import Fraction from 'fraction.js';
import { randomUUID } from 'node:crypto';
import { measureKey, measureTimeline } from './measure-timeline.js';
import { materializePartTime } from './measure-structure.js';
import { durationBeats, rational } from './rhythm-time.js';
import { indexMusicXml, type IndexedScoreNote } from './index.js';
import { NOTE_PLAYBACK_FIELDS, readNotePlayback, writeNotePlayback } from './note-playback.js';
import type { inspectOverwriteIntervals, OverwriteSpan } from './overwrite-intervals.js';
import type { PlannedNote, SustainEffect } from './rhythm-edit.js';
import { captureNoteSpans, deleteSpan, reconcileRemovedNoteSpans, spanEndpoints } from './annotation-spans.js';
import type { SpanAnnotation } from './annotation-types.js';
import { entryRhythm } from './rhythm-tuplets.js';
import type { ScorePosition, WrittenDuration } from './types.js';
import { removeGrace } from './note-symbols.js';
import { appendOrderedNoteChild, checkDiscardedContent, migrateEnd, notePrintAttributes, placeTupletBoundary } from './score-xml-structure.js';
import { assertCompleteSourceTies, indexScoreTies, requireTiedNotes } from './ties.js';
import { SCORE_ARTICULATIONS, ScoreError } from './types.js';
import { child, childElements, localReferenceId, XML_NAMESPACE, xmlReferenceTokens, xmlAddressOwners } from './xml.js';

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

/** Remove the original tie across a boundary whose two written segments are now separated. */
function discardTies(note: IndexedScoreNote, type: 'start' | 'stop') {
  for (const mark of tieMarks(note.element, type)) {
    checkDiscardedContent(mark);
    mark.parentNode!.removeChild(mark);
  }
}

export function overwriteIntervals(
  index: ReturnType<typeof indexMusicXml>,
  clipped: ReturnType<typeof inspectOverwriteIntervals>,
  peersFor: ((id: string) => readonly string[] | undefined) | undefined,
  render: RenderFragment,
  placeTuplet = placeTupletBoundary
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

    const runs: (OverwriteSpan & { ids: string[] })[] = [];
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
            migrateEnd(sound, last, placeTuplet);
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
  const authored = readNotePlayback(note);
  writeNotePlayback(note, Object.fromEntries(NOTE_PLAYBACK_FIELDS.filter(field => authored[field] !== undefined).map(field => [field, null])));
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

export function preserveOverwriteReferences(doc: Document, targets?: Set<Element>) {
  const root = doc.documentElement!, elements = [root, ...Array.from(root.getElementsByTagName('*'))];
  const referenced = elements.flatMap(el => Array.from(el.attributes).flatMap(attribute =>
    xmlReferenceTokens(el,attribute).map(({id}) => ({el,attribute,id}))));
  const original = referenced.length ? xmlAddressOwners(elements) : undefined;
  const references = referenced.flatMap(({el,attribute,id}) => original?.has(id)
    ? [{el,attribute,id,owner:original.get(id)}] : []);
  const bookmarks = elements.filter(el => el.namespaceURI === root.namespaceURI && el.localName === 'bookmark' && bookmarkTarget(el));
  if (targets) {
    for (const {owner} of references) if (owner) targets.add(owner);
    for (const bookmark of bookmarks) targets.add(bookmarkTarget(bookmark)!);
  }
  return () => {
    const current = references.length ? xmlAddressOwners([root, ...Array.from(root.getElementsByTagName('*'))]) : undefined;
    if (references.some(({el,attribute,id,owner}) => {
      if (!root.contains(el) || (owner ? current?.get(id) === owner : current?.has(id))) return false;
      // Copies retain foreign plain id/ref payloads verbatim. Their original target must still survive.
      if ((el.namespaceURI || attribute.namespaceURI) && owner?.namespaceURI && root.contains(owner) && owner.getAttribute('id') === id &&
          owner.getAttributeNS(XML_NAMESPACE,'id') !== id && !localReferenceId(attribute)) return false;
      const surviving = el.getAttributeNodeNS(attribute.namespaceURI,attribute.localName!);
      return !!surviving && xmlReferenceTokens(el,surviving).some(token => token.id === id);
    }) ||
        bookmarks.some(el => root.contains(el) && !bookmarkTarget(el)))
      throw new ScoreError(
        'unsupported-musicxml',
        'Move the MusicXML reference to a surviving note or marking before editing.'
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
