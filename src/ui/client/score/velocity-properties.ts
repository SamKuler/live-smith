import type { NoteVelocityState } from '../../../score/types.js';
import { createScorePropertyFields } from './property-fields.js';

type Value = NoteVelocityState | null;
type Change = number | null | undefined;

export function createVelocityProperties(attack: Value, release: Value, apply: (attack: Change, release: Change) => void, cancel: () => void) {
  const element = document.createElement('form'); element.className = 'score-note-properties'; element.tabIndex = -1;
  const fields = createScorePropertyFields(element, 'note');
  let busy = false;
  function row(value: Value, name: string, label: string, inherit: string, minimum: number) {
    const group = document.createElement('div'); group.className = 'score-property-group'; element.append(group);
    const input = fields.input(name, typeof value === 'number' ? String(value) : '', label, 'number', group);
    input.min = String(minimum); input.max = '127'; input.step = '1';
    let edited = false;
    const reset = fields.button(inherit, () => { input.value = ''; edited = true; refresh(); input.focus(); }, group);
    input.addEventListener('input', () => { edited = true; refresh(); });
    function change(): Change {
      const next = input.value === '' ? null : input.valueAsNumber;
      return edited && value !== 'unavailable' && next !== value ? next : undefined;
    }
    function update() {
      const placeholder = value === 'unavailable' ? 'Unavailable' : !edited && value === 'mixed' ? 'Mixed velocities' : 'Inherited';
      input.placeholder = window.LiveSmithI18n?.t(placeholder) ?? placeholder;
      input.disabled = busy || value === 'unavailable';
      reset.disabled = input.disabled || (edited ? input.value === '' : value === null);
    }
    return {input, change, update};
  }
  const attackRow = row(attack, 'velocity', 'Attack velocity', 'Inherit attack velocity', 1);
  const releaseRow = row(release, 'release-velocity', 'Release velocity', 'Inherit release velocity', 0);
  const actions = document.createElement('div'); actions.className = 'score-property-group score-velocity-actions'; element.append(actions);
  const submit = document.createElement('button'); submit.type = 'submit'; submit.className = 'secondary';
  submit.dataset.label = 'Apply'; submit.textContent = window.LiveSmithI18n?.t('Apply') ?? 'Apply'; actions.append(submit);
  const dismiss = fields.button('Cancel', cancel, actions);
  function refresh(locked = busy) {
    busy = locked; dismiss.disabled = busy;
    attackRow.update(); releaseRow.update();
    submit.disabled = busy || !attackRow.input.validity.valid || !releaseRow.input.validity.valid ||
      attackRow.change() === undefined && releaseRow.change() === undefined;
  }
  element.addEventListener('submit', event => {
    event.preventDefault(); refresh();
    if (!submit.disabled) apply(attackRow.change(), releaseRow.change());
  });
  refresh();
  return {element, refresh, focus() {
    const input = attackRow.input.disabled ? releaseRow.input : attackRow.input;
    input.focus(); input.select();
  }};
}
