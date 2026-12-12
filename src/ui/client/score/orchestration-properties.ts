import type { indexMusicXml } from '../../../score/index.js';
import { INSTRUMENT_CHANGE_PRESETS, instrumentChangeAt } from '../../../score/instrument-change-read.js';
import { staffDistributionChanges, type staffDistributionSelection } from '../../../score/staff-distribution-selection.js';
import type { ScoreInstrumentChange, ScoreStaffDistribution, ScoreVoiceDistribution } from '../../../score/types.js';
import type { voiceDistributionSelection } from '../../../score/voice-distribution-selection.js';
import { midiNoteName } from '../midi-piano-roll.js';
import { createScoreIconButton, removeScoreRowIcon } from './icon-button.js';
import { scorePartLabel, scorePositionLabel } from './labels.js';
import { createScorePropertyFields } from './property-fields.js';

type Translate = (text: string, values?: Record<string, string>) => string;

function propertyForm(prefix: string, action: string, cancel: () => void, t: Translate) {
  const element = document.createElement('form');
  element.className = 'score-note-properties'; element.tabIndex = -1;
  const row = document.createElement('div'); row.className = 'score-annotation-properties';
  const fields = createScorePropertyFields(row, prefix);
  const actions = document.createElement('div'); actions.className = 'score-property-group';
  const status = document.createElement('output'); status.setAttribute('aria-live', 'polite');
  const apply = document.createElement('button');
  apply.type = 'submit'; apply.className = 'secondary'; apply.dataset.label = action; apply.textContent = t(action);
  actions.append(apply);
  fields.button('Cancel', cancel, actions);
  element.append(row);
  function refresh(locked: boolean, valid: boolean, warning = '') {
    for (const control of fields.controls) control.disabled = locked;
    apply.disabled = locked || !valid || !!warning;
    status.hidden = !warning;
    status.textContent = warning && t(warning);
  }
  return { element, row, fields, actions, apply, status, refresh };
}

export function createInstrumentChangeProperties(index: ReturnType<typeof indexMusicXml>, position: ScoreInstrumentChange['position'],
  t: Translate, submit: (command: ScoreInstrumentChange) => void, cancel: () => void) {
  const current = instrumentChangeAt(index, position);
  const form = propertyForm('instrument-change', 'Change instrument', cancel, t);
  const { element, row, fields, actions, apply } = form;
  row.classList.add('score-instrument-change-properties');
  const location = document.createElement('output');
  row.append(location);
  const picker = fields.select('preset', [['', 'Choose an instrument'], ...INSTRUMENT_CHANGE_PRESETS.map(preset =>
    [preset.id, preset.name] as const)], current?.presetId ?? '', 'Instrument');
  picker.options[0]!.disabled = true;
  const label = fields.input('label', current?.label ?? '', 'Printed label');
  label.className = 'score-annotation-text';
  if (current) {
    const remove = createScoreIconButton(t('Remove instrument change'), removeScoreRowIcon);
    remove.dataset.iconLabel = 'Remove instrument change';
    remove.addEventListener('click', () => submit({ type: 'set-instrument-change', position, presetId: null }));
    actions.append(remove);
    fields.controls.push(remove);
  }
  row.append(actions, form.status);
  let busy = false;
  function command(): ScoreInstrumentChange | undefined {
    const preset = INSTRUMENT_CHANGE_PRESETS.find(item => item.id === picker.value);
    if (!preset) return;
    const text = label.value.trim() || t(preset.name);
    if (preset.id === current?.presetId && text === current.label) return;
    return { type: 'set-instrument-change', position, presetId: preset.id, label: text };
  }
  function refresh(locked = busy) {
    busy = locked;
    location.textContent = [scorePartLabel(index.view.parts, position.partId), scorePositionLabel(index, position)].join(' · ');
    label.placeholder = picker.value ? picker.selectedOptions[0]!.textContent! : '';
    form.refresh(busy, !!command(), [...label.value.trim()].length > 120 ? 'Use up to 120 characters for the printed label.' : '');
  }
  picker.addEventListener('change', () => {
    if (current && (label.value === current.label || !label.value)) label.value = picker.value === current.presetId ? current.label : '';
    refresh();
  });
  label.addEventListener('input', () => refresh());
  element.addEventListener('submit', event => {
    event.preventDefault();
    const edit = command();
    if (!apply.disabled && edit) submit(edit);
  });
  return { element, refresh, focus: () => picker.focus() };
}

