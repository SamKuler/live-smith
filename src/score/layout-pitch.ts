import type { InstrumentRangeStatus } from './instrument-range.js';
import { uiMessage } from '../i18n/ui-message.js';
import { harmonyGroups } from './annotation-index.js';
import { isInstrumentChangeElement, markInstrumentChange } from './instrument-change-read.js';
import { pitchDecimalText, soundingPitchFraction } from './pitch-arithmetic.js';
import { transformKey } from './layout-pitch-key.js';
import { mapViewPitch, viewInterval, nativePitchView, isOctave, unison, mapViewFifths, type PitchViewInterval, type SustainPitchContext, fragmentViewInterval } from './layout-pitch-interval.js';
export { nativePitchView } from './layout-pitch-interval.js';
import { writeAccidental, readAccidental, writeNotationPitch } from './pitch-notation.js';
import { notationChildren } from './notations.js';
import { placeDeclaration as place } from './measure-declarations.js';
import Fraction from 'fraction.js';
import type { Document, Element } from '@xmldom/xmldom';
import { contextAt, indexMusicXml, readTransposition, type IndexedScoreMeasure, type IndexedScoreNote, type InstrumentTransposition } from './index.js';
import { stepIndex } from './event-transform-pitch.js';
import { PitchViewError, WRITTEN_PITCH_STEPS, type ScorePitchView, type WrittenPitch } from './types.js';
import { appendElement, child, childElements, childText, directText, orderedChild, parseMusicXml, replaceText, serializeMusicXml } from './xml.js';

const header = ['work', 'movement-number', 'movement-title', 'identification', 'defaults', 'credit', 'part-list', 'part'];
const defaultsOrder = ['scaling', 'concert-score', 'page-layout', 'system-layout', 'staff-layout', 'appearance', 'music-font', 'word-font', 'lyric-font', 'lyric-language'];
function pitchClassField(field: Element, prefix: string, value: PitchViewInterval) {
  const name = (part: string) => prefix + '-' + part;
  const step = child(field, name('step')), alter = child(field, name('alter'));
  if (!step || !value.chromatic && !value.diatonic) return;
  const sourceStep = directText(step).trim() as WrittenPitch['step'];
  const sourceAlter = Number(alter ? directText(alter) : 0);
  const pitch = mapViewPitch({ step: sourceStep, alter: sourceAlter, octave: 4 }, value);
  const label = step.getAttribute('text');
  if (label && (pitch.step !== sourceStep || (pitch.alter ?? 0) !== sourceAlter)) {
    if (label === sourceStep) step.setAttribute('text', pitch.step);
    else step.removeAttribute('text');
    if (alter?.getAttribute('print-object') === 'no') alter.removeAttribute('print-object');
  }
  replaceText(step, pitch.step);
  if (alter) {
    if (pitch.alter || alter.attributes.length || Array.from(alter.childNodes).some(n => n.nodeType !== 3 && n.nodeType !== 4)) replaceText(alter, pitchDecimalText(pitch.alter ?? 0));
    else field.removeChild(alter);
  } else if (pitch.alter) replaceText(orderedChild(field, name('alter'), [name('step'), name('alter'), name('octave')]), pitchDecimalText(pitch.alter));
}
export function transposeHarmony(harmony: Element, value: PitchViewInterval): void {
  for (const group of harmonyGroups(harmony)) {
    const kind = group.find(node => node.localName === 'kind');
    if (kind && directText(kind) === 'none' && group[0]?.localName !== 'numeral') continue;
    for (const numeral of group.filter(node => node.localName === 'numeral')) {
    const key = child(numeral, 'numeral-key'), fifths = key && child(key, 'numeral-fifths');
    if (!fifths) continue;
    if (!Number.isInteger(value.chromatic))
      throw new PitchViewError(uiMessage('Harmony {id} needs a local key outside the circle of fifths.', { id: harmony.getAttribute('id') ?? '' }));
    replaceText(fifths, String(mapViewFifths(Number(directText(fifths)), value)));
    }
    for (const name of ['root', 'bass']) for (const field of group.filter(node => node.localName === name)) pitchClassField(field, name, value);
  }
}

