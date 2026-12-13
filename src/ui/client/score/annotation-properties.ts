import { contextAt, type indexMusicXml } from '../../../score/index.js';
import { harmonyFrameProperties } from './harmony-frame-properties.js';
import { noteViewPosition } from '../../../score/position-label.js';
import { scoreMeasureChoices } from './property-fields.js';
import type { ScoreSection } from '../../../score/section-mark.js';
import { staffSpacesFromTenths, scoreBarChoiceLabels, scorePositionLabel, scorePartLabel, harmonyKindLabel, noteValueLabel, notePitchLabel, writtenPitchLabel } from './labels.js';
import Fraction from 'fraction.js';
import { Decimal } from 'decimal.js';
import { ANNOTATION_OFFSETS, DYNAMIC_SYMBOLS, HARMONY_KINDS, NUMERAL_MODES, isPositionableAnnotation, type AnnotationOffsets, type AnnotationOffsetPatch, type HarmonyNumeral, type HarmonyChordView, type AnnotationEndpoint, type DirectionPosition, type DynamicMark, type HarmonyDegree, type Placement, type ScoreAnnotation, type ScoreDirection, type Syllabic } from '../../../score/annotation-types.js';
import { NOTE_VALUES, SCORE_ARTICULATIONS, type ScoreEdit, type ScoreOwnerEdit, type ScoreNote, type ScorePosition, type WrittenDuration, type WrittenPitch } from '../../../score/types.js';
import { isImeKeyboardEvent } from '../ime-keyboard.js';
import { isNotationSymbolKind, noteMarkLabel, NOTATION_SYMBOL_LABELS, SYMBOL_VALUE_LABELS } from './notation-symbol-labels.js';
import { spanStart, spanStop } from '../../../score/symbol-span-index.js';
import { HARMONY_SYMBOL_ERROR, parseHarmonySymbol } from '../../../score/harmony-symbol.js';
import { initializeHarmony, previewHarmonyChange } from '../../../score/harmony-write.js';
import { requireNumeralKey } from '../../../score/harmony-numeral.js';
import { readHarmony } from '../../../score/annotation-index.js';
import { figuredBassRoom } from '../../../score/figured-bass.js';
import { formatBassFigures, parseBassFigures } from '../../../score/figured-bass-input.js';
import { rational } from '../../../score/rhythm-time.js';

export type AnnotationTarget = ScoreAnnotation | ScoreDirection;
export type AnnotationCategory = 'section' | 'words' | 'rehearsal' | 'dynamics' | 'tempo' | 'harmony' | 'figured-bass' | 'lyric' | 'articulation' | 'slur' | 'wedge';
export type AnnotationPreset =
  | { kind: 'words' | 'rehearsal'; text: string }
  | { kind: 'dynamics'; marks: DynamicMark[] }
  | { kind: 'tempo'; beat: WrittenDuration; perMinute: string }
  | { kind: 'harmony'; kindValue: typeof HARMONY_KINDS[number] }
  | { kind: 'articulation'; articulation: typeof SCORE_ARTICULATIONS[number] }
  | { kind: 'wedge'; shape: 'crescendo' | 'diminuendo' };
export const ANNOTATION_CATEGORIES: readonly [AnnotationCategory, string][] = [['words', 'Text'], ['rehearsal', 'Rehearsal mark'], ['dynamics', 'Dynamics'], ['tempo', 'Tempo'], ['harmony', 'Chord symbol'], ['figured-bass', 'Figured bass'], ['lyric', 'Lyrics'], ['articulation', 'Articulations'], ['slur', 'Slur'], ['wedge', 'Crescendo / diminuendo']];
const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;
function annotationTypeLabel(target: AnnotationTarget): string {
  const kind = 'kind' in target ? target.kind : 'direction';
  return 'kind' in target && target.kind === 'endpoint'
    ? target.spanKind === 'slur'
      ? target.type === 'stop' ? 'Slur end (unpaired)' : target.type === 'continue' ? 'Slur continuation (unpaired)' : 'Slur start (unpaired)'
      : target.spanKind === 'wedge' ? target.type === 'stop' ? 'Wedge end (unpaired)' : target.type === 'continue' ? 'Wedge continuation (unpaired)' : 'Wedge start (unpaired)' : 'Unpaired endpoint'
    : isNotationSymbolKind(kind) ? NOTATION_SYMBOL_LABELS[kind] : ANNOTATION_CATEGORIES.find(([key]) => key === kind)?.[1] ?? 'Marking group';
}
export function annotationLabel(target: AnnotationTarget, index: ReturnType<typeof indexMusicXml>): string {
  const label = annotationTypeLabel(target);
  let value = '';
  if ('kind' in target) {
    if (target.kind === 'words' || target.kind === 'rehearsal') value = target.text;
    else if (target.kind === 'lyric') {
      const text = target.runs.map(run => run.text).filter(Boolean).join(' · ');
      const extend = {start:'Lyric extension start', continue:'Lyric extension continuation', stop:'Lyric extension end', untyped:'Lyric extension'};
      value = [t('Verse')+' '+target.verse, text || (target.extend && t(extend[target.extend]))].filter(Boolean).join(' · ');
    }
    else if (target.kind === 'tempo') value = target.value ? `${t(noteValueLabel(target.value.beat.value))}${'.'.repeat(target.value.beat.dots)} = ${target.value.perMinute}` : '';
    else if (target.kind === 'dynamics') value = target.marks.map(mark => 'symbol' in mark ? mark.symbol : mark.text).join(' ');
    else if (target.kind === 'harmony') value = target.chords.map(chord => `${chord.symbol} · ${t(harmonyKindLabel(chord.kind))}`).join(' · ');
    else if (target.kind === 'figured-bass') {
      const figures = formatBassFigures(target.figures);
      value = target.parentheses ? `(${figures})` : figures;
    }
    else if (target.kind === 'wedge' && target.shape) value = t(target.shape === 'crescendo' ? 'Crescendo' : 'Diminuendo');
    else if (target.kind === 'endpoint') value = (isNotationSymbolKind(target.spanKind) ? t(NOTATION_SYMBOL_LABELS[target.spanKind]) + ' · ' : '') + String(target.number);
    else if (target.kind === 'note-mark') value = target.mark ? t(noteMarkLabel(target.mark)) : '';
    else if (target.kind === 'grace') {
      const grace = index.view.notes.find(note => note.id === target.graceNoteId);
      value = grace ? notePitchLabel(index.view, grace) : target.pitch ? writtenPitchLabel(target.pitch) : '';
    }
    else if (target.kind === 'barline') value = t(SYMBOL_VALUE_LABELS[target.style] ?? target.style);
    else if (target.kind === 'repeat') value = t(target.direction === 'forward' ? 'Repeat start' : 'Repeat end');
    else if (target.kind === 'navigation') value = t(SYMBOL_VALUE_LABELS[target.symbol]!);
  } else {
    value = index.view.annotations.filter(annotation => target.childIds.includes(annotation.id) || 'endpoints' in annotation && annotation.endpoints.some(endpoint => target.childIds.includes(endpoint.id)))
      .map(annotation => annotation.kind === 'words' || annotation.kind === 'rehearsal' ? annotation.text : t(ANNOTATION_CATEGORIES.find(([key]) => key === annotation.kind)?.[1] ?? 'Unpaired endpoint')).join(' / ');
  }
  function location(position: DirectionPosition, includePart: boolean) {
    const beat = scorePositionLabel(index, { ...position, staff: position.staff ?? 1 });
    return includePart ? scorePartLabel(index.view.parts, position.partId) + ' · ' + beat : beat;
  }
  const start = location(target.position, true);
  const end = 'endpoints' in target && target.endpoints.find(endpoint => endpoint.id === target.endEndpointId);
  return [t(label), value, end ? start + ' → ' + location(end.position, end.position.partId !== target.position.partId) : start].filter(Boolean).join(' · ');
}

