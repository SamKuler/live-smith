import type { indexMusicXml } from '../../../score/index.js';
import Fraction from 'fraction.js';
import type { DirectionPosition, ScoreAnnotation } from '../../../score/annotation-types.js';
import { BAR_STYLES, BREATH_SHAPES, CAESURA_SHAPES, FERMATA_SHAPES, NAVIGATION_SYMBOLS, NOTE_SPANS, ORNAMENT_SYMBOLS, type BarPosition, type NoteMark, type SymbolChange, type SymbolInsert } from '../../../score/symbol-types.js';
import type { ScoreNote, ScoreOwnerEdit, ScorePosition, WrittenPitch } from '../../../score/types.js';
import { isImeKeyboardEvent } from '../ime-keyboard.js';
import { noteViewPosition } from './rhythm-context.js';
import { octaveLineOffset } from './octave-context.js';
import { scoreBarChoiceLabels, notePitchLabel, scorePartLabel, scorePositionLabel } from './labels.js';
import { NOTE_MARK_LABELS, NOTATION_SYMBOL_LABELS, SYMBOL_VALUE_LABELS } from './notation-symbol-labels.js';
import { createScorePropertyFields, scoreMeasureChoices } from './property-fields.js';

export type NotationSymbolPreset =
  | { kind: 'note-mark'; mark: NoteMark }
  | { kind: 'grace'; style: 'acciaccatura' | 'appoggiatura' }
  | { kind: 'barline'; style: typeof BAR_STYLES[number] }
  | { kind: 'repeat'; direction: 'forward' | 'backward' }
  | { kind: 'navigation'; symbol: typeof NAVIGATION_SYMBOLS[number] }
  | { kind: 'octave-shift'; shift: 'up' | 'down'; size: 8 | 15 | 22 }
  | { kind: Exclude<SymbolInsert['kind'], 'note-mark' | 'grace' | 'barline' | 'repeat' | 'navigation' | 'octave-shift'> };
const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;

function symbolInput(target: ScoreAnnotation): SymbolInsert | undefined {
  switch (target.kind) {
    case 'note-mark': return target.mark ? { kind: target.kind, noteId: target.noteId, mark: target.mark } : undefined;
    case 'grace': return target.noteId && target.pitch ? { kind: target.kind, noteId: target.noteId, pitch: target.pitch, style: target.style } : undefined;
    case 'barline': return { kind: target.kind, position: target.barPosition, style: target.style as typeof BAR_STYLES[number] };
    case 'repeat': return { kind: target.kind, position: target.barPosition, direction: target.direction as 'forward' | 'backward', times: target.times };
    case 'navigation': return { kind: target.kind, position: target.position, placement: target.placement ?? 'above', symbol: target.symbol, target: target.target };
    case 'tie': case 'slide': case 'hammer-on': case 'pull-off': case 'paired-tremolo':
      if (!('noteId' in target.start) || !('noteId' in target.end)) return;
      return target.kind === 'paired-tremolo' ? { kind: target.kind, startNoteId: target.start.noteId, endNoteId: target.end.noteId, strokes: target.strokes! }
        : { kind: target.kind, startNoteId: target.start.noteId, endNoteId: target.end.noteId };
    case 'octave-shift': case 'pedal':
      if ('noteId' in target.start || 'noteId' in target.end) return;
      return target.kind === 'octave-shift' ? { kind: target.kind, start: target.start, end: target.end, placement: target.placement ?? 'above', shift: target.shift!, size: target.size! }
        : { kind: target.kind, start: target.start, end: target.end, placement: target.placement ?? 'below', line: target.line ?? false };
    case 'ending': return { kind: target.kind, start: target.startBar!, end: target.endBar!, numbers: target.numbers!, endType: target.endType! };
    default: return;
  }
}