export function siblingAttributes(attributes: Element) {
  const node = attributes.ownerDocument!.createElement('attributes');
  attributes.parentNode!.insertBefore(node, attributes.nextSibling); return node;
}
function transposeField(doc: Document, value: InstrumentTransposition, make: string, from?: Element) {
  const node = doc.createElement(make);
  if (from) for (const field of Array.from(from.childNodes)) node.appendChild(field.cloneNode(true));
  if (!from || isOctave(value)) {
    const order = ['diatonic', 'chromatic', 'octave-change', 'double'];
    if (value.diatonic !== undefined) replaceText(orderedChild(node, 'diatonic', order), '0');
    replaceText(orderedChild(node, 'chromatic', order), '0');
    const octave = child(node, 'octave-change');
    if (value.chromatic || octave) replaceText(orderedChild(node, 'octave-change', order), String(value.chromatic / 12));
  }
  return node;
}
/** A concert score retains the octave of an octave-transposing instrument. */
export function concertTransposeField(doc: Document, value: InstrumentTransposition, managed: boolean) {
  const field = transposeField(doc, isOctave(value) ? value : unison, 'transpose');
  return managed ? markInstrumentChange(field) : field;
}
function writeDeclaration(attributes: Element, original: Element, converted: Element) {
  for (const attr of Array.from(original.attributes)) converted.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
  original.parentNode!.removeChild(original); place(attributes, converted);
}
function writeTranspositions(attributes: Element, target: ScorePitchView, measure: IndexedScoreMeasure, at: Fraction, residuals: boolean) {
  const doc = attributes.ownerDocument!;
  if (target === 'concert') {
    const originals = childElements(attributes, 'transpose');
    let residual: Element | undefined;
    for (const original of originals) {
      const amount = readTransposition(original);
      const part = doc.createElement('for-part');
      part.appendChild(transposeField(doc, amount, 'part-transpose', original));
      writeDeclaration(attributes, original, part);
      if (residuals) {
        residual ??= siblingAttributes(attributes);
        const saved = concertTransposeField(doc, amount, isInstrumentChangeElement(original));
        const double = child(original, 'double'); if (double) saved.appendChild(double.cloneNode(true));
        if (original.hasAttribute('number')) saved.setAttribute('number', original.getAttribute('number')!);
        place(residual, saved);
      }
    }
  } else {
    const staffCount = contextAt(measure, at, 1).staffCount;
    for (const residual of childElements(attributes, 'transpose')) {
      const number = residual.getAttribute('number');
      const staves = number ? [Number(number)] : Array.from({ length: staffCount }, (_, i) => i + 1);
      const kept = staves.filter(staff => !contextAt(measure, at, staff).partTranspose);
      if (kept.length === staves.length) continue;
      for (const [i, staff] of kept.entries()) {
        const copy = residual.cloneNode(true) as Element;
        if (i) copy.removeAttribute('id');
        copy.setAttribute('number', String(staff));
        attributes.insertBefore(copy, residual);
      }
      attributes.removeChild(residual);
    }
    for (const original of childElements(attributes, 'for-part')) {
      const part = child(original, 'part-transpose')!;
      const written = transposeField(doc, readTransposition(part), 'transpose', part);
      writeDeclaration(attributes, original, written);

    }
  }
}
/** The written clef follows its own part override until that override ends. */
function partClefs(measure: IndexedScoreMeasure, at: Fraction, attrs: Element[], previous: Map<string, Element>, apply: (() => void)[]) {
  const declared = attrs.flatMap(a => childElements(a, 'clef')).filter(c => c.getAttribute('additional') !== 'yes');
  const count = contextAt(measure, at, 1).staffCount;
  for (let staff = 1; staff <= count; staff++) {
    const atStaff = contextAt(measure, at, staff), alternative = atStaff.partTranspose?.clef;
    const key = JSON.stringify([measure.partId, staff]), last = previous.get(key);
    const authored = declared.filter(c => Number(c.getAttribute('number') ?? 1) === staff);
    const existing = authored.at(-1);
    if (alternative) previous.set(key, alternative); else previous.delete(key);
    if (!alternative && !last || !existing && alternative === last) continue;
    if (existing && alternative && alternative === last && !attrs.some(a => childElements(a, 'for-part').includes(atStaff.partTranspose!.element))) {
      for (const hidden of authored) apply.push(() => hidden.parentNode!.removeChild(hidden));
      continue;
    }
    if (alternative) for (const shadowed of authored.slice(0, -1)) apply.push(() => shadowed.parentNode!.removeChild(shadowed));
    const source = alternative ?? atStaff.clefElement;
    const dest = existing ?? measure.element.ownerDocument!.createElement('clef');
    const tokens = (source ? ['sign', 'line', 'clef-octave-change'].flatMap(name => {
      const field = child(source, name); return field ? [field.cloneNode(true) as Element] : [];
    }) : []);
    if (!source) { appendElement(dest, 'sign', 'G'); appendElement(dest, 'line', '2'); }
    const owner = atStaff.partTranspose?.element;
    const ownId = alternative && owner && Number(owner.getAttribute('number') ?? 1) === staff && owner.getAttribute('id');
    apply.push(() => {
      for (const name of ['sign', 'line', 'clef-octave-change']) {
        const before = child(dest, name), next = tokens.find(el => el.localName === name);
        if (before && next) dest.replaceChild(next, before);
        else if (next) dest.appendChild(next);
        else if (before && source) dest.removeChild(before);
      }
      if (!existing) {
        if (staff !== 1) dest.setAttribute('number', String(staff));
        if (ownId && attrs.some(a => childElements(a, 'for-part').includes(owner!))) {
          dest.setAttribute('id', ownId); owner!.removeAttribute('id');
        }
        place(attrs.at(-1)!, dest);
      }
    });
  }
}
export interface ProjectPitchContext {
  parts: ReadonlyMap<string, ScorePitchView>;
  segments: ReadonlyMap<string, SustainPitchContext>;
  nativeNote?(visibleId: string): IndexedScoreNote | undefined;
}
export function projectPitchXml(xml: string, target: ScorePitchView, scope?: ProjectPitchContext): string {
  const doc = parseMusicXml(xml, true);
  return projectPitchDocument(doc, target, scope) ? serializeMusicXml(doc) : xml;
}

