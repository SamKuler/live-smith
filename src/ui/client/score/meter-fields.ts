import type { ScoreMeter } from '../../../score/types.js';
import { matchesMeterSymbol, MAX_METER_BEATS, MAX_METER_GROUPS, METER_BEAT_UNITS } from '../../../score/meter-scope.js';
import type { createScorePropertyFields } from './property-fields.js';

export interface MeterFieldValue { groups: ScoreMeter[]; symbol?: 'normal' | 'common' | 'cut'; pickup?: string; firstBarLength?: string }

export function createMeterFields(options: {
  parent: HTMLElement; fields: ReturnType<typeof createScorePropertyFields>; value: MeterFieldValue | undefined;
  preset: Partial<Pick<MeterFieldValue, 'groups' | 'symbol'>> | undefined;
  onChange(): void;
}) {
  const { parent, fields, value, preset } = options;
  const rows = document.createElement('div'); rows.className = 'score-meter-groups'; parent.append(rows);
  const groups: { beats: HTMLInputElement; unit: HTMLSelectElement; remove: HTMLButtonElement }[] = [];
  const add = fields.button('Add group', () => { addGroup({ beats: 3, beatType: 8 }); updateGroups(); options.onChange(); }, parent);
  function addGroup(value: ScoreMeter) {
    const row = document.createElement('div'); row.className = 'score-property-group'; rows.append(row);
    const beats = fields.input('beats', String(value.beats), 'Beats', 'number', row);
    beats.min = '1'; beats.max = String(MAX_METER_BEATS); beats.step = '1'; beats.required = true;
    const unit = fields.select('beat-type', METER_BEAT_UNITS.map(value => [String(value), String(value)]), String(value.beatType), 'Beat unit', row);
    unit.required = true;
    const remove = fields.button('Remove group', () => { groups.splice(groups.indexOf(group), 1); row.remove(); updateGroups(); options.onChange(); }, row);
    const group = { beats, unit, remove }; groups.push(group);
  }
  function updateGroups() {
    add.hidden = groups.length >= MAX_METER_GROUPS;
    for (const group of groups) group.remove.hidden = groups.length === 1;
  }
  for (const group of preset?.groups ?? value?.groups ?? [{ beats: 4, beatType: 4 }]) addGroup(group);
  updateGroups();
  const symbol = fields.select('symbol', [['normal', 'Numbers'], ['common', 'Common time'], ['cut', 'Cut time']], preset?.symbol ?? value?.symbol ?? 'normal', 'Appearance', parent);
  const pickup = fields.input('pickup', value?.pickup ?? value?.firstBarLength ?? '', 'Pickup length (quarter notes)', 'text', parent);
  return {
    showPickup(value: boolean, caption = 'Pickup length (quarter notes)') {
      const label = pickup.closest('label')!; label.hidden = !value;
      const title = label.querySelector<HTMLElement>('span')!; title.dataset.label = caption; title.textContent = window.LiveSmithI18n?.t(caption) ?? caption;
    },
    read() {
      if (groups.length > MAX_METER_GROUPS) throw new Error('Unsupported score meter.');
      const values = groups.map(group => ({ beats: Number(group.beats.value), beatType: Number(group.unit.value) }));
      if (!matchesMeterSymbol(values, symbol.value)) throw new Error('Choose 4/4 for common time or 2/2 for cut time.');
      return { groups: values, symbol: symbol.value as 'normal' | 'common' | 'cut',
        ...(!pickup.closest('label')!.hidden ? { pickup: pickup.value.trim() || null } : {}) };
    },
  };
}
