import Fraction from 'fraction.js';
import { randomUUID } from 'node:crypto';
import type { Document, Element, Node } from '@xmldom/xmldom';
import { contextAt, indexMusicXml, midiToPitch, pitchToMidi, readPitch, type IndexedScoreMeasure, type IndexedScoreNote } from './index.js';
import { appendElement, child, childElements, childText } from './xml.js';
import { appendOrderedNoteChild, setPitch, setTab } from './operations.js';
import { cloneStructure, transferRhythmMarks } from './note-structure.js';
import { tiedNotes } from './ties.js';
import { decimalText, durationBeats, rational, spellDuration } from './rhythm-time.js';
import { movement, measureDivisions, normalizeMeasureDivisions, restoreInheritedDivisions, setInitialDivisions } from './rhythm-xml.js';
import { NOTE_VALUES, ScoreError, type ScoreEdit, type ScorePosition, type WrittenDuration } from './types.js';

export type RhythmEdit = Extract<ScoreEdit, { type: 'set-duration' | 'insert-event' | 'split-event' }>;
export interface SustainEffect {
  previousSegmentIds: string[]; segmentIds: string[];
  before?: { start: string; end: string }; after: { start: string; end: string };
}
export interface RhythmEffect { removedNoteIds: string[]; sustains: SustainEffect[]; selection: string[]; cursor?: ScorePosition }
interface PlannedNote { element: Element; measure: IndexedScoreMeasure; at: Fraction; duration: Fraction; written?: WrittenDuration; group: string; voice: string; leader: boolean; anchor?: Node }
interface Change { originals: IndexedScoreNote[]; start: Fraction; end: Fraction; beforeEnd: Fraction; split?: Fraction; written?: WrittenDuration | undefined; partId: string; voice: string; staff: number; kind: 'pitched' | 'rest'; input?: Extract<RhythmEdit, { type: 'insert-event' }>['content']; ratio: Fraction; tuplet?: { start: Fraction; end: Fraction; template: Element } }
const max = (a: Fraction, b: Fraction) => a.compare(b) >= 0 ? a : b;
const min = (a: Fraction, b: Fraction) => a.compare(b) <= 0 ? a : b;
const overlaps = (a: Fraction, b: Fraction, c: Fraction, d: Fraction) => a.compare(d) < 0 && b.compare(c) > 0;
const endOf = (note: IndexedScoreNote) => new Fraction(note.view.at).add(note.view.duration);
const newId = () => `ls-note-${randomUUID()}`;
const remove = (note: Element, name: string) => { for (const node of childElements(note, name)) note.removeChild(node); };