/** Retain native sounding pitch and range when the visible spelling loses precision. */
export function projectPitchView(xml: string, pitchView: ScorePitchView, scope?: ProjectPitchContext) {
  const doc = parseMusicXml(xml, true), source = projectPitchDocument(doc, pitchView, scope);
  const visible = {pitchView, xml: source ? serializeMusicXml(doc) : xml};
  const nativeNote = scope?.nativeNote ?? (source && ((id: string) => source.notes.get(id)));
  if (!nativeNote) return visible;
  const pitches: [string, string][] = [], ranges: [string, InstrumentRangeStatus][] = [];
  for (const {view, transpose} of indexMusicXml(doc).notes.values()) {
    if (!view.pitch) continue;
    const original = nativeNote(view.id);
    if (!original?.view.pitch) continue;
    const pitch = soundingPitchFraction(original.view.pitch, original.transpose);
    if (!pitch.equals(soundingPitchFraction(view.pitch, transpose))) pitches.push([view.id, pitch.toFraction()]);
    const status = original.view.rangeStatus;
    if (view.rangeStatus && status && status !== view.rangeStatus) ranges.push([view.id, status]);
  }
  return {...visible, ...(pitches.length ? {soundingPitchOverrides: Object.fromEntries(pitches)} : {}),
    ...(ranges.length ? {rangeStatusOverrides: Object.fromEntries(ranges)} : {})};
}

/** Resolve editable declarations without engraving unrelated notes or harmony. */
export function projectDeclarationDocument(xml: string, target: ScorePitchView, id: string | undefined): Document {
  const doc = parseMusicXml(xml, true);
  projectPitchDocument(doc, target, undefined, id ?? '');
  return doc;
}

