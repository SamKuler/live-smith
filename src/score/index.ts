import { scoreTitle } from './document-info.js';
import { percussionInstruments, readPercussionInput } from './percussion.js';
import { readMeterGroups, indexDeclarations, type IndexedDeclaration } from './declaration-index.js';
import { indexAnnotations, type AnnotationIndex } from './annotation-index.js';
import Fraction from 'fraction.js';
import { primaryTime } from './measure-declarations.js';
import type { Document, Element, Node } from '@xmldom/xmldom';
import { child, childElements, childText, directText, parseMusicXml } from './xml.js';
import { ScoreError, SCORE_ARTICULATIONS, type ScoreDocumentView, type ScoreIndex, type ScoreMeter, type ScoreNote, type WrittenPitch } from './types.js';
import { notationChildren } from './notations.js';
import { uiMessage } from '../i18n/ui-message.js';
import { alternatePlaybackRole, DEFAULT_OSSIA_SIZE, SCORE_STAFF_ROLES, type ScoreStaffRole } from './staff-role-types.js';
import { readStaffCapo, resetsStaffTuning } from './staff-tuning.js';
import { pitchToMidi, shiftedPitch, soundingPitchFraction } from './pitch-arithmetic.js';

import { readPartRange } from './part-range.js';
import { pitchedInstrumentChoices, readPitchedInstrument } from './pitched-input-instrument.js';
import { instrumentRangeClassifier } from './instrument-range.js';
export { midiToPitch, pitchToMidi, soundingPitchFraction } from './pitch-arithmetic.js';
export { GUITAR_OPEN_PITCHES as STANDARD_GUITAR_TUNING } from './guitar.js';
/** Projected setup can include inherited declarations with no editable source node. */
export function indexScoreView(score: Pick<ScoreDocumentView, 'xml' | 'rangeStatusOverrides' | 'generatedSymbolIds'>, projected = false) {
  const index = indexMusicXml(parseMusicXml(score.xml, projected ? true : undefined));
  if (score.generatedSymbolIds?.length) {
    const generated = new Set(score.generatedSymbolIds);
    for (const { view } of [...index.annotations.annotations, ...index.annotations.endpoints]) {
      if (generated.has(view.id) || 'endpoints' in view && view.endpoints.some(endpoint => generated.has(endpoint.id))) {
        view.generated = true;
        view.editableFields = [];
      }
    }
  }
  if (score.rangeStatusOverrides) for (const [id, status] of Object.entries(score.rangeStatusOverrides)) {
    const note = index.notes.get(id);
    if (note) note.view.rangeStatus = status;
  }
  return index;
}

/** A native score title takes precedence over the names of the parts being presented. */
export function scoreSourceTitle(title: string, parts: readonly { name: string }[]): string {
  return title.trim() || parts.map(part => part.name.trim()).filter(Boolean).join(' / ');
}

export interface IndexedScoreNote {
  partDeclaration: Element;
  view: ScoreNote;
  element: Element;
  alternate: boolean;
  unsupportedPlayback?: 'doubling' | 'repeat';
  tuning: readonly (number | undefined)[] | undefined;
  transpose: number;
  transposeDiatonic?: number;
  clef: string | undefined;
  divisions: string;
  chordLeaderId: string;
  declaredString?: number;
}

/** Use the native pitch when engraving rounded the visible note's spelling. */
export function soundingPitchInView(note: IndexedScoreNote, overrides?: ScoreDocumentView['soundingPitchOverrides']): Fraction | undefined {
  if (!note.view.pitch) return;
  const original = overrides?.[note.view.id];
  return typeof original === 'string' ? new Fraction(original) : soundingPitchFraction(note.view.pitch, note.transpose);
}

export interface ScoreStreamAnchor { node: Node; before: Fraction; after: Fraction; divisions: Fraction }
export interface InstrumentTransposition { chromatic: number; diatonic?: number; doubling?:Element }
export interface PartTransposition { element:Element; interval: InstrumentTransposition; clef?: Element }
type OpenStrings = readonly (number | undefined)[];

