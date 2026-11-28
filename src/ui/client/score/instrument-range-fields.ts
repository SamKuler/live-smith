import { validateInstrumentRange, type InstrumentRange } from '../../../score/instrument-range.js';
import { parseWrittenPitchLabel, writtenPitchLabel } from './labels.js';
import { createScorePropertyFields } from './property-fields.js';

export function createInstrumentRangeFields(prefix: string, initial?: InstrumentRange, onChange?: () => void) {
  const t = (key: string) => window.LiveSmithI18n?.t(key) ?? key;
  const element = document.createElement('details');
  element.className = 'score-instrument-range';
  const summary = document.createElement('summary');
  summary.dataset.label = 'Reference range (sounding pitch)';
  summary.textContent = t(summary.dataset.label);
  const group = document.createElement('fieldset');
  element.append(summary, group);
  const fields = createScorePropertyFields(group, prefix);
  const endpoints = (key: 'playable' | 'comfortable', lowLabel: string, highLabel: string) => {
    const bounds = initial?.[key];
    const low = fields.input(key + '-low', bounds ? writtenPitchLabel(bounds.low) : '', lowLabel);
    const high = fields.input(key + '-high', bounds ? writtenPitchLabel(bounds.high) : '', highLabel);
    low.placeholder = 'C3'; high.placeholder = 'G5';
    return [low, high] as const;
  };
  const playable = endpoints('playable', 'Reference low', 'Reference high');
  const comfortable = endpoints('comfortable', 'Comfortable low (optional)', 'Comfortable high (optional)');
  const inputs = [...playable, ...comfortable];
  const start = inputs.map(input => input.value);
  const dirty = () => inputs.some((input, i) => input.value.trim() !== start[i]);
  function changed() {
    for (const input of inputs) input.setCustomValidity('');
    clear.hidden = inputs.every(input => !input.value);
    onChange?.();
  }
  const clear = fields.button('Clear range', () => {
    for (const input of inputs) input.value = '';
    changed(); playable[0].focus();
  }, group);
  clear.hidden = !initial;
  group.addEventListener('input', changed);
  function read() {
    if (!dirty()) return initial;
    if (inputs.every(input => !input.value.trim())) return;
    function readPitch(input: HTMLInputElement) {
      const pitch = parseWrittenPitchLabel(input.value);
      if (pitch) return pitch;
      const message = t('Enter a note name and octave, such as E4 or D♭3.');
      element.open = true; input.setCustomValidity(message); input.reportValidity(); input.focus();
      throw new Error(message);
    }
    const range: InstrumentRange = {playable: {low: readPitch(playable[0]), high: readPitch(playable[1])}};
    if (comfortable.some(input => input.value.trim()))
      range.comfortable = {low: readPitch(comfortable[0]), high: readPitch(comfortable[1])};
    try { validateInstrumentRange(range); }
    catch (error) {
      element.open = true;
      throw new Error(t((error as Error).message));
    }
    return range;
  }
  return {element, dirty, read, setBusy(value: boolean) { group.disabled = value; }};
}