function tupletAt(notes: IndexedScoreNote[], partId: string, voice: string, at: Fraction): Change['tuplet'] {
  const events = notes.filter(note => note.view.partId === partId && note.view.voice === voice && !note.view.chord && !note.view.grace).sort((a, b) => new Fraction(a.view.at).compare(b.view.at));
  const selected = events.findIndex(note => new Fraction(note.view.at).compare(at) <= 0 && endOf(note).compare(at) > 0);
  if (selected < 0 || !child(events[selected]!.element, 'time-modification')) return;
  const template = child(events[selected]!.element, 'time-modification')!;
  const ratioKey = (note: IndexedScoreNote) => { const tm = child(note.element, 'time-modification'); return tm ? `${childText(tm, 'actual-notes')}/${childText(tm, 'normal-notes')}` : ''; };
  const key = ratioKey(events[selected]!);
  let first = selected, last = selected;
  const marks = (note: IndexedScoreNote) => childElements(note.element, 'notations').flatMap(value => childElements(value, 'tuplet'));
  const is = (note: IndexedScoreNote, type: string) => marks(note).some(mark => mark.getAttribute('type') === type);
  while (first > 0 && !is(events[first]!, 'start') && !is(events[first - 1]!, 'stop') && ratioKey(events[first - 1]!) === key && endOf(events[first - 1]!).equals(events[first]!.view.at)) first--;
  while (last + 1 < events.length && !is(events[last]!, 'stop') && !is(events[last + 1]!, 'start') && ratioKey(events[last + 1]!) === key && endOf(events[last]!).equals(events[last + 1]!.view.at)) last++;
  const group = events.slice(first, last + 1);
  const numbers = new Set(group.flatMap(note => marks(note).map(mark => mark.getAttribute('number') ?? '1')));
  if (numbers.size > 1 || group.some(note => marks(note).filter(mark => mark.getAttribute('type') === 'start').length > 1)) throw new ScoreError('unsupported-musicxml', 'Nested tuplets require a group-aware rhythm edit.');
  const start = new Fraction(events[first]!.view.at), end = endOf(events[last]!);
  if (!(is(events[first]!, 'start') && is(events[last]!, 'stop'))) {
    const normal = Number(childText(template, 'normal-notes')), actual = Number(childText(template, 'actual-notes'));
    const unit = childText(template, 'normal-type') ?? childText(events[first]!.element, 'type');
    if (!unit || !Number.isSafeInteger(normal) || !Number.isSafeInteger(actual) || normal <= 0 || actual <= 0 || !end.sub(start).equals(durationBeats({ value: unit as WrittenDuration['value'], dots: childElements(template, 'normal-dot').length }).mul(normal))) {
      throw new ScoreError('unsupported-musicxml', 'This tuplet needs complete, unambiguous group boundaries before changing its rhythm.');
    }
  }
  return { start, end, template };
}
function ratioFor(tuplet: Change['tuplet']): Fraction {
  if (!tuplet) return new Fraction(1);
  const ratio = new Fraction(childText(tuplet.template, 'normal-notes')!).div(childText(tuplet.template, 'actual-notes')!);
  if (ratio.compare(0) <= 0) throw new ScoreError('unsupported-musicxml', 'This tuplet ratio is invalid.');
  return ratio;
}
function blankNote(document: Document, voice: string, staff: number): Element {
  const note = document.createElement('note'); note.setAttribute('id', newId()); appendElement(note, 'rest');
  appendElement(note, 'voice', voice); appendElement(note, 'staff', String(staff)); return note;
}
function continuation(source: Element): Element {
  const note = source.ownerDocument!.createElement('note'); note.setAttribute('id', newId());
  for (const name of ['cue', 'pitch', 'unpitched', 'rest', 'instrument', 'voice', 'time-modification', 'staff']) for (const value of childElements(source, name)) note.appendChild(cloneStructure(value));
  for (const container of childElements(source, 'notations')) for (const technical of childElements(container, 'technical')) {
    const positions = childElements(technical).filter(node => ['string', 'fret'].includes(node.localName!));
    if (positions.length) { const target = appendElement(child(note, 'notations') ?? appendElement(note, 'notations'), 'technical'); for (const node of positions) target.appendChild(cloneStructure(node)); }
  }
  return note;
}
function updateWritten(plan: PlannedNote, divisions: Fraction): void {
  const note = plan.element;
  (child(note, 'duration') ?? appendOrderedNoteChild(note, 'duration')).textContent = decimalText(plan.duration.mul(divisions));
  if (plan.written) {
    (child(note, 'type') ?? appendOrderedNoteChild(note, 'type')).textContent = plan.written.value;
    remove(note, 'dot'); for (let i = 0; i < plan.written.dots; i++) appendOrderedNoteChild(note, 'dot');
  }
  const rest = child(note, 'rest');
  if (rest) { rest.removeAttribute('measure'); if (plan.at.equals(plan.measure.start) && plan.duration.equals(plan.measure.span)) rest.setAttribute('measure', 'yes'); }
}
function migrateEnd(source: Element, destination: Element): void {
  if (source === destination) return;
  if (source.hasAttribute('release')) { destination.setAttribute('release', source.getAttribute('release')!); source.removeAttribute('release'); }
  for (const container of childElements(source, 'notations')) for (const mark of childElements(container)) {
    if (mark.getAttribute('type') === 'stop' && ['slur', 'slide', 'glissando', 'wavy-line'].includes(mark.localName!)) {
      (child(destination, 'notations') ?? appendOrderedNoteChild(destination, 'notations')).appendChild(mark);
    }
  }
}
function checkRemovable(note: Element): void {
  const allowed = new Set(['chord', 'pitch', 'rest', 'duration', 'tie', 'voice', 'type', 'dot', 'time-modification', 'staff', 'instrument', 'notations']);
  for (const element of childElements(note)) {
    if (element.namespaceURI !== note.namespaceURI || !allowed.has(element.localName!)) throw new ScoreError('unsupported-musicxml', 'An ending segment carries annotations that need an explicit destination before shortening.');
    if (element.localName === 'notations') for (const mark of childElements(element)) {
      if (mark.namespaceURI !== note.namespaceURI || !['tied', 'technical'].includes(mark.localName!)) throw new ScoreError('unsupported-musicxml', 'An ending segment carries annotations that need an explicit destination before shortening.');
      if (mark.localName === 'tied' && !['start', 'stop'].includes(mark.getAttribute('type') ?? '')) throw new ScoreError('unsupported-musicxml', 'An ending segment carries a tie annotation that needs an explicit destination.');
      if (mark.localName === 'technical' && childElements(mark).some(value => !['string', 'fret'].includes(value.localName!) || value.namespaceURI !== note.namespaceURI)) throw new ScoreError('unsupported-musicxml', 'An ending segment carries technical annotations that need an explicit destination.');
    }
  }
  for (let i = 0; i < note.attributes.length; i++) if (!['id', 'release', 'attack', 'default-x', 'default-y', 'relative-x', 'relative-y'].includes(note.attributes.item(i)!.name)) throw new ScoreError('unsupported-musicxml', 'An ending segment carries attributes that need an explicit destination before shortening.');
  checkDiscardedContent(note);
}

function checkDiscardedContent(note: Element): void {
  const pending: Node[] = [note];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.nodeType === 8 || node.nodeType === 7) throw new ScoreError('unsupported-musicxml', 'An ending segment carries a comment or processing instruction that needs an explicit destination.');
    if (node.nodeType === 1) {
      const element = node as Element;
      if (element.namespaceURI !== note.namespaceURI || Array.from({ length: element.attributes.length }, (_, i) => element.attributes.item(i)!).some(attribute => !!attribute.namespaceURI)) throw new ScoreError('unsupported-musicxml', 'An ending segment carries annotations that need an explicit destination before shortening.');
    }
    for (let nested = node.firstChild; nested; nested = nested.nextSibling) pending.push(nested);
  }
}

