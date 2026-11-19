import { SCORE_CLEFS, scoreClefFor, type ClefNotation, type ScoreClef } from '../../../score/clefs.js';

const labelsByClef: Record<ScoreClef, string> = {
  treble: 'Treble clef',
  bass: 'Bass clef',
  alto: 'Alto clef',
  tenor: 'Tenor clef',
};

export function createClefProperties(options: {
  current: ClefNotation | undefined;
  labels: {
    t(text: string, values?: Record<string, string>): string;
    field(label: string, input: HTMLElement): HTMLLabelElement;
    button(label: string): HTMLButtonElement;
  };
  onSubmit(clef: ScoreClef): void;
  onCancel(): void;
}) {
  const { current, labels } = options;
  const element = document.createElement('form');
  element.className = 'score-note-properties score-clef-properties';
  const select = document.createElement('select');
  select.name = 'clef';
  const original = scoreClefFor(current);
  let originalOption: HTMLOptionElement | undefined;
  let busy = false;

  if (!original) {
    originalOption = document.createElement('option');
    originalOption.value = '';
    select.append(originalOption);
  }
  for (const clef of SCORE_CLEFS) {
    const option = document.createElement('option');
    option.value = clef;
    option.dataset.label = labelsByClef[clef];
    option.textContent = labels.t(labelsByClef[clef]);
    select.append(option);
  }
  select.value = original ?? '';

  const apply = labels.button('Apply');
  apply.type = 'submit';
  const cancel = labels.button('Cancel');
  element.append(labels.field('Initial clef', select), apply, cancel);

  function chosenClef() {
    return SCORE_CLEFS.find(clef => clef === select.value && clef !== original);
  }
  function refresh() {
    select.disabled = cancel.disabled = busy;
    apply.disabled = busy || !chosenClef();
  }
  function translate() {
    if (!originalOption) return;
    const clef = (current?.sign ?? '') + (current?.line ?? '');
    originalOption.textContent = clef
      ? labels.t('Current clef ({clef})', { clef })
      : labels.t('Keep original clef');
  }
  select.addEventListener('change', refresh);
  cancel.addEventListener('click', options.onCancel);
  element.addEventListener('submit', event => {
    event.preventDefault();
    const clef = chosenClef();
    if (!busy && clef) options.onSubmit(clef);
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
