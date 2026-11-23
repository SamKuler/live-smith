import type { ScoreMeter } from '../../../score/types.js';
import type { createScorePropertyFields } from './property-fields.js';

export interface MeterFieldValue { groups: ScoreMeter[]; symbol?: 'normal' | 'common' | 'cut'; pickup?: string; firstBarLength?: string }

export function createMeterFields(options: {
  parent: HTMLElement; fields: ReturnType<typeof createScorePropertyFields>; value: MeterFieldValue;
  onChange(): void;
}) {
  const { parent, fields, value } = options;
  const rows = document.createElement('div'); rows.className = 'score-meter-groups'; parent.append(rows);
  const groups: { row: HTMLElement; beats: HTMLInputElement; unit: HTMLSelectElement; remove: HTMLButtonElement }[] = [];
  function addGroup(value: ScoreMeter) {
    const row = document.createElement('div'); row.className = 'score-property-group'; rows.append(row);
    const beats = fields.input('beats', String(value.beats), 'Beats', 'number', row); beats.min = '1'; beats.step = '1'; beats.required = true;
    const unit = fields.select('beat-type', [1, 2, 4, 8, 16, 32, 64, 128].map(value => [String(value), String(value)]), String(value.beatType), 'Beat unit', row);
    const remove = fields.button('Remove group', () => { groups.splice(groups.indexOf(group), 1); row.remove(); updateGroups(); options.onChange(); }, row);
    const group = { row, beats, unit, remove }; groups.push(group); updateGroups();
  }
  function updateGroups() { for (const group of groups) group.remove.hidden = groups.length === 1; }
  for (const group of value.groups) addGroup(group);
  fields.button('Add group', () => { addGroup({ beats: 3, beatType: 8 }); options.onChange(); }, parent);
  const symbol = fields.select('symbol', [['normal', 'Numbers'], ['common', 'Common time'], ['cut', 'Cut time']], value.symbol ?? 'normal', 'Appearance', parent);
  const pickup = fields.input('pickup', value.pickup ?? value.firstBarLength ?? '', 'Pickup length (quarter notes)', 'text', parent);
  return {
    showPickup(value: boolean, caption = 'Pickup length (quarter notes)') {
      const label = pickup.closest('label')!; label.hidden = !value;
      const title = label.querySelector<HTMLElement>('span')!; title.dataset.label = caption; title.textContent = window.LiveSmithI18n?.t(caption) ?? caption;
    },
    read() { return { groups: groups.map(group => ({ beats: Number(group.beats.value), beatType: Number(group.unit.value) })), symbol: symbol.value as 'normal' | 'common' | 'cut',
      ...(!pickup.closest('label')!.hidden ? { pickup: pickup.value.trim() || null } : {}) }; },
  };
}