interface BeamGroup { partId: string; voice: string; number: string; members: { id: string; at: Fraction; end: Fraction }[] }
function beamGroups(notes: IndexedScoreNote[]): BeamGroup[] {
  const result: BeamGroup[] = [], open = new Map<string, BeamGroup>();
  for (const note of [...notes].sort((a, b) => new Fraction(a.view.at).compare(b.view.at))) {
    if (note.view.chord || note.view.grace) continue;
    for (const beam of childElements(note.element, 'beam')) {
      const number = beam.getAttribute('number') ?? '1', key = `${note.view.partId}:${note.view.voice}:${number}`, type = beam.textContent;
      let group = open.get(key);
      if (!group || type === 'begin') { group = { partId: note.view.partId, voice: note.view.voice, number, members: [] }; result.push(group); open.set(key, group); }
      group.members.push({ id: note.view.id, at: new Fraction(note.view.at), end: endOf(note) });
      if (type === 'end' || type?.includes('hook')) open.delete(key);
    }
  }
  return result;
}
function repairBeams(groups: BeamGroup[], plans: PlannedNote[], removed: Set<string>, notes: IndexedScoreNote[]): void {
  for (const group of [...groups].sort((a, b) => Number(a.number) - Number(b.number))) {
    if (!group.members.some(member => removed.has(member.id))) continue;
    const first = group.members[0]!.at, end = group.members.at(-1)!.end;
    const all = [...plans.filter(plan => plan.measure.partId === group.partId && plan.voice === group.voice).map(plan => ({ element: plan.element, at: plan.at, end: plan.at.add(plan.duration), value: plan.written?.value ?? childText(plan.element, 'type') })),
      ...notes.filter(note => !removed.has(note.view.id) && note.view.partId === group.partId && note.view.voice === group.voice && !note.view.chord && !note.view.grace).map(note => ({ element: note.element, at: new Fraction(note.view.at), end: endOf(note), value: childText(note.element, 'type') }))]
      .filter(note => note.at.compare(first) >= 0 && note.at.compare(end) < 0).sort((a, b) => a.at.compare(b.at) || b.end.compare(a.end));
    const events = all.filter((note, i) => i === 0 || !note.at.equals(all[i - 1]!.at));
    const prior = new Map<string, Element>();
    for (const note of all) for (const beam of childElements(note.element, 'beam')) if ((beam.getAttribute('number') ?? '1') === group.number) { prior.set(note.element.getAttribute('id')!, beam); note.element.removeChild(beam); }
    let run: typeof events = [];
    const emit = () => {
      if (run.length > 1) for (const [i, note] of run.entries()) {
        const beam = prior.get(note.element.getAttribute('id')!) ?? note.element.ownerDocument!.createElement('beam');
        beam.setAttribute('number', group.number);
        const type = i === 0 ? 'begin' : i === run.length - 1 ? 'end' : 'continue';
        const textNodes = Array.from({ length: beam.childNodes.length }, (_, n) => beam.childNodes.item(n)!).filter(node => node.nodeType === 3 || node.nodeType === 4);
        if (textNodes.length) { textNodes[0]!.nodeValue = type; for (const node of textNodes.slice(1)) beam.removeChild(node); }
        else beam.insertBefore(beam.ownerDocument!.createTextNode(type), beam.firstChild);
        note.element.replaceChild(beam, appendOrderedNoteChild(note.element, 'beam'));
      }
      else if (run.length === 1) {
        const note = run[0]!, hook = prior.get(note.element.getAttribute('id')!);
        const attached = Number(group.number) === 1 || childElements(note.element, 'beam').some(beam => Number(beam.getAttribute('number') ?? '1') === Number(group.number) - 1);
        if (attached && (hook?.textContent === 'forward hook' || hook?.textContent === 'backward hook')) note.element.replaceChild(hook, appendOrderedNoteChild(note.element, 'beam'));
      }
      run = [];
    };
    for (const note of events) {
      const supported = NOTE_VALUES.indexOf(note.value as WrittenDuration['value']) - NOTE_VALUES.indexOf('eighth') + 1;
      if (run.length && !run.at(-1)!.end.equals(note.at)) emit();
      if (supported >= Number(group.number) && (child(note.element, 'pitch') || child(note.element, 'unpitched'))) run.push(note); else emit();
    }
    emit();
    for (const beam of prior.values()) if (!beam.parentNode) checkDiscardedContent(beam);
  }
}

function requireStaff(measure: IndexedScoreMeasure, offset: Fraction, staff: number): void {
  if (staff > contextAt(measure, offset, staff).staffCount) throw new ScoreError('invalid-edit', 'Choose a staff that exists throughout the edited event.');
}
function requireStaffAcrossSpan(measures: IndexedScoreMeasure[], change: Pick<Change, 'partId' | 'staff' | 'start' | 'end'>): void {
  const parts = measures.filter(measure => measure.partId === change.partId);
  for (const measure of parts) {
    if (!overlaps(change.start, change.end, measure.start, measure.start.add(measure.span))) continue;
    const from = max(change.start, measure.start).sub(measure.start), to = min(change.end, measure.start.add(measure.span)).sub(measure.start);
    requireStaff(measure, from, change.staff);
    for (const context of measure.contexts) if (context.at.compare(from) > 0 && context.at.compare(to) < 0) requireStaff(measure, context.at, change.staff);
  }
  const last = parts.at(-1)!;
  if (change.end.compare(last.start.add(last.span)) > 0) requireStaff(last, last.span, change.staff);
}

