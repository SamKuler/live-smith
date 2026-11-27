import type { NotationPresetActions } from './notation-preset-browser.js';
import type { ScoreEdit, ScorePart } from '../../../score/types.js';
import { isImeKeyboardEvent } from '../ime-keyboard.js';
import { createScoreInstrumentPicker } from './instrument-picker.js';
import { disambiguateScoreLabels, scoreNameLabels } from './labels.js';
import { createScorePropertyFields } from './property-fields.js';

type AddPart = Extract<ScoreEdit, { type: 'add-part'; referenceStaff: number }>;
export interface ScoreStaffReference { partId: string; staff: number }
export interface AddPartReferences { parts: readonly ScorePart[]; staves: readonly ScoreStaffReference[] }
const referenceKey = ({partId, staff}: ScoreStaffReference) => JSON.stringify([partId, staff]);

export function createAddPartProperties(options: {
  presets?: NotationPresetActions | undefined;
  references: AddPartReferences; selected?: ScoreStaffReference;
  onSubmit(): void; onCancel(): void; onReload(): void;
}) {
  const t = (text: string, values?: Record<string, string>) => window.LiveSmithI18n?.t(text, values)
    ?? Object.entries(values ?? {}).reduce((result, [key, value]) => result.replaceAll(`{${key}}`, value), text);
  const element = document.createElement('div'); element.className = 'score-annotation-properties score-part-properties'; element.tabIndex = -1;
  const id = `part-${window.crypto.randomUUID()}`;
  const fields = createScorePropertyFields(element, 'add-part');
  const picker = createScoreInstrumentPicker({name: 'add-part-instrument',presets:options.presets,onOpenChange:sync}); fields.label('Instrument', picker.element); element.append(picker.container);
  const name = fields.input('name', '', 'Name'); name.className = 'score-annotation-text';
  const reference = fields.select('reference', [], '', 'Reference staff');
  const create = fields.button('Create', options.onSubmit, element), cancel = fields.button('Cancel', options.onCancel, element);
  const reload = fields.button('Reload part fields', options.onReload, element);
  create.dataset.scoreAction = 'create-part'; cancel.dataset.scoreAction = 'cancel-add-part';
  const message = document.createElement('output'); message.dataset.label = 'The score changed. Reload these fields before applying.'; message.textContent = t(message.dataset.label); element.prepend(message);
  let references = options.references, generation = 0, blocked = false, stale = false, automaticName = true;
  function syncName() { if (automaticName) name.value = picker.label(picker.value()); }
  function sync() {
    name.disabled = picker.element.disabled = reference.disabled = blocked || stale;
    picker.setBusy(blocked || stale);
    create.disabled = blocked || stale || picker.managing || !reference.value; reload.disabled = blocked;
    reload.hidden = message.hidden = !stale;
  }
  function setReferences(selected = reference.value) {
    const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.textContent = t('Select staff');
    const labels = disambiguateScoreLabels(scoreNameLabels('part', references.parts.map(part => part.name)));
    const names = new Map(references.parts.map((part, index) => [part.id, labels[index]!]));
    const multi = new Set(references.staves.filter(target => target.staff > 1).map(target => target.partId));
    reference.replaceChildren(placeholder, ...references.staves.map(target => {
      const option = document.createElement('option'), part = names.get(target.partId)!;
      option.value = referenceKey(target); option.textContent = multi.has(target.partId) ? part + ' · ' + t('Staff {staff}', {staff:String(target.staff)}) : part;
      return option;
    }));
    reference.value = references.staves.some(target => referenceKey(target) === selected) ? selected : '';
    sync();
  }
  picker.element.addEventListener('change', () => { generation++; syncName(); });
  name.addEventListener('input', () => { generation++; automaticName = false; });
  reference.addEventListener('change', () => { generation++; sync(); });
  element.addEventListener('keydown', event => {
    if (isImeKeyboardEvent(event) || event.defaultPrevented) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); options.onCancel(); }
    else if (event.key === 'Enter' && event.target === name && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      event.preventDefault(); event.stopPropagation(); if (!create.disabled) options.onSubmit();
    }
  });
  setReferences(options.selected && referenceKey(options.selected)); syncName();
  return { element, id,
    command(): AddPart | undefined {
      const target = references.staves.find(value => referenceKey(value) === reference.value);
      const choice = picker.value();
      if (target && !create.disabled) return { type: 'add-part', partId: id, name: name.value, ...(typeof choice === 'string' ? {presetId:choice} : choice), referencePartId: target.partId, referenceStaff: target.staff };
    },
    generation: () => generation, focus() { (stale ? reload : name).focus(); }, setBusy(value: boolean) { blocked = value; sync(); },
    invalidate() { stale = true; sync(); },
    reload(next: AddPartReferences) { references = next; stale = false; setReferences(); },
    translate() { picker.translate(); syncName(); setReferences(); },
    dispose() { picker.close(); element.remove(); },
  };
}
