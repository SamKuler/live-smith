import type { Document, Element } from '@xmldom/xmldom';
import Fraction from 'fraction.js';
import { indexMusicXml, type IndexedScoreNote } from './index.js';
import type { PlannedNote, SustainEffect } from './rhythm-edit.js';
import { deleteSpan } from './annotation-spans.js';
import type { SpanAnnotation } from './annotation-types.js';
import { entryRhythm } from './rhythm-tuplets.js';
import type { ScorePosition, WrittenDuration } from './types.js';
import { removeGrace } from './note-symbols.js';
import { appendOrderedNoteChild, checkDiscardedContent, migrateEnd } from './score-xml-structure.js';
import { assertCompleteSourceTies, tiedNotes } from './ties.js';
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

/** A double-note tremolo uses time-modification for its paired note values. Calculate input on the underlying rhythm. */
export function overwriteRhythm(
  index: ReturnType<typeof indexMusicXml>,
  position: ScorePosition,
  start: Fraction,
  duration: WrittenDuration
) {
  const paired = index.annotations.annotations
    .map((entry) => entry.view)
    .filter(
      (a): a is SpanAnnotation =>
        a.kind === 'paired-tremolo' && a.position.partId === position.partId && a.position.voice === position.voice
    );
  let timing = index;
  const atStart = paired.filter((pair) =>
    pair.endpoints.some((endpoint) => {
      const note = index.notes.get(endpoint.noteId!)!;
      return new Fraction(note.view.at).compare(start) <= 0 && endOf(note).compare(start) > 0;
    })
  );
  if (atStart.length) {
    const scratch = index.measures[0]!.element.ownerDocument!.cloneNode(true) as Document;
    for (const pair of atStart) deleteSpan(scratch, pair);
    timing = indexMusicXml(scratch);
  }
  const { end } = entryRhythm([...timing.notes.values()], position.partId, position.voice, start, duration,position.staff);
  const tremolos = paired.filter((pair) =>
    pair.endpoints.some((endpoint) => {
      const note = index.notes.get(endpoint.noteId!)!;
      return new Fraction(note.view.at).compare(end) < 0 && endOf(note).compare(start) > 0;
    })
  );
  return { end, tremolos };
}

/** A cut preserves both exterior ties and performances, with an independent attack after the gap. */
export function overwriteVoice(
  index: ReturnType<typeof indexMusicXml>,
  cut: { start: Fraction; end: Fraction },
  intersecting: ReadonlySet<string>,
  peersFor: ((id: string) => readonly string[] | undefined) | undefined,
  render: RenderFragment
) {
  const seen = new Set<string>(),
    effects: SustainEffect[] = [],
    plans: PlannedNote[] = [];
  const retired: Element[] = [];
  for (const id of intersecting) {
    if (seen.has(id)) continue;
    const note = index.notes.get(id)!;
    const peers = (
      note.view.kind === 'rest'
        ? [note]
        : (peersFor?.(id)?.map((peer) => index.notes.get(peer)!) ?? tiedNotes(note, [...index.notes.values()]))
    ).sort((a, b) => new Fraction(a.view.at).compare(b.view.at));
    assertCompleteSourceTies(peers);
    const left: string[] = [],
      right: string[] = [];
    for (const member of peers) {
      seen.add(member.view.id);
      const start = new Fraction(member.view.at),
        end = endOf(member);
      const sound = member.element;
      if (end.compare(cut.start) <= 0 || start.compare(cut.end) >= 0) {
        if (end.equals(cut.start) || start.equals(cut.end)) {
          for (const mark of tieMarks(sound, end.equals(cut.start) ? 'start' : 'stop')) {
            checkDiscardedContent(mark);
            mark.parentNode!.removeChild(mark);
          }
        }
        (end.compare(cut.start) <= 0 ? left : right).push(member.view.id);
        continue;
      }
      const keepsStart = start.compare(cut.start) < 0,
        keepsEnd = end.compare(cut.end) > 0;
      const incoming = tieMarks(sound, 'stop'),
        outgoing = tieMarks(sound, 'start');
      for (const mark of [...incoming, ...outgoing]) {
        if (!(incoming.includes(mark) ? keepsStart : keepsEnd)) checkDiscardedContent(mark);
        mark.parentNode!.removeChild(mark);
      }
      // Move the original release before rendering the earlier fragment on the attack's XML element.
      if (keepsEnd) {
        const tail = render(member, cut.end, end, false);
        const last = tail.at(-1)!.element;
        migrateEnd(sound, last);
        for (const mark of outgoing) moveTie(mark, last);
        plans.push(...tail);
        right.push(...tail.map((p) => p.element.getAttribute('id')!));
      } else sound.removeAttribute('release');
      if (keepsStart) {
        const head = render(member, start, cut.start, true);
        for (const mark of incoming) moveTie(mark, head[0]!.element);
        plans.push(...head);
        left.push(...head.map((p) => p.element.getAttribute('id')!));
      } else retired.push(sound);
    }
    if (note.view.kind !== 'pitched') continue;
    const start = new Fraction(peers[0]!.view.at),
      end = endOf(peers.at(-1)!);
    const segmentIds = peers.map((n) => n.view.id);
    if (left.length)
      effects.push({
        source: { kind: 'fragment', segmentIds, retain: true, edge: 'attack' },
        segmentIds: left,
        after: { start: start.toFraction(), end: cut.start.toFraction() },
      });
    if (right.length)
      effects.push({
        source: { kind: 'fragment', segmentIds, retain: !left.length, edge: 'release' },
        segmentIds: right,
        after: { start: cut.end.toFraction(), end: end.toFraction() },
      });
  }
  return { effects, plans, retired };
}

/** Remove the indexed attack-owned marks before checking the remaining unassigned XML. */
export function discardOverwrittenAttack(note: Element, owned: ReadonlySet<Element>) {
  checkDiscardedContent(note);
  for (const attribute of ['time-only', 'dynamics', 'end-dynamics', 'pizzicato']) note.removeAttribute(attribute);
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

export function preserveOverwriteReferences(doc: Document) {
  const references = Array.from(doc.documentElement!.getElementsByTagName('*')).flatMap((el) =>
    Array.from(el.attributes).flatMap((a) => {
      const id =
        a.localName === 'href' && a.value.startsWith('#')
          ? a.value.slice(1)
          : ['startid', 'endid'].includes(a.name)
            ? a.value
            : '';
      return id && doc.getElementById(id) ? [{ el, id }] : [];
    })
  );
  return () => {
    for (const { el, id } of references)
      if (doc.documentElement!.contains(el) && !doc.getElementById(id))
        throw new ScoreError(
          'unsupported-musicxml',
          'Move the MusicXML reference to a surviving note or marking before overwriting this interval.'
        );
  };
}