export interface StaffSetup {
  readonly role: ScoreStaffRole | null;
  readonly size?: number;
  readonly normalSize?: Element;
  readonly ossiaSize?: Element;
  readonly raw: OpenStrings;
  readonly pitches?: readonly (WrittenPitch | undefined)[];
  readonly capoDeclared?: boolean;
  readonly capo: number | null;
  readonly effective: OpenStrings;
}
export interface ScoreAttributeContext {
  at: Fraction; staffCount: number; staffSetups: ReadonlyMap<number, StaffSetup>; transpositions: Map<number, InstrumentTransposition>; partTranspositions: Map<number, PartTransposition>; keys: Map<number, Element>; clefs: Map<number, Element>;
}
export interface IndexedScoreMeasure {
  partId: string; measureIndex: number; element: Element; start: Fraction; span: Fraction;
  meterGroups: ScoreMeter[] | null; entries: ScoreStreamAnchor[]; contexts: ScoreAttributeContext[]; divisions: Fraction;
}
export function contextAt(measure: IndexedScoreMeasure, offset: Fraction, staff: number) {
  const context = measure.contexts.filter(value => value.at.compare(offset) <= 0).at(-1)!;
  const transpose = context.transpositions.get(staff) ?? context.transpositions.get(0);
  const setup = context.staffSetups.get(staff);
  return { alternate: !!alternatePlaybackRole(setup?.role), role: setup?.role, doubling:transpose?.doubling, key: context.keys.get(staff) ?? context.keys.get(0), partTranspose: context.partTranspositions.get(staff) ?? context.partTranspositions.get(0), staffCount: context.staffCount, tuning: setup?.effective, transpose: transpose?.chromatic ?? 0, transposeDiatonic: transpose?.diatonic ?? (!transpose || transpose.chromatic === 0 ? 0 : undefined), clefElement:context.clefs.get(staff), clef: context.clefs.has(staff)?childText(context.clefs.get(staff)!,'sign'):undefined };
}

function decimal(value: string | undefined, label: string): Fraction {
  if (value === undefined || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(value.trim()) || !Number.isFinite(Number(value))) {
    throw new ScoreError('invalid-musicxml', uiMessage('MusicXML {label} must be a finite decimal.', { label: uiMessage(label) }));
  }
  return new Fraction(value.trim());
}
function positive(value: string | undefined, label: string): Fraction {
  const result = decimal(value, label);
  if (result.compare(0) <= 0) throw new ScoreError('invalid-musicxml', uiMessage('MusicXML {label} must be positive.', { label: uiMessage(label) }));
  return result;
}
function integer(value: string | undefined, fallback: number, label: string, minimum = 1): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) throw new ScoreError('invalid-musicxml', uiMessage('MusicXML {label} is invalid.', { label: uiMessage(label) }));
  return parsed;
}

export function readPitch(element: Element, prefix = ''): WrittenPitch {
  const step = childText(element, `${prefix}step`), octave = Number(childText(element, `${prefix}octave`));
  const alterText = childText(element, `${prefix}alter`);
  const pitch = { step: step as WrittenPitch['step'], octave,
    ...(alterText === undefined ? {} : { alter: decimal(alterText, 'pitch alteration').valueOf() }) };
  pitchToMidi(pitch); return pitch;
}