/** Context fields read canonical views; the workspace owns their revision and submission. */
export function createAnnotationProperties(options: {
  index: ReturnType<typeof indexMusicXml>; target?: AnnotationTarget | undefined; category: AnnotationCategory; position: ScorePosition; note?: ScoreNote | undefined;
  onCategory(category: AnnotationCategory): void; onSubmit(): void; onCancel(): void; onReload(): void;
  onHideWord?: (() => void) | undefined;
  onLyricFlow(verse: string): void;
  onPick(active: boolean): void; onTarget(id: string): void;
  projectBeat?: string | undefined; section?: ScoreSection | undefined;
  initialVerse?: string | undefined; onNextLyric?: ((verse: string) => void) | undefined;
  onNextFigures?: (() => void) | undefined; onAppendFigures?: (() => void) | undefined;
  preset?: AnnotationPreset | undefined;
}) {
  const element = document.createElement('div'); element.className = 'score-annotation-properties';
  const controls: (HTMLInputElement | HTMLSelectElement | HTMLButtonElement)[] = [];
  let frameFields: HTMLFieldSetElement | undefined;
  let harmonyFocus: (() => HTMLElement | undefined) | undefined;
  let figuresInput: HTMLInputElement | undefined;
  const translations: (() => void)[] = [];
  const locked = new Set<Element>();
  const target = options.target, kind = options.section ? 'section' : target ? 'kind' in target ? target.kind : 'direction' : options.category;
  const nativeHarmony = kind === 'harmony' && target
    ? options.index.annotations.annotations.find(entry => entry.view.kind === 'harmony' && entry.view.id === target.id)?.element
    : undefined;
  const annotation = options.section ? undefined : target;
  const fields = annotation && 'editableFields' in annotation ? new Set(annotation.editableFields) : undefined;
  const duplicate = target?.diagnostics.some(value => value.code === 'duplicate-id') ?? false;
  let read: () => ScoreOwnerEdit[] = () => [], picking: 'start' | 'end' | undefined, endpointPreview = !target, generation = 0;
  let pickNote: (note: ScoreNote) => boolean = () => false;
  let preview: () => string[] = () => [];
  const group = document.createElement('div'); group.className = 'score-property-group'; element.append(group);
  function label(text: string, control: HTMLElement, parent: HTMLElement = group) {
    const wrapper = document.createElement('label'), caption = document.createElement('span'); caption.dataset.label = text; caption.textContent = t(text); wrapper.append(caption, control); parent.append(wrapper); return wrapper;
  }
  function input(name: string, value: string, title: string, type = 'text', parent: HTMLElement = group) {
    const node = document.createElement('input'); node.type = type; node.name = `annotation-${name}`; node.value = value; controls.push(node); label(title, node, parent); return node;
  }
  // Single-line inputs strip line breaks and number inputs normalize imported values.
  function nativeInput(name: string, value: string, title: string, type = 'text', parent: HTMLElement = group) {
    const node = input(name, type === 'number' ? value.trim() : value, title, type, parent), initial = node.value;
    return { node, read: () => node.value === initial ? value : node.value };
  }
  function select(name: string, values: readonly (readonly [string, string])[], value: string, title: string, parent: HTMLElement = group, localizeOptions = true) {
    const node = document.createElement('select'); node.name = `annotation-${name}`;
    for (const [id, text] of values) { const option = document.createElement('option'); option.value = id; if (localizeOptions) option.dataset.label = text; option.textContent = localizeOptions ? t(text) : text; node.append(option); }
    if (![...node.options].some(option => option.value === value)) { const option = document.createElement('option'); option.value = value; option.textContent = value; node.append(option); }
    node.value = value; controls.push(node); label(title, node, parent); return node;
  }
  function button(text: string, action: () => void, parent: HTMLElement = group) {
    const node = document.createElement('button'); node.type = 'button'; node.className = 'secondary'; node.dataset.label = text; node.textContent = t(text); node.addEventListener('click', () => { action(); refreshDisabled(); }); parent.append(node); controls.push(node); return node;
  }
  function detail(title: string) {
    const node = document.createElement('details'); node.className = 'score-position'; const summary = document.createElement('summary'); summary.dataset.label = title; summary.textContent = t(title);
    const content = document.createElement('div'); content.className = 'score-position-fields'; node.append(summary, content); element.append(node); return content;
  }
  function permit(node: HTMLElement, field: string) { if (fields && !fields.has(field)) for (const control of [node, ...node.querySelectorAll('input,select,button')]) locked.add(control); }
  function location(name: string, original: DirectionPosition, parent: HTMLElement) {
    const part = select(`${name}-part`, options.index.view.parts.map(part => [part.id, part.name || part.id]), original.partId, 'Part', parent, false);
    const measure = select(`${name}-measure`, [], '', 'Measure', parent);
    const choices = scoreMeasureChoices(measure);
    const offset = input(`${name}-beat`, new Fraction(original.offset).add(1).toFraction(), 'Quarter beat', 'text', parent);
    const staff = input(`${name}-staff`, original.staff === null ? '' : String(original.staff), 'Staff', 'number', parent); staff.min = '1'; staff.step = '1';
    const voice = input(`${name}-voice`, original.voice ?? '', 'Voice', 'text', parent);
    const sync = (value?: string) => choices(options.index.view.parts.find(item => item.id === part.value), value);
    sync(String(original.measureIndex + 1));
    part.addEventListener('change', () => sync()); translations.push(() => sync());
    const value = (): DirectionPosition => {
      const result = { partId: part.value, measureIndex: Number(measure.value) - 1, offset: new Fraction(offset.value).sub(1).toFraction(), staff: staff.value ? Number(staff.value) : null, voice: voice.value || null };
      if (!options.index.view.parts.find(part => part.id === result.partId)?.measures[result.measureIndex]) throw new Error('Choose an existing measure for the annotation.');
      return result;
    };
    return { element: parent, value, changed: () => JSON.stringify(value()) !== JSON.stringify(original), set(next: DirectionPosition) { part.value = next.partId; sync(String(next.measureIndex + 1)); offset.value = new Fraction(next.offset).add(1).toFraction(); staff.value = next.staff === null ? '' : String(next.staff); voice.value = next.voice ?? ''; } };
  }
  function place(value: Placement | null, nullable = false, parent: HTMLElement = group) {
    return select('placement', [...(nullable ? [['', 'Automatic'] as const] : []), ['above', 'Above'], ['below', 'Below']], value ?? (nullable ? '' : 'above'), 'Placement', parent);
  }
  const patch = (change: Extract<ScoreEdit, { type: 'update-annotation' }>['change']): ScoreEdit[] => [{ type: 'update-annotation', annotationId: target!.id, change }];
  const category = !target ? select('type', options.projectBeat === undefined ? ANNOTATION_CATEGORIES : [['section','Project section'],...ANNOTATION_CATEGORIES], options.category, 'Type') : undefined;
  category?.addEventListener('change', () => { picking = undefined; options.onPick(false); options.onCategory(category.value as AnnotationCategory); });
  if (target) { const title = document.createElement('output'); const translate = () => { title.textContent = t(options.section ? 'Project section' : annotationTypeLabel(target)); title.setAttribute('aria-label', annotationLabel(target, options.index)); }; translate(); translations.push(translate); group.append(title); }
  const basePosition: DirectionPosition = target?.position ?? { ...options.position };
  let position: ReturnType<typeof location> | undefined, placement: HTMLSelectElement | undefined;
  if (['words', 'rehearsal', 'dynamics', 'tempo', 'harmony'].includes(kind) && !target || kind === 'direction' || kind === 'harmony') {
    const body = detail('Position'); position = location('position', basePosition, body);
    if (kind === 'harmony') { const voice = body.querySelector('[name=annotation-position-voice]')!; voice.closest('label')!.remove(); }
    if (!target || kind === 'direction') placement = place(target ? target.placement : 'above', kind === 'direction', body);
  }
  if (kind === 'section') {
    const text = input('text', options.section?.text ?? '', 'Section name');
    const at = input('project-beat', options.section?.at ?? options.projectBeat ?? '0', 'Project beat');
    read = () => {
      if (options.section && options.section.text === text.value && options.section.at === at.value) return [];
      return options.section ? [{type:'update-section',sectionId:options.section.id,at:at.value,text:text.value}] : [{type:'add-section',at:at.value,text:text.value}];
    };
  } else if (kind === 'words' || kind === 'rehearsal') {
    const text = nativeInput('text', target && 'text' in target ? target.text : options.preset?.kind === kind ? options.preset.text : '', 'Text');
    text.node.className = 'score-annotation-text'; permit(text.node, 'text');
    read = () => target ? patch({ kind, text: text.read(), ...changedOffsets() }) : [{ type: 'insert-annotation',
      annotation: { kind, position: position!.value(), placement: placement!.value as Placement, text: text.read(), ...newOffsets() } }];
  } else if (kind === 'dynamics') {
    const body = document.createElement('div'); body.className = 'score-property-group'; group.append(body);
    const rows: { symbol: HTMLSelectElement; text: ReturnType<typeof nativeInput> }[] = [];
    const add = (mark: DynamicMark) => {
      const node = document.createElement('div'); node.className = 'score-property-group'; body.append(node);
      const symbol = select(`dynamic-${rows.length}`, [...DYNAMIC_SYMBOLS.map(value => [value, value] as const), ['other', 'Other']], 'symbol' in mark ? mark.symbol : 'other', 'Dynamics', node);
      const text = nativeInput(`dynamic-text-${rows.length}`, 'text' in mark ? mark.text : '', 'Text', 'text', node);
      const sync = () => { text.node.closest('label')!.hidden = symbol.value !== 'other'; }; symbol.addEventListener('change', sync); sync();
      const row = { symbol, text }; rows.push(row);
      button('Remove mark', () => { rows.splice(rows.indexOf(row), 1); node.remove(); }, node);
    };
    const marks = target && 'marks' in target ? target.marks : options.preset?.kind === 'dynamics' ? options.preset.marks : [{ symbol: 'mf' } as const]; for (const mark of marks) add(mark);
    button('Add mark', () => add({ symbol: 'p' }), body); permit(body, 'marks');
    read = () => {
      const marks = rows.map(({ symbol, text }): DynamicMark => symbol.value === 'other' ? { text: text.read() } : { symbol: symbol.value as typeof DYNAMIC_SYMBOLS[number] });
      return target ? patch({ kind, marks, ...changedOffsets() }) : [{ type: 'insert-annotation',
        annotation: { kind, position: position!.value(), placement: placement!.value as Placement, marks, ...newOffsets() } }];
    };
  } else if (kind === 'tempo') {
    const value = target && 'value' in target ? target.value : options.preset?.kind === 'tempo' ? options.preset : { beat: { value: 'quarter', dots: 0 } as WrittenDuration, perMinute: '120' };
    if (target && 'directionId' in target && options.index.view.directions.find(direction => direction.id === target.directionId)?.sound?.tempo) { const hint = document.createElement('output'); hint.dataset.label = 'This marking group also has an independent playback tempo.'; hint.textContent = t(hint.dataset.label); element.append(hint); }
    if (value) {
      const beat = select('beat-unit', NOTE_VALUES.map(value => [value, noteValueLabel(value)]), value.beat.value, 'Beat unit');
      const dots = select('dots', [0, 1, 2, 3].map(value => [String(value), String(value)]), String(value.beat.dots), 'Dots');
      const bpm = nativeInput('per-minute', value.perMinute, 'Per minute', 'number'); bpm.node.min = '0.000001'; bpm.node.step = 'any'; permit(beat, 'beat'); permit(dots, 'beat'); permit(bpm.node, 'perMinute');
      read = () => {
        const tempo = { beat: { value: beat.value as WrittenDuration['value'], dots: Number(dots.value) }, perMinute: bpm.read() };
        return target ? patch({ kind, ...tempo, ...changedOffsets() }) : [{ type: 'insert-annotation',
          annotation: { kind, position: position!.value(), placement: placement!.value as Placement, ...tempo, ...newOffsets() } }];
      };
    } else read = () => patch({ kind, ...changedOffsets() });
  } else if (kind === 'harmony') {
    const harmony = target && 'chords' in target ? target : undefined;
    const chord = select('chord', harmony?.chords.map(value => [String(value.index), `${value.index + 1} · ${value.symbol} ${t(harmonyKindLabel(value.kind))}`]) ?? [['0', '1']], '0', 'Chord group', group, false);
    chord.closest('label')!.hidden = !harmony || harmony.chords.length < 2;
    translations.push(() => { for (const option of chord.options) { const value = harmony?.chords.find(value => value.index === Number(option.value)); if (value) { delete option.dataset.label; option.textContent = `${value.index + 1} · ${value.symbol} ${t(harmonyKindLabel(value.kind))}`; } } });
    const notation = select('notation', [['root','Absolute chord'],['numeral','Roman numeral']], 'root', 'Chord notation');
    notation.closest('label')!.hidden = !!harmony;
    const chosen = () => harmony?.chords[Number(chord.value)];
    const roman = () => harmony ? chosen()?.numeral != null : notation.value === 'numeral';
    const symbol = input('symbol', '', 'Chord text'); symbol.className = 'score-annotation-text'; symbol.maxLength = 256; symbol.autocomplete = 'off'; symbol.spellcheck = false;
    const symbolStatus = document.createElement('output'); symbolStatus.className = 'score-harmony-status'; symbolStatus.setAttribute('aria-live', 'polite'); group.append(symbolStatus);
    const body = detail('Chord details');
    const diagram = harmonyFrameProperties(detail('Chord diagram'), harmony ?? {}, () => {
      let where: DirectionPosition;
      try { where = position!.value(); } catch { return; }
      const measure = options.index.measures.find(value => value.partId === where.partId && value.measureIndex === where.measureIndex);
      const setup = measure?.contexts.findLast(context => context.at.compare(where.offset) <= 0)?.staffSetups.get(where.staff ?? 1);
      return setup?.raw.some(value => value !== undefined) ? setup.effective : undefined;
    }, () => { generation++; refreshDisabled(); });
    position!.element.addEventListener('input', diagram.refreshReference);
    position!.element.addEventListener('change', diagram.refreshReference);
    frameFields = diagram.fieldset; translations.push(diagram.translate);
    const root = select('root', ['C', 'D', 'E', 'F', 'G', 'A', 'B'].map(step => [step, step]), 'C', 'Root', body);
    const alter = input('alter', '0', 'Alteration', 'number', body); alter.step = 'any';
    const numeral = select('numeral', ['I','II','III','IV','V','VI','VII'].map((label, i) => [String(i + 1), label]), '1', 'Scale degree', body);
    const numeralAlter = input('numeral-alter', '', 'Degree alteration', 'number', body); numeralAlter.step = 'any';
    const keySource = select('key-source', [['inherit','Score key'],['local','Local key']], 'inherit', 'Tonal context', body);
    const keyFifths = input('key-fifths', '0', 'Key fifths', 'number', body); keyFifths.step = '1'; keyFifths.required = true;
    const modeLabels = { major:'Major key', minor:'Minor key', 'natural minor':'Natural minor', 'harmonic minor':'Harmonic minor', 'melodic minor':'Melodic minor' };
    const keyMode = select('key-mode', NUMERAL_MODES.map(mode => [mode, modeLabels[mode]]), 'major', 'Key mode', body);
    const numeralText = input('numeral-text', '', 'Degree display text', 'text', body);
    const kindValue = select('kind', HARMONY_KINDS.map(value => [value, harmonyKindLabel(value)]), 'major', 'Chord kind', body);
    const qualityText = input('kind-text', '', 'Quality display text', 'text', body);
    const inversion = input('inversion', '', 'Inversion', 'number', body); inversion.min = '0'; inversion.step = '1';
    const inversionText = input('inversion-text', '', 'Inversion display text', 'text', body);
    for (const field of [numeralText,qualityText,inversionText]) field.maxLength = 256;
    const bass = select('bass', [['', 'None'], ...['C', 'D', 'E', 'F', 'G', 'A', 'B'].map(step => [step, step] as const)], '', 'Bass note', body);
    const bassAlter = input('bass-alter', '0', 'Bass alteration', 'number', body); bassAlter.step = 'any';
    const degreeRows = document.createElement('div'); degreeRows.className = 'score-property-group'; body.append(degreeRows);
    const editedSpelling = new Set<EventTarget>();
    let textEdited = false, kindText: string | null = null, invalidSymbol = false;
    let degrees: { node: HTMLElement; value: HTMLInputElement; alter: HTMLInputElement; type: HTMLSelectElement; printObject?: boolean }[] = [];
    function addDegree(degree: HarmonyDegree) {
      const node = document.createElement('div'); node.className = 'score-property-group'; degreeRows.append(node);
      const value = input('degree-value', String(degree.value), 'Degree', 'number', node); value.min = '1'; value.step = '1';
      const alteration = input('degree-alter', String(degree.alter), 'Alteration', 'number', node); alteration.step = 'any';
      const type = select('degree-type', [['add', 'Add'], ['alter', 'Alter'], ['subtract', 'Subtract']], degree.type, 'Type', node);
      const row = { node, value, alter: alteration, type, ...(degree.printObject !== undefined ? { printObject: degree.printObject } : {}) }; degrees.push(row); button('Remove degree', () => { degrees = degrees.filter(value => value !== row); node.remove(); structureChanged(true); }, node);
    }
    const addDegreeButton = button('Add degree', () => { addDegree({ value: 9, alter: 0, type: 'add' }); structureChanged(true); }, body);
    function numeralValues(): HarmonyNumeral {
      return { value: Number(numeral.value), alter: numeralAlter.value === '' ? null : Number(numeralAlter.value),
        ...(editedSpelling.has(numeralText) ? { text: numeralText.value || (chosen()?.numeralText === '' ? '' : null) } : {}),
        key: keySource.value === 'local' ? { fifths: Number(keyFifths.value), mode: keyMode.value as typeof NUMERAL_MODES[number] } : null };
    }
    function numeralChanges(old: HarmonyChordView) {
      const prior = { value: Number(old.numeral), alter: old.numeralAlter ?? null, text: old.numeralText ?? null, key: old.numeralKey ?? null };
      return Object.fromEntries(Object.entries(numeralValues()).filter(([key,v]) => JSON.stringify(prior[key as keyof typeof prior]) !== JSON.stringify(v)));
    }
    function inversionValues() {
      const old = chosen(), value = inversion.value ? Number(inversion.value) : null;
      const text = inversionText.value || (old?.inversionText === '' ? '' : null);
      return { ...(value !== (old?.inversion ?? null) ? { inversion: value } : {}),
        ...(value !== null && editedSpelling.has(inversionText) ? { inversionText: text } : {}) };
    }
    function structure() {
      const chordFields = { kindValue: kindValue.value as typeof HARMONY_KINDS[number], bass: bass.value ? { step: bass.value as WrittenPitch['step'], alter: Number(bassAlter.value) } : null,
        degrees: degrees.map(row => ({ value: Number(row.value.value), alter: Number(row.alter.value), type: row.type.value as HarmonyDegree['type'], ...(row.printObject !== undefined ? { printObject: row.printObject } : {}) })),
        ...(roman() ? (qualityText.value || chosen() ? { kindText: qualityText.value || (chosen()?.text === '' ? '' : null) } : {}) : { kindText }),
        ...inversionValues() };
      if (!roman()) return { ...chordFields, root: { step: root.value as WrittenPitch['step'], alter: Number(alter.value) } };
      const n = numeralValues();
      return { ...chordFields, numeral: { value:n.value, ...(n.alter != null ? {alter:n.alter} : {}), ...(n.text !== undefined ? {text:n.text} : {}), ...(n.key ? {key:n.key} : {}) } };
    }
    const draftValue = () => textEdited ? { symbol: symbol.value.trim(), ...inversionValues() } : structure();
    function chordEdits() {
      const old = chosen();
      if (!old || old.function !== null) return [];
      const draft = draftValue();
      if ('symbol' in draft) {
        const parsed = parseHarmonySymbol(draft.symbol);
        const prior = { root: old.root, kindValue: old.kind, bass: old.bass, degrees: old.degrees, kindText: old.text };
        const equal = Object.entries(parsed).every(([field, value]) => field === 'root' && parsed.kindValue === 'none' || JSON.stringify(value) === JSON.stringify(prior[field as keyof typeof prior]));
        const change = { kind: 'harmony' as const, chordIndex: old.index, ...draft };
        return equal && draft.inversion === undefined && (draft.inversionText === undefined || draft.inversionText === (old.inversionText ?? null)) && !position?.changed()
          && nativeHarmony && old.symbol === previewHarmonyChange(nativeHarmony, change).symbol ? [] : patch(change);
      }
      const { numeral: n, ...common } = 'numeral' in draft ? draft : { ...draft, numeral: undefined };
      const prior = { root: old.root, kindValue: old.kind, kindText: old.text, inversion: old.inversion,
        inversionText: old.inversionText ?? null, bass: old.bass, degrees: old.degrees };
      const fields = Object.fromEntries(Object.entries(common).filter(([name, value]) =>
        JSON.stringify(value) !== JSON.stringify(prior[name as keyof typeof prior])));
      const numeralFields = n ? numeralChanges(old) : {};
      if (!Object.keys(fields).length && !Object.keys(numeralFields).length) return [];
      if (n?.text !== undefined) numeralFields.text = n.text;
      return patch({ kind: 'harmony', chordIndex: old.index, ...fields,
        ...(Object.keys(numeralFields).length ? { numeral: numeralFields } : {}),
        ...(common.inversionText !== undefined ? { inversionText: common.inversionText } : {}) });
    }
    function summary() {
      const where = position!.value(), bar = options.index.measures.find(m => m.partId === where.partId && m.measureIndex === where.measureIndex);
      if (!bar) return undefined;
      const key = contextAt(bar, new Fraction(where.offset), where.staff ?? 1).key;
      if (harmony && nativeHarmony) {
        const edit = chordEdits()[0];
        return edit?.type === 'update-annotation' && edit.change.kind === 'harmony'
          ? previewHarmonyChange(nativeHarmony, edit.change, key) : chosen();
      }
      return readHarmony(initializeHarmony(bar.element.ownerDocument!.createElement('harmony'), {kind:'harmony',position:where,placement:'above',...draftValue()}, (_harmony, _index, numeral) => requireNumeralKey(numeral, key)))[0];
    }
    let structuralError = '';
    function status() {
      structuralError = '';
      try {
        const preview = invalidSymbol ? undefined : summary();
        symbolStatus.textContent = invalidSymbol ? t(HARMONY_SYMBOL_ERROR) : preview?.symbol ?? '';
        if (preview) {
          if (!editedSpelling.has(numeralText)) numeralText.value = preview.numeralText ?? '';
          if (!editedSpelling.has(inversionText)) inversionText.value = preview.inversionText ?? '';
        }
      }
      catch (error) { structuralError = error instanceof Error ? error.message : String(error); symbolStatus.textContent = t(structuralError); }
      symbol.setCustomValidity(invalidSymbol ? t(HARMONY_SYMBOL_ERROR) : '');
      symbol.setAttribute('aria-invalid', String(invalidSymbol));
    }
    translations.push(status);
    function show(control: HTMLInputElement | HTMLSelectElement, visible: boolean) {
      control.closest('label')!.hidden = !visible;
      if (visible) locked.delete(control); else locked.add(control);
    }
    function visibility() {
      const isRoman = roman(), legacy = chosen()?.function != null, local = isRoman && keySource.value === 'local';
      show(symbol, !isRoman); if (legacy) locked.add(symbol);
      show(root, !isRoman && !legacy); show(alter, !isRoman && !legacy);
      for (const control of [numeral,numeralAlter,numeralText,qualityText,keySource]) show(control, isRoman);
      show(keyFifths,local); show(keyMode,local);
      show(inversionText, !legacy && inversion.value !== '');
    }
    function structureChanged(suffix: boolean) {
      textEdited = false; invalidSymbol = false;
      if (suffix && !roman()) { kindText = null; for (const row of degrees) delete row.printObject; }
      visibility(); status(); symbol.value = structuralError ? '' : symbolStatus.textContent ?? '';
    }
    const onStructure = (event: Event) => {
      if (event.target === numeralText || event.target === inversionText) editedSpelling.add(event.target);
      if (textEdited && (event.target === inversion || event.target === inversionText)) { visibility(); status(); }
      else structureChanged(event.target === kindValue || degreeRows.contains(event.target as Node));
    };
    body.addEventListener('input', onStructure); body.addEventListener('change', onStructure);
    position!.element.addEventListener('input', status); position!.element.addEventListener('change', status);
    symbol.addEventListener('input', () => {
      textEdited = true;
      try {
        const value = parseHarmonySymbol(symbol.value);
        root.value = value.root.step; alter.value = String(value.root.alter); kindValue.value = value.kindValue;
        bass.value = value.bass?.step ?? ''; bassAlter.value = String(value.bass?.alter ?? 0); kindText = value.kindText ?? null;
        degrees = []; degreeRows.replaceChildren(); for (const degree of value.degrees) addDegree(degree);
        invalidSymbol = false;
      } catch { invalidSymbol = true; }
      status();
    });
    harmonyFocus = () => harmony && harmony.chords.length > 1 ? chord : roman() ? numeral : symbol.disabled ? undefined : symbol;
    function loadChord() {
      editedSpelling.clear();
      const value = harmony?.chords.find(value => value.index === Number(chord.value)); root.value = value?.root?.step ?? 'C'; alter.value = String(value?.root?.alter ?? 0);
      if (value && ![...kindValue.options].some(option => option.value === value.kind)) { const option = document.createElement('option'); option.value = value.kind; option.textContent = value.kind; kindValue.append(option); }
      kindValue.value = value?.kind ?? (options.preset?.kind === 'harmony' ? options.preset.kindValue : 'major'); bass.value = value?.bass?.step ?? ''; bassAlter.value = String(value?.bass?.alter ?? 0);
      degrees = []; degreeRows.replaceChildren(); for (const degree of value?.degrees ?? []) addDegree(degree);
      numeral.value = value?.numeral != null ? String(Number(value.numeral)) : '1'; numeralAlter.value = String(value?.numeralAlter ?? '');
      numeralText.value = value?.numeralText ?? ''; qualityText.value = value?.text ?? '';
      inversion.value = String(value?.inversion ?? ''); inversionText.value = value?.inversionText ?? '';
      keySource.value = value?.numeralKey ? 'local' : 'inherit'; keyFifths.value = String(value?.numeralKey?.fifths ?? 0);
      keyMode.value = value?.numeralKey?.mode ?? 'major';
      if (value?.numeralKey && !keyMode.value) { const option = document.createElement('option'); option.value = option.textContent = value.numeralKey.mode; keyMode.append(option); keyMode.value = option.value; }
      visibility();
      if (roman()) body.parentElement!.setAttribute('open', '');
      kindText = value?.text ?? null; textEdited = false; invalidSymbol = false; status(); symbol.value = value?.symbol ?? (structuralError ? '' : symbolStatus.textContent ?? '');
      for (const control of [kindValue, bass, bassAlter, inversion, addDegreeButton, ...degreeRows.querySelectorAll('input,select,button')]) {
        if (value?.function != null) locked.add(control); else locked.delete(control);
      }
      permit(symbol, 'symbol'); permit(root, 'root'); permit(alter, 'root'); permit(kindValue, 'kindValue'); permit(bass, 'bass'); permit(bassAlter, 'bass'); permit(degreeRows, 'degrees');
    }
    notation.addEventListener('change', () => { loadChord(); refreshDisabled(); });
    chord.addEventListener('change', () => { loadChord(); refreshDisabled(); }); loadChord();
    read = () => {
      const changes: ScoreEdit[] = [];
      if (invalidSymbol) throw new Error(HARMONY_SYMBOL_ERROR);
      if (structuralError) throw new Error(structuralError);
      if (!target) { const { voice: _, ...where } = position!.value(); return [{ type: 'insert-annotation', annotation: { kind: 'harmony', position: where, placement: placement!.value as Placement, ...draftValue(), ...diagram.changes(), ...newOffsets() } }]; }
      if (position!.changed()) { const { voice: _, ...where } = position!.value(); changes.push({ type: 'move-harmony', harmonyId: target.id, position: where }); }
      changes.push(...chordEdits());
      const appearance = { ...diagram.changes(), ...changedOffsets() };
      if (Object.keys(appearance).length) changes.push(...patch({ kind: 'harmony', chordIndex: Number(chord.value), ...appearance }));
      return changes;
    };
  } else if (kind === 'figured-bass') {
    const column = target && 'figures' in target ? target : undefined;
    const note = options.note;
    const columns = options.index.view.annotations.filter((a): a is Extract<ScoreAnnotation, { kind: 'figured-bass' }> =>
      a.kind === 'figured-bass' && a.noteId === note?.id);
    const initial = column ? formatBassFigures(column.figures) : '';
    const text = input('figures', initial, 'Figures'); figuresInput = text;
    text.placeholder = '#6 4'; text.spellcheck = false; text.autocomplete = 'off';
    const length = input('duration', column?.duration ?? '', 'Duration (quarter notes)');
    const side = place((column ?? columns.at(-1))?.placement ?? 'below');
    const parentheses = input('parentheses', '', 'Parentheses', 'checkbox'); parentheses.checked = column?.parentheses ?? false;
    const visible = input('visible', '', 'Visible', 'checkbox'); visible.checked = column?.visible ?? true;
    permit(text, 'figures'); permit(length, 'duration'); permit(side, 'placement'); permit(parentheses, 'parentheses'); permit(visible, 'visible');
    const duration = () => length.value.trim() ? rational(length.value.trim()) : null;
    const append = button('Add figures on this note', () => options.onAppendFigures?.());
    append.hidden = !!column && column !== columns.at(-1);
    const next = button('Apply and continue', () => options.onNextFigures?.());
    if (!options.onNextFigures) locked.add(next);
    const appendTitle = () => {
      append.title = t(locked.has(append) ? 'Set a shorter duration to add another column on this note.' : 'Add figures on this note');
    };
    const translate = () => {
      text.title = [t('Enter figures such as #6 4 or 6_.'), t('Space separates figures. Enter advances to the next note.')].join(' ');
      length.placeholder = t('Automatic');
      appendTitle();
      next.title = t('Apply and move to the next note');
    };
    const preceding = columns.filter(a => a !== column);
    if (!append.hidden && note && options.onAppendFigures && preceding.every(a => a.duration)) {
      const remaining = preceding.reduce((left, a) => left.sub(a.duration!), figuredBassRoom(options.index, options.index.notes.get(note.id)!));
      const allowAppend = () => {
        locked.add(append);
        let beats;
        try { beats = duration(); } catch { return appendTitle(); }
        if (beats && beats.compare(0) > 0 && beats.compare(remaining) < 0 && text.value.trim()) locked.delete(append);
        appendTitle();
      };
      allowAppend(); group.addEventListener('input', allowAppend); group.addEventListener('change', allowAppend);
    } else locked.add(append);
    translate(); translations.push(translate);
    read = () => {
      if (!note) throw new Error('Select a note for this annotation.');
      if (note.grace) throw new Error('Select a regular note or rest for figured bass.');
      if (!column && !text.value.trim()) return [];
      const figures = column && text.value === initial ? column.figures : parseBassFigures(text.value);
      if (!figures) throw new Error('Enter figures such as #6 4 or 6_.');
      const beats = duration();
      if (beats && beats.compare(0) <= 0) throw new Error('Keep the figures within the duration of this note.');
      const value = { figures, placement: side.value as Placement, parentheses: parentheses.checked, visible: visible.checked };
      if (column) return patch({ kind, ...value, duration: beats?.toFraction() ?? null, ...changedOffsets() });
      return [{ type: 'insert-annotation', annotation: { kind, noteId: note.id, ...value, ...(beats && { duration: beats.toFraction() }), ...newOffsets() } }];
    };
  } else if (kind === 'lyric') {
    const lyric = target && 'runs' in target ? target : undefined;
    const existingLyrics = options.index.view.annotations.filter((value): value is Extract<ScoreAnnotation, { kind: 'lyric' }> => value.kind === 'lyric' && value.noteId === options.note?.id);
    let newVerse = 1; while (existingLyrics.some(value => value.verse === String(newVerse))) newVerse++;
    const verse = input('verse', lyric?.verse ?? options.initialVerse ?? String(newVerse), 'Verse'); permit(verse, 'verse');
    if (lyric) {
      const runs = lyric.runs.map(run => ({ index: run.index, ...nativeInput(`run-${run.index}`, run.text, 'Text run') })); for (const run of runs) permit(run.node, 'runs');
      const body = detail('Lyric details');
      const syllables = lyric.syllabics.map(syllable => ({ index: syllable.syllableIndex, input: select(`syllable-${syllable.syllableIndex}`, [['', 'Automatic'], ['single', 'Single syllable'], ['begin', 'First syllable'], ['middle', 'Middle syllable'], ['end', 'Final syllable']], syllable.value ?? '', 'Syllabic', body) })); for (const syllable of syllables) permit(syllable.input, 'syllabics');
      const extend = select('extend', [['', 'None'], ['untyped', 'Unspecified'], ['start', 'Start extension'], ['continue', 'Continue extension'], ['stop', 'End extension']], lyric.extend ?? '', 'Extend', body); permit(extend, 'extend');
      if (lyric.elisions.length || lyric.name || lyric.contentKind !== 'text') { const info = document.createElement('output'); info.textContent = [lyric.name, lyric.contentKind === 'text' ? '' : t(lyric.contentKind === 'humming' ? 'Humming' : lyric.contentKind === 'laughing' ? 'Laughing' : 'Melisma'), ...lyric.elisions.map(value => value.text)].filter(Boolean).join(' · '); body.append(info); }
      read = () => patch({ kind: 'lyric', verse: verse.value, ...changedOffsets(), ...(fields?.has('runs') ? { runs: runs.map(run => ({ index: run.index, text: run.read() })) } : {}), ...(fields?.has('syllabics') ? { syllabics: syllables.map(value => ({ syllableIndex: value.index, value: (value.input.value || null) as Syllabic | null })) } : {}), ...(fields?.has('extend') ? { extend: (extend.value || null) as typeof lyric.extend } : {}) });
    } else {
      const text = input('text', '', 'Text');
      const existing = button('Edit existing lyric…', () => { const matches = existingLyrics.filter(value => value.verse === verse.value); if (matches.length === 1) options.onTarget(matches[0]!.id); }); existing.hidden = true;
      verse.addEventListener('change', () => {
        const matches = existingLyrics.filter(value => value.verse === verse.value), complex = matches.length > 1 || matches.some(value => value.runs.length !== 1 || value.elisions.length > 0);
        text.value = matches.length === 1 && !complex ? matches[0]!.runs[0]!.text : '';
        if (complex) locked.add(text); else locked.delete(text); existing.hidden = matches.length !== 1; refreshDisabled();
      });
      read = () => {
        if (!options.note) throw new Error('Select a note for this annotation.');
        const matches = existingLyrics.filter(value => value.verse === verse.value);
        if (matches.length > 1 || matches.some(value => value.runs.length !== 1 || value.elisions.length > 0 || value.contentKind !== 'text')) throw new Error('Edit complex lyrics through their individual text runs.');
        if (!matches.length && !text.value || matches.length === 1 && matches[0]!.runs[0]!.text === text.value) return [];
        return [{ type: 'set-lyric', noteId: options.note.id, verse: verse.value, text: text.value }];
      };
    }
    button('Enter lyrics in bulk…', () => options.onLyricFlow(verse.value));
    const next = button('Apply and continue', () => options.onNextLyric?.(verse.value));
    next.dataset.title = 'Apply and move to the next note';
    const translateNext = () => { next.title = t(next.dataset.title!); next.setAttribute('aria-label', next.title); }; translateNext(); translations.push(translateNext);
    if (!options.onNextLyric) locked.add(next);
  } else if (kind === 'articulation') {
    const marks = SCORE_ARTICULATIONS.map(value => { const node = input(value, '', value, 'checkbox'); node.checked = options.note?.articulations.includes(value) || options.preset?.kind === 'articulation' && options.preset.articulation === value; return { value, node }; });
    read = () => { if (!options.note) throw new Error('Select a note for this annotation.'); return marks.filter(mark => mark.node.checked !== options.note!.articulations.includes(mark.value)).map(mark => ({ type: 'set-articulation', noteId: options.note!.id, articulation: mark.value, enabled: mark.node.checked })); };
  } else if (kind === 'slur' || kind === 'wedge') {
    const span = target && 'endpoints' in target ? target : undefined;
    const body = detail('Endpoints'); body.parentElement!.setAttribute('open', '');
    let startId = span && 'noteId' in span.start ? span.start.noteId : options.note?.id ?? '', endId = span && 'noteId' in span.end ? span.end.noteId : '';
    const start = kind === 'wedge' ? location('start', span && !('noteId' in span.start) ? span.start : basePosition, body) : undefined;
    const end = kind === 'wedge' ? location('end', span && !('noteId' in span.end) ? span.end : basePosition, body) : undefined;
    const startLabel = document.createElement('output'), endLabel = document.createElement('output');
    const describe = (id: string) => {
      const note = options.index.notes.get(id)?.view;
      return note ? [scorePartLabel(options.index.view.parts, note.partId), scorePositionLabel(options.index, noteViewPosition(options.index.view, note)), notePitchLabel(options.index.view, note)].join(' · ') : t('Select a note');
    };
    const summary = () => { startLabel.textContent = describe(startId); endLabel.textContent = describe(endId); };
    if (kind === 'slur') { label('Start', startLabel, body); label('End', endLabel, body); summary(); translations.push(summary); }
    const startButton = button('Pick start', () => { endpointPreview = true; picking = 'start'; startButton.setAttribute('aria-pressed', 'true'); endButton.setAttribute('aria-pressed', 'false'); options.onPick(true); }, body), endButton = button('Pick end', () => { endpointPreview = true; picking = 'end'; startButton.setAttribute('aria-pressed', 'false'); endButton.setAttribute('aria-pressed', 'true'); options.onPick(true); }, body);
    placement = place(span ? span.placement : kind === 'slur' ? null : 'above', kind === 'slur' || span?.placement === null);
    const shape = kind === 'wedge' ? select('shape', [['crescendo', 'Crescendo'], ['diminuendo', 'Diminuendo']], span?.shape ?? (options.preset?.kind === 'wedge' ? options.preset.shape : 'crescendo'), 'Shape') : undefined;
    const niente = kind === 'wedge' ? input('niente', '', 'Niente', 'checkbox') : undefined; if (niente) niente.checked = span?.niente ?? false;
    pickNote = note => {
      if (!picking) return false;
      const measure = options.index.view.parts.find(part => part.id === note.partId)!.measures[note.measureIndex]!;
      const where = { partId: note.partId, measureIndex: note.measureIndex, staff: note.staff, voice: note.voice, offset: new Fraction(note.at).sub(measure.at).toFraction() };
      if (picking === 'start') { startId = note.id; start?.set(where); } else { endId = note.id; end?.set(where); }
      generation++; picking = undefined; options.onPick(false); startButton.setAttribute('aria-pressed', 'false'); endButton.setAttribute('aria-pressed', 'false'); summary(); refreshDisabled(); return true;
    };
    preview = () => endpointPreview ? [startId, endId].filter(Boolean) : [];
    read = () => {
      if (kind === 'slur') { if (!startId || !endId) throw new Error('Choose both annotation endpoints.'); const value = { startNoteId: startId, endNoteId: endId, placement: (placement!.value || null) as Placement | null }; return target ? patch({ kind: 'slur', ...value }) : [{ type: 'insert-annotation', annotation: { kind: 'slur', ...value } }]; }
      const value = { start: start!.value(), end: end!.value(), shape: shape!.value as 'crescendo' | 'diminuendo', placement: placement!.value as Placement, niente: niente!.checked }; return target ? patch({ kind: 'wedge', ...value }) : [{ type: 'insert-annotation', annotation: { kind: 'wedge', ...value } }];
    };
  } else if (kind === 'direction') {
    const direction = target as ScoreDirection, body = detail('Marking group contents'); const info = document.createElement('output');
    const translate = () => {
    info.textContent = [...direction.childIds.flatMap(id => { const value = options.index.view.annotations.find(value => value.id === id || 'endpoints' in value && value.endpoints.some(endpoint => endpoint.id === id)); return value ? [annotationLabel(value, options.index)] : []; }), ...direction.otherTypes, ...(direction.sound ? [`${t('Playback')} · ${t('Tempo')} ${direction.sound.tempo ?? '—'} · ${t('Dynamics')} ${direction.sound.dynamics ?? '—'}`] : []), ...(direction.listening ? [t('Listening settings')] : [])].join(' · '); }; translate(); translations.push(translate); body.append(info);
    read = () => [{ type: 'update-direction', directionId: direction.id, ...(position!.changed() ? { position: position!.value() } : {}), placement: (placement!.value || null) as Placement | null }];
  } else if (kind === 'endpoint') {
    const endpoint = target as AnnotationEndpoint;
    const candidates = options.index.view.annotations.filter((value): value is AnnotationEndpoint => value.kind === 'endpoint' && value.spanKind === endpoint.spanKind && value.position.partId === endpoint.position.partId &&
      (endpoint.generated || duplicate ? value.id === endpoint.id : !value.generated && !value.diagnostics.some(diagnostic => diagnostic.code === 'duplicate-id')));
    const starts = candidates.filter(value => spanStart(value.spanKind, value.type)), stops = candidates.filter(value => spanStop(value.spanKind, value.type));
    function labelGroup(marks: AnnotationEndpoint[], caption: (i: number) => HTMLElement) {
      const translate = () => {
        const labels = scoreBarChoiceLabels(marks.map(mark => annotationLabel(mark, options.index)), i => marks[i]!.position.measureIndex + 1);
        labels.forEach((text, i) => { caption(i).textContent = text; });
      };
      translate(); translations.push(translate);
    }
    function endpointPicker(name: string, marks: AnnotationEndpoint[], selected: string, title: string) {
      const picker = select(name, [['', t('Select endpoint')], ...marks.map(mark => [mark.id, ''] as const)], selected, title, group, false);
      picker.options[0]!.dataset.label = 'Select endpoint';
      labelGroup(marks, i => picker.options[i + 1]!);
      return picker;
    }
    const start = endpointPicker('start-endpoint', starts, starts.some(value => value.id === endpoint.id) ? endpoint.id : '', 'Start');
    const end = endpointPicker('end-endpoint', stops, endpoint.type === 'stop' ? endpoint.id : '', 'End');
    const body = detail('Continue endpoints'), middle = candidates.filter(value => value.type === 'continue');
    const continues = middle.map(value => {
      const control = input(`continue-${value.id}`, '', '', 'checkbox', body);
      const caption = control.closest('label')!.querySelector('span')!;
      delete caption.dataset.label;
      control.checked = value.id === endpoint.id;
      return { id: value.id, control, caption };
    });
    labelGroup(middle, i => continues[i]!.caption);
    read = () => starts.some(value => value.id === start.value) && stops.some(value => value.id === end.value)
      ? [{ type: 'resolve-annotation-span', kind: endpoint.spanKind, startEndpointId: start.value, endEndpointId: end.value, continueEndpointIds: continues.filter(value => value.control.checked).map(value => value.id) }]
      : [];
  }
  const mark = annotation && 'kind' in annotation && isPositionableAnnotation(annotation) ? annotation : undefined;
  const insertingMark = !target && kind !== 'lyric' && isPositionableAnnotation({ kind });
  const offsetKeys = insertingMark ? ANNOTATION_OFFSETS : ANNOTATION_OFFSETS.filter(([key]) => mark && fields?.has(key));
  const offsetParent = !offsetKeys.length || kind === 'rehearsal' ? group : position?.element ?? detail('Visual offset');
  const axes = offsetKeys.map(([key, name]) => {
    const original = mark?.[key] ?? null;
    const title = key === 'relativeX' ? 'Right (staff spaces)' : 'Up (staff spaces)';
    const node = input(name, original === null ? '' : staffSpacesFromTenths(original), title, 'number', offsetParent);
    node.step = 'any';
    // Infinity serializes as null, which removes the native offset.
    node.max = String(Number.MAX_VALUE / 10); node.min = '-' + node.max;
    const translate = () => { node.placeholder = t('Automatic'); };
    translate(); translations.push(translate);
    return { key, node, initial: node.value, original };
  });
  if (!position && axes.some(({ original }) => original !== null)) offsetParent.closest('details')?.setAttribute('open', '');
  const resetOffsets = axes.length ? button('Reset offsets', () => {
    for (const { node } of axes) { node.value = ''; fieldValues.delete(node); }
    generation++; axes[0]!.node.focus();
  }, offsetParent) : undefined;
  function changedOffsets(): AnnotationOffsetPatch {
    const changes: AnnotationOffsetPatch = {};
    for (const { key, node, initial, original } of axes) {
      if (node.value === initial) continue;
      const value = node.value ? new Decimal(node.valueAsNumber).mul(10).toNumber() : null;
      if (value !== original) changes[key] = value;
    }
    return changes;
  }
  function newOffsets(): AnnotationOffsets {
    const { relativeX, relativeY } = changedOffsets();
    return { ...(relativeX != null && { relativeX }), ...(relativeY != null && { relativeY }) };
  }
  const directionId = target && 'kind' in target ? 'directionId' in target ? target.directionId : target.kind === 'dynamics' && target.owner.kind === 'direction' ? target.owner.directionId : undefined : undefined;
  if (directionId && !options.section) button('Entire marking group…', () => options.onTarget(directionId), detail('Marking group'));
  if (target?.diagnostics.length) { const diagnostics = document.createElement('div'); diagnostics.className = 'score-annotation-diagnostics'; for (const diagnostic of target.diagnostics) { const line = document.createElement('p'); line.dataset.label = diagnostic.message.source; line.textContent = t(diagnostic.message.source); diagnostics.append(line); } element.append(diagnostics); }
  const actions = document.createElement('div'); actions.className = 'score-form-actions'; group.append(actions);
  const apply = button('Apply', options.onSubmit, actions), cancel = button('Cancel', options.onCancel, actions);
  apply.dataset.scoreAction = 'apply-annotation'; cancel.dataset.scoreAction = 'cancel-annotation';
  const reload = button('Reload annotation fields', options.onReload); reload.hidden = true;
  if (options.onHideWord) button('Hide in this layout', options.onHideWord).dataset.scoreAction = 'hide-layout-word';
  const stale = document.createElement('output'); stale.dataset.label = 'The score changed. Reload these fields before applying.'; stale.textContent = t(stale.dataset.label); stale.hidden = true; group.prepend(stale);
  let blocked = false, invalidated = false;
  function refreshDisabled() {
    const disabled = blocked || invalidated || duplicate || Boolean(annotation && 'generated' in annotation && annotation.generated);
    if (frameFields) frameFields.disabled = disabled;
    for (const control of controls) control.disabled = disabled || locked.has(control);
    if (resetOffsets) resetOffsets.disabled ||= axes.every(({ node }) => !node.value && !node.validity.badInput);
    cancel.disabled = false; reload.disabled = blocked;
    apply.disabled ||= fields?.size === 0 && kind !== 'endpoint';
    if (!apply.disabled) { try { apply.disabled = changedEdits(read()).length === 0; } catch { /* Invalid field drafts remain available for explicit validation. */ } }
  }
  element.addEventListener('keydown', event => {
    if (event.defaultPrevented || isImeKeyboardEvent(event)) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); options.onCancel(); }
    else if (event.key === 'Enter' && event.target instanceof HTMLInputElement && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault(); event.stopPropagation();
      if (figuresInput && options.onNextFigures && group.contains(event.target)) options.onNextFigures();
      else options.onSubmit();
    }
  });
  const fieldValues = new WeakMap<EventTarget, string>();
  const fieldChanged = (event: Event) => {
    const control = event.target;
    if (control instanceof HTMLInputElement || control instanceof HTMLSelectElement) {
      const value = control instanceof HTMLInputElement && control.type === 'checkbox' ? String(control.checked) : control.value;
      // Disabling a focused input commits its native change event after input already updated the draft.
      if (fieldValues.get(control) !== value) { fieldValues.set(control, value); generation++; }
    }
    refreshDisabled();
  };
  element.addEventListener('input', fieldChanged);
  element.addEventListener('change', fieldChanged);
  function changedEdits(edits: ScoreOwnerEdit[]): ScoreOwnerEdit[] {
    if (!target) return edits;
    return edits.flatMap((edit): ScoreOwnerEdit[] => {
      if (edit.type === 'update-direction') {
        const result: Extract<ScoreEdit, { type: 'update-direction' }> = { type: edit.type, directionId: edit.directionId };
        if (edit.position && JSON.stringify(edit.position) !== JSON.stringify(target.position)) result.position = edit.position;
        if (edit.placement !== undefined && edit.placement !== target.placement) result.placement = edit.placement;
        return result.position || result.placement !== undefined ? [result] : [];
      }
      if (edit.type !== 'update-annotation' || !('kind' in target)) return [edit];
      if (target.kind === 'harmony') return [edit];
      let original: Record<string, unknown> = {};
      if (target.kind === 'words' || target.kind === 'rehearsal') original = { text: target.text };
      else if (target.kind === 'dynamics') original = { marks: target.marks };
      else if (target.kind === 'tempo') original = { ...target.value };
      else if (target.kind === 'figured-bass') original = { figures: target.figures, duration: target.duration ?? null, placement: target.placement ?? 'below', parentheses: target.parentheses ?? false, visible: target.visible ?? true };
      else if (target.kind === 'lyric') original = { verse: target.verse, runs: target.runs.map(run => ({ index: run.index, text: run.text })), syllabics: target.syllabics, extend: target.extend };
      else if (target.kind === 'slur') original = { startNoteId: 'noteId' in target.start ? target.start.noteId : undefined, endNoteId: 'noteId' in target.end ? target.end.noteId : undefined, placement: target.placement };
      else if (target.kind === 'wedge') original = { start: target.start, end: target.end, shape: target.shape, placement: target.placement ?? '', niente: target.niente ?? false };
      if (edit.change.kind === 'lyric' && target.kind === 'lyric') {
        if (edit.change.runs) edit = { ...edit, change: { ...edit.change, runs: edit.change.runs.filter(run => target.runs.find(value => value.index === run.index)?.text !== run.text) } };
        if (edit.change.kind === 'lyric' && edit.change.syllabics) edit = { ...edit, change: { ...edit.change, syllabics: edit.change.syllabics.filter(syllable => target.syllabics.find(value => value.syllableIndex === syllable.syllableIndex)?.value !== syllable.value) } };
      }
      const changed = Object.entries(edit.change).filter(([key, value]) => !(['runs', 'syllabics'].includes(key) && Array.isArray(value) && value.length === 0)).filter(([key, value]) => key !== 'kind' && key !== 'chordIndex' && JSON.stringify(value) !== JSON.stringify(original[key]));
      return changed.length ? [{ ...edit, change: { kind: edit.change.kind, ...(edit.change.kind === 'harmony' ? { chordIndex: edit.change.chordIndex } : {}), ...Object.fromEntries(changed) } as typeof edit.change }] : [];
    });
  }
  refreshDisabled();
  return {
    element, category: options.category, targetId: target?.id,
    edits() { if (apply.disabled) return []; for (const control of controls) if (control.isConnected && !control.disabled && (control instanceof HTMLInputElement || control instanceof HTMLSelectElement) && !control.reportValidity()) return []; return changedEdits(read()); },
    generation: () => generation,
    translate() { for (const translate of translations) translate(); },
    setBusy(value: boolean) { blocked = value; refreshDisabled(); },
    invalidate() { invalidated = true; picking = undefined; options.onPick(false); reload.hidden = false; stale.hidden = false; refreshDisabled(); },
    pick(note: ScoreNote) { return pickNote(note); }, preview: () => preview(),
    focus() {
      if (figuresInput && !figuresInput.disabled) { figuresInput.focus(); figuresInput.select(); }
      else (category ?? harmonyFocus?.() ?? element.querySelector<HTMLInputElement | HTMLSelectElement>('input:not(:disabled),select:not(:disabled)'))?.focus();
    },
    dispose() { picking = undefined; element.remove(); },
  };
}