/** Project one private parse tree before arranging, cropping or serializing it. */
function projectPitchDocument(doc: Document, target: ScorePitchView, scope?: ProjectPitchContext, declarationId?: string) {
  const root = doc.documentElement!, headerMode = nativePitchView(root);
  const sourceMode = (part: string) => scope?.parts.get(part) ?? headerMode;
  if (headerMode === target && !scope?.segments.size && (!scope || childElements(root, 'part').every(p => sourceMode(p.getAttribute('id')!) === target))) return;
  const index = indexMusicXml(doc), lastKeys = new Map<string, { source: Element; interval: PitchViewInterval }>(), residualParts = new Set<string>();
  for (const { element, partId } of index.measures) for (const attrs of childElements(element, 'attributes')) {
    if (childElements(attrs, 'transpose').some(t => {
      const amount = readTransposition(t);
      return child(t, 'double') || amount.chromatic !== 0 && isOctave(amount);
    })) residualParts.add(partId);
  }
  const deferred: (() => void)[] = [], previousPartClefs = new Map<string, Element>(), mergedDoublings = new Set<string>();
  for (const measure of index.measures) {
    const native = sourceMode(measure.partId);
    if (native === target) continue;
    const events = measure.entries.filter(e => e.node.nodeType === 1 && e.node.namespaceURI === root.namespaceURI);
    const changes = events.filter(e => e.node.localName === 'attributes').sort((a, b) => a.before.compare(b.before));
    const positions = new Map<string, typeof changes>();
    for (const change of changes) {
      const at = change.before.toFraction(), list = positions.get(at) ?? []; list.push(change); positions.set(at, list);
    }
    for (const group of positions.values()) {
      const at = group[0]!.before, attrs = group.map(entry => entry.node as Element), final = attrs.at(-1)!;
      const authored = attrs.flatMap(a => childElements(a, 'key'));
      const transposes = attrs.some(a => child(a, 'for-part') || child(a, 'transpose'));
      if ((authored.length || transposes) && (declarationId === undefined || authored.some(k => k.getAttribute('id') === declarationId))) {
        const rows = Array.from({ length: contextAt(measure, at, 1).staffCount }, (_, i) => {
          const staff = i + 1, src = contextAt(measure, at, staff).key;
          if (!src) return;
          const k = JSON.stringify([measure.partId, staff]), previous = lastKeys.get(k);
          const change = viewInterval(measure, at, staff, native, target);
          const out = transformKey(src, change, previous?.interval, !authored.includes(src));
          const signature = out.toString(), differs = previous?.source !== src || previous.interval.chromatic !== change.chromatic || previous.interval.diatonic !== change.diatonic;
          lastKeys.set(k, { source: src, interval: change });
          return { staff, src, out, signature, differs };
        }).filter((row): row is NonNullable<typeof row> => row !== undefined);
        const grouped = new Set(rows.map(row => row.signature)).size === 1 && rows.every(row => !row.src.hasAttribute('number'));
        const ids = new Set<string>();
        for (const row of grouped ? rows.slice(0, 1) : rows) {
          if (!(grouped ? rows.some(r => r.differs) : row.differs) && !authored.includes(row.src)) continue;
          const id = row.out.getAttribute('id');
          if (!authored.includes(row.src) || id && ids.has(id)) row.out.removeAttribute('id');
          if (id) ids.add(id);
          if (!grouped) row.out.setAttribute('number', String(row.staff));
          const parent = authored.includes(row.src) ? row.src.parentNode as Element : final;
          deferred.push(() => place(parent, row.out));
        }
        for (const original of authored) deferred.push(() => original.parentNode!.removeChild(original));
      }
      const projectSetup = (bar: IndexedScoreMeasure, fields: Element[]) => {
        if (target === 'written' && (transposes || fields.some(a => child(a, 'clef')))) partClefs(bar, at, fields, previousPartClefs, deferred);
        if (transposes) for (const attr of fields) deferred.push(() => writeTranspositions(attr, target, bar, at, residualParts.has(bar.partId)));
      };
      // A removable change can cover the initial clef and octave on the same beat.
      const split = target === 'written' ? attrs.findIndex(a => childElements(a, 'for-part').some(isInstrumentChangeElement)) : -1;
      if (split > 0) {
        const boundary = measure.contexts.findIndex(c => c.at.equals(at) &&
          [...c.partTranspositions.values()].some(p => p.element.parentElement === attrs[split]));
        projectSetup({ ...measure, contexts: measure.contexts.slice(0, boundary) }, attrs.slice(0, split));
        projectSetup(measure, attrs.slice(split));
      } else projectSetup(measure, attrs);
      if (transposes && target === 'written' && residualParts.has(measure.partId)) {
        for (let staff = 1; staff <= contextAt(measure, at, 1).staffCount; staff++) {
          const ctx = contextAt(measure, at, staff), part = ctx.partTranspose;
          const k = JSON.stringify([measure.partId, staff]), previous = mergedDoublings.delete(k);
          if (!part || part.interval.doubling || !ctx.doubling && !previous) continue;
          const field = child(part.element, 'part-transpose')!;
          const override = transposeField(doc, part.interval, 'transpose', field);
          override.setAttribute('number', String(staff));
          if (ctx.doubling) { override.appendChild(ctx.doubling.cloneNode(true)); mergedDoublings.add(k); }
          deferred.push(() => place(final, override));
        }
      }
    }
    if (declarationId !== undefined) continue;
    for (const entry of events.filter(e => e.node.localName === 'harmony')) {
      const harmony = entry.node as Element, staff = Number(childText(harmony, 'staff') ?? 1);
      const at = entry.before.add(new Fraction(childText(harmony, 'offset') ?? 0).div(entry.divisions));
      const value = viewInterval(measure, at, staff, native, target);
      transposeHarmony(harmony, value);
    }
  }
  const bars = new Map(index.measures.map(m => [JSON.stringify([m.partId, m.measureIndex]), m]));
  if (declarationId === undefined) for (const { view, element } of index.notes.values()) if (view.pitch) {
    const native = sourceMode(view.partId);
    const segment = scope?.segments.get(view.id);
    if (native === target && !segment) continue;
    const bar = bars.get(JSON.stringify([view.partId, view.measureIndex]))!;
    const change = segment ? fragmentViewInterval(segment, native, target) : viewInterval(bar, new Fraction(view.at).sub(bar.start), view.staff, native, target);
    transposeNotationPitch({ view, element }, change);
  }
  for (const apply of deferred) apply();
  setPitchViewHeader(root, target);
  return index;
}

