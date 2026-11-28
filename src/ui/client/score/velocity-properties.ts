import { createScorePropertyFields } from './property-fields.js';

export function createVelocityProperties(value: number | 'mixed' | null, apply: (velocity: number | null) => void, cancel: () => void) {
  const element = document.createElement('form'); element.className = 'score-note-properties'; element.tabIndex = -1;
  const fields = createScorePropertyFields(element, 'note');
  const input = fields.input('velocity', typeof value === 'number' ? String(value) : '', 'Attack velocity', 'number');
  input.min = '1'; input.max = '127'; input.step = '1';
  const submit = document.createElement('button'); submit.type = 'submit'; submit.className = 'secondary';
  submit.dataset.label = 'Apply'; submit.textContent = window.LiveSmithI18n?.t('Apply') ?? 'Apply'; element.append(submit);
  const reset = fields.button('Restore inherited velocity', () => apply(null), element);
  const dismiss = fields.button('Cancel', cancel, element);
  let busy = false, typed = false;
  function refresh(locked = busy) {
    busy = locked;
    const placeholder = value === 'mixed' ? 'Mixed velocities' : 'Inherited';
    input.placeholder = window.LiveSmithI18n?.t(placeholder) ?? placeholder;
    input.disabled = dismiss.disabled = busy;
    reset.disabled = busy || value === null;
    const next = input.value === '' ? null : input.valueAsNumber;
    submit.disabled = busy || !input.validity.valid || next === value || next === null && !typed;
  }
  input.addEventListener('input', () => { typed = true; refresh(); });
  element.addEventListener('submit', event => {
    event.preventDefault(); refresh();
    if (!submit.disabled) apply(input.value === '' ? null : input.valueAsNumber);
  });
  refresh();
  return { element, focus: () => { input.focus(); input.select(); }, refresh };
}
