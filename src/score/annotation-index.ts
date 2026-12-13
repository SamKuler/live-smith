import { isInstrumentChangeElement } from './instrument-change-read.js';
import { figuredBassGroups, readFiguredBass } from './figured-bass.js';
import { romanRoot } from './harmony-numeral.js';
import { readNoteMark, gracePrincipal, barPosition, readNavigation } from './symbol-read.js';
import { endpointGroup, spanKind, spanProperties, spanStart, spanStop } from './symbol-span-index.js';
import Fraction from 'fraction.js';
import type { Document, Element } from '@xmldom/xmldom';
import type { IndexedScoreMeasure, IndexedScoreNote } from './index.js';
import { child, childElements, childText, xmlAddressOwners } from './xml.js';
import { notationPosition, performancePosition } from './annotation-time.js';
import { uiMessage } from '../i18n/ui-message.js';
import { NOTE_VALUES } from './types.js';
import { readHarmonyFrame } from './harmony-frame.js';
import { harmonyAccidental, harmonyQualitySymbol, harmonyDisplay } from './harmony-display.js';
import { harmonyDegreeAlteration } from './harmony-kinds.js';
import { ANNOTATION_OFFSETS, DYNAMIC_SYMBOLS, isPositionableAnnotation, type DynamicMark, type AnnotationBase, type AnnotationDiagnostic, type AnnotationEndpoint, type DirectionPosition, type HarmonyChordView, type PitchClass, type Placement, type PointAnnotation, type ScoreAnnotation, type ScoreDirection, type SpanAnnotation, type Syllabic } from './annotation-types.js';
export interface IndexedAnnotation {
  element: Element;
  view: ScoreAnnotation;
  order: number;
  direction?: Element;
  note?: IndexedScoreNote;
}
export interface IndexedDirection {
  element: Element;
  view: ScoreDirection;
  measure: IndexedScoreMeasure;
  before: Fraction;
  divisions: Fraction;
}
export interface AnnotationIndex {
  annotations: IndexedAnnotation[];
  directions: IndexedDirection[];
  endpoints: IndexedAnnotation[];
  ambiguousIds: Set<string>;
  chordLeaders: ReadonlySet<string>;
}
export const diagnostic = (code: string, message: string): AnnotationDiagnostic => ({ code, message: uiMessage(message) });
/** Text content belongs to the standard leaf; foreign child payload remains independently retained. */
export function annotationText(element: Element): string {
  let value = '';
  for (let node = element.firstChild; node; node = node.nextSibling) if (node.nodeType === 3 || node.nodeType === 4) value += node.nodeValue ?? '';
  return value;
}
/** A direction-type keeps its first native run even if a layout hides its text.
 * Each dynamics element under notations is an independent marking. */
