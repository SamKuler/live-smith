import { contextAt, type indexMusicXml } from '../../../score/index.js';
import { matchesDeclarationPosition } from '../../../score/declaration-index.js';
import { measureKey, measureTimeline, type MeasureTimeline } from '../../../score/measure-timeline.js';
import { staffMeterPosition } from '../../../score/meter-scope.js';
import { formatScoreMessage, scorePartLabel, scorePositionLabel } from './labels.js';
import { nativeDeclarationSummary } from './native-declaration-summary.js';
import Fraction from 'fraction.js';
import { type ScoreClef, type ScoreClefSetting } from '../../../score/clefs.js';
import type { ScoreDeclaration, ScoreDeclarationPosition } from '../../../score/declaration-types.js';
import type { ScoreMeter, ScoreOwnerEdit, ScorePosition } from '../../../score/types.js';
import { isImeKeyboardEvent } from '../ime-keyboard.js';
import { createScorePropertyFields, scoreMeasureChoices, setScoreFieldChoices } from './property-fields.js';
import { createMeterFields } from './meter-fields.js';
import { clefChoices, clefLabel, CLEF_OCTAVE_CHOICES } from './clef-labels.js';
import { uiMessage } from '../../../i18n/ui-message.js';

export type DeclarationCategory = ScoreDeclaration['kind'];
export const DECLARATION_LABELS: Record<DeclarationCategory, string> = {
  clef: 'Clef', 'key-signature': 'Key signature', 'time-signature': 'Time signature',
};
const majorKeys = ['C♭', 'G♭', 'D♭', 'A♭', 'E♭', 'B♭', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'C♯'];
const minorKeys = ['A♭', 'E♭', 'B♭', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'C♯', 'G♯', 'D♯', 'A♯'];
const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;

export function editableDeclaration(target: ScoreDeclaration): boolean {
  return !target.generated && target.value !== null;
}

export function declarationLabel(target: ScoreDeclaration, index: ReturnType<typeof indexMusicXml>): string {
  const value = target.kind === 'clef' ? target.value && [formatScoreMessage(clefLabel(target.value.clef)), ...(target.value.octaveChange ? [formatScoreMessage(uiMessage('Octave shift {value}', { value: target.value.octaveChange }))] : [])].join(' · ')
    : target.kind === 'key-signature' ? target.value && `${(target.value.mode === 'minor' ? minorKeys : majorKeys)[target.value.fifths + 7]} ${t(target.value.mode === 'minor' ? 'Minor key' : 'Major key')}`
    : target.value?.groups.map(group => `${group.beats}/${group.beatType}`).join(' + ');
  const native = target.value === null && index.declarations.find(entry => entry.view === target);
  return [native ? nativeDeclarationSummary(native) : value || t(DECLARATION_LABELS[target.kind]), scorePartLabel(index.view.parts, target.partId),
    ...(target.staff === null ? [] : [t('Staff') + ' ' + target.staff]), scorePositionLabel(index, target)].join(' · ');
}

export type DeclarationPreset =
  | ({ kind: 'clef' } & ScoreClefSetting)
  | { kind: 'key-signature'; fifths: number; mode: 'major' | 'minor' }
  | { kind: 'time-signature'; groups: ScoreMeter[]; symbol?: 'normal' | 'common' | 'cut' };

