import { SCORE_INSTRUMENT_PRESETS, type ScoreInstrumentPresetId } from '../../../score/instrument-presets.js';

export function createScoreInstrumentPicker(options: { name: string }) {
  const element = document.createElement('select');
  element.name = options.name;
  const groups = new Map<string, HTMLOptGroupElement>();
  const choices = new Map<ScoreInstrumentPresetId, HTMLOptionElement>();
  for (const preset of SCORE_INSTRUMENT_PRESETS) {
    let group = groups.get(preset.group);
    if (!group) {
      group = document.createElement('optgroup');
      groups.set(preset.group, group);
      element.append(group);
    }
    const choice = document.createElement('option');
    choice.value = preset.id;
    choices.set(preset.id, choice);
    group.append(choice);
  }
  function translate() {
    const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;
    for (const [label, group] of groups) group.label = t(label);
    for (const preset of SCORE_INSTRUMENT_PRESETS) choices.get(preset.id)!.textContent = t(preset.name);
  }
  translate();
  return { element, translate, value: () => element.value as ScoreInstrumentPresetId,
    label: (id: ScoreInstrumentPresetId) => choices.get(id)!.textContent! };
}
