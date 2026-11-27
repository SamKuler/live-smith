import type { UiLocale } from '../../../i18n/languages.js';
import type { InstrumentChoice } from '../../../score/instrument-definition.js';
import type { NotationPresetActions } from './notation-preset-browser.js';
import type { NewScoreOptions } from '../../score-state.js';
import { createScoreIconButton } from './icon-button.js';
import { createScoreInstrumentPicker } from './instrument-picker.js';
import { disambiguateScoreLabels } from './labels.js';

export function createNewScoreForm(options: {
  presets?: NotationPresetActions;
  button(label: string): HTMLButtonElement;
  field(label: string, input: HTMLElement): HTMLLabelElement;
  numberInput(name: string, value: string, min: number, max: number): HTMLInputElement;
  locale(): UiLocale;
  onSubmit(options: NewScoreOptions): void;
  onCancel(): void;
}) {
  const t = (key: string, values?: Record<string, string>) => window.LiveSmithI18n!.t(key, values);
  const element = document.createElement('form'); element.className = 'score-new-form'; element.hidden = true;
  const title = document.createElement('input'); title.name = 'title'; title.required = true; title.maxLength = 240;
  const measures = options.numberInput('measures', '8', 1, 1024), beats = options.numberInput('beats', '4', 1, 32);
  const unit = document.createElement('select'); unit.name = 'beatType';
  for (const value of [1, 2, 4, 8, 16, 32]) { const choice = document.createElement('option'); choice.value = choice.textContent = String(value); unit.append(choice); }
  const meter = document.createElement('div'); meter.className = 'score-meter'; meter.append(options.field('Beats', beats), options.field('Beat unit', unit));

  const picker = createScoreInstrumentPicker({ name: 'new-score-instrument', presets:options.presets, onOpenChange:sync });
  const add = createScoreIconButton(t('Add instrument'), 'M12 5v14M5 12h14');
  const instruments = document.createElement('div'); instruments.className = 'score-instrument-picker'; instruments.append(options.field('Instrument', picker.element), add);
  const list = document.createElement('ol'); list.className = 'score-instrument-list';
  const controls = document.createElement('div'); controls.className = 'score-form-actions';
  const cancel = options.button('Cancel'), submit = options.button('Create score'); submit.type = 'submit'; submit.className = 'primary';
  controls.append(cancel, submit); element.append(options.field('Title', title), instruments, picker.container, list, options.field('Measures', measures), meter, controls);

  let busy = false;
  function makeRow(preset: InstrumentChoice) {
    const node = document.createElement('li'), caption = document.createElement('span');
    const up = createScoreIconButton('', 'm6 14 6-6 6 6'), down = createScoreIconButton('', 'm6 10 6 6 6-6');
    const remove = createScoreIconButton('', 'M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 10v7m4-7v7');
    const row = { node, caption, preset, up, down, remove };
    function move(delta: number) {
      const index = rows.indexOf(row), adjacent = rows[index + delta]!;
      rows[index] = adjacent; rows[index + delta] = row;
      if (delta < 0) list.insertBefore(node, adjacent.node);
      else list.insertBefore(adjacent.node, node);
      sync();
      const preferred = delta < 0 ? up : down;
      (preferred.disabled ? (delta < 0 ? down : up) : preferred).focus();
    }
    up.addEventListener('click', () => move(-1));
    down.addEventListener('click', () => move(1));
    remove.addEventListener('click', () => {
      const index = rows.indexOf(row); rows.splice(index, 1); node.remove(); sync();
      (rows[Math.min(index, rows.length - 1)]?.remove ?? picker.element).focus();
    });
    node.append(caption, up, down, remove);
    return row;
  }
  const rows: ReturnType<typeof makeRow>[] = [];
  function sync() {
    const labels = disambiguateScoreLabels(rows.map(row => picker.label(row.preset)));
    for (const [index, row] of rows.entries()) {
      const name = labels[index]!;
      row.caption.textContent = name;
      for (const [button, label] of [[row.up, 'Move {name} up'], [row.down, 'Move {name} down'], [row.remove, 'Remove {name}']] as const) {
        const action = t(label, { name }); button.setAttribute('aria-label', action); button.dataset.tooltip = action;
      }
      row.up.disabled = busy || index === 0; row.down.disabled = busy || index === rows.length - 1; row.remove.disabled = busy;
    }
    title.disabled = picker.element.disabled = add.disabled = measures.disabled = beats.disabled = unit.disabled = cancel.disabled = busy;
    picker.setBusy(busy); add.disabled ||= picker.managing;
    submit.disabled = busy || picker.managing || !rows.length;
    list.hidden = !rows.length;
  }
  function append(preset: InstrumentChoice) {
    const row = makeRow(preset); rows.push(row); list.append(row.node); sync();
  }
  add.addEventListener('click', () => append(picker.value()));
  cancel.addEventListener('click', options.onCancel);
  element.addEventListener('submit', event => {
    event.preventDefault();
    if (submit.disabled || !element.reportValidity()) return;
    options.onSubmit({ title: title.value.trim(), parts: rows.map(row => row.preset), locale: options.locale(),
      measures: Number(measures.value), meter: { beats: Number(beats.value), beatType: Number(unit.value) } });
  });
  function translate() {
    picker.translate(); title.placeholder = t('Untitled score');
    add.setAttribute('aria-label', t('Add instrument')); add.dataset.tooltip = t('Add instrument');
    list.setAttribute('aria-label', t('Parts')); sync();
  }
  return { element, translate, close:picker.close,
    open() {
      picker.close(); title.value = ''; measures.value = '8'; beats.value = unit.value = '4'; picker.element.value = 'piano';
      list.replaceChildren(); rows.length = 0; append('piano'); title.focus();
    },
    setBusy(value: boolean) { if (value !== busy) { busy = value; sync(); } },
  };
}