/** One declaration edit or move is one submitted transaction. */
export function createDeclarationProperties(options: {
  index: ReturnType<typeof indexMusicXml>; category: DeclarationCategory; position: ScorePosition; target?: ScoreDeclaration | undefined;
  preset?: DeclarationPreset | undefined; fullProject?: boolean; moving?: boolean; clock?: MeasureTimeline;
  projectBeatAt?: ((position: ScoreDeclarationPosition) => string) | undefined;
  onMeterStaff?(staff: number): void;
  onSubmit(): void; onCancel(): void; onReload(): void; onMove(): void;
}) {
  const element = document.createElement('div'); element.className = 'score-annotation-properties';
  const group = document.createElement('div'); group.className = 'score-property-group'; element.append(group);
  const fields = createScorePropertyFields(group, 'declaration');
  const { controls, input, select, button } = fields;
  const translations: (() => void)[] = [];
  const target = options.target, kind = target?.kind ?? options.category;
  const readonly = !!target && !editableDeclaration(target);
  const localStaff = target?.kind === 'time-signature' ? target.staff : null;
  const summaryOnly = target?.value === null;
  const draftPreset = readonly ? undefined : options.preset;
  let meterScope: HTMLSelectElement | undefined;
  const createsMeter = () => meterScope?.value === 'staff' || meterScope?.value === 'project';
  let busy = false, stale = false, generation = 0;
  const where: ScoreDeclarationPosition = target ?? { ...options.position, staff: kind === 'clef' ? options.position.staff : null };
  const title = document.createElement('output'); group.append(title);
  translations.push(() => { title.textContent = target ? declarationLabel(target, options.index) : t(DECLARATION_LABELS[kind]); });
  if (summaryOnly) return finish(() => []);
  const location = document.createElement('div'); location.className = 'score-property-group';
  const part = select('part', options.index.view.parts.map(part => [part.id, part.name || part.id]), where.partId, 'Part', location, false);
  const measure = select('measure', [], '', 'Measure', location);
  const choices = scoreMeasureChoices(measure);
  const editingLocation = !target || options.moving;
  const syncMeasure = (value?: string) => choices(options.index.view.parts.find(item => item.id === part.value), value);
  if (editingLocation) { syncMeasure(String(where.measureIndex + 1)); translations.push(() => syncMeasure()); }
  const beat = input('beat', new Fraction(where.offset).add(1).toFraction(), 'Quarter beat', 'text', location);
  const staff = input('staff', String(where.staff ?? options.position.staff), 'Staff', 'number', location); staff.min = '1'; staff.step = '1';
  const staffLabel = staff.closest('label')!;
  const keyScope = kind === 'key-signature'
    ? select('staff-scope', [['part', 'Part'], ['staff', 'Staff']], where.staff === null ? 'part' : 'staff', 'Scope', location)
    : undefined;
  part.addEventListener('change', () => syncMeasure());
  if (keyScope) {
    const update = () => { staffLabel.hidden = keyScope.value === 'part'; };
    keyScope.addEventListener('change', update); update();
  }
  if (editingLocation) group.append(location);
  function position(): ScoreDeclarationPosition {
    if (!editingLocation) return { partId: where.partId, measureIndex: where.measureIndex, offset: where.offset, staff: where.staff };
    return { partId: part.value, measureIndex: Number(measure.value) - 1, offset: new Fraction(beat.value).sub(1).toFraction(),
      staff: staffLabel.hidden ? null : Number(staff.value) };
  }
  function bindMeterPosition(meter?: ReturnType<typeof createMeterFields>, barlines?: HTMLInputElement) {
    const clock = options.clock ?? measureTimeline(options.index);
    const applyScope = meterScope;
    let existing: ScoreDeclaration | undefined;
    staff.required = true;
    function syncBarlines(at: ScoreDeclarationPosition) {
      if (!barlines || !staff.validity.valid) return;
      // Placing a preset can update an existing staff meter by position, without a declaration ID.
      const destination = { ...at, staff: staff.valueAsNumber };
      const match = options.index.view.declarations.findLast(d => d.kind === 'time-signature' &&
        d.staff === destination.staff && d.partId === destination.partId &&
        matchesDeclarationPosition(staffMeterPosition(clock, d), 'time-signature', destination));
      if (match === existing) return;
      existing = match;
      barlines.checked = barlines.defaultChecked = match?.kind === 'time-signature' && !!match.value?.independentBarlines;
    }
    const update = () => {
      const local = localStaff !== null || applyScope?.value === 'staff';
      staffLabel.hidden = !local;
      if (barlines) barlines.closest('label')!.hidden = !local;
      (applyScope ?? title).title = local ? t('Staff notation changes only. Playback timing stays the same.') : '';
      let first = false;
      try {
        const at = position();
        first = at.measureIndex === 0 && at.offset === '0';
        if (local && (editingLocation || applyScope)) {
          const destination = staffMeterPosition(clock, at);
          const bar = clock.measureMap.get(measureKey(destination.partId, destination.measureIndex))!;
          staff.max = String(contextAt(bar, new Fraction(destination.offset), 1).staffCount);
          syncBarlines(destination);
        }
      } catch { staff.removeAttribute('max'); }
      meter?.showPickup(!local && first);
    };
    applyScope?.addEventListener('change', update); part.addEventListener('change', update);
    staff.addEventListener('input', update);
    measure.addEventListener('change', update); beat.addEventListener('input', update); translations.push(update);
    if (applyScope && target && !readonly) {
      const focusStaff = () => options.onMeterStaff?.(applyScope.value === 'staff' && staff.validity.valid ? staff.valueAsNumber : options.position.staff);
      applyScope.addEventListener('change', focusStaff);
      staff.addEventListener('input', focusStaff);
    }
  }
  let read: () => ScoreOwnerEdit[] = () => [];
  if (target && options.moving) {
    if (kind === 'time-signature') bindMeterPosition();
    read = () => {
      const next = position();
      return Object.entries(next).every(([key, value]) => target[key as keyof ScoreDeclarationPosition] === value)
        ? [] : [{ type: 'move-declaration', declarationId: target.id, position: next }];
    };
  } else if (kind === 'clef') {
    const preset = draftPreset?.kind === kind ? draftPreset : undefined;
    const value = target?.kind === kind ? target.value : undefined;
    const clef = select('clef', clefChoices(), preset?.clef ?? value?.clef ?? 'treble', 'Clef', group, false);
    const octave = select('octave', CLEF_OCTAVE_CHOICES, String(preset?.octaveChange ?? value?.octaveChange ?? 0), 'Octave');
    translations.push(() => setScoreFieldChoices(clef, clefChoices()));
    read = () => value?.clef === clef.value && value.octaveChange === Number(octave.value) ? [] : [{ type: 'set-clef', ...position(), staff: Number(staff.value), clef: clef.value as ScoreClef, octaveChange: Number(octave.value), ...(target ? { declarationId: target.id } : {}) }];
  } else if (kind === 'key-signature') {
    const preset = draftPreset?.kind === kind ? draftPreset : undefined;
    const value = target?.kind === kind ? target.value : undefined;
    const mode = select('mode', [['major', 'Major key'], ['minor', 'Minor key']], preset?.mode ?? value?.mode ?? 'major', 'Key mode');
    const key = select('fifths', majorKeys.map((name, index) => [String(index - 7), name]), String(preset?.fifths ?? value?.fifths ?? 0), 'Key');
    const updateKeyLabels = () => { const keys = mode.value === 'minor' ? minorKeys : majorKeys; for (const option of key.options) { delete option.dataset.label; option.textContent = keys[Number(option.value) + 7]!; } };
    mode.addEventListener('change', updateKeyLabels); updateKeyLabels();
    read = () => value?.fifths === Number(key.value) && value.mode === mode.value ? [] : [{ type: 'set-key-signature', ...position(), fifths: Number(key.value), mode: mode.value as 'major' | 'minor', ...(target ? { declarationId: target.id } : {}) }];
  } else {
    const preset = draftPreset?.kind === kind ? draftPreset : undefined;
    const value = target?.kind === kind ? target.value : undefined;
    const meter = createMeterFields({ parent: group, fields, value: value ?? undefined, preset, onChange: () => { generation++; } });
    const scopes: [string, string][] = [['part', 'Part'], ['staff', 'Single staff']];
    if (!options.fullProject) scopes.push(['score', 'Entire score']);
    else if (options.projectBeatAt) scopes.push(['project', 'Entire project']);
    if (localStaff === null) {
      meterScope = select('apply-scope', scopes, 'part', 'Apply to');
      group.append(staffLabel);
    }
    const barlines = input('independent-barlines', '', 'Independent barlines', 'checkbox');
    barlines.defaultChecked = !!value?.independentBarlines;
    bindMeterPosition(meter, barlines);
    read = () => {
      const next = meter.read();
      const selected = meterScope?.value ?? 'staff';
      if (selected === 'project') return [{ type: 'set-project-meter', at: options.projectBeatAt!(position()), ...next }];
      const barlinesChanged = selected === 'staff' && barlines.checked !== barlines.defaultChecked;
      if (!barlinesChanged && value && selected === (localStaff === null ? 'part' : 'staff') && JSON.stringify(next.groups) === JSON.stringify(value.groups)
        && next.symbol === (value.symbol ?? 'normal') && (next.pickup ?? null) === (value.pickup ?? null)) return [];
      const { staff: _, ...where } = position();
      if (selected === 'staff') return [{ type: 'set-time-signature', ...where, scope: 'staff', staff: localStaff ?? Number(staff.value),
        ...(barlinesChanged ? { independentBarlines: barlines.checked } : {}),
        groups: next.groups, symbol: next.symbol, ...(target && localStaff !== null ? { declarationId: target.id } : {}) }];
      return [{ type: 'set-time-signature', ...where, ...next, scope: selected as 'part' | 'score', ...(target ? { declarationId: target.id } : {}) }];
    };
  }
  return finish(read);

  function finish(read: () => ScoreOwnerEdit[]) {
    const actions = document.createElement('div'); actions.className = 'score-property-group'; element.append(actions);
    const apply = button('Apply', options.onSubmit), cancel = button(summaryOnly ? 'Close' : 'Cancel', options.onCancel), reload = button('Reload fields', options.onReload);
    apply.dataset.scoreAction = 'apply-annotation'; cancel.dataset.scoreAction = 'cancel-annotation';
    const move = button('Move…', options.onMove);
    const showMove = () => { move.hidden = !target || options.moving === true || readonly || createsMeter(); };
    meterScope?.addEventListener('change', showMove); showMove();
    reload.hidden = true;
    if (!summaryOnly) actions.append(move, apply);
    actions.append(cancel, reload);
    const status = document.createElement('output'); status.hidden = true; status.dataset.label = 'The score changed. Reload these fields.'; status.textContent = t(status.dataset.label); element.append(status);
    function refresh() {
      for (const control of controls) control.disabled = busy || stale || readonly;
      cancel.disabled = busy; reload.disabled = busy; apply.disabled = busy || stale || readonly;
    }
    element.addEventListener('input', () => { generation++; }); element.addEventListener('change', () => { generation++; });
    element.addEventListener('keydown', event => {
      if (isImeKeyboardEvent(event)) return;
      if (event.key === 'Escape' && !busy) { event.preventDefault(); event.stopPropagation(); options.onCancel(); }
      else if (event.key === 'Enter' && !apply.disabled && event.target instanceof HTMLInputElement) { event.preventDefault(); event.stopPropagation(); options.onSubmit(); }
    });
    function translate() { for (const fn of translations) fn(); }
    translate(); refresh();
    return {
      element, category: kind, targetId: target?.id, summaryOnly, createsMeter,
      edits(): ScoreOwnerEdit[] { if (apply.disabled) return []; for (const control of controls) if (control.isConnected && !control.disabled && (control instanceof HTMLInputElement || control instanceof HTMLSelectElement) && !control.closest('[hidden]') && !control.reportValidity()) return []; return read(); },
      generation: () => generation, translate,
      setBusy(value: boolean) { busy = value; refresh(); },
      invalidate() { stale = true; reload.hidden = status.hidden = false; refresh(); },
      focus() { element.querySelector<HTMLElement>('input:not(:disabled),select:not(:disabled),button:not(:disabled)')?.focus(); },
      dispose() { element.remove(); },
    };
  }
}
