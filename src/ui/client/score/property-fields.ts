const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;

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