export function applyRhythmEdit(document: Document, edit: RhythmEdit, sourcePeers?: (id: string) => readonly string[] | undefined): RhythmEffect {
  let index = indexMusicXml(document);
  let notes = [...index.notes.values()];
  const changes: Change[] = [], selected = new Set<string>();
  const lookup = (id: string) => { const note = index.notes.get(id); if (!note) throw new ScoreError('missing-note', 'The selected note is no longer in this score.'); return note; };
  if (edit.type === 'insert-event') {
    const position = edit.position;
    const offsetInput = rational(position.offset);
    if (!position.voice.trim() || !Number.isSafeInteger(position.staff) || position.staff < 1) throw new ScoreError('invalid-edit', 'Choose an existing measure, voice and staff.');
    let measure = index.measures.find(value => value.partId === position.partId && value.measureIndex === position.measureIndex), offset = offsetInput;
    const partMeasures = index.measures.filter(value => value.partId === position.partId), last = partMeasures.at(-1);
    if (last && ((!measure && position.measureIndex === partMeasures.length && offset.equals(0)) || measure === last && offset.equals(last.span))) {
      requireStaff(last, last.span, position.staff);
      appendMeasures(document, index, last.start.add(last.span).add(durationBeats(edit.duration)));
      index = indexMusicXml(document); notes = [...index.notes.values()];
      measure = index.measures.find(value => value.partId === position.partId && value.measureIndex === partMeasures.length); offset = new Fraction(0);
    } else if (measure && offset.equals(measure.span)) {
      measure = index.measures.find(value => value.partId === position.partId && value.measureIndex === position.measureIndex + 1); offset = new Fraction(0);
    }
    if (!measure || offset.compare(0) < 0 || offset.compare(measure.span) >= 0) throw new ScoreError('invalid-edit', 'Choose a beat inside the measure.');
    const start = measure.start.add(offset), tuplet = tupletAt(notes, position.partId, position.voice, start), ratio = ratioFor(tuplet);
    if (edit.content.kind === 'chord' && (!edit.content.notes.length || edit.content.notes.length > 128)) throw new ScoreError('invalid-edit', 'Choose one or more chord pitches.');
    changes.push({ originals: [], start, end: start.add(durationBeats(edit.duration).mul(ratio)), beforeEnd: start, written: edit.duration, partId: position.partId, voice: position.voice, staff: position.staff, kind: edit.content.kind === 'rest' ? 'rest' : 'pitched', input: edit.content, ratio, ...(tuplet ? { tuplet } : {}) });
  } else for (const id of edit.type === 'set-duration' ? edit.noteIds : [edit.noteId]) {
    if (selected.has(id)) continue;
    const source = lookup(id);
    if (source.view.grace || source.view.kind === 'unpitched') throw new ScoreError('unsupported-musicxml', 'Choose a pitched note or rest with measured duration.');
    const peers = source.view.kind === 'rest' ? [source] : sourcePeers?.(id)?.map(lookup) ?? tiedNotes(source, notes);
    peers.sort((a, b) => new Fraction(a.view.at).compare(b.view.at)); peers.forEach(note => selected.add(note.view.id));
    const root = peers[0]!, start = new Fraction(root.view.at), beforeEnd = endOf(peers.at(-1)!);
    const tuplet = tupletAt(notes, root.view.partId, root.view.voice, start), ratio = ratioFor(tuplet);
    const end = edit.type === 'set-duration' ? start.add(durationBeats(edit.duration).mul(ratio)) : beforeEnd;
    const split = edit.type === 'split-event' ? start.add(rational(edit.offset)) : undefined;
    if (split && (split.compare(start) <= 0 || split.compare(end) >= 0)) throw new ScoreError('invalid-edit', 'Choose a split point strictly inside the sustained event.');
    changes.push({ originals: peers, start, end, beforeEnd, ...(split ? { split } : {}), ...(edit.type === 'set-duration' ? { written: edit.duration } : {}), partId: root.view.partId, voice: root.view.voice, staff: root.view.staff, kind: root.view.kind as 'pitched' | 'rest', ratio, ...(tuplet ? { tuplet } : {}) });
  }
  if (!changes.length) throw new ScoreError('invalid-edit', 'Choose notes before changing their duration.');
  if (edit.type === 'insert-event') for (const change of changes) requireStaffAcrossSpan(index.measures, change);
  for (const change of changes) {
    if (change.tuplet && change.end.compare(change.tuplet.end) > 0) throw new ScoreError('unsupported-musicxml', 'Keep this duration inside its existing tuplet group.');
    const last = index.measures.filter(measure => measure.partId === change.partId).at(-1)!;
    if (change.end.compare(last.start.add(last.span)) > 0) {
      appendMeasures(document, index, change.end);
      index = indexMusicXml(document); notes = [...index.notes.values()];
    }
    for (const other of notes) if (other.view.partId === change.partId && other.view.voice === change.voice && child(other.element, 'time-modification') && overlaps(change.start, change.end, new Fraction(other.view.at), endOf(other))) {
      const group = tupletAt(notes, other.view.partId, other.view.voice, new Fraction(other.view.at));
      if (!change.tuplet || !group || !group.start.equals(change.tuplet.start) || !group.end.equals(change.tuplet.end)) throw new ScoreError('unsupported-musicxml', 'Keep this input inside one existing tuplet group.');
    }
    const originalGroups = new Set(change.originals.map(note => note.chordLeaderId));
    for (const other of notes) {
      if (other.view.partId !== change.partId || other.view.voice !== change.voice || other.view.kind === 'rest' || selected.has(other.view.id) || originalGroups.has(other.chordLeaderId)) continue;
      if (overlaps(change.start, change.end, new Fraction(other.view.at), endOf(other))) throw new ScoreError('invalid-edit', 'The new duration overlaps another event in this voice.');
    }
  }
  for (let i = 0; i < changes.length; i++) for (let j = i + 1; j < changes.length; j++) {
    const a = changes[i]!, b = changes[j]!;
    if (a.partId === b.partId && a.voice === b.voice && overlaps(a.start, a.end, b.start, b.end) && !(a.kind === 'pitched' && b.kind === 'pitched' && a.originals[0]?.chordLeaderId === b.originals[0]?.chordLeaderId)) throw new ScoreError('invalid-edit', 'The selected durations overlap in this voice.');
  }
  const affectedMeasures = index.measures.filter(measure => changes.some(change => change.partId === measure.partId && overlaps(change.start, max(change.end, change.beforeEnd), measure.start, measure.start.add(measure.span))));
  const required = changes.flatMap(change => [change.start, change.end, change.beforeEnd, change.split ?? change.start]);
  const common = affectedMeasures.reduce((divisions, measure) => {
    const value = divisions.lcm(measureDivisions(measure, required));
    if (value.n.toString().length > 128) throw new ScoreError('invalid-edit', 'The edit exceeds the exact rhythm arithmetic budget.');
    return value;
  }, new Fraction(1));
  for (const measure of affectedMeasures) normalizeMeasureDivisions(measure, common);
  for (const measure of affectedMeasures) {
    const next = index.measures.find(value => value.partId === measure.partId && value.measureIndex === measure.measureIndex + 1);
    if (next && !affectedMeasures.includes(next)) restoreInheritedDivisions(next);
  }
  index = indexMusicXml(document);
  const originalBeams = beamGroups(notes);
  const discarded: Element[] = [];
  const tupletMarks = notes.flatMap(note => childElements(note.element, 'notations').flatMap(container => childElements(container, 'tuplet').map(mark => ({ note, mark, at: mark.getAttribute('type') === 'stop' ? endOf(note) : new Fraction(note.view.at) }))));
  const removed = new Set<string>(), plans: PlannedNote[] = [], effects: SustainEffect[] = [], selection: string[] = [];
  const touched = new Set<IndexedScoreMeasure>();
  let segmentWork = 0;
  const makePlans = (change: Change, start: Fraction, end: Fraction, originals: IndexedScoreNote[], template: Element, group: string, explicit = change.written): PlannedNote[] => {
    const output: PlannedNote[] = [], preserved = new Set<string>();
    const initialMeasure = index.measures.find(measure => measure.partId === change.partId && change.start.compare(measure.start) >= 0 && change.start.compare(measure.start.add(measure.span)) < 0)!;
    const initialContext = contextAt(initialMeasure, change.start.sub(initialMeasure.start), change.staff);
    const pitchElement = child(template, 'pitch'), soundingPitch = pitchElement ? pitchToMidi(readPitch(pitchElement)) + initialContext.transpose : undefined;
    const technical = childElements(template, 'notations').flatMap(node => childElements(node, 'technical'));
    const stringText = technical.flatMap(node => childElements(node, 'string'))[0]?.textContent;
    const tabString = stringText ? Number(stringText) : undefined;
    for (const measure of index.measures.filter(value => value.partId === change.partId && overlaps(start, end, value.start, value.start.add(value.span)))) {
      touched.add(measure);
      const from = max(start, measure.start), to = min(end, measure.start.add(measure.span));
      const boundaries = [from, to, ...originals.map(note => new Fraction(note.view.at)).filter(at => at.compare(from) > 0 && at.compare(to) < 0),
        ...measure.contexts.map(context => measure.start.add(context.at)).filter(at => at.compare(from) > 0 && at.compare(to) < 0),
        ...(change.split && change.split.compare(from) > 0 && change.split.compare(to) < 0 ? [change.split] : [])].sort((a, b) => a.compare(b)).filter((value, i, values) => i === 0 || !value.equals(values[i - 1]!));
      for (let i = 0; i + 1 < boundaries.length; i++) {
        const left = boundaries[i]!, right = boundaries[i + 1]!;
        const spelling = explicit && left.equals(start) && right.equals(end) && durationBeats(explicit).mul(change.ratio).equals(end.sub(start))
          ? [{ at: left.sub(measure.start), beats: right.sub(left), ...explicit }]
          : spellDuration(left.sub(measure.start), right.sub(measure.start), measure.meterGroups, change.ratio);
        for (const value of spelling) {
          if (++segmentWork > 4096) throw new ScoreError('invalid-edit', 'The edit creates too many written rhythm segments.');
          const at = measure.start.add(value.at), existing = originals.find(note => new Fraction(note.view.at).equals(at) && !preserved.has(note.view.id));
          const element = existing?.element ?? continuation(template), staff = existing?.view.staff ?? change.staff;
          requireStaffAcrossSpan([measure], { partId: measure.partId, staff, start: at, end: at.add(value.beats) });
          if (existing) preserved.add(existing.view.id);
          if (!output.length && originals.length && !existing) throw new ScoreError('invalid-edit', 'The root segment must retain its score identity.');
          remove(element, 'chord');
          if (change.tuplet && !child(element, 'time-modification')) element.replaceChild(cloneStructure(change.tuplet.template), appendOrderedNoteChild(element, 'time-modification'));
          const context = contextAt(measure, at.sub(measure.start), staff);
          if (soundingPitch !== undefined) {
            if (context.transpose !== initialContext.transpose) setPitch(element, midiToPitch(soundingPitch - context.transpose));
            if (tabString !== undefined) {
              const open = context.tuning?.[tabString - 1];
              if (open === undefined || !Number.isInteger(soundingPitch - open) || soundingPitch < open) throw new ScoreError('invalid-edit', 'The sustained pitch needs a playable string in every measure.');
              setTab(element, tabString, soundingPitch - open);
            }
          }
          output.push({ element, measure, at, duration: value.beats, written: { value: value.value, dots: value.dots }, group: existing?.chordLeaderId ?? group, voice: change.voice, leader: existing ? !existing.view.chord : true, ...(existing ? { anchor: existing.element } : {}) });
        }
      }
    }
    if (!output.length) return output;
    for (const original of originals) if (!preserved.has(original.view.id)) {
      migrateEnd(original.element, output.at(-1)!.element); discarded.push(original.element); removed.add(original.view.id);
    }
    migrateEnd(originals.at(-1)?.element ?? template, output.at(-1)!.element);
    const tieNumber = originals.flatMap(note => childElements(note.element, 'notations').flatMap(container => childElements(container, 'tied'))).find(mark => ['start', 'stop'].includes(mark.getAttribute('type') ?? ''))?.getAttribute('number');
    for (const [i, plan] of output.entries()) {
      if (!child(plan.element, 'pitch')) continue;
      const sound = childElements(plan.element, 'tie'), visual = childElements(plan.element, 'notations').flatMap(container => childElements(container, 'tied'));
      const types = [...(i > 0 ? ['stop'] : []), ...(i + 1 < output.length ? ['start'] : [])];
      for (const node of [...sound, ...visual]) if (['start', 'stop'].includes(node.getAttribute('type') ?? '') && !types.includes(node.getAttribute('type') ?? '')) node.parentNode!.removeChild(node);
      for (const type of types) {
        if (!sound.some(node => node.parentNode && node.getAttribute('type') === type)) appendOrderedNoteChild(plan.element, 'tie').setAttribute('type', type);
        if (!visual.some(node => node.parentNode && node.getAttribute('type') === type)) {
          const mark = appendElement(child(plan.element, 'notations') ?? appendOrderedNoteChild(plan.element, 'notations'), 'tied'); mark.setAttribute('type', type);
          const neighbour = output[i + (type === 'start' ? 1 : -1)];
          const number = neighbour && childElements(neighbour.element, 'notations').flatMap(container => childElements(container, 'tied')).find(mark => mark.getAttribute('type') === (type === 'start' ? 'stop' : 'start'))?.getAttribute('number');
          if (number ?? tieNumber) mark.setAttribute('number', (number ?? tieNumber)!);
        }
      }
    }
    return output;
  };
  for (const change of changes) {
    const members = change.input?.kind === 'chord' ? change.input.notes : [undefined];
    const group = change.originals[0]?.chordLeaderId ?? newId();
    const occupied = new Set<number>(), pitches = new Set<number>();
    for (const input of members) {
      const measure = index.measures.find(value => value.partId === change.partId && change.start.compare(value.start) >= 0 && change.start.compare(value.start.add(value.span)) < 0)!;
      const template = change.originals[0]?.element ?? blankNote(document, change.voice, change.staff);
      if (input) {
        const context = contextAt(measure, change.start.sub(measure.start), change.staff);
        let pitch = input.kind === 'pitched' ? pitchToMidi(input.pitch) + context.transpose : (context.tuning?.[input.string - 1] ?? NaN) + input.fret;
        if (!Number.isFinite(pitch)) throw new ScoreError('invalid-edit', 'Set the string tuning before entering a TAB note.');
        if (pitches.has(pitch)) throw new ScoreError('invalid-edit', 'Choose distinct sounding pitches for this chord.'); pitches.add(pitch);
        setPitch(template, input.kind === 'pitched' ? input.pitch : midiToPitch(pitch - context.transpose));
        if (input.kind === 'tab' || context.clef === 'TAB') {
          const positions = (context.tuning ?? []).flatMap((open, i) => open !== undefined && Number.isInteger(pitch - open) && pitch >= open && !occupied.has(i + 1) && !notes.some(note => note.view.partId === change.partId && note.view.staff === change.staff && note.view.kind === 'pitched' && note.view.tab?.string === i + 1 && overlaps(change.start, change.end, new Fraction(note.view.at), endOf(note))) ? [{ string: i + 1, fret: pitch - open }] : []);
          const position = input.kind === 'tab' ? positions.find(position => position.string === input.string && position.fret === input.fret) : positions.sort((a, b) => a.fret - b.fret || a.string - b.string)[0];
          if (!position) throw new ScoreError('invalid-edit', 'Choose playable, distinct strings for this chord.');
          occupied.add(position.string); setTab(template, position.string, position.fret);
        }
      }
      const generated = makePlans(change, change.start, change.end, change.originals, template, group);
      // A newly input event uses its allocated root identity, while continuations allocate their own.
      if (!change.originals.length && generated.length) generated[0]!.element.setAttribute('id', template.getAttribute('id')!);
      plans.push(...generated); selection.push(...generated.map(plan => plan.element.getAttribute('id')!));
      if (change.kind === 'pitched') effects.push({ previousSegmentIds: change.originals.map(note => note.view.id), segmentIds: generated.map(plan => plan.element.getAttribute('id')!), ...(change.originals.length ? { before: { start: change.start.toFraction(), end: change.beforeEnd.toFraction() } } : {}), after: { start: change.start.toFraction(), end: change.end.toFraction() } });
    }
    for (const note of change.originals) { removed.add(note.view.id); touched.add(index.measures.find(measure => measure.partId === note.view.partId && measure.measureIndex === note.view.measureIndex)!); }
  }
  // Consume only intersecting rests. Their unconsumed intervals keep independent selectable identities.
  for (const rest of notes.filter(note => note.view.kind === 'rest' && !selected.has(note.view.id))) {
    const cuts = changes.filter(change => change.partId === rest.view.partId && change.voice === rest.view.voice && overlaps(change.start, change.end, new Fraction(rest.view.at), endOf(rest)));
    if (!cuts.length) continue;
    let intervals = [[new Fraction(rest.view.at), endOf(rest)]];
    for (const cut of cuts) intervals = intervals.flatMap(([start, end]) => !overlaps(start!, end!, cut.start, cut.end) ? [[start!, end!]] : [[start!, min(end!, cut.start)], [max(start!, cut.end), end!]].filter(([a, b]) => a!.compare(b!) < 0));
    const change: Change = { ...cuts[0]!, originals: [rest], start: new Fraction(rest.view.at), end: endOf(rest), kind: 'rest', staff: rest.view.staff, written: undefined };
    let originalAvailable = true;
    for (const [start, end] of intervals) {
      const original = originalAvailable && start!.equals(rest.view.at) ? [rest] : [];
      const generated = makePlans(change, start!, end!, original, rest.element, newId(), undefined); plans.push(...generated); originalAvailable = false;
    }
    if (!intervals.some(([start]) => start!.equals(rest.view.at))) discarded.push(rest.element);
    removed.add(rest.view.id); touched.add(index.measures.find(measure => measure.partId === rest.view.partId && measure.measureIndex === rest.view.measureIndex)!);
  }
  // Materialize the edited voice's remaining silence, including gaps represented only by cursor movements.
  for (const measure of [...touched]) {
    const voiceChanges = new Map(changes.filter(change => change.partId === measure.partId && overlaps(change.start, max(change.end, change.beforeEnd), measure.start, measure.start.add(measure.span))).map(change => [change.voice, change]));
    for (const change of voiceChanges.values()) {
      let gaps = [[measure.start, measure.start.add(measure.span)]];
      const occupants = [...notes.filter(note => !removed.has(note.view.id) && note.view.partId === change.partId && note.view.voice === change.voice).map(note => [new Fraction(note.view.at), endOf(note)]), ...plans.filter(plan => plan.measure.partId === change.partId && plan.voice === change.voice).map(plan => [plan.at, plan.at.add(plan.duration)])];
      for (const [left, right] of occupants) gaps = gaps.flatMap(([start, end]) => !overlaps(start!, end!, left!, right!) ? [[start!, end!]] : [[start!, min(end!, left!)], [max(start!, right!), end!]].filter(([a, b]) => a!.compare(b!) < 0));
      const availableGaps = gaps.flatMap(([start, end]) => {
        const boundaries = [start!, ...measure.contexts.map(context => measure.start.add(context.at)).filter(at => at.compare(start!) > 0 && at.compare(end!) < 0), end!]
          .sort((a, b) => a.compare(b)).filter((at, i, values) => i === 0 || !at.equals(values[i - 1]!));
        return boundaries.slice(0, -1).flatMap((at, i) => change.staff <= contextAt(measure, at.sub(measure.start), change.staff).staffCount ? [[at, boundaries[i + 1]!]] : []);
      });
      for (const [start, end] of availableGaps) {
        const tuplet = tupletAt(notes, change.partId, change.voice, start!);
        const context: Change = { originals: [], kind: 'rest', start: start!, end: end!, beforeEnd: end!, partId: change.partId, voice: change.voice, staff: change.staff, ratio: ratioFor(tuplet), ...(tuplet ? { tuplet } : {}) };
        plans.push(...makePlans(context, start!, end!, [], blankNote(document, change.voice, change.staff), newId(), undefined));
      }
    }
  }
  // A changed member shares the original chord's carrier; retain the other members and promote the longest.
  const groups = new Set(notes.filter(note => removed.has(note.view.id)).map(note => note.chordLeaderId));
  for (const note of notes) if (!removed.has(note.view.id) && groups.has(note.chordLeaderId)) {
    const measure = index.measures.find(measure => measure.partId === note.view.partId && measure.measureIndex === note.view.measureIndex)!;
    plans.push({ element: note.element, measure, at: new Fraction(note.view.at), duration: new Fraction(note.view.duration), group: note.chordLeaderId, voice: note.view.voice, leader: !note.view.chord, anchor: note.element }); removed.add(note.view.id); touched.add(measure);
  }
  const stringIntervals = plans.flatMap(plan => {
    if (!child(plan.element, 'pitch')) return [];
    const string = childElements(plan.element, 'notations').flatMap(node => childElements(node, 'technical')).flatMap(node => childElements(node, 'string'))[0]?.textContent;
    return string ? [{ partId: plan.measure.partId, staff: Number(childText(plan.element, 'staff') ?? '1'), string: Number(string), start: plan.at, end: plan.at.add(plan.duration) }] : [];
  });
  const unchangedStrings = notes.filter(note => !removed.has(note.view.id) && note.view.tab && note.view.kind === 'pitched').map(note => ({ partId: note.view.partId, staff: note.view.staff, string: note.view.tab!.string, start: new Fraction(note.view.at), end: endOf(note) }));
  for (let i = 0; i < stringIntervals.length; i++) {
    const current = stringIntervals[i]!;
    for (const other of [...unchangedStrings, ...stringIntervals.slice(i + 1)]) if (current.partId === other.partId && current.staff === other.staff && current.string === other.string && overlaps(current.start, current.end, other.start, other.end)) throw new ScoreError('invalid-edit', 'This string is already occupied during the edited event.');
  }
  for (const { note, mark, at } of tupletMarks) {
    if (!removed.has(note.view.id)) continue;
    const target = plans.find(plan => plan.measure.partId === note.view.partId && plan.voice === note.view.voice &&
      (mark.getAttribute('type') === 'stop' ? plan.at.add(plan.duration).equals(at) : plan.at.equals(at)));
    if (!target) throw new ScoreError('unsupported-musicxml', 'This edit requires a tuplet boundary at its original beat.');
    if (mark.parentNode !== child(target.element, 'notations')) (child(target.element, 'notations') ?? appendOrderedNoteChild(target.element, 'notations')).appendChild(mark);
  }
  repairBeams(originalBeams, plans, removed, notes);
  for (const element of discarded) checkRemovable(element);
  for (const measure of touched) rewriteMeasure(measure, plans.filter(plan => plan.measure === measure), removed, common, notes);
  const after = indexMusicXml(document);
  const last = changes.at(-1)!;
  const cursorMeasure = after.measures.find(measure => measure.partId === last.partId && last.end.compare(measure.start) >= 0 && last.end.compare(measure.start.add(measure.span)) < 0);
  const cursor = { partId: last.partId, measureIndex: cursorMeasure?.measureIndex ?? after.view.parts.find(part => part.id === last.partId)!.measures.length, offset: cursorMeasure ? last.end.sub(cursorMeasure.start).toFraction() : '0', voice: last.voice, staff: last.staff };
  return { removedNoteIds: [...removed].filter(id => !after.notes.has(id)), sustains: effects, selection, ...(cursor ? { cursor } : {}) };
}

