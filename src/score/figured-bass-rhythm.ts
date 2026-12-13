import type { Element } from '@xmldom/xmldom';
import Fraction from 'fraction.js';
import { assertFigureDurations, figuredBassGroups, figuredBassRoom } from './figured-bass.js';
import type { IndexedScoreNote, indexMusicXml } from './index.js';
import { indexScoreTies, type ScoreTieIndex } from './ties.js';
import { checkDiscardedContent } from './score-xml-structure.js';
import { ScoreError } from './types.js';
import { decimalText } from './rhythm-time.js';
import { appendElement, child, childElements, directText, replaceText } from './xml.js';
import { captureReferenceTargets, checkRemovedXmlReferences } from './xml-bookmarks.js';

export interface FigurePiece { element: Element; at: Fraction; barEnd: Fraction }

/** A column chain can outlast its written head and run into the tied segment that follows. */
export function tiedFigureOwners(groups: ReadonlyMap<Element, Element[]>, notes: Iterable<IndexedScoreNote>) {
  const owners = new Map<Element, Element>();
  if (![...groups.keys()].some(note => child(note, 'tie'))) return owners;
  const members = [...notes];
  const leaders = new Map(members.filter(n => !n.view.chord).map(n => [n.chordLeaderId, n]));
  for (const chain of new Set(indexScoreTies(members).groups.values())) {
    if (chain.length < 2 || !chain.some(note => groups.has(note.element))) continue;
    let owner: IndexedScoreNote | undefined;
    for (const note of [...chain].sort((a, b) => new Fraction(a.view.at).compare(b.view.at))) {
      // A partial copy may omit the original leader. The written chord chooses its carrier after placement.
      const leader = leaders.get(note.chordLeaderId) ?? note;
      if (groups.has(note.element)) owner = note;
      else if (owner && owner.view.measureIndex === note.view.measureIndex && owner.view.staff === note.view.staff &&
        leader.view.staff === owner.view.staff && !groups.has(leader.element))
        owners.set(note.element, owner.element);
      else owner = undefined;
    }
  }
  return owners;
}

function carryColumn(source: Element, note: Element): Element {
  const doc = note.ownerDocument!;
  const column = doc.createElementNS(source.namespaceURI, source.tagName);
  let id = `ls·figure·${note.getAttribute('id')}·${source.getAttribute('id')}`;
  while (doc.getElementById(id)) id = 'ls·' + id;
  column.setAttribute('id', id);
  for (const key of ['placement', 'color', 'print-object']) {
    const value = source.getAttribute(key);
    if (value !== null) column.setAttribute(key, value);
  }
  let visible = false;
  for (const row of childElements(source, 'figure')) {
    const next = appendElement(column, 'figure');
    const extend = child(row, 'extend');
    if (!extend) continue;
    visible = true;
    const line = appendElement(next, 'extend');
    if (['start', 'continue'].includes(extend.getAttribute('type') ?? '')) line.setAttribute('type', 'continue');
    if (extend.hasAttribute('color')) line.setAttribute('color', extend.getAttribute('color')!);
  }
  if (!visible) column.setAttribute('print-object', 'no');
  return column;
}

/** Split the time, never the numbers. An unprinted lead-in keeps the next change at its original beat. */
export function splitFiguredBass(groups: Map<Element, Element[]>, note: Element, divisions: Fraction,
  pieces: FigurePiece[]) {
  const columns = groups.get(note);
  if (!columns || pieces.length < 2) return;
  pieces.sort((a,b) => a.at.compare(b.at));
  const starts = new Map(pieces.map(piece => [piece.at.toFraction(), piece]));
  let owner = pieces[0]!, at = owner.at;
  groups.delete(note);
  const place = (column: Element) => {
    const group = groups.get(owner.element) ?? [];
    group.push(column);
    groups.set(owner.element, group);
  };
  for (const column of columns) {
    owner = starts.get(at.toFraction()) ?? owner;
    place(column);
    const field = child(column, 'duration');
    if (!field && !childElements(column, 'figure').some(row => child(row, 'extend'))) continue;
    const end = field ? at.add(new Fraction(directText(field).trim()).div(divisions)) : undefined;
    let segment = column;
    while (!end || end.compare(owner.barEnd) > 0) {
      const next = starts.get(owner.barEnd.toFraction());
      if (!next) break;
      if (end) replaceText(child(segment, 'duration')!, decimalText(owner.barEnd.sub(at).mul(divisions)));
      at = owner.barEnd;
      owner = next;
      segment = carryColumn(column, owner.element);
      if (end) appendElement(segment, 'duration', decimalText(end.sub(at).mul(divisions)));
      place(segment);
    }
    if (end) at = end;
  }
}

export function protectRetiredFigures(columns: Element[], targets?: ReadonlyMap<Element, Element>) {
  if (!columns.length) return;
  for (const column of columns) checkDiscardedContent(column);
  const root = columns[0]!.ownerDocument!.documentElement!;
  const anchors = targets ?? captureReferenceTargets(root, { subtrees: columns }).targets;
  checkRemovedXmlReferences(root, columns, anchors, () => {
    throw new ScoreError('unsupported-musicxml', 'Move the MusicXML reference to a surviving note or marking before editing.');
  });
}

export function retireNoteFigures(note: Element) {
  const measure = note.parentElement!;
  const columns = figuredBassGroups(measure).get(note);
  if (!columns) return;
  protectRetiredFigures(columns);
  for (const column of columns) measure.removeChild(column);
}

/** Check the actual resulting chord leaders and tied spans after rhythm spelling. */
export function validateWrittenFigures(index: ReturnType<typeof indexMusicXml>, changed: ReadonlySet<Element>) {
  const groups = new Map<IndexedScoreNote, (Fraction | undefined)[]>();
  for (const { view, note } of index.annotations.annotations) {
    if (view.kind !== 'figured-bass' || !changed.has(note!.element)) continue;
    const durations = groups.get(note!) ?? [];
    durations.push(view.duration ? new Fraction(view.duration) : undefined);
    groups.set(note!, durations);
  }
  let ties: ScoreTieIndex | undefined;
  for (const [note, durations] of groups) {
    if (child(note.element, 'tie')) ties ??= indexScoreTies(index.notes.values());
    assertFigureDurations(figuredBassRoom(index, note, ties), durations);
  }
}