function ownsOffsets(element: Element): boolean {
  if (element.parentElement?.localName !== 'direction-type') return true;
  for (let run = element.previousSibling; run; run = run.previousSibling)
    if (run.nodeType === 1 && run.namespaceURI === element.namespaceURI && run.localName === element.localName) return false;
  return true;
}
function indexAppearance(element: Element, view: ScoreAnnotation): void {
  if (isPositionableAnnotation(view)) {
    if (ownsOffsets(element)) for (const [field, attribute] of ANNOTATION_OFFSETS) {
      view.editableFields.push(field);
      const value = element.getAttribute(attribute)?.trim();
      if (value && Number.isFinite(Number(value))) view[field] = Number(value);
    }
  } else if (element.hasAttribute('default-x')) {
    view.diagnostics.push(diagnostic('fixed-position', 'This annotation has a fixed engraving position.'));
  }
  if (view.diagnostics.some(value => value.code === 'duplicate-id')) view.editableFields = [];
}
export function placement(element: Element): Placement | null { const value = element.getAttribute('placement'); return value === 'above' || value === 'below' ? value : null; }
export function harmonyGroups(element: Element): Element[][] {
  const groups: Element[][] = [];
  for (const entry of childElements(element)) {
    if (entry.namespaceURI !== element.namespaceURI)
      continue;
    if (['root', 'numeral', 'function'].includes(entry.localName!))
      groups.push([entry]);
    else if (groups.length && ['kind', 'inversion', 'bass', 'degree'].includes(entry.localName!))
      groups.at(-1)!.push(entry);
  }
  return groups;
}
function pitchClass(element: Element | undefined, prefix: string): PitchClass | null {
  const step = element && childText(element, `${prefix}-step`);
  return step ? { step: step as PitchClass['step'], alter: Number(childText(element!, `${prefix}-alter`) ?? 0) } : null;
}
export function readHarmony(element: Element): HarmonyChordView[] {
  return harmonyGroups(element).map((entries, index) => {
    const get = (name: string) => entries.find(entry => entry.localName === name);
    const numeral = get('numeral'), numeralRoot = numeral && child(numeral, 'numeral-root'), numeralKey = numeral && child(numeral, 'numeral-key');
    const chord = { index, root: pitchClass(get('root'), 'root'), numeral: numeralRoot ? annotationText(numeralRoot) : null,
      ...(numeralRoot?.hasAttribute('text') ? { numeralText: numeralRoot.getAttribute('text')! } : {}),
      ...(get('inversion')?.hasAttribute('text') ? { inversionText: get('inversion')!.getAttribute('text')! } : {}),
      ...(numeral && child(numeral, 'numeral-alter') ? { numeralAlter: Number(childText(numeral, 'numeral-alter')) } : {}),
      ...(numeralKey ? { numeralKey: { fifths: Number(childText(numeralKey, 'numeral-fifths')), mode: childText(numeralKey, 'numeral-mode') ?? '' } } : {}),
      function: get('function') ? annotationText(get('function')!) : null,
      kind: get('kind') ? annotationText(get('kind')!) : '', text: get('kind')?.getAttribute('text') ?? null,
      inversion: get('inversion') ? Number(annotationText(get('inversion')!)) : null, bass: pitchClass(get('bass'), 'bass'),
      degrees: entries.filter(entry => entry.localName === 'degree').map(entry => ({ value: Number(childText(entry, 'degree-value')), alter: Number(childText(entry, 'degree-alter')), type: childText(entry, 'degree-type') as 'add' | 'alter' | 'subtract', ...(entry.hasAttribute('print-object') ? { printObject: entry.getAttribute('print-object') !== 'no' } : {}) })) };
    function pitchText(name: string) {
      const node = get(name), step = node && child(node, name === 'numeral' ? 'numeral-root' : name + '-step'), alter = node && child(node, name + '-alter');
      if (!step) return undefined;
      const text = step.getAttribute('text') ?? (name === 'numeral' ? romanRoot(Number(annotationText(step)), chord.kind) : annotationText(step)), accidental = alter?.getAttribute('print-object') === 'no' ? '' : harmonyAccidental(Number(alter ? annotationText(alter) : 0));
      return (alter?.getAttribute('location') ?? (name === 'numeral' ? 'left' : 'right')) === 'left' ? accidental + text : text + accidental;
    }
    return { ...chord, ...harmonyDisplay(chord, {
      ...(pitchText('root') !== undefined ? { root: pitchText('root')! } : {}),
      ...(pitchText('numeral') !== undefined ? { root: pitchText('numeral')! } : {}),
      ...(pitchText('bass') !== undefined ? { bass: pitchText('bass')! } : {}),
      ...(get('bass') && child(get('bass')!, 'bass-separator') ? { bassSeparator: childText(get('bass')!, 'bass-separator')! } : {}),
      inversion: get('inversion')?.getAttribute('text') ?? '',
      stackDegrees: get('kind')?.getAttribute('stack-degrees') === 'yes',
      kindSymbol: get('kind')?.getAttribute('use-symbols') === 'yes',
      degreeBrackets: get('kind')?.getAttribute('bracket-degrees') === 'yes' ? 'square' : get('kind')?.getAttribute('parentheses-degrees') === 'no' ? 'none' : 'parentheses',
      degrees: entries.filter(entry => entry.localName === 'degree' && entry.getAttribute('print-object') !== 'no').map(entry => {
        const value = child(entry, 'degree-value')!, type = child(entry, 'degree-type')!;
        const kind = annotationText(type) as 'add' | 'alter' | 'subtract';
        const prefix = type.getAttribute('text') ?? (kind === 'subtract' ? 'no' : kind === 'add' ? 'add' : '');
        const alteration = harmonyDegreeAlteration(chord.kind, { value: Number(annotationText(value)), type: kind, alter: Number(childText(entry, 'degree-alter')) });
        const symbol = harmonyQualitySymbol(value.getAttribute('symbol') ?? '');
        const valueText = value.getAttribute('text') ?? (symbol ? '' : annotationText(value));
        return prefix + (kind === 'subtract' ? '' : harmonyAccidental(alteration, child(entry, 'degree-alter')?.getAttribute('plus-minus') === 'yes')) + symbol + valueText;
      }).filter(text => text.length > 0),
    }) };
  });
}
export function readLyric(element: Element) {
  const runs: Extract<PointAnnotation, {
    kind: 'lyric';
  }>['runs'] = [], syllabics: Extract<PointAnnotation, {
    kind: 'lyric';
  }>['syllabics'] = [], elisions: {
    index: number;
    text: string;
  }[] = [];
  let syllable = 0;
  const ensure = () => { if (!syllabics.some(value => value.syllableIndex === syllable))
    syllabics.push({ syllableIndex: syllable, value: null }); };
  for (const entry of childElements(element)) {
    if (entry.namespaceURI !== element.namespaceURI)
      continue;
    if (entry.localName === 'elision') {
      elisions.push({ index: elisions.length, text: annotationText(entry) });
      syllable++;
    }
    if (entry.localName === 'syllabic') {
      ensure();
      syllabics.at(-1)!.value = entry.textContent as Syllabic;
    }
    if (entry.localName === 'text') {
      ensure();
      runs.push({ index: runs.length, text: annotationText(entry), syllableIndex: syllable });
    }
  }
  const extend = child(element, 'extend');
  return { verse: element.getAttribute('number') ?? '1', name: element.getAttribute('name'),
    contentKind: (runs.length ? 'text' : child(element, 'humming') ? 'humming' : child(element, 'laughing') ? 'laughing' : 'extend') as 'text' | 'extend' | 'humming' | 'laughing',
    runs, syllabics, elisions, extend: extend ? (extend.getAttribute('type') ?? 'untyped') as 'untyped' | 'start' | 'continue' | 'stop' : null };
}
export function readTempo(element: Element): Extract<PointAnnotation, {
  kind: 'tempo';
}>['value'] {
  const fields = childElements(element).filter(value => value.namespaceURI === element.namespaceURI);
  const unit = childText(element, 'beat-unit'), perMinute = childText(element, 'per-minute'), dots = childElements(element, 'beat-unit-dot').length;
  if (!unit || !NOTE_VALUES.includes(unit as typeof NOTE_VALUES[number]) || !perMinute || !/^(?:\d+(?:\.\d*)?|\.\d+)$/u.test(perMinute.trim()) || !Number.isFinite(Number(perMinute)) || Number(perMinute) <= 0 || dots > 3 ||
    fields.some(value => !['beat-unit', 'beat-unit-dot', 'per-minute'].includes(value.localName!)) || childElements(element, 'beat-unit').length !== 1 || childElements(element, 'per-minute').length !== 1)
    return null;
  return { beat: { value: unit as typeof NOTE_VALUES[number], dots }, perMinute };
}
export function indexAnnotations(document: Document, measures: IndexedScoreMeasure[], notes: Map<string, IndexedScoreNote>): AnnotationIndex {
  const annotations: IndexedAnnotation[] = [], directions: IndexedDirection[] = [], endpoints: IndexedAnnotation[] = [];
  const order = new Map<Element, number>();
  const chordLeaders=new Set([...notes.values()].filter(note=>note.view.chord).map(note=>note.chordLeaderId));
  let sequence = 0;
  const pending = [document.documentElement!];
  while (pending.length) {
    const node = pending.pop()!;
    order.set(node, sequence++);
    pending.push(...childElements(node).reverse());
  }
  const ambiguousIds = new Set([...xmlAddressOwners(order.keys())].filter(([, owner]) => !owner).map(([id]) => id));
  function base(element: Element, position: DirectionPosition, measure: IndexedScoreMeasure, place = placement(element)): AnnotationBase {
    const diagnostics: AnnotationDiagnostic[] = [];
    if (ambiguousIds.has(element.getAttribute('id')!))
      diagnostics.push(diagnostic('duplicate-id', 'This annotation ID belongs to more than one XML element.'));
    return { id: element.getAttribute('id')!, position, at: measure.start.add(position.offset).toFraction(), placement: place, editableFields: [], diagnostics };
  }
  function add(element: Element, position: DirectionPosition, measure: IndexedScoreMeasure, direction?: Element, note?: IndexedScoreNote) {
    const common = base(element, position, measure, direction ? placement(direction) : placement(element));
    const name = element.localName!;
    let view: ScoreAnnotation;
    const navigation = direction && readNavigation(element,direction);
    const span = spanKind(element);
    if (navigation) view = { ...common, kind:'navigation', directionId:direction!.getAttribute('id')!, ...navigation, editableFields:['position','placement','symbol','target'] };
    else if (name === 'words' || name === 'rehearsal')
      view = { ...common, kind: name, directionId: direction!.getAttribute('id')!, text: annotationText(element), editableFields: ['text'] };
    else if (name === 'dynamics')
      view = { ...common, kind: 'dynamics', owner: direction ? { kind: 'direction', directionId: direction.getAttribute('id')! } : { kind: 'note', noteId: note!.view.id }, marks: childElements(element).flatMap<DynamicMark>(mark => mark.namespaceURI !== element.namespaceURI ? [] : mark.localName === 'other-dynamics' ? [{ text: annotationText(mark) }] : DYNAMIC_SYMBOLS.includes(mark.localName as typeof DYNAMIC_SYMBOLS[number]) ? [{ symbol: mark.localName as typeof DYNAMIC_SYMBOLS[number] }] : []), editableFields: ['marks'] };
    else if (name === 'metronome') {
      const value = readTempo(element);
      view = { ...common, kind: 'tempo', directionId: direction!.getAttribute('id')!, value, editableFields: value ? ['beat', 'perMinute'] : [] };
      if (!value)
        view.diagnostics.push(diagnostic('complex-tempo', 'This metronome relationship requires a dedicated metric-modulation edit.'));
    }
    else if (name === 'harmony') {
      const chords = readHarmony(element);
      view = { ...common, kind: 'harmony', chords, ...readHarmonyFrame(element), editableFields: [
        ...(chords.some(c => c.root) ? ['symbol', 'root'] : []), ...(chords.some(c => c.numeral !== null) ? ['numeral'] : []),
        ...(chords.some(c => c.root || c.numeral !== null) ? ['kindValue','kindText','inversion','inversionText','bass','degrees'] : []),
        'position','frame','printFrame'] };
      if (element.getAttribute('print-object') === 'no') view.visible = false;
      const arrangement = element.getAttribute('arrangement');
      if (arrangement === 'horizontal' || arrangement === 'vertical' || arrangement === 'diagonal') view.arrangement = arrangement;
      if (chords.some(chord => chord.function !== null))
        view.diagnostics.push(diagnostic('functional-harmony', 'Functional harmony groups retain their original notation.'));
    }
    else if (name === 'lyric') {
      const lyric = readLyric(element);
      view = { ...common, kind: 'lyric', noteId: note!.view.id, ...lyric, editableFields: ['verse', ...(lyric.runs.length ? ['runs', 'syllabics', 'extend'] : lyric.extend ? ['extend'] : [])] };
    }
    else if (span) {
      view = { ...common, kind: 'endpoint', spanKind: span, type: element.getAttribute('type') ?? '', number: span === 'ending' ? 1 : Number(element.getAttribute('number') ?? 1),
        ...(direction ? { directionId: direction.getAttribute('id')! } : note ? { noteId: note.view.id } : {}), xmlOrder: order.get(element)! };
    }
    else if (name === 'bar-style') view = {...common,kind:'barline',barPosition:barPosition(element,position), style:annotationText(element),editableFields:['style','position']};
    else if (name === 'repeat') view = {...common,kind:'repeat',barPosition:barPosition(element,position),direction:element.getAttribute('direction') ?? '',times:Number(element.getAttribute('times') ?? 2),editableFields:['direction','times','position']};
    else if (name === 'grace' && note) {
      const principal=gracePrincipal(note,notes);
      const chord = note.view.chord || chordLeaders.has(note.view.id);
      view={...common,kind:'grace',noteId:principal?.view.id ?? null,graceNoteId:note.view.id,pitch:note.view.pitch ?? null,style:element.getAttribute('slash')==='yes'?'acciaccatura':'appoggiatura',editableFields:principal && note.view.pitch && !chord ? ['noteId','pitch','style']:[]};
    }
    else if (note) {
      const mark=readNoteMark(element);
      if (mark===undefined) return;
      view={...common,kind:'note-mark',noteId:note.view.id,mark,editableFields:mark?['noteId','mark']:[]};
    }
    else return;
    indexAppearance(element, view);
    if (!view.editableFields.length && view.kind !== 'endpoint' && !view.diagnostics.length) view.diagnostics.push(diagnostic('complex-symbol','This imported symbol retains its original notation.'));
    if (view.kind === 'words' && direction && isInstrumentChangeElement(direction)) {
      // The printed label belongs to a staff. Its sound direction remains part-wide, including during ossias.
      view.position = { ...position, staff: position.staff ?? 1 };
      view.editableFields = [];
    }
    const entry: IndexedAnnotation = { element, view, order: order.get(element)!, ...(direction ? { direction } : {}), ...(note ? { note } : {}) };
    if (view.kind === 'endpoint')
      endpoints.push(entry);
    else
      annotations.push(entry);
  }
  for (const measure of measures) {
    const bass = figuredBassGroups(measure.element);
    if (bass.size) {
      const divisions = new Map(measure.entries.map(entry => [entry.node, entry.divisions]));
      for (const [owner, columns] of bass) {
        const note = notes.get(owner.getAttribute('id')!)!;
        const { partId, measureIndex, staff, voice, id } = note.view;
        let offset = new Fraction(note.view.at).sub(measure.start);
        for (const element of columns) {
          const common = base(element, { partId, measureIndex, staff, voice, offset: offset.toFraction() }, measure);
          const column = readFiguredBass(element, divisions.get(element)!);
          const view: PointAnnotation = { ...common, kind: 'figured-bass', noteId: id, ...column,
            editableFields: ['figures', 'duration', 'placement', 'parentheses', 'visible'] };
          indexAppearance(element, view);
          annotations.push({ element, note, order: order.get(element)!, view });
          if (column.duration) offset = offset.add(column.duration);
        }
      }
    }
    for (const anchor of measure.entries) {
      if (anchor.node.nodeType !== 1)
        continue;
      const element = anchor.node as Element;
      if (element.namespaceURI !== measure.element.namespaceURI)
        continue;
      const position: DirectionPosition = { partId: measure.partId, measureIndex: measure.measureIndex, offset: notationPosition(element, anchor.before, anchor.divisions).toFraction(), staff: childText(element, 'staff') === undefined ? null : Number(childText(element, 'staff')), voice: childText(element, 'voice') ?? null };
      if (element.localName === 'direction') {
        const sound = child(element, 'sound'), listening = child(element, 'listening');
        const common = base(element, position, measure);
        const leaves = childElements(element, 'direction-type').flatMap(type => childElements(type));
        const supported = ['words', 'rehearsal', 'dynamics', 'metronome', 'wedge', 'octave-shift', 'pedal', ...leaves.filter(leaf=>readNavigation(leaf,element)).map(leaf=>leaf.localName!)];
        directions.push({ element, measure, before: anchor.before, divisions: anchor.divisions, view: { id: common.id, position, at: common.at, placement: common.placement, childIds: leaves.filter(leaf => leaf.namespaceURI === element.namespaceURI && supported.includes(leaf.localName!)).map(leaf => leaf.getAttribute('id')!), otherTypes: leaves.filter(leaf => leaf.namespaceURI !== element.namespaceURI || !supported.includes(leaf.localName!)).map(leaf => leaf.tagName), hasSound: !!sound, hasListening: !!listening, sound: sound ? { at: performancePosition(sound, measure.start.add(anchor.before), anchor.divisions, element).toFraction(), tempo: sound.getAttribute('tempo'), dynamics: sound.getAttribute('dynamics') } : null, listening: listening ? { at: performancePosition(listening, measure.start.add(anchor.before), anchor.divisions, element).toFraction() } : null, diagnostics: common.diagnostics } });
        for (const leaf of leaves)
          if (leaf.namespaceURI === element.namespaceURI && supported.includes(leaf.localName!))
            add(leaf, position, measure, element);
      }
      else if (element.localName === 'barline') {
        const side=element.getAttribute('location') ?? 'right';
        if (side==='right' || side==='left') for(const name of ['bar-style','repeat','ending'])
          for(const mark of childElements(element,name)) add(mark,{...position,offset:side==='right'?measure.span.toFraction():'0'},measure);
      }
      else if (element.localName === 'harmony')
        add(element, position, measure);
      else if (element.localName === 'note') {
        const note = notes.get(element.getAttribute('id')!)!;
        const notePosition: DirectionPosition = { partId: measure.partId, measureIndex: measure.measureIndex, offset: new Fraction(note.view.at).sub(measure.start).toFraction(), staff: note.view.staff, voice: note.view.voice };
        const grace=child(element,'grace');
        if(grace) add(grace,notePosition,measure,undefined,note);
        for (const lyric of childElements(element, 'lyric'))
          add(lyric, notePosition, measure, undefined, note);
        for (const container of childElements(element, 'notations'))
          for (const mark of childElements(container))
            if (mark.namespaceURI === element.namespaceURI) {
              if (['articulations','ornaments','technical'].includes(mark.localName!)) {
                for (const leaf of childElements(mark)) if (leaf.namespaceURI === element.namespaceURI) add(leaf,notePosition,measure,undefined,note);
              } else add(mark,notePosition,measure,undefined,note);
            }
      }
    }
  }
  const groups = new Map<string, IndexedAnnotation[]>();
  for (const endpoint of endpoints) {
    const key = endpointGroup(endpoint);
    const group = groups.get(key) ?? [];
    group.push(endpoint);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    group.sort((a, b) => a.order - b.order);
    let pending: IndexedAnnotation[] = [];
    const unresolved = (items: IndexedAnnotation[]) => { for (const entry of items)
      entry.view.diagnostics.push(diagnostic('unresolved-span', 'Inspect the endpoints and explicitly resolve this span.')); };
    for (const entry of group) {
      const endpoint = entry.view as AnnotationEndpoint;
      if (endpoint.type === 'continue') {
        pending.push(entry);
        continue;
      }
      const boundary = pending.find(value => (value.view as AnnotationEndpoint).type !== 'continue');
      if (!boundary) {
        if (pending.length) {
          unresolved(pending);
          pending = [];
        }
        pending.push(entry);
        continue;
      }
      pending.push(entry);
      const a = boundary.view as AnnotationEndpoint, b = endpoint;
      const isStart = (value: AnnotationEndpoint) => spanStart(value.spanKind,value.type);
      const start = isStart(a) ? boundary : isStart(b) ? entry : undefined, end = spanStop(a.spanKind,a.type) ? boundary : spanStop(b.spanKind,b.type) ? entry : undefined;
      if (start && end && start !== end && pending.every(value => !value.view.diagnostics.some(d => d.code === 'duplicate-id'))) {
        const sv = start.view as AnnotationEndpoint, ev = end.view as AnnotationEndpoint;
        const compare = new Fraction(sv.at).compare(ev.at);
        const valid = Number.isInteger(sv.number) && sv.number >= 1 && sv.number <= 16 && (sv.spanKind === 'slur' ? compare <= 0 : compare < 0) && pending.every(value => new Fraction(value.view.at).compare(sv.at) >= 0 && new Fraction(value.view.at).compare(ev.at) <= 0);
        if (valid) {
          const continues = pending.filter(value => (value.view as AnnotationEndpoint).type === 'continue');
          for (const value of pending)
            (value.view as AnnotationEndpoint).spanId = sv.id;
          const view: SpanAnnotation = { id: sv.id, position: sv.position, at: sv.at, placement: sv.placement, diagnostics: sv.diagnostics, kind: sv.spanKind, number: sv.number, startEndpointId: sv.id, endEndpointId: ev.id, continueEndpointIds: continues.map(value => value.view.id), start: sv.noteId ? { noteId: sv.noteId } : sv.position, end: ev.noteId ? { noteId: ev.noteId } : ev.position, endpoints: pending.map(value => value.view as AnnotationEndpoint), editableFields: [], ...spanProperties(start,end) };
          annotations.push({ ...start, view });
        }
        else
          unresolved(pending);
      }
      else
        unresolved(pending);
      pending = [];
    }
    if (pending.length)
      unresolved(pending);
  }
  annotations.push(...endpoints.filter(entry => !(entry.view as AnnotationEndpoint).spanId));
  annotations.sort((a, b) => a.order - b.order);
  return { annotations, directions, endpoints, ambiguousIds, chordLeaders };
}
