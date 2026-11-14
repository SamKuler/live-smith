import type { ScorePart } from '../../../score/types.js';
import { scorePartLabel } from './labels.js';

export function createDeletePartProperties(options: { parts: readonly ScorePart[]; selected?: string; onSubmit(): void; onCancel(): void; onReload(): void }) {
  const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;
  const element = document.createElement('div'); element.className = 'score-annotation-properties score-part-properties';
  let parts = options.parts, generation = 0, blocked = false, stale = false;
  const label = document.createElement('label'), caption = document.createElement('span'); caption.dataset.label = 'Part'; caption.textContent = t('Part');
  const select = document.createElement('select'); select.name = 'delete-part'; label.append(caption, select); element.append(label);
  function button(text: string, action: () => void) { const node = document.createElement('button'); node.type = 'button'; node.className = 'secondary'; node.dataset.label = text; node.textContent = t(text); node.addEventListener('click', action); element.append(node); return node; }
  const remove = button('Delete', options.onSubmit), cancel = button('Cancel', options.onCancel), reload = button('Reload part fields', options.onReload); reload.hidden = true;
  remove.dataset.scoreAction = 'delete-part'; cancel.dataset.scoreAction = 'cancel-delete-part';
  const message = document.createElement('output'); message.dataset.label = 'The score changed. Reload these fields before applying.'; message.textContent = t(message.dataset.label); message.hidden = true; element.prepend(message);
  function refresh(selected = select.value) {
    const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.textContent = t('Select part');
    select.replaceChildren(placeholder, ...parts.map(part => { const option = document.createElement('option'); option.value = part.id; option.textContent = scorePartLabel(parts, part.id); return option; }));
    select.value = parts.some(part => part.id === selected) ? selected : '';
    select.disabled = blocked || stale; remove.disabled = blocked || stale || !select.value; reload.disabled = blocked;
  }
  select.addEventListener('change', () => { generation++; refresh(); });
  refresh(options.selected);
  return { element, target: () => select.value, generation: () => generation, focus() { select.focus(); }, setBusy(value: boolean) { blocked = value; refresh(); }, invalidate() { stale = true; message.hidden = false; reload.hidden = false; refresh(); }, reload(next: readonly ScorePart[]) { parts = next; stale = false; message.hidden = true; reload.hidden = true; refresh(); }, translate() { refresh(); }, dispose() { element.remove(); } };
}
