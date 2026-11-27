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
