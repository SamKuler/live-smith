import { soundingPitchFraction } from '../../../score/pitch-arithmetic.js';
import { NOTE_VALUES, type ScorePart } from '../../../score/types.js';
import { noteValueLabel, parseWrittenPitchLabel, scorePartLabel, writtenPitchLabel } from './labels.js';
import { closeScoreIcon } from './icon-button.js';
import { createScorePropertyFields, setScoreFieldChoices as setChoices, scoreFindVoiceChoices, scoreFindVoiceCriteria } from './property-fields.js';
import type { FindNoteValue, ScoreNoteFindCriteria, ScoreNoteFindEntry } from './note-find.js';

export type ScoreNoteFindAction = 'previous' | 'next' | 'select' | 'filter' | 'close';
type Choice = readonly [string, string];
type PitchQuery = { criteria: Pick<ScoreNoteFindCriteria, 'pitch' | 'soundingRange'> }
  | { pending: true } | { error: string; invalid: readonly HTMLInputElement[] };
let nextPitchErrorId = 0;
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
  const pitchMode = form.select('pitch-mode', [['score', 'Score pitch'], ['sounding', 'Sounding range']], 'score', 'Pitch filter');
  const pitch = form.select('pitch', [], '', 'Pitch');
  const minimum = form.input('minimum', '', 'Lowest note');
  const maximum = form.input('maximum', '', 'Highest note');
  const bounds = [minimum, maximum];
  for (const input of bounds) input.spellcheck = false;
  const value = form.select('value', [], '', 'Note value');
  const dots = form.select('dots', [], '', 'Dots');

  const pitchError = document.createElement('p');
  pitchError.id = `score-find-pitch-error-${++nextPitchErrorId}`;
  pitchError.className = 'score-error';
  pitchError.setAttribute('role', 'alert');
  pitchError.hidden = true;
  fields.append(pitchError);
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
  actionButton('close', options.iconButton('Close find', closeScoreIcon));
  element.append(fields, actions);

  let entries: readonly ScoreNoteFindEntry[] = [], parts: readonly ScorePart[] = [];
  let status: Status | undefined;
  let composing = false;

  function pitchQuery(): PitchQuery {
    if (pitchMode.value !== 'sounding') return { criteria: pitch.value ? { pitch: pitch.value } : {} };
    if (composing) return { pending: true };
    const lowLabel = minimum.value.trim(), highLabel = maximum.value.trim();
    const low = parseWrittenPitchLabel(lowLabel), high = parseWrittenPitchLabel(highLabel);
    const invalid: HTMLInputElement[] = [];
    if (lowLabel && !low) invalid.push(minimum);
    if (highLabel && !high) invalid.push(maximum);
    if (invalid.length) return { error: 'Enter a note name and octave, such as E4 or D♭3.', invalid };
    const lower = low && soundingPitchFraction(low), upper = high && soundingPitchFraction(high);
    if (lower && upper && lower.compare(upper) > 0)
      return { error: 'Enter a lowest note at or below the highest note.', invalid: bounds };
    if (!lower && !upper) return { criteria: {} };
    const soundingRange = { ...(lower ? { minimum: lower } : {}), ...(upper ? { maximum: upper } : {}) };
    return { criteria: { soundingRange } };
  }
  function syncChoices() {
    const sounding = pitchMode.value === 'sounding';
    pitch.parentElement!.hidden = sounding;
    for (const input of bounds) input.parentElement!.hidden = !sounding;
    const any: Choice = ['', t('Any')];
    const pitches = new Map(entries.flatMap(entry => entry.pitch && entry.pitchKey ? [[entry.pitchKey, entry.pitch] as const] : []));
    const staves = [...new Set(entries.map(entry => entry.note.staff))].sort((left, right) => left - right);
    const voices = [...new Set(entries.map(entry => entry.note.voice))].sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
    const counts = [...new Set([0, 1, 2, 3, ...entries.map(entry => entry.dots)])].sort((left, right) => left - right);
    setChoices(kind, [['', t('Notes and rests')], ['note', t('Notes')], ['rest', t('Rests')]]);
    setChoices(part, [any, ...parts.map(part => [part.id, scorePartLabel(parts, part.id)] as const)]);
    setChoices(staff, [any, ...staves.map(staff => [String(staff), String(staff)] as const)]);
    setChoices(voice, [any, ...scoreFindVoiceChoices(voices)]);
    setChoices(pitch, [any, ...[...pitches].sort(([, left], [, right]) =>
      left.octave - right.octave || 'CDEFGAB'.indexOf(left.step) - 'CDEFGAB'.indexOf(right.step)
      || (left.alter ?? 0) - (right.alter ?? 0)).map(([key, note]) => [key, writtenPitchLabel(note)] as const)]);
    setChoices(value, [any, ...NOTE_VALUES.map(value => [value, t(noteValueLabel(value))] as const), ['bar-rest', t('Bar rest')]]);
    setChoices(dots, [any, ...counts.map(dots => [String(dots), String(dots)] as const)]);
  }
  function syncStatus() {
    const query = pitchQuery();
    const message = 'error' in query ? t(query.error) : '';
    if (pitchError.textContent !== message) pitchError.textContent = message;
    pitchError.hidden = !message;
    for (const input of bounds) {
      if ('error' in query && query.invalid.includes(input)) {
        input.setAttribute('aria-invalid', 'true');
        input.setAttribute('aria-describedby', pitchError.id);
      } else {
        input.removeAttribute('aria-invalid');
        input.removeAttribute('aria-describedby');
      }
    }
    const blocked = !('criteria' in query);
    count.hidden = blocked;
    if (!status) return;
    const { enabled, matchCount, activeMatch, selectCount, filterCount, selectIncludesTies, filterIncludesTies, canFilter } = status;
    const text = !matchCount ? t('No matching notes or rests') : activeMatch === undefined
      ? t('Matches: {count}', { count: String(matchCount) })
      : t('Matches: {count} / Match {position}', { count: String(matchCount), position: String(activeMatch + 1) });
    if (count.textContent !== text) count.textContent = text;
    for (const control of form.controls) control.disabled = !enabled;
    previous.disabled = next.disabled = select.disabled = !enabled || blocked || !matchCount;
    filter.disabled = !enabled || blocked || !canFilter;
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
    if (control instanceof HTMLSelectElement) syncChoices();
    options.onCriteria();
  });
  function finishComposition() {
    if (!composing) return;
    composing = false;
    options.onCriteria();
  }
  for (const input of bounds) {
    input.addEventListener('input', event => {
      if (!composing && !(event instanceof InputEvent && event.isComposing)) options.onCriteria();
    });
    input.addEventListener('compositionstart', () => { composing = true; options.onCriteria(); });
    input.addEventListener('compositionend', finishComposition);
    input.addEventListener('focusout', finishComposition);
  }
  return {
    element,
    criteria(): ScoreNoteFindCriteria | undefined {
      const query = pitchQuery();
      if (!('criteria' in query)) return;
      return {
        ...(kind.value ? { kind: kind.value as 'note' | 'rest' } : {}),
        ...(part.value ? { partId: part.value } : {}),
        ...(staff.value ? { staff: Number(staff.value) } : {}),
        ...scoreFindVoiceCriteria(voice.value),
        ...query.criteria,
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
