import { NOTE_VALUES, type ScorePart } from '../../../score/types.js';
import { noteValueLabel, scorePartLabel, writtenPitchLabel } from './labels.js';
import { createScorePropertyFields } from './property-fields.js';
import type { FindNoteValue, ScoreNoteFindCriteria, ScoreNoteFindEntry } from './note-find.js';

export type ScoreNoteFindAction = 'previous' | 'next' | 'select' | 'filter' | 'close';
type Choice = readonly [string, string];
interface Status {
  enabled: boolean;
  matchCount: number;
  activeMatch: number | undefined;
  selectCount: number;
  filterCount: number;
  selectIncludesTies: boolean;
  filterIncludesTies: boolean;
  canFilter: boolean;
}

function t(key: string, values?: Record<string, string>): string {
  return window.LiveSmithI18n?.t(key, values)
    ?? Object.entries(values ?? {}).reduce((text, [field, value]) => text.replaceAll(`{${field}}`, value), key);
}

function setChoices(control: HTMLSelectElement, choices: readonly Choice[]) {
  const selected = control.value;
  const selectedOption = control.selectedOptions.item(0);
  const options = selectedOption && selected && !choices.some(([value]) => value === selected)
    ? [...choices, [selected, selectedOption.textContent ?? selected] as const]
    : choices;
  if (options.length === control.options.length && options.every(([value, label], index) =>
    control.options[index]?.value === value && control.options[index]?.textContent === label)) return;
  const fragment = document.createDocumentFragment();
  for (const [value, label] of options) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    fragment.append(option);
  }
  control.replaceChildren(fragment);
  control.value = selected;
}

