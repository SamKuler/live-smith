import type { UiLocale } from '../../../i18n/languages.js';
import type { InstrumentSummary } from '../../../score/instrument-definition.js';
import type { NotationPresetActions } from './notation-preset-browser.js';
import { SCORE_METER_BEAT_TYPES, type ScoreTemplateDetails } from '../../../score/ensemble-template-contract.js';
import { showScoreTemplateDetails } from './score-template-browser.js';
import type { NewScoreOptions } from '../../score-state.js';
import { createScoreIconButton, removeScoreRowIcon } from './icon-button.js';
import { createScoreInstrumentPicker } from './instrument-picker.js';
import { disambiguateScoreLabels } from './labels.js';

export function createNewScoreForm(options: {
  presets: NotationPresetActions;
  button(label: string): HTMLButtonElement;
  field(label: string, input: HTMLElement): HTMLLabelElement;
  numberInput(name: string, value: string, min: number, max: number): HTMLInputElement;
  locale(): UiLocale;
  onSubmit(options: NewScoreOptions): void;
  onChooseTemplate(): void;
  onCancel(): void;
}) {
  const t = (key: string, values?: Record<string, string>) => window.LiveSmithI18n!.t(key, values);
  const element = document.createElement('form'); element.className = 'score-new-form'; element.hidden = true;
  const title = document.createElement('input'); title.name = 'title'; title.required = true; title.maxLength = 240;
  const measures = options.numberInput('measures', '8', 1, 1024), beats = options.numberInput('beats', '4', 1, 32);
  const unit = document.createElement('select'); unit.name = 'beatType'; unit.required = true;
  for (const value of SCORE_METER_BEAT_TYPES) { const choice = document.createElement('option'); choice.value = choice.textContent = String(value); unit.append(choice); }
  const meter = document.createElement('div'); meter.className = 'score-new-meter';
  meter.append(options.field('Measures', measures), options.field('Beats', beats), options.field('Beat unit', unit));

  const parts = document.createElement('span'); parts.dataset.text = 'Parts'; parts.textContent = t('Parts');
  const add = createScoreIconButton(t('Add instrument'), 'M12 5v14M5 12h14');
  const list = document.createElement('ol'); list.className = 'score-instrument-list score-new-parts';
  const controls = document.createElement('div'); controls.className = 'score-form-actions';
  const cancel = options.button('Cancel'), submit = options.button('Create score'); submit.type = 'submit'; submit.className = 'primary';
  const templateActions = document.createElement('div');
  templateActions.className = 'score-form-actions score-template-actions score-new-part-actions';
  const choose = options.button('Choose template…'), clear = options.button('Use instrument choices');
  const detail = document.createElement('section');
  templateActions.append(parts, add, clear, choose);
  const meterHint = document.createElement('p'); meterHint.dataset.text = 'Choose a time signature for this score template.'; meterHint.textContent = t(meterHint.dataset.text);
  controls.append(cancel, submit);
  element.append(options.field('Title', title), templateActions, detail, list, meter, meterHint, controls);

  let busy = false, templateStale = false, selected:ScoreTemplateDetails | undefined;
  const presets = new Map<string, InstrumentSummary>();
  function updatePreset(id: string, entry?: InstrumentSummary) {
    if (entry) presets.set(id, entry);
    else presets.delete(id);
    for (const row of rows) row.picker.updatePreset(id, entry);
  }
  function makeRow() {
    const node = document.createElement('li');
    const manage = createScoreIconButton('', 'M4 5v14M8 5v14M12 5v14M16 5l4 14');
    manage.dataset.iconLabel = 'Notation presets…';
    const picker = createScoreInstrumentPicker({name: 'new-score-instrument', presets: options.presets, manageButton: manage,
      onPresetChange: updatePreset, onOpenChange: sync});
    for (const [id, entry] of presets) picker.updatePreset(id, entry);
    const placeholder = document.createElement('option');
    placeholder.value = ''; placeholder.dataset.text = 'Choose an instrument'; placeholder.textContent = t(placeholder.dataset.text);
    picker.element.prepend(placeholder); picker.element.required = true;
    picker.element.value = 'piano';
    picker.element.addEventListener('change', sync);
    const up = createScoreIconButton('', 'm6 14 6-6 6 6'), down = createScoreIconButton('', 'm6 10 6 6 6-6');
    const remove = createScoreIconButton('', removeScoreRowIcon);
    const row = { node, picker, manage, up, down, remove };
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
      (rows[Math.min(index, rows.length - 1)]?.remove ?? add).focus();
    });
    node.append(picker.element, manage, up, down, remove, picker.container);
    return row;
  }
  const rows: ReturnType<typeof makeRow>[] = [];
  function sync() {
    const manual = selected === undefined;
    const managing = rows.some(row => row.picker.managing);
    const instrumentsDisabled = busy || !manual || managing;
    const labels = disambiguateScoreLabels(rows.map(({picker}) => picker.element.selectedOptions[0]!.textContent!));
    for (const [index, row] of rows.entries()) {
      const name = labels[index]!;
      row.picker.element.setAttribute('aria-label', t('Part {number}', {number: String(index + 1)}));
      row.picker.element.disabled = instrumentsDisabled;
      row.picker.setBusy(busy || !manual || (managing && !row.picker.managing));
      row.up.hidden = row.down.hidden = rows.length === 1;
      for (const [button, label] of [[row.manage, 'Notation presets…'], [row.up, 'Move {name} up'], [row.down, 'Move {name} down'], [row.remove, 'Remove {name}']] as const) {
        const action = t(label, { name }); button.setAttribute('aria-label', action); button.dataset.tooltip = action;
      }
      row.up.disabled = instrumentsDisabled || index === 0; row.down.disabled = instrumentsDisabled || index === rows.length - 1; row.remove.disabled = instrumentsDisabled;
    }
    title.disabled = measures.disabled = beats.disabled = unit.disabled = cancel.disabled = busy;
    add.disabled = instrumentsDisabled;
    choose.disabled = clear.disabled = busy;
    submit.disabled = busy || (manual ? managing || !rows.length || rows.some(row => !row.picker.element.value)
      : templateStale || !beats.value || !unit.value);
    parts.hidden = add.hidden = !manual;
    clear.hidden = manual;
    list.hidden = !manual || !rows.length;
    meterHint.hidden = !selected || !!selected.meter || !!beats.value && !!unit.value;
  }
  function append() {
    const row = makeRow(); rows.push(row); list.append(row.node); sync();
    return row;
  }
  add.addEventListener('click', () => append().picker.element.focus());
  choose.addEventListener('click', options.onChooseTemplate);
  clear.addEventListener('click', () => { setTemplate(undefined); (rows[0]?.picker.element ?? add).focus(); });
  beats.addEventListener('input',sync); unit.addEventListener('change',sync);
  cancel.addEventListener('click', options.onCancel);
  element.addEventListener('submit', event => {
    event.preventDefault();
    if (submit.disabled || !element.reportValidity()) return;
    const setup = { title:title.value.trim(), measures:Number(measures.value), meter:{beats:Number(beats.value),beatType:Number(unit.value)} };
    options.onSubmit(selected ? {...setup,template:selected.reference}
      : {...setup,parts:rows.map(row => row.picker.value()),locale:options.locale()});
  });
  function setTemplate(value:ScoreTemplateDetails | undefined) {
    const preserveMeter = templateStale && value && value.reference.templateId === selected?.reference.templateId;
    templateStale = false;
    selected = value;
    if (!preserveMeter) {
      const initial = value ? value.meter : {beats:4,beatType:4};
      beats.value = initial ? String(initial.beats) : '';
      unit.value = initial ? String(initial.beatType) : '';
    }
    showScoreTemplateDetails(detail,selected);
    sync();
  }
  function translate() {
    showScoreTemplateDetails(detail,templateStale ? undefined : selected);
    for (const row of rows) row.picker.translate();
    title.placeholder = t('Untitled score');
    add.setAttribute('aria-label', t('Add instrument')); add.dataset.tooltip = t('Add instrument');
    list.setAttribute('aria-label', t('Parts')); sync();
  }
  return { element, translate, focusTemplate:() => choose.focus(),
    setVisible(visible:boolean) {
      if (!visible) for (const row of rows) row.picker.close();
      element.hidden = !visible;
    },
    expireTemplate() { templateStale = true; showScoreTemplateDetails(detail,undefined); sync(); },
    useTemplate(value:ScoreTemplateDetails) { setTemplate(value); title.focus(); },
    open() {
      list.replaceChildren(); rows.length = 0; presets.clear();
      setTemplate(undefined); title.value = ''; measures.value = '8';
      append(); title.focus();
    },
    setBusy(value: boolean) { if (value !== busy) { busy = value; sync(); } },
  };
}