function rewriteMeasure(measure: IndexedScoreMeasure, plans: PlannedNote[], removed: Set<string>, divisions: Fraction, originals: IndexedScoreNote[]): void {
  const buckets = new Map<string, PlannedNote[]>();
  for (const plan of plans) { const key = `${plan.group}:${plan.at.toFraction()}`; const values = buckets.get(key) ?? []; values.push(plan); buckets.set(key, values); }
  const anchored = new Map<Node, PlannedNote[][]>(), trailing: PlannedNote[][] = [];
  for (const group of buckets.values()) {
    const ordered = [...group].sort((a, b) => b.duration.compare(a.duration) || Number(b.leader) - Number(a.leader));
    const carrier = group.find(plan => plan.anchor && measure.entries.some(entry => entry.node === plan.anchor));
    const following = originals.filter(note => note.view.partId === measure.partId && note.view.measureIndex === measure.measureIndex && note.view.voice === group[0]!.voice && !note.view.chord && new Fraction(note.view.at).compare(group[0]!.at) >= 0).sort((a, b) => new Fraction(a.view.at).compare(b.view.at))[0]?.element;
    const anchor = carrier?.anchor ?? following;
    if (anchor) { const list = anchored.get(anchor) ?? []; list.push(ordered); anchored.set(anchor, list); } else trailing.push(ordered);
    const priorLeader = group.find(plan => plan.leader);
    if (priorLeader && priorLeader !== ordered[0]) transferRhythmMarks(priorLeader.element, ordered[0]!.element);
  }
  const retained = [...measure.entries];
  // The leading divisions declaration may have been added during normalization.
  const addedAttributes = childElements(measure.element).filter(node => !retained.some(entry => entry.node === node));
  while (measure.element.firstChild) measure.element.removeChild(measure.element.firstChild);
  for (const node of addedAttributes) measure.element.appendChild(node);
  let cursor = new Fraction(0);
  const emit = (group: PlannedNote[]) => {
    const at = group[0]!.at.sub(measure.start); movement(measure.element, null, cursor, at, divisions);
    for (const [i, plan] of group.entries()) {
      remove(plan.element, 'chord'); if (i) appendOrderedNoteChild(plan.element, 'chord'); updateWritten(plan, divisions); measure.element.appendChild(plan.element);
    }
    cursor = at.add(group[0]!.duration);
  };
  let appended = false;
  for (const entry of retained) {
    if (entry.node.nodeType === 1 && (entry.node as Element).localName === 'barline' && (entry.node as Element).getAttribute('location') !== 'left' && !appended) {
      trailing.sort((a, b) => a[0]!.at.compare(b[0]!.at)).forEach(emit); appended = true;
    }
    for (const group of (anchored.get(entry.node) ?? []).sort((a, b) => a[0]!.at.compare(b[0]!.at))) emit(group);
    if (entry.node.nodeType === 1 && (entry.node as Element).localName === 'note' && removed.has((entry.node as Element).getAttribute('id')!)) continue;
    movement(measure.element, null, cursor, entry.before, divisions); measure.element.appendChild(entry.node); cursor = entry.after;
  }
  if (!appended) trailing.sort((a, b) => a[0]!.at.compare(b[0]!.at)).forEach(emit);
  const right = childElements(measure.element, 'barline').find(node => (node.getAttribute('location') ?? 'right') === 'right');
  movement(measure.element, right ?? null, cursor, measure.span, divisions);
}

