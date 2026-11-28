import type { InstrumentChoice, InstrumentSummary } from '../../../score/instrument-definition.js';
import { createNotationPresetBrowser, type NotationPresetActions } from './notation-preset-browser.js';
import { SCORE_INSTRUMENT_PRESETS, type ScoreInstrumentPresetId } from '../../../score/instrument-presets.js';

export function createScoreInstrumentPicker(options: { name: string; presets?: NotationPresetActions | undefined; onOpenChange?():void }) {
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
  const custom = new Map<string,InstrumentSummary>();
  const selectable = new Map<string,HTMLOptionElement>();
  const customGroup = document.createElement('optgroup');
  const manage = document.createElement('button'); manage.type = 'button'; manage.className = 'secondary'; manage.dataset.label = 'Notation presets…';
  const container = document.createElement('div'); container.className = 'score-preset-control';
  let browser:ReturnType<typeof createNotationPresetBrowser> | undefined, blocked = false;
  if (options.presets) container.append(manage);
  function removeChoice(id:string) {
    const choice = selectable.get(id), selected = choice?.selected;
    choice?.remove(); selectable.delete(id);
    if (!customGroup.children.length) customGroup.remove();
    if (selected) element.dispatchEvent(new Event('change',{bubbles:true}));
  }
  function close(focus = true) {
    browser?.dispose(); browser = undefined;
    manage.setAttribute('aria-expanded','false'); options.onOpenChange?.();
    if (focus) manage.focus();
  }
  manage.addEventListener('click',() => {
    if (!options.presets || blocked) return;
    if (browser) { close(); return; }
    browser = createNotationPresetBrowser(options.presets,entry => {
      let value:string;
      if (typeof entry.choice === 'string') value = entry.choice;
      else {
        value = JSON.stringify(entry.choice);
        const option = selectable.get(entry.choice.instrumentId) ?? document.createElement('option');
        option.value = value; option.textContent = entry.name;
        selectable.set(entry.choice.instrumentId,option); custom.set(value,entry); customGroup.append(option);
        if (!customGroup.parentNode) element.append(customGroup);
      }
      element.value = value; close(false);
      element.dispatchEvent(new Event('change',{bubbles:true})); element.focus();
    },close,removeChoice);
    container.append(browser.element); manage.setAttribute('aria-expanded','true'); options.onOpenChange?.(); browser.focus();
  });
  function translate() {
    const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;
    manage.textContent = t(manage.dataset.label!); customGroup.label = t('My notation presets');
    for (const translated of Array.from(container.querySelectorAll<HTMLElement>('[data-label]'))) translated.textContent=t(translated.dataset.label!);
    browser?.translate();
    for (const [label, group] of groups) group.label = t(label);
    for (const preset of SCORE_INSTRUMENT_PRESETS) choices.get(preset.id)!.textContent = t(preset.name);
  }
  translate();
  return { element, container, translate, get managing() { return !!browser; },
    setBusy(value:boolean) { blocked=value; manage.disabled=value; browser?.setBusy(value); },
    close() { if (browser) close(false); },
    value: ():InstrumentChoice => custom.get(element.value)?.choice ?? element.value as ScoreInstrumentPresetId,
    label: (choice:InstrumentChoice) => typeof choice === 'string' ? choices.get(choice)!.textContent! : custom.get(JSON.stringify(choice))!.name };
}