/** Move the written note and the accidentals that describe its pitch and neighbors. */
export function transposeNotationPitch({ view, element }: Pick<IndexedScoreNote, 'view' | 'element'>,
  change: PitchViewInterval, updateAccidental = writeAccidental) {
  if (!view.pitch || !change.chromatic && !change.diatonic) return;
  const octave = Math.floor((stepIndex(view.pitch) + change.diatonic) / 7);
  if (octave < 0 || octave > 9) throw new PitchViewError(uiMessage('Note {id} in part {part}, measure {measure}, falls outside MusicXML octaves 0–9.', { id: view.id, part: view.partId, measure: view.measureIndex + 1 }));
  const pitch = mapViewPitch(view.pitch, change);
  writeNotationPitch(child(element, 'pitch')!, pitch);
  const accidental = child(element, 'accidental');
  if (accidental && (pitch.alter ?? 0) !== (view.pitch.alter ?? 0)) updateAccidental(accidental, pitch.alter ?? 0, view.id);
  for (const ornaments of notationChildren(element, 'ornaments')) {
    let ornament: string | undefined;
    for (const item of childElements(ornaments)) {
      if (item.namespaceURI !== ornaments.namespaceURI) continue;
      if (item.localName !== 'accidental-mark') { ornament = item.localName!; continue; }
      const placement = item.getAttribute('placement');
      const neighbor = placement === 'below' ? -1 : placement === 'above' ? 1 : ornament === 'mordent' ? -1 :
        ornament === 'trill-mark' || ornament === 'inverted-mordent' ? 1 : undefined;
      const alter = readAccidental(item);
      if (neighbor === undefined || alter === undefined)
        throw new PitchViewError(uiMessage('The ornament on {id} needs a specified neighboring pitch and accidental.', { id: view.id }));
      const index = stepIndex(view.pitch) + neighbor;
      const source = { step: WRITTEN_PITCH_STEPS[(index % 7 + 7) % 7]!, octave: Math.floor(index / 7), alter };
      const moved = mapViewPitch(source, change);
      if ((moved.alter ?? 0) !== alter) updateAccidental(item, moved.alter ?? 0, view.id);
    }
  }
}

function setPitchViewHeader(root: Element, target: ScorePitchView) {
  if (target === 'concert') orderedChild(orderedChild(root, 'defaults', header), 'concert-score', defaultsOrder);
  else {
    const defaults = child(root, 'defaults'), flag = defaults && child(defaults, 'concert-score');
    if (!defaults || !flag) return;
    defaults.removeChild(flag);
    if (!defaults.attributes.length && !Array.from(defaults.childNodes).some(n => n.nodeType !== 3 || n.nodeValue?.trim())) root.removeChild(defaults);
  }
}
