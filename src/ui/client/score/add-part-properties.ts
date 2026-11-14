import type { ScoreEdit, ScorePart } from '../../../score/types.js';
import { scorePartLabel } from './labels.js';
import { isImeKeyboardEvent } from '../ime-keyboard.js';

type AddPart = Extract<ScoreEdit, { type: 'add-part' }>;

export function createAddPartProperties(options: { parts: readonly ScorePart[]; selected?: string; onSubmit(): void; onCancel(): void; onReload(): void }) {
  const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;
  const element = document.createElement('div'); element.className = 'score-annotation-properties score-part-properties';
  const id = `part-${window.crypto.randomUUID()}`;
  let parts = options.parts, generation = 0, blocked = false, stale = false;
  const name = document.createElement('input'); name.name = 'add-part-name'; name.className = 'score-annotation-text';
  const clef = document.createElement('select'); clef.name = 'add-part-clef';
  for (const [value, label] of [['treble', 'Treble staff'], ['bass', 'Bass staff'], ['tab', 'Guitar tablature'], ['grand', 'Grand staff']]) { const option = document.createElement('option'); option.value = value!; option.dataset.label = label; option.textContent = t(label!); clef.append(option); }
  const reference = document.createElement('select'); reference.name = 'add-part-reference';
  function field(label: string, input: HTMLElement) { const node = document.createElement('label'), caption = document.createElement('span'); caption.dataset.label = label; caption.textContent = t(label); node.append(caption, input); element.append(node); }
  field('Name', name); field('Staff type', clef); field('Reference part', reference);
  function button(label: string, action: () => void) { const node = document.createElement('button'); node.type = 'button'; node.className = 'secondary'; node.dataset.label = label; node.textContent = t(label); node.addEventListener('click', action); element.append(node); return node; }
  const create = button('Create', options.onSubmit), cancel = button('Cancel', options.onCancel), reload = button('Reload part fields', options.onReload); reload.hidden = true;
  create.dataset.scoreAction = 'create-part'; cancel.dataset.scoreAction = 'cancel-add-part';
  const message = document.createElement('output'); message.dataset.label = 'The score changed. Reload these fields before applying.'; message.textContent = t(message.dataset.label); message.hidden = true; element.prepend(message);
  function refresh(selected = reference.value) {
    const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.textContent = t('Select part');
    reference.replaceChildren(placeholder, ...parts.map(part => { const option = document.createElement('option'); option.value = part.id; option.textContent = scorePartLabel(parts, part.id); return option; }));
    reference.value = parts.some(part => part.id === selected) ? selected : '';
    name.disabled = clef.disabled = reference.disabled = blocked || stale; create.disabled = blocked || stale || !reference.value; reload.disabled = blocked;
  }
  for (const control of [name, clef, reference]) control.addEventListener(control === name ? 'input' : 'change', () => { generation++; refresh(); });
  element.addEventListener('keydown', event => { if (isImeKeyboardEvent(event) || event.defaultPrevented) return; if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); options.onCancel(); } else if (event.key === 'Enter' && event.target instanceof HTMLInputElement && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) { event.preventDefault(); event.stopPropagation(); options.onSubmit(); } });
  refresh(options.selected);
  return { element, id, command(): AddPart { return { type: 'add-part', partId: id, name: name.value, clef: clef.value as AddPart['clef'], referencePartId: reference.value }; }, generation: () => generation, focus() { name.focus(); }, setBusy(value: boolean) { blocked = value; refresh(); }, invalidate() { stale = true; message.hidden = false; reload.hidden = false; refresh(); }, reload(next: readonly ScorePart[]) { parts = next; stale = false; message.hidden = true; reload.hidden = true; refresh(); }, translate() { refresh(); }, dispose() { element.remove(); } };
}