export function createVoiceDistributionProperties(type: ScoreVoiceDistribution['type'], noteIds: string[],
  { groups, width }: ReturnType<typeof voiceDistributionSelection>,
  t: Translate, submit: (command: ScoreVoiceDistribution) => void, cancel: () => void) {
  const split = type === 'split-voices';
  const form = propertyForm(type, split ? 'Split into voices' : 'Merge voices', cancel, t);
  const { element, row, fields, actions, apply } = form;
  // The explicit voice list accepts up to 128 labels. Larger imported chords use automatic numbering.
  const automatic = split && width > 128;
  const summary = document.createElement('output');
  if (automatic) row.append(summary);
  const targets = Array.from({ length: automatic ? 0 : split ? width : 1 }, (_, i) => {
    const rank = String(i + 1);
    const caption = !split ? 'Target voice' : i === 0 ? 'Highest note' : width === 2 ? 'Lowest note' : 'Note {rank} from top';
    const input = fields.input(split ? rank : 'target', rank, caption);
    input.required = true;
    return { input, rank, caption };
  });
  row.append(actions, form.status);
  let busy = false;
  const values = () => targets.map(({ input }) => input.value.trim());
  function matchesRanks(voices: string[]) {
    for (const group of groups.values()) {
      if (group.some(({ view }, i) => view.chord || view.voice !== (automatic ? String(i + 1) : voices[i]))) return false;
    }
    return true;
  }
  function refresh(locked = busy) {
    busy = locked;
    if (automatic) summary.textContent = t('{count} voices', { count: String(width) });
    for (const { input, caption, rank } of targets) input.previousElementSibling!.textContent = t(caption, { rank });
    const voices = values(), valid = voices.every(Boolean);
    const warning = new Set(voices).size !== voices.length ? 'Choose a distinct voice label for each simultaneous pitch.'
      : split && valid && matchesRanks(voices) ? 'The selected notes already match this split.' : '';
    form.refresh(busy, valid, warning);
  }
  element.addEventListener('input', () => refresh());
  element.addEventListener('submit', event => {
    event.preventDefault();
    if (apply.disabled) return;
    const voices = values();
    submit(split ? { type, noteIds, ...(automatic ? {} : { voices }) } : { type, noteIds, voice: voices[0]! });
  });
  return { element, refresh, focus() {
    const input = targets[0]?.input;
    (input ?? apply).focus();
    input?.select();
  } };
}

export function createStaffDistributionProperties(type: ScoreStaffDistribution['type'], noteIds: string[],
  { notes, staffCount, selectedStaves }: ReturnType<typeof staffDistributionSelection>,
  t: Translate, submit: (command: ScoreStaffDistribution) => void, cancel: () => void) {
  const split = type === 'split-staves';
  const form = propertyForm(type, split ? 'Split across two staves' : 'Merge onto one staff', cancel, t);
  const { element, row, fields, actions, apply } = form;
  function numberField(name: string, value: number, caption: string, max: number, group: HTMLElement) {
    const input = fields.input(name, String(value), caption, 'number', group);
    input.min = '1'; input.max = String(max); input.required = true;
    return input;
  }
  function target(prefix: string, value: number, staffLabel: string, voiceLabel: string) {
    const group = document.createElement('div'); group.className = 'score-property-group'; row.append(group);
    const staff = numberField(prefix + 'staff', value, staffLabel, staffCount, group);
    const voice = fields.input(prefix + 'voice', '1', voiceLabel, 'text', group);
    voice.required = true;
    return { staff, voice };
  }
  function splitFields() {
    const pitch = numberField('pitch', 60, 'Split pitch (MIDI)', 127, row);
    const hint = document.createElement('output'); row.append(hint);
    const first = Math.min(selectedStaves[0]!, staffCount - 1);
    const last = Math.min(staffCount, Math.max(first + 1, selectedStaves.at(-1)!));
    const upper = target('upper-', first, 'Upper staff', 'Upper voice');
    const lower = target('lower-', last, 'Lower staff', 'Lower voice');
    return { pitch, hint, upper, lower };
  }
  const pair = split ? splitFields() : undefined;
  const primary = pair?.upper ?? target('', Math.min(selectedStaves[0]!, staffCount), 'Target staff', 'Target voice');
  row.append(actions, form.status);
  let busy = false;
  function command(): ScoreStaffDistribution {
    const staff = primary.staff.valueAsNumber, voice = primary.voice.value.trim();
    return pair
      ? { type: 'split-staves', noteIds, splitPitch: pair.pitch.valueAsNumber, upperStaff: staff, upperVoice: voice,
        lowerStaff: pair.lower.staff.valueAsNumber, lowerVoice: pair.lower.voice.value.trim() }
      : { type: 'merge-staves', noteIds, staff, voice };
  }
  function refresh(locked = busy) {
    busy = locked;
    if (pair) {
      const { pitch, hint } = pair;
      hint.textContent = pitch.validity.valid
        ? t('Concert {pitch} and above go on the upper staff.', { pitch: midiNoteName(pitch.valueAsNumber, 4) })
        : t('Enter a whole MIDI number from 1 to 127.');
    }
    const valid = !!primary.voice.value.trim() && (!pair || pair.pitch.validity.valid && !!pair.lower.voice.value.trim());
    let warning = '';
    if (!primary.staff.validity.valid || pair && !pair.lower.staff.validity.valid)
      warning = 'Choose an existing staff in the passage.';
    else if (pair && pair.upper.staff.valueAsNumber >= pair.lower.staff.valueAsNumber)
      warning = 'Choose the upper staff above the lower staff.';
    else if (pair && valid && !staffDistributionChanges(notes, command()))
      warning = 'The selected notes already match this split.';
    form.refresh(busy, valid, warning);
  }
  element.addEventListener('input', () => refresh());
  element.addEventListener('submit', event => {
    event.preventDefault();
    if (!apply.disabled) submit(command());
  });
  return { element, refresh, focus() {
    const input = pair?.pitch ?? primary.staff;
    input.focus(); input.select();
  } };
}