export function createScoreNoteFindPanel(options: {
  onCriteria(): void;
  onAction(action: ScoreNoteFindAction, origin: HTMLButtonElement): void;
  iconButton(label: string, path: string): HTMLButtonElement;
}) {
  const element = document.createElement('div');
  element.className = 'score-note-properties score-note-find';
  element.setAttribute('role', 'search');
  const fields = document.createElement('div'), actions = document.createElement('div');
  fields.className = 'score-property-group';
  actions.className = 'score-property-group score-find-actions';
  const form = createScorePropertyFields(fields, 'score-find');
  const kind = form.select('kind', [], '', 'Type');
  const part = form.select('part', [], '', 'Part');
  const staff = form.select('staff', [], '', 'Staff');
  const voice = form.select('voice', [], '', 'Voice');
  const pitch = form.select('pitch', [], '', 'Written pitch');
  const value = form.select('value', [], '', 'Note value');
  const dots = form.select('dots', [], '', 'Dots');

  const count = document.createElement('output');
  count.setAttribute('role', 'status');
  actions.append(count);
  function actionButton(action: ScoreNoteFindAction, button: HTMLButtonElement) {
    button.dataset.scoreFindAction = action;
    button.addEventListener('click', () => {
      if (!button.disabled) options.onAction(action, button);
    });
    actions.append(button);
    return button;
  }
  const previous = actionButton('previous', options.iconButton('Previous match', 'm15 18-6-6 6-6'));
  const next = actionButton('next', options.iconButton('Next match', 'm9 6 6 6-6 6'));
  function textButton() {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    return button;
  }
  const select = actionButton('select', textButton());
  const filter = actionButton('filter', textButton());
  actionButton('close', options.iconButton('Close find', 'M6 6l12 12M18 6 6 18'));
  element.append(fields, actions);

  let entries: readonly ScoreNoteFindEntry[] = [], parts: readonly ScorePart[] = [];
  let status: Status | undefined;
  function syncChoices() {
    const any: Choice = ['', t('Any')];
    const pitches = new Map(entries.flatMap(entry => entry.pitch && entry.pitchKey ? [[entry.pitchKey, entry.pitch] as const] : []));
    const staves = [...new Set(entries.map(entry => entry.note.staff))].sort((left, right) => left - right);
    const voices = [...new Set(entries.map(entry => entry.note.voice))].sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
    const counts = [...new Set([0, 1, 2, 3, ...entries.map(entry => entry.dots)])].sort((left, right) => left - right);
    setChoices(kind, [['', t('Notes and rests')], ['note', t('Notes')], ['rest', t('Rests')]]);
    setChoices(part, [any, ...parts.map(part => [part.id, scorePartLabel(parts, part.id)] as const)]);
    setChoices(staff, [any, ...staves.map(staff => [String(staff), String(staff)] as const)]);
    setChoices(voice, [any, ...voices.map(voice => [JSON.stringify(voice), voice] as const)]);
    setChoices(pitch, [any, ...[...pitches].sort(([, left], [, right]) =>
      left.octave - right.octave || 'CDEFGAB'.indexOf(left.step) - 'CDEFGAB'.indexOf(right.step)
      || (left.alter ?? 0) - (right.alter ?? 0)).map(([key, note]) => [key, writtenPitchLabel(note)] as const)]);
    setChoices(value, [any, ...NOTE_VALUES.map(value => [value, t(noteValueLabel(value))] as const), ['bar-rest', t('Bar rest')]]);
    setChoices(dots, [any, ...counts.map(dots => [String(dots), String(dots)] as const)]);
  }
  function syncStatus() {
    if (!status) return;
    const { enabled, matchCount, activeMatch, selectCount, filterCount, selectIncludesTies, filterIncludesTies, canFilter } = status;
    const text = !matchCount ? t('No matching notes or rests') : activeMatch === undefined
      ? t('Matches: {count}', { count: String(matchCount) })
      : t('Matches: {count} / Match {position}', { count: String(matchCount), position: String(activeMatch + 1) });
    if (count.textContent !== text) count.textContent = text;
    for (const control of form.controls) control.disabled = !enabled;
    previous.disabled = next.disabled = select.disabled = !enabled || !matchCount;
    filter.disabled = !enabled || !canFilter;
    for (const [button, label, amount, ties] of [
      [select, 'Select matches ({count})', selectCount, selectIncludesTies],
      [filter, 'Filter selection ({count})', filterCount, filterIncludesTies],
    ] as const) {
      const text = t(label, { count: String(amount) });
      if (button.textContent !== text) button.textContent = text;
      if (ties) {
        const description = t('Includes connected tied notes');
        button.classList.add('action-tooltip');
        button.dataset.tooltip = description;
        button.setAttribute('aria-description', description);
      } else {
        button.classList.remove('action-tooltip');
        delete button.dataset.tooltip;
        button.removeAttribute('aria-description');
      }
    }
  }
  for (const control of form.controls) control.addEventListener('change', () => {
    syncChoices();
    options.onCriteria();
  });
  return {
    element,
    criteria(): ScoreNoteFindCriteria {
      return {
        ...(kind.value ? { kind: kind.value as 'note' | 'rest' } : {}),
        ...(part.value ? { partId: part.value } : {}),
        ...(staff.value ? { staff: Number(staff.value) } : {}),
        ...(voice.value ? { voice: JSON.parse(voice.value) as string } : {}),
        ...(pitch.value ? { pitch: pitch.value } : {}),
        ...(value.value ? { value: value.value as FindNoteValue } : {}),
        ...(dots.value ? { dots: Number(dots.value) } : {}),
      };
    },
    update(current: readonly ScoreNoteFindEntry[], visibleParts: readonly ScorePart[], nextStatus: Status) {
      if (entries !== current || parts !== visibleParts) {
        entries = current;
        parts = visibleParts;
        syncChoices();
      }
      status = nextStatus;
      syncStatus();
    },
    focus() { kind.focus(); },
    translate() {
      element.setAttribute('aria-label', t('Find notes'));
      syncChoices();
      syncStatus();
    },
    dispose() { element.remove(); },
  };
}