export function readTransposition(element: Element): InstrumentTransposition {
  const chromatic = decimal(childText(element, 'chromatic'), 'chromatic transposition');
  const octave = decimal(childText(element, 'octave-change') ?? '0', 'octave transposition');
  if (octave.d !== 1n) throw new ScoreError('invalid-musicxml', 'MusicXML octave transposition must be an integer.');
  const diatonic = childText(element, 'diatonic');
  const doubling=child(element,'double');
  return { ...(doubling?{doubling}:{}), chromatic: chromatic.add(octave.mul(12)).valueOf(), ...(diatonic === undefined && !chromatic.equals(0) ? {} :
    { diatonic: integer(diatonic, 0, 'diatonic transposition', Number.MIN_SAFE_INTEGER) + octave.valueOf() * 7 }) };
}
export function staffRoleAfter(details: Element, previous: ScoreStaffRole | null = 'regular'): ScoreStaffRole | null {
  const roles = childElements(details, 'staff-type').map(role => directText(role).replace(/^[ \t\r\n]+|[ \t\r\n]+$/gu, ''));
  return roles.length ? SCORE_STAFF_ROLES.find(value => roles.every(declared => declared === value)) ?? null : previous;
}
export function staffSetupAfter(details: Element, prior?: StaffSetup, snapshot?: OpenStrings): StaffSetup {
  const lines = integer(childText(details, 'staff-lines'), prior?.raw.length ?? 5, 'staff lines');
  const role = staffRoleAfter(details, prior?.role);
  const field = child(details, 'staff-size');
  const normalSize = role === 'ossia' ? prior?.normalSize : field ?? prior?.normalSize;
  const ossiaSize = role === 'ossia' ? field ?? prior?.ossiaSize : undefined;
  const activeSize = role === 'ossia' ? ossiaSize : normalSize;
  const size = activeSize ? Number(directText(activeSize)) : role === 'ossia' ? DEFAULT_OSSIA_SIZE : undefined;
  const appearance = { role, ...(normalSize && { normalSize }), ...(ossiaSize && { ossiaSize }),
    ...(size && size > 0 && Number.isFinite(size) ? { size } : {}) };
  if (snapshot) {
    return { ...appearance, raw: snapshot, capo: 0, effective: snapshot };
  }
  const inherit = prior?.raw.length === lines && !resetsStaffTuning(details);
  const raw: (number | undefined)[] = inherit ? [...prior.raw] : Array.from({length:lines});
  const pitches: (WrittenPitch | undefined)[] = inherit && prior.pitches ? [...prior.pitches] : Array.from({length:lines});
  const assigned = new Set<number>();
  for (const tuning of childElements(details, 'staff-tuning')) {
    const line = integer(tuning.getAttribute('line') ?? undefined, 1, 'tuning line');
    if (line > lines || assigned.has(line)) throw new ScoreError('invalid-musicxml', 'MusicXML tuning lines must be distinct and within the staff.');
    assigned.add(line);
    const pitch = readPitch(tuning, 'tuning-');
    raw[lines - line] = pitchToMidi(pitch);
    pitches[lines - line] = pitch;
  }
  const declaredCapo = readStaffCapo(details);
  const capo = declaredCapo === undefined ? (prior ? prior.capo : 0) : declaredCapo;
  const effective = Object.freeze(capo === 0 ? raw : raw.map(open =>
    open === undefined || capo === null ? undefined : shiftedPitch(open, capo),
  ));
  return { ...appearance, raw, pitches, capoDeclared: declaredCapo !== undefined || !!prior?.capoDeclared, capo, effective };
}

function applyStaffAttributes(
  entry: Element,
  staffSetups: Map<number, StaffSetup>,
  transpositions: Map<number, InstrumentTransposition>,
  partTranspositions: Map<number, PartTransposition>,
  keys: Map<number, Element>,
  clefs: Map<number, Element>,
  tuningSnapshots: ReadonlyMap<Element, OpenStrings> | undefined,
): void {
  for (const clef of childElements(entry, 'clef')) {
    if (clef.getAttribute('additional') === 'yes') continue;
    const staff = integer(clef.getAttribute('number') ?? undefined, 1, 'clef staff');
    clefs.set(staff,clef);
  }
  for (const transpose of childElements(entry, 'transpose')) {
    const staff = integer(transpose.getAttribute('number') ?? undefined, 0, 'transpose staff');
    if (staff === 0) transpositions.clear();
    transpositions.set(staff, readTransposition(transpose));
  }
  for (const element of childElements(entry, 'for-part')) {
    const transpose = child(element, 'part-transpose');
    if (!transpose) throw new ScoreError('invalid-musicxml', 'A transposed part requires its transposition.');
    const staff = integer(element.getAttribute('number') ?? undefined, 0, 'transpose staff');
    if (staff === 0) partTranspositions.clear();
    const clef = child(element, 'part-clef');
    partTranspositions.set(staff, { element, interval: readTransposition(transpose), ...(clef ? { clef } : {}) });
  }
  for (const key of childElements(entry, 'key')) {
    const staff = integer(key.getAttribute('number') ?? undefined, 0, 'key staff');
    if (staff === 0) keys.clear();
    keys.set(staff, key);
  }
  for (const details of childElements(entry, 'staff-details')) {
    const staff = integer(details.getAttribute('number') ?? undefined, 1, 'staff number');
    staffSetups.set(staff, staffSetupAfter(details, staffSetups.get(staff), tuningSnapshots?.get(details)));
  }
}

