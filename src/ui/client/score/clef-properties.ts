import { SCORE_CLEFS, scoreClefFor, scoreClefOctaveFor, type ClefNotation, type ScoreClef } from '../../../score/clefs.js';

import { clefChoices, CLEF_OCTAVE_CHOICES } from './clef-labels.js';
import { setScoreFieldChoices } from './property-fields.js';

export function createClefProperties(options: {
  current: ClefNotation | undefined;
  labels: {
    t(text: string, values?: Record<string, string>): string;
    field(label: string, input: HTMLElement): HTMLLabelElement;
    button(label: string): HTMLButtonElement;
  };
  onSubmit(clef: ScoreClef, octaveChange?: number): void;
  onCancel(): void;
}) {
  const { current, labels } = options;
  const element = document.createElement('form');
  element.className = 'score-note-properties score-clef-properties';
  const select = document.createElement('select');
  select.name = 'clef';
  const original = scoreClefFor(current), originalOctave = scoreClefOctaveFor(current);
  const octave = document.createElement('select'); octave.name = 'clef-octave';
  if (originalOctave === undefined) {
    const keep = document.createElement('option'); keep.value = ''; octave.append(keep);
  }
  for (const [value, text] of CLEF_OCTAVE_CHOICES) {
    const option = document.createElement('option'); option.value = value; option.dataset.label = text; option.textContent = labels.t(text); octave.append(option);
  }
  octave.value = originalOctave === undefined ? '' : String(originalOctave);
  let originalOption: HTMLOptionElement | undefined;
  let busy = false;

  if (!original) {
    originalOption = document.createElement('option');
    originalOption.value = '';
    select.append(originalOption);
  }
  for (const [clef, text] of clefChoices()) {
    const option = document.createElement('option');
    option.value = clef;
    option.textContent = text;
    select.append(option);
  }
  select.value = original ?? '';

  const apply = labels.button('Apply');
  apply.type = 'submit';
  const cancel = labels.button('Cancel');
  element.append(labels.field('Initial clef', select), labels.field('Octave', octave), apply, cancel);

  function chosenClef() {
    return SCORE_CLEFS.find(clef => clef === select.value && (clef !== original || octave.value !== '' && Number(octave.value) !== originalOctave));
  }
  function refresh() {
    select.disabled = octave.disabled = cancel.disabled = busy;
    apply.disabled = busy || !chosenClef();
  }
  function translate() {
    setScoreFieldChoices(select, [...(originalOption ? [['', originalOption.textContent ?? ''] as const] : []), ...clefChoices()]);
    if (originalOctave === undefined) octave.options[0]!.textContent = labels.t('Current octave ({value})', { value: current?.octaveChange ?? '' });
    if (!originalOption) return;
    originalOption = select.options[0]!;
    const clef = (current?.sign ?? '') + (current?.line ?? '');
    originalOption.textContent = clef
      ? labels.t('Current clef ({clef})', { clef })
      : labels.t('Keep original clef');
  }
  select.addEventListener('change', refresh);
  octave.addEventListener('change', refresh);
  cancel.addEventListener('click', options.onCancel);
  element.addEventListener('submit', event => {
    event.preventDefault();
    const clef = chosenClef();
    if (!busy && clef) options.onSubmit(clef, octave.value === '' || Number(octave.value) === originalOctave ? undefined : Number(octave.value));
  });

  translate();
  refresh();
  return {
    element,
    focus() { select.focus(); },
    setBusy(value: boolean) { busy = value; refresh(); },
    translate,
    dispose() { element.remove(); },
  };
}