function appendMeasures(document: Document, index: ReturnType<typeof indexMusicXml>, targetEnd: Fraction): void {
  const ends = index.view.parts.map(part => index.measures.filter(measure => measure.partId === part.id).at(-1)!);
  const end = ends[0]!.start.add(ends[0]!.span);
  if (ends.some(measure => !measure.start.add(measure.span).equals(end) || !measure.meterGroups || measure.element.getAttribute('non-controlling') === 'yes' || childElements(measure.element, 'barline').some(node => child(node, 'repeat') || child(node, 'ending')))) throw new ScoreError('unsupported-musicxml', 'Extending this score requires explicit aligned measures and repeat boundaries.');
  const spans = ends.map(measure => measure.meterGroups!.reduce((sum, group) => sum.add(new Fraction(group.beats * 4, group.beatType)), new Fraction(0)));
  if (spans.some(span => !span.equals(spans[0]!) || span.compare(0) <= 0)) throw new ScoreError('unsupported-musicxml', 'Extending parts with different measure lengths requires a structure edit.');
  const count = targetEnd.sub(end).div(spans[0]!).ceil().valueOf();
  if (!Number.isSafeInteger(count) || count > 4096) throw new ScoreError('invalid-edit', 'The edit creates too many measures.');
  for (const [p, last] of ends.entries()) {
    const parent = last.element.parentNode as Element;
    const final = childElements(last.element, 'barline').find(node => (node.getAttribute('location') ?? 'right') === 'right' && childText(node, 'bar-style') === 'light-heavy');
    let destination = last.element;
    for (let i = 0; i < count; i++) {
      destination = appendElement(parent, 'measure'); destination.setAttribute('number', String(last.measureIndex + i + 2));
      const divisions = new Fraction(spans[p]!.d); setInitialDivisions(destination, divisions);
      if (contextAt(last, last.span, 1).staffCount > 0) {
        const rest = blankNote(document, '1', 1); child(rest, 'rest')!.setAttribute('measure', 'yes');
        appendOrderedNoteChild(rest, 'duration').textContent = decimalText(spans[p]!.mul(divisions)); destination.appendChild(rest);
      } else movement(destination, null, new Fraction(0), spans[p]!, divisions);
    }
    if (final) destination.appendChild(final);
  }
}