/** Synthetic clipboard sources can supply already resolved open strings for their staff-details nodes. */
export function indexMusicXml(document: Document, tuningSnapshots?: ReadonlyMap<Element, OpenStrings>): { view: ScoreIndex; notes: Map<string, IndexedScoreNote>; measures: IndexedScoreMeasure[]; annotations: AnnotationIndex; declarations: IndexedDeclaration[] } {
  const root = document.documentElement!;
  const partList = child(root, 'part-list');
  if (!partList) throw new ScoreError('invalid-musicxml', 'MusicXML requires a part list.');
  const declarations = childElements(partList, 'score-part');
  const declared = new Map(declarations.map(part => [part.getAttribute('id'), part]));
  if (declared.size !== declarations.length || declared.has(null) || declared.has('')) throw new ScoreError('invalid-musicxml', 'MusicXML part IDs must be unique and nonempty.');
  const view: ScoreIndex = { title: scoreTitle(root), parts: [], notes: [], annotations: [], directions: [], declarations: [] };
  const indexed = new Map<string, IndexedScoreNote>(), measures: IndexedScoreMeasure[] = [];
  const seenParts = new Set<string>();
  for (const part of childElements(root, 'part')) {
    const id = part.getAttribute('id');
    if (!id || !declared.has(id) || seenParts.has(id)) throw new ScoreError('invalid-musicxml', 'Each MusicXML part must match its part list entry.');
    seenParts.add(id);
    const declaration = declared.get(id)!;
    const name = child(declaration, 'part-name'), abbreviation = child(declaration, 'part-abbreviation');
    const range = readPartRange(declaration), classify = range && instrumentRangeClassifier(range);
    const percussion = percussionInstruments(declaration,part);
    const percussionIds = new Set(percussion.map(instrument => instrument.id));
    const definitions = childElements(declaration,'score-instrument');
    const implicitDrum = definitions.length === 1 ? definitions[0]!.getAttribute('id') ?? undefined : undefined;
    const result: ScoreIndex['parts'][number] = { id, ...pitchedInstrumentChoices(declaration, definitions), ...(range ? {range} : {}), ...(percussion.length ? {percussion} : {}), name: name ? directText(name) : '', abbreviation: abbreviation ? directText(abbreviation) : null, nameDisplay: !!child(declaration, 'part-name-display'), abbreviationDisplay: !!child(declaration, 'part-abbreviation-display'), measures: [] }; view.parts.push(result);
    let divisions = new Fraction(1), start = new Fraction(0), meter: ScoreMeter | null = null;
    let meterGroups: ScoreMeter[] | null = null, staffCount = 1;
    const staffSetups = new Map<number, StaffSetup>(), transpositions = new Map<number, InstrumentTransposition>();
    const partTranspositions = new Map<number, PartTransposition>(), keys = new Map<number, Element>();
    const clefs = new Map<number,Element>();
    const repeatStyles = new Map<string, Map<number, boolean>>();
    for (const [measureIndex, measure] of childElements(part, 'measure').entries()) {
      const contexts: ScoreAttributeContext[] = [{ at: new Fraction(0), staffCount, staffSetups: new Map(staffSetups), transpositions: new Map(transpositions), partTranspositions: new Map(partTranspositions), keys: new Map(keys), clefs: new Map(clefs) }];
      const entries: ScoreStreamAnchor[] = [], initialDivisions = divisions;
      const contextEvents: ({ at: Fraction; attributes: Element } | { at: Fraction; note: IndexedScoreNote })[] = [];
      let cursor = new Fraction(0), extent = new Fraction(0), previousOnset: Fraction | undefined, previousDuration: Fraction | undefined;
      let chordLeaderId = '';
      for (let node = measure.firstChild; node; node = node.nextSibling) {
        if (entries.length) entries.at(-1)!.after = cursor;
        entries.push({ node, before: cursor, after: cursor, divisions });
        if (node.nodeType !== 1) continue;
        const entry = node as Element;
        if (entry.namespaceURI !== root.namespaceURI) continue;
        if (entry.localName === 'attributes') {
          const value = childText(entry, 'divisions'); if (value !== undefined) divisions = positive(value, 'divisions');
          const time = primaryTime(entry);
          if (time) {
            const beats = childText(time, 'beats');
            if (child(time, 'senza-misura')) { meter = null; meterGroups = null; }
            else if (beats !== undefined) {
              const groups=readMeterGroups(time);
              if(!groups)throw new ScoreError('invalid-musicxml','MusicXML contains an invalid time signature.');
              meterGroups = groups;
              const denominator = groups.reduce((value, group) => value.lcm(group.beatType), new Fraction(1));
              meter = { beats: groups.reduce((sum, group) => sum.add(denominator.div(group.beatType).mul(group.beats)), new Fraction(0)).valueOf(), beatType: denominator.valueOf() };
            }
          }
          contextEvents.push({ at: cursor, attributes: entry });
          continue;
        }
        if (entry.localName === 'backup' || entry.localName === 'forward') {
          const offset = positive(childText(entry, 'duration'), 'duration').div(divisions);
          cursor = entry.localName === 'backup' ? cursor.sub(offset) : cursor.add(offset);
          if (cursor.compare(0) < 0) throw new ScoreError('invalid-musicxml', 'MusicXML backup moves before its measure.');
          if (cursor.compare(extent) > 0) extent = cursor;
          previousOnset = undefined; previousDuration = undefined; continue;
        }
        if (entry.localName !== 'note') continue;
        const grace = !!child(entry, 'grace'), chord = !!child(entry, 'chord');
        const duration = grace ? new Fraction(0) : positive(childText(entry, 'duration'), 'note duration').div(divisions);
        if (chord && !previousOnset) throw new ScoreError('invalid-musicxml', 'A chord note requires a preceding note.');
        if (chord && duration.compare(previousDuration!) > 0) throw new ScoreError('invalid-musicxml', 'A chord tone cannot be longer than its leading note.');
        const onset = chord ? previousOnset! : cursor;
        if (!chord) { previousOnset = onset; previousDuration = duration; cursor = cursor.add(duration); }
        if (onset.add(duration).compare(extent) > 0) extent = onset.add(duration);
        const pitchElement = child(entry, 'pitch');
        const pitch = pitchElement ? readPitch(pitchElement) : undefined;
        const rest = !!child(entry, 'rest'), unpitched = !!child(entry, 'unpitched');
        if (Number(rest) + Number(unpitched) + Number(!!pitch) !== 1) throw new ScoreError('invalid-musicxml', 'A note must contain one pitch, rest or unpitched value.');
        const staff = integer(childText(entry, 'staff'), 1, 'note staff');
        const technical = notationChildren(entry, 'technical');
        const tabValue = (name: string): string | undefined => {
          const values = new Set(technical.flatMap(container => childElements(container, name).map(value => directText(value).trim())));
          if (values.size > 1) throw new ScoreError('unsupported-musicxml', 'Conflicting TAB positions require separate voices.');
          return [...values][0];
        };
        const stringValue = tabValue('string'), fretValue = tabValue('fret');
        const note: ScoreNote = { articulations: SCORE_ARTICULATIONS.filter(name => notationChildren(entry, 'articulations').some(container => child(container, name))), id: entry.getAttribute('id')!, partId: id, measureIndex,
          voice: childText(entry, 'voice') ?? '1', staff, kind: rest ? 'rest' : pitch ? 'pitched' : 'unpitched',
          at: start.add(onset).toFraction(), duration: duration.toFraction(), chord, grace, cue: !!child(entry, 'cue'),
          ...(pitch ? { pitch } : {}),
          ...(stringValue !== undefined && fretValue !== undefined ? { tab: {
            string: integer(stringValue, 1, 'TAB string'), fret: integer(fretValue, 0, 'TAB fret', 0),
          } } : {}),
        };
        const instrumentId = (pitch || rest) && readPitchedInstrument(entry);
        if (instrumentId) note.instrumentId = instrumentId;
        if (unpitched) {
          const input = readPercussionInput(entry, percussionIds, implicitDrum);
          if (input) note.percussion = input;
        }
        if (!chord) chordLeaderId = note.id;
        const indexedNote: IndexedScoreNote = { view: note, element: entry, partDeclaration: declaration, alternate: false, tuning: undefined, transpose: 0, clef: undefined, divisions: divisions.toFraction(), chordLeaderId };
        const declaredString = Number(stringValue);
        if (Number.isSafeInteger(declaredString) && declaredString > 0) indexedNote.declaredString = declaredString;
        view.notes.push(note); indexed.set(note.id, indexedNote);
        contextEvents.push({ at: onset, note: indexedNote });
      }
      if (entries.length) entries.at(-1)!.after = cursor;
      // MusicXML attributes apply in score time across voices. At a shared onset,
      // apply attributes first; stable sorting preserves declaration order between patches.
      contextEvents.sort((a, b) => a.at.compare(b.at) || Number('note' in a) - Number('note' in b));
      for (const event of contextEvents) {
        if ('attributes' in event) {
          staffCount = integer(childText(event.attributes, 'staves'), staffCount, 'staff count', 0);
          applyStaffAttributes(event.attributes, staffSetups, transpositions, partTranspositions, keys, clefs, tuningSnapshots);
          for (const style of childElements(event.attributes, 'measure-style')) for (const kind of ['measure-repeat', 'beat-repeat']) {
            const mark = child(style, kind);
            if (!mark) continue;
            const scope = Number(style.getAttribute('number') ?? 0);
            const active = repeatStyles.get(kind) ?? new Map<number, boolean>();
            if (!scope) active.clear();
            active.set(scope, mark.getAttribute('type') !== 'stop');
            repeatStyles.set(kind, active);
          }
          contexts.push({ at: event.at, staffCount, staffSetups: new Map(staffSetups), transpositions: new Map(transpositions), partTranspositions: new Map(partTranspositions), keys: new Map(keys), clefs: new Map(clefs) });
        }
        else {
          const note = event.note;
          const transpose = transpositions.get(note.view.staff) ?? transpositions.get(0);
          if (transpose?.doubling) note.unsupportedPlayback = 'doubling';
          else if ([...repeatStyles.values()].some(style => style.get(note.view.staff) ?? style.get(0))) note.unsupportedPlayback = 'repeat';
          note.transpose = transpose?.chromatic ?? 0;
          if (transpose?.diatonic !== undefined) note.transposeDiatonic = transpose.diatonic;
          else if (!transpose || transpose.chromatic === 0) note.transposeDiatonic = 0;
          const setup = staffSetups.get(note.view.staff);
          note.alternate = !!alternatePlaybackRole(setup?.role);
          note.tuning = setup?.effective;
          const clef=clefs.get(note.view.staff);
          note.clef=clef && childText(clef,'sign');
          if (note.view.pitch) {
            note.view.midiPitch = pitchToMidi(note.view.pitch, note.transpose);
            if (classify && !note.view.cue) note.view.rangeStatus = classify(soundingPitchFraction(note.view.pitch, note.transpose));
          }
        }
      }
      const span = extent.compare(0) > 0 ? extent : meterGroups?.reduce((sum, group) => sum.add(new Fraction(group.beats).mul(4).div(group.beatType)), new Fraction(0)) ?? new Fraction(0);
      result.measures.push({ number: measure.getAttribute('number') ?? String(measureIndex + 1), at: start.toFraction(), duration: span.toFraction(), meter: meter ? { ...meter } : null });
      measures.push({ partId: id, measureIndex, element: measure, start, span, meterGroups: meterGroups?.map(group => ({ ...group })) ?? null, entries, contexts, divisions: initialDivisions });
      start = start.add(span);
    }
  }
  if (!view.parts.length || view.parts.length !== declared.size) throw new ScoreError('invalid-musicxml', 'MusicXML must contain all declared parts.');
  const annotations = indexAnnotations(document, measures, indexed);
  view.annotations = annotations.annotations.map(entry => entry.view); view.directions = annotations.directions.map(entry => entry.view);
  const indexedDeclarations = indexDeclarations(measures);
  view.declarations = indexedDeclarations.map(entry => entry.view);
  return { view, notes: indexed, measures, annotations, declarations: indexedDeclarations };
}
