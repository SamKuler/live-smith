import Fraction from 'fraction.js';
import type { ScoreStaffTuningEdit, ScoreStaffTuningInspection, ScoreStaffTuningPosition } from '../../../score/staff-tuning-types.js';
import type { ScorePart, WrittenPitch } from '../../../score/types.js';
import { isImeKeyboardEvent } from '../ime-keyboard.js';
import { createScoreIconButton } from './icon-button.js';
import { scorePartLabel, writtenPitchLabel } from './labels.js';
import { createScorePropertyFields } from './property-fields.js';

const ALTERATIONS: Record<string, number> = { '': 0, '♮': 0, '♯': 1, '#': 1, '𝄪': 2, '##': 2, '♯♯': 2, '♭': -1, b: -1, '𝄫': -2, bb: -2, '♭♭': -2 };

function parseOpenString(label: string): WrittenPitch | undefined {
  const match = /^([A-Ga-g])(♮|♯{1,2}|#{1,2}|𝄪|♭{1,2}|b{1,2}|𝄫|\(([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\))?([0-9])$/u.exec(label.trim());
  if (!match) return;
  const alter = match[3] === undefined ? ALTERATIONS[match[2] ?? '']! : Number(match[3]);
  if (!Number.isFinite(alter)) return;
  return { step: match[1]!.toUpperCase() as WrittenPitch['step'], octave: Number(match[4]), ...(alter ? { alter } : {}) };
}

export function createTuningProperties(options: {
  parts: readonly ScorePart[];
  position: ScoreStaffTuningPosition;
  t(text: string, values?: Record<string, string>): string;
  onSubmit(): void;
  onCancel(): void;
  onReload(): void;
  onOpenSource(): void;
}) {
  const { t } = options;
  const element = document.createElement('div'); element.className = 'score-annotation-properties score-tuning-properties';
  const location = document.createElement('output'); location.className = 'score-tuning-location';
  const group = document.createElement('div'); group.className = 'score-property-group';
  const actions = document.createElement('div'); actions.className = 'score-property-group';
  const status = document.createElement('span'); status.setAttribute('role', 'status');
  const { input, button } = createScorePropertyFields(group, 'tuning');
  const apply = button('Apply', options.onSubmit, actions), openSource = button('Open source', options.onOpenSource, actions);
  const cancel = button('Cancel', options.onCancel, actions), reload = button('Reload fields', options.onReload, actions);
  element.append(location, group, actions, status);
  let position = options.position, busy = false, stale = false;
  let mode: 'edit' | 'source' | 'unavailable' | undefined;
  const fields: ReturnType<typeof createField<unknown>>[] = [];
  let read: (() => ScoreStaffTuningEdit) | undefined;

  function createField<T>(name: string, caption: () => string, value: T | null, declaredHere: boolean,
    display: (value: T) => string, parse: (value: HTMLInputElement) => T | undefined, invalid: string, type = 'text') {
    const wrapper = document.createElement('div'); wrapper.className = 'score-tuning-field'; group.append(wrapper);
    const original = value === null ? '' : display(value);
    const control = input(name, original, caption(), type, wrapper);
    const label = control.closest('label')!.querySelector('span')!; delete label.dataset.label;
    control.readOnly = mode !== 'edit';
    const restore = createScoreIconButton('', 'M4 11a8 8 0 1 1 2 6M4 5v6h6');
    restore.hidden = mode !== 'edit'; wrapper.append(restore);
    let touched = false, clear = false;

    function dirty() {
      if (clear) return true;
      if (!touched) return false;
      const parsed = parse(control);
      if (parsed === undefined) return !!original || !!control.value || control.validity.badInput;
      return !declaredHere || display(parsed) !== original;
    }
    function inherited() { return clear || value !== null && !declaredHere && !touched; }
    function translate() {
      label.textContent = inherited() ? `${caption()} · ${t('Inherited')}` : caption();
      control.placeholder = value === null && !clear ? t('Unknown') : '';
      const text = t('Restore inheritance for {field}', { field: caption() });
      restore.setAttribute('aria-label', text); restore.dataset.tooltip = text;
    }
    function onChange() { touched = true; clear = false; control.removeAttribute('aria-invalid'); translate(); refresh(); }
    control.addEventListener('input', onChange);
    control.addEventListener('change', onChange);
    restore.addEventListener('click', () => {
      clear = true; control.value = ''; control.removeAttribute('aria-invalid'); translate(); refresh(); control.focus();
    });
    return { control, dirty, translate, setBusy(value: boolean) { control.disabled = value; restore.disabled = value || !declaredHere || clear; },
      change(): T | null | undefined {
        if (!dirty()) return;
        if (clear) return null;
        const parsed = parse(control);
        if (parsed === undefined) { control.setAttribute('aria-invalid', 'true'); control.focus(); throw new Error(invalid); }
        return parsed;
      },
    };
  }

  function translate() {
    const part = options.parts.find(part => part.id === position.partId);
    location.textContent = [part ? scorePartLabel(options.parts, part.id) : position.partId,
      t('Measure {measure}', { measure: part?.measures[position.measureIndex]?.number || String(position.measureIndex + 1) }),
      t('Staff {staff}', { staff: String(position.staff) }), `${t('Quarter beat')} ${new Fraction(position.offset).add(1).toFraction()}`].join(' · ');
    status.textContent = stale ? t('The score changed. Reload these fields.')
      : mode === 'unavailable' ? t('The linked score source is unavailable.') : !mode ? t('Reading tuning and capo…') : '';
    for (const field of fields) field.translate();
  }
  function refresh() {
    group.hidden = !mode;
    for (const field of fields) field.setBusy(busy || stale);
    openSource.hidden = mode !== 'source'; openSource.disabled = busy || stale;
    apply.hidden = mode !== 'edit'; apply.disabled = busy || stale || !fields.some(field => field.dirty());
    reload.hidden = !stale; reload.disabled = busy; cancel.disabled = busy;
  }
  element.addEventListener('keydown', event => {
    if (event.defaultPrevented || isImeKeyboardEvent(event)) return;
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      event.preventDefault(); event.stopPropagation(); if (!apply.disabled) options.onSubmit();
    }
  });
  translate(); refresh();

  return {
    element, translate,
    show(inspection: ScoreStaffTuningInspection, access: NonNullable<typeof mode>) {
      position = inspection.position; mode = access;
      const strings = inspection.strings.map(item => {
        const field = createField(`string-${item.string}`, () => t('String {string}', { string: String(item.string) }), item.pitch, item.declaredHere,
          writtenPitchLabel, control => parseOpenString(control.value), 'Enter a note name and octave, such as E4 or D♭3.');
        return { string: item.string, field };
      });
      const capo = createField('capo', () => t('Capo'), inspection.capo.value, inspection.capo.declaredHere,
        String, control => {
          const value = control.valueAsNumber;
          return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
        }, 'Enter a nonnegative whole number for capo.', 'number');
      capo.control.min = '0'; capo.control.step = '1';
      fields.push(...strings.map(item => item.field), capo);
      read = () => {
        const changes = strings.flatMap(({ string, field }) => {
          const pitch = field.change(); return pitch === undefined ? [] : [{ string, pitch }];
        });
        const nextCapo = capo.change();
        return { type: 'set-staff-tuning', position: inspection.source.position,
          ...(changes.length ? { strings: changes } : {}), ...(nextCapo === undefined ? {} : { capo: nextCapo }) };
      };
      translate(); refresh();
    },
    command() { return apply.hidden || apply.disabled ? undefined : read?.(); },
    focus() { (stale ? reload : mode === 'edit' ? fields[0]?.control ?? apply : mode === 'source' ? openSource : cancel).focus({ preventScroll: true }); },
    setBusy(value: boolean) { busy = value; refresh(); },
    invalidate() { stale = true; translate(); refresh(); },
    dispose() { element.remove(); },
  };
}