export function createNotationSymbolProperties(options: {
  index: ReturnType<typeof indexMusicXml>; category: SymbolInsert['kind']; target?: ScoreAnnotation | undefined; position: ScorePosition; note?: ScoreNote | undefined; preset?: NotationSymbolPreset | undefined;
  onSubmit(): void; onCancel(): void; onReload(): void; onPick(active: boolean): void;
}) {
  const element = document.createElement('div'); element.className = 'score-annotation-properties';
  const body = document.createElement('div'); body.className = 'score-property-group'; element.append(body);
  const { controls, input, select, button } = createScorePropertyFields(body, 'symbol');
  const target = options.target, original = target && symbolInput(target), kind = original?.kind ?? options.category;
  let busy = false, stale = false, generation = 0, picking: ((note: ScoreNote) => void) | undefined;
  const readonly = !!target && (!target.editableFields.length || target.diagnostics.some(d => d.code === 'duplicate-id'));
  const translateCallbacks: (() => void)[] = [];
  const summary = document.createElement('output'); summary.dataset.label = NOTATION_SYMBOL_LABELS[kind]; summary.textContent = t(summary.dataset.label); body.append(summary);
  function detail(caption: string) {
    const element = document.createElement('details'); element.className = 'score-position'; const title = document.createElement('summary'); title.dataset.label = caption; title.textContent = t(caption);
    const fields = document.createElement('div'); fields.className = 'score-position-fields'; element.append(title, fields); body.append(element); return fields;
  }
  function numeric(name: string, value: number, caption: string, min?: number, max?: number, parent: HTMLElement = body) {
    const node = input(name, String(value), caption, 'number', parent); if (min !== undefined) node.min = String(min); if (max !== undefined) node.max = String(max); node.step = '1'; node.required = true; return node;
  }
  const optionsFor = (values: readonly string[]) => values.map(value => [value, SYMBOL_VALUE_LABELS[value] ?? value] as const);
  const notePicks: HTMLSelectElement[] = [];
  function noteChoice(name: string, value: string, caption: string, parent = body) {
    const control = select(name, [['', 'Select a note'], ...options.index.view.notes.map(note => [note.id, note.id] as const)], value, caption, parent, false);
    const translate = () => {
      const notes = options.index.view.notes;
      const labels = notes.map(note => [
        scorePartLabel(options.index.view.parts, note.partId), scorePositionLabel(options.index, noteViewPosition(options.index.view, note)),
        t('Staff') + ' ' + note.staff, notePitchLabel(options.index.view, note),
      ].join(' · '));
      const choices = scoreBarChoiceLabels(labels, i => notes[i]!.measureIndex + 1);
      control.options[0]!.textContent = t('Select a note');
      choices.forEach((label, i) => { control.options[i + 1]!.textContent = label; });
    }; translate(); translateCallbacks.push(translate); notePicks.push(control);
    button('Pick on score', () => { picking = note => { control.value = note.id; }; options.onPick(true); }, parent);
    return control;
  }
  function measureField(name: string, value: BarPosition | DirectionPosition, parent: HTMLElement) {
    const part = select(name + '-part', options.index.view.parts.map(item => [item.id, item.name || item.id]), value.partId, 'Part', parent, false);
    const measure = select(name + '-measure', [], '', 'Measure', parent);
    const choices = scoreMeasureChoices(measure);
    const sync = (value?: string) => choices(options.index.view.parts.find(item => item.id === part.value), value);
    sync(String(value.measureIndex + 1));
    part.addEventListener('change', () => sync()); translateCallbacks.push(() => sync());
    return { part, measure, sync };
  }
  function location(name: string, value: DirectionPosition, parent: HTMLElement) {
    const { part, measure, sync } = measureField(name, value, parent);
    const beat = input(name + '-beat', new Fraction(value.offset).add(1).toFraction(), 'Quarter beat', 'text', parent);
    const staff = input(name + '-staff', value.staff?.toString() ?? '', 'Staff', 'number', parent); staff.min = '1'; staff.step = '1';
    const voice = input(name + '-voice', value.voice ?? '', 'Voice', 'text', parent);
    button('Pick on score', () => { picking = note => {
      part.value = note.partId; sync(String(note.measureIndex + 1)); staff.value = String(note.staff); voice.value = note.voice;
      beat.value = new Fraction(note.at).sub(options.index.view.parts.find(part => part.id === note.partId)!.measures[note.measureIndex]!.at).add(1).toFraction();
    }; options.onPick(true); }, parent);
    return (): DirectionPosition => ({ partId: part.value, measureIndex: Number(measure.value) - 1, offset: new Fraction(beat.value).sub(1).toFraction(), staff: staff.value ? Number(staff.value) : null, voice: voice.value || null });
  }
  function bar(name: string, value: BarPosition, parent: HTMLElement) {
    const { part, measure } = measureField(name, value, parent);
    const side = select(name + '-location', [['left', 'Measure start'], ['right', 'Measure end']], value.location, 'Position', parent);
    return (): BarPosition => ({ partId: part.value, measureIndex: Number(measure.value) - 1, location: side.value as 'left' | 'right' });
  }
  const base: DirectionPosition = target?.position ?? options.position;
  const firstNote = options.note?.id ?? '';
  const nextNote = options.index.view.notes.find(note => note.partId === options.note?.partId && note.voice === options.note.voice && new Fraction(note.at).compare(options.note.at) > 0)?.id ?? '';
  let read!: () => SymbolInsert;
  if (kind === 'note-mark') {
    const initial = original?.kind === kind ? original : undefined, preset = options.preset?.kind === kind ? options.preset : undefined;
    const note = noteChoice('note', initial?.noteId ?? firstNote, 'Note');
    const mark = preset?.mark ?? initial?.mark ?? { type: 'fermata', shape: 'normal' } as const;
    const type = select('mark-type', Object.entries(NOTE_MARK_LABELS), mark.type, 'Marking');
    const fields = document.createElement('div'); fields.className = 'score-property-group'; body.append(fields);
    let readMark!: () => NoteMark;
    function markFields() {
      fields.replaceChildren();
      const kind = type.value as NoteMark['type'];
      if (kind === 'fermata' || kind === 'breath-mark' || kind === 'caesura') {
        const values = kind === 'fermata' ? FERMATA_SHAPES : kind === 'breath-mark' ? BREATH_SHAPES : CAESURA_SHAPES;
        const shape = select('shape', optionsFor(values), mark.type === kind ? mark.shape : values[0], 'Shape', fields);
        readMark = () => ({ type: kind, shape: shape.value } as NoteMark);
      } else if (kind === 'ornament') {
        const symbol = select('ornament', optionsFor(ORNAMENT_SYMBOLS), mark.type === kind ? mark.symbol : 'trill-mark', 'Ornament', fields);
        readMark = () => ({ type: kind, symbol: symbol.value as typeof ORNAMENT_SYMBOLS[number] });
      } else if (kind === 'tremolo') {
        const strokes = numeric('strokes', mark.type === kind ? mark.strokes : 3, 'Strokes', 0, 8, fields);
        readMark = () => ({ type: kind, strokes: Number(strokes.value) });
      } else if (kind === 'fingering' || kind === 'pluck') {
        const text = input('text', mark.type === kind ? mark.text : kind === 'fingering' ? '1' : 'p', kind === 'fingering' ? 'Finger' : 'Plucking finger', 'text', fields);
        readMark = () => ({ type: kind, text: text.value });
      } else if (kind === 'bend') {
        const semitones = numeric('semitones', mark.type === kind ? mark.semitones : 2, 'Semitones', undefined, undefined, fields); semitones.step = 'any';
        readMark = () => ({ type: kind, semitones: Number(semitones.value) });
      } else if (kind === 'harmonic') {
        const harmonic = select('harmonic', [['natural', 'Natural harmonic'], ['artificial', 'Artificial harmonic']], mark.type === kind ? mark.harmonic : 'natural', 'Harmonic', fields);
        const pitch = select('harmonic-pitch', [['', 'Automatic'], ['base-pitch', 'Base pitch'], ['touching-pitch', 'Touching pitch'], ['sounding-pitch', 'Sounding pitch']], mark.type === kind ? mark.pitch ?? '' : '', 'Pitch role', fields);
        readMark = () => ({ type: kind, harmonic: harmonic.value as 'natural' | 'artificial', ...(pitch.value ? { pitch: pitch.value as 'base-pitch' | 'touching-pitch' | 'sounding-pitch' } : {}) });
      } else readMark = () => ({ type: kind });
    }
    type.addEventListener('change', () => { markFields(); refresh(); }); markFields();
    read = () => ({ kind, noteId: note.value, mark: readMark() });
  } else if (kind === 'grace') {
    const initial = original?.kind === kind ? original : undefined, preset = options.preset?.kind === kind ? options.preset : undefined;
    const note = noteChoice('note', initial?.noteId ?? firstNote, 'Main note');
    const shiftAt = (id: string) => {
      const anchor = options.index.view.notes.find(n => n.id === id);
      return anchor && octaveLineOffset(options.index.view, noteViewPosition(options.index.view, anchor));
    };
    const xmlPitch = initial?.pitch ?? options.note?.pitch ?? { step: 'C', octave: 4 };
    const initialPitch = {...xmlPitch, octave: xmlPitch.octave - (shiftAt(note.value) ?? 0)};
    const step = select('step', ['C', 'D', 'E', 'F', 'G', 'A', 'B'].map(step => [step, step]), initialPitch.step, 'Pitch');
    const alter = numeric('alter', initialPitch.alter ?? 0, 'Alteration', -2, 2), octave = numeric('octave', initialPitch.octave, 'Octave', 0, 9);
    const style = select('grace-style', [['acciaccatura', 'Acciaccatura'], ['appoggiatura', 'Appoggiatura']], preset?.style ?? initial?.style ?? 'acciaccatura', 'Style');
    alter.step = 'any';
    read = () => {
      const shift = shiftAt(note.value);
      if (shift === undefined) throw new Error(t('This octave line cannot be mapped for pitch entry. Edit or remove it first.'));
      const displacement = Number(alter.value);
      return { kind, noteId: note.value, pitch: { step: step.value as WrittenPitch['step'], ...(displacement ? {alter:displacement} : {}), octave: Number(octave.value) + shift }, style: style.value as 'acciaccatura' | 'appoggiatura' };
    };
  } else if (NOTE_SPANS.includes(kind as typeof NOTE_SPANS[number])) {
    const initial = original && 'startNoteId' in original ? original : undefined;
    const start = noteChoice('start', initial?.startNoteId ?? firstNote, 'Start'), end = noteChoice('end', initial?.endNoteId ?? nextNote, 'End');
    const strokes = kind === 'paired-tremolo' ? numeric('strokes', initial?.kind === kind ? initial.strokes : 3, 'Strokes', 0, 8) : undefined;
    read = () => kind === 'paired-tremolo' ? { kind, startNoteId: start.value, endNoteId: end.value, strokes: Number(strokes!.value) }
      : { kind: kind as Exclude<typeof NOTE_SPANS[number], 'paired-tremolo'>, startNoteId: start.value, endNoteId: end.value };
  } else if (kind === 'octave-shift' || kind === 'pedal') {
    const initial = original?.kind === kind ? original : undefined, preset = options.preset?.kind === kind ? options.preset : undefined;
    const start = location('start', initial?.start ?? base, detail('Start'));
    const end = location('end', initial?.end ?? { ...base, offset: new Fraction(base.offset).add(1).toFraction() }, detail('End'));
    const placement = select('placement', [['above', 'Above'], ['below', 'Below']], initial?.placement ?? (kind === 'pedal' ? 'below' : 'above'), 'Placement');
    if (kind === 'octave-shift') {
      const shift = select('shift', [['down', 'Sound above written pitch'], ['up', 'Sound below written pitch']], initial?.kind === kind ? initial.shift : preset?.kind === kind ? preset.shift : 'down', 'Octave direction');
      const interval = initial?.kind === kind ? initial.size : preset?.kind === kind ? preset.size : 8;
      const sizes: [string, string][] = [['8', 'One octave'], ['15', 'Two octaves']];
      // OSMD engraves one- and two-octave lines; retain larger imported intervals.
      if (interval === 22) sizes.push(['22', 'Three octaves']);
      const size = select('size', sizes, String(interval), 'Interval');
      read = () => ({ kind, start: start(), end: end(), placement: placement.value as 'above' | 'below', shift: shift.value as 'up' | 'down', size: Number(size.value) as 8 | 15 | 22 });
    } else {
      const line = input('pedal-line', '', 'Show pedal line', 'checkbox'); line.checked = initial?.kind === kind ? initial.line : true;
      read = () => ({ kind, start: start(), end: end(), placement: placement.value as 'above' | 'below', line: line.checked });
    }
  } else if (kind === 'barline' || kind === 'repeat') {
    const initial = original?.kind === kind ? original : undefined, preset = options.preset?.kind === kind ? options.preset : undefined;
    const defaultSide = kind === 'repeat' && preset?.kind === kind && preset.direction === 'forward' ? 'left' : 'right';
    const position = bar('position', initial?.position ?? { partId: base.partId, measureIndex: base.measureIndex, location: defaultSide }, body);
    if (kind === 'barline') {
      const style = select('bar-style', optionsFor(BAR_STYLES), initial?.kind === kind ? initial.style : preset?.kind === kind ? preset.style : 'light-light', 'Style');
      read = () => ({ kind, position: position(), style: style.value as typeof BAR_STYLES[number] });
    } else {
      const direction = select('repeat-direction', [['forward', 'Repeat start'], ['backward', 'Repeat end']], initial?.kind === kind ? initial.direction : preset?.kind === kind ? preset.direction : 'backward', 'Repeat');
      const times = numeric('times', initial?.kind === kind ? initial.times : 2, 'Play count', 1, 100000);
      read = () => ({ kind, position: position(), direction: direction.value as 'forward' | 'backward', times: Number(times.value) });
    }
  } else if (kind === 'ending') {
    const initial = original?.kind === kind ? original : undefined;
    const start = bar('start', initial?.start ?? { partId: base.partId, measureIndex: base.measureIndex, location: 'left' }, detail('Start'));
    const end = bar('end', initial?.end ?? { partId: base.partId, measureIndex: base.measureIndex, location: 'right' }, detail('End'));
    const numbers = input('numbers', initial?.numbers.join(', ') ?? '1', 'Passes');
    const endType = select('ending-end', [['stop', 'Closed ending'], ['discontinue', 'Open ending']], initial?.endType ?? 'stop', 'End');
    read = () => ({ kind, start: start(), end: end(), numbers: numbers.value.split(',').map(value => Number(value.trim())), endType: endType.value as 'stop' | 'discontinue' });
  } else if (kind === 'navigation') {
    const initial = original?.kind === kind ? original : undefined, preset = options.preset?.kind === kind ? options.preset : undefined;
    const symbol = select('navigation', optionsFor(NAVIGATION_SYMBOLS), initial?.symbol ?? preset?.symbol ?? 'segno', 'Symbol');
    const target = input('target', initial?.target ?? (symbol.value === 'dc' || symbol.value === 'fine' ? 'yes' : '1'), 'Target');
    const syncTarget = (reset = false) => { const fixed = symbol.value === 'dc' || symbol.value === 'fine'; if (reset) target.value = fixed ? 'yes' : '1'; target.closest('label')!.hidden = fixed; };
    symbol.addEventListener('change', () => syncTarget(true)); syncTarget();
    const position = location('position', initial?.position ?? base, detail('Position'));
    const placement = select('placement', [['above', 'Above'], ['below', 'Below']], initial?.placement ?? 'above', 'Placement');
    read = () => ({ kind, symbol: symbol.value as typeof NAVIGATION_SYMBOLS[number], target: target.value, position: position(), placement: placement.value as 'above' | 'below' });
  }
  const actions = document.createElement('div'); actions.className = 'score-property-group'; element.append(actions);
  const apply = button('Apply', options.onSubmit, actions), cancel = button('Cancel', options.onCancel, actions), reload = button('Reload fields', options.onReload, actions);
  apply.dataset.scoreAction = 'apply-annotation'; cancel.dataset.scoreAction = 'cancel-annotation'; reload.hidden = true;
  const status = document.createElement('output'); status.hidden = true; status.dataset.label = 'The score changed. Reload these fields.'; status.textContent = t(status.dataset.label); element.append(status);
  function edits(): ScoreOwnerEdit[] {
    const value = read();
    if (!target) return [{ type: 'insert-annotation', annotation: value }];
    if (!original) return [];
    const fields = Object.entries(value).filter(([key, value]) => key !== 'kind' && target.editableFields.includes(key) && JSON.stringify(value) !== JSON.stringify((original as unknown as Record<string, unknown>)[key]));
    return fields.length ? [{ type: 'update-annotation', annotationId: target.id, change: { kind, ...Object.fromEntries(fields) } as SymbolChange }] : [];
  }
  function refresh() {
    for (const control of controls) control.disabled = busy || stale || readonly;
    cancel.disabled = false; reload.disabled = busy;
    if (!apply.disabled) { try { apply.disabled = edits().length === 0; } catch { /* Drafts are validated when submitted. */ } }
  }
  element.addEventListener('input', () => { generation++; refresh(); }); element.addEventListener('change', () => { generation++; refresh(); });
  element.addEventListener('keydown', event => {
    if (event.defaultPrevented || isImeKeyboardEvent(event)) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); options.onCancel(); }
    else if (event.key === 'Enter' && event.target instanceof HTMLInputElement && !apply.disabled) { event.preventDefault(); event.stopPropagation(); options.onSubmit(); }
  });
  refresh();
  return {
    element, category: kind, targetId: target?.id, generation: () => generation,
    edits() { if (apply.disabled) return []; for (const field of controls) if (field.isConnected && !field.disabled && (field instanceof HTMLInputElement || field instanceof HTMLSelectElement) && !field.reportValidity()) return []; return edits(); },
    setBusy(value: boolean) { busy = value; refresh(); }, invalidate() { stale = true; picking = undefined; options.onPick(false); reload.hidden = status.hidden = false; refresh(); },
    pick(note: ScoreNote) { if (!picking || busy || stale) return false; picking(note); picking = undefined; generation++; options.onPick(false); refresh(); return true; },
    preview: () => notePicks.map(input => input.value).filter(Boolean),
    translate() { for (const translate of translateCallbacks) translate(); },
    focus() { element.querySelector<HTMLElement>('input:not(:disabled),select:not(:disabled),button:not(:disabled)')?.focus(); },
    dispose() { picking = undefined; element.remove(); },
  };
}
