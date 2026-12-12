import type { indexMusicXml } from '../../../score/index.js';
import { child, childElements, childText } from '../../../score/xml.js';
import type { ScorePart } from '../../../score/types.js';
import { uiMessage } from '../../../i18n/ui-message.js';
import { disambiguateScoreLabels, scoreBarChoiceLabels, scoreNameLabels, formatScoreMessage } from './labels.js';

const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;

export function scoreFindVoiceChoices(voices: readonly string[]) {
  return voices.map(voice => [JSON.stringify(voice), voice || t('Empty voice')] as const);
}
export function scoreFindVoiceCriteria(value: string): { voice?: string } {
  return value === '' ? {} : { voice: JSON.parse(value) as string };
}

export function setScoreFieldChoices(control: HTMLSelectElement, choices: readonly (readonly [string, string])[]) {
  const selected = control.value;
  const selectedOption = control.selectedOptions.item(0);
  const options = selectedOption && selected && !choices.some(([value]) => value === selected)
    ? [...choices, [selected, selectedOption.textContent ?? selected] as const]
    : choices;
  if (options.length === control.options.length && options.every(([value, label], index) =>
    control.options[index]?.value === value && control.options[index]?.textContent === label)) return;
  const fragment = document.createDocumentFragment();
  for (const [value, label] of options) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    fragment.append(option);
  }
  control.replaceChildren(fragment);
  control.value = selected;
}

export function declaredScoreInstruments(index: ReturnType<typeof indexMusicXml>, partId: string) {
  const root = index.measures[0]?.element.ownerDocument?.documentElement;
  const part = root && childElements(child(root, 'part-list')!, 'score-part').find(item => item.getAttribute('id') === partId);
  return part ? childElements(part, 'score-instrument').map(item => ({
    id: item.getAttribute('id')!, name: childText(item, 'instrument-name')?.trim() ?? '',
  })) : [];
}

export function setInstrumentChoices(control: HTMLSelectElement, instruments: readonly { id: string; name: string }[],
  placeholder: string, selected = control.value) {
  const names = scoreNameLabels('instrument', instruments.map(item => item.name));
  const seen = new Set<string>(), repeated = new Set<string>();
  for (const { name } of instruments) {
    if (name && seen.has(name)) repeated.add(name);
    seen.add(name);
  }
  const labels = disambiguateScoreLabels([t(placeholder), ...names.map((label, i) =>
    repeated.has(instruments[i]!.name) ? label + ' (' + instruments[i]!.id + ')' : label)]);
  if (control.value && !instruments.some(item => item.id === control.value)) control.value = '';
  setScoreFieldChoices(control, [['', labels[0]!], ...instruments.map((item, i) => [item.id, labels[i + 1]!] as const)]);
  control.value = instruments.some(item => item.id === selected) ? selected : '';
}

export function scoreMeasureChoices(control: HTMLSelectElement, { allowEnd, base = 1 }: { allowEnd?: boolean; base?: 0 | 1 } = {}) {
  control.required = true;
  let previous: ScorePart | undefined, language: string | undefined;
  const selectedEnd = () => allowEnd === true && control.selectedIndex > 0 && control.selectedIndex === control.options.length - 1;
  return (part: ScorePart | undefined, requested?: string) => {
    const locale = document.documentElement.lang, value = requested ?? control.value;
    if (!control.options.length || part !== previous || locale !== language) {
      const wasEnd = selectedEnd();
      const measures = part?.measures ?? [];
      const labels = [t('Choose a measure'), ...measures.map(({ number }, i) =>
        number || formatScoreMessage(uiMessage('Bar in score order {number}', { number: i + 1 })))];
      if (part && allowEnd) labels.push(t('After the last measure'));
      const captions = scoreBarChoiceLabels(labels, i => measures[i - 1]?.number ? i : undefined);
      control.value = '';
      setScoreFieldChoices(control, captions.map((label, i) => [i === 0 ? '' : String(i - 1 + base), label]));
      previous = part; language = locale;
      control.value = value;
      if (requested === undefined && wasEnd !== selectedEnd()) control.value = '';
    } else if (control.value !== value) control.value = value;
    if (control.selectedIndex < 0) control.value = '';
  };
}

/** Field construction is shared; each property form owns validation and draft state. */
export function createScorePropertyFields(parent: HTMLElement, prefix: string) {
  const controls: (HTMLInputElement | HTMLSelectElement | HTMLButtonElement)[] = [];
  function label(caption: string, input: HTMLElement, into = parent) {
    const wrapper = document.createElement('label'), title = document.createElement('span'); title.dataset.label = caption; title.textContent = t(caption);
    wrapper.append(title, input); into.append(wrapper); return wrapper;
  }
  function input(name: string, value: string, caption: string, type = 'text', into = parent) {
    const node = document.createElement('input'); node.name = `${prefix}-${name}`; node.value = value; node.type = type;
    controls.push(node); label(caption, node, into); return node;
  }
  function select(name: string, values: readonly (readonly [string, string])[], value: string, caption: string, into = parent, translated = true) {
    const node = document.createElement('select'); node.name = `${prefix}-${name}`;
    for (const [value, text] of values) { const option = document.createElement('option'); option.value = value; if (translated) option.dataset.label = text; option.textContent = translated ? t(text) : text; node.append(option); }
    node.value = value; controls.push(node); label(caption, node, into); return node;
  }
  function button(caption: string, action: () => void, into?: HTMLElement) {
    const node = document.createElement('button'); node.type = 'button'; node.className = 'secondary'; node.dataset.label = caption; node.textContent = t(caption);
    node.addEventListener('click', () => { if (!node.disabled) action(); }); controls.push(node); into?.append(node); return node;
  }
  return { controls, label, input, select, button };
}
