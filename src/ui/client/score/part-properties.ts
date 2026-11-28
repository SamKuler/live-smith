import type { ScoreEdit, ScorePart } from '../../../score/types.js';
import { createInstrumentRangeFields } from './instrument-range-fields.js';
import { scorePartLabel } from './labels.js';
import { isImeKeyboardEvent } from '../ime-keyboard.js';

export function createPartProperties(options: { parts: readonly ScorePart[]; allowReorder?: boolean; selected?: string; onSubmit(): void; onCancel(): void; onReload(id?: string): void }) {
  const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;
  const element = document.createElement('div'); element.className = 'score-annotation-properties score-part-properties';
  const originals = options.parts;
  const draft = new Map(originals.map(part => [part.id, { name: part.name, abbreviation: part.abbreviation ?? '', resetName: false, resetAbbreviation: false }]));
  let order = originals.map(part => part.id), selected = options.selected ?? '', blocked = false, stale = false, generation = 0;
  const select = document.createElement('select'); select.name = 'part-properties-part';
  const name = document.createElement('input'); name.name = 'part-properties-name'; name.className = 'score-annotation-text';
  const abbreviation = document.createElement('input'); abbreviation.name = 'part-properties-abbreviation'; abbreviation.className = 'score-annotation-text';
  const position = document.createElement('select'); position.name = 'part-properties-position';
  const resetName = document.createElement('input'); resetName.type = 'checkbox'; resetName.name = 'part-properties-reset-name';
  const resetAbbreviation = document.createElement('input'); resetAbbreviation.type = 'checkbox'; resetAbbreviation.name = 'part-properties-reset-abbreviation';
  function label(text: string, control: HTMLElement) { const node = document.createElement('label'), caption = document.createElement('span'); caption.dataset.label = text; caption.textContent = t(text); node.append(caption, control); element.append(node); return node; }
  label('Part', select); label('Name', name); const nameResetLabel = label('Use plain name', resetName); label('Abbreviation', abbreviation); const abbreviationResetLabel = label('Use plain abbreviation', resetAbbreviation); label('Position', position).hidden = options.allowReorder === false;
  const rangeHost = document.createElement('div');
  element.append(rangeHost);
  const rangeFields = new Map<string, ReturnType<typeof createInstrumentRangeFields>>();
  function button(text: string, action: () => void) { const node = document.createElement('button'); node.type = 'button'; node.className = 'secondary'; node.dataset.label = text; node.textContent = t(text); node.addEventListener('click', action); element.append(node); return node; }
  const apply = button('Apply', options.onSubmit), cancel = button('Cancel', options.onCancel), reload = button('Reload part fields', () => options.onReload(selected || undefined)); reload.hidden = true;
  apply.dataset.scoreAction = 'apply-parts'; cancel.dataset.scoreAction = 'cancel-parts';
  const message = document.createElement('output'); message.dataset.label = 'The score changed. Reload these fields before applying.'; message.textContent = t(message.dataset.label); message.hidden = true; element.prepend(message);
  function nameAndOrderEdits(): ScoreEdit[] {
    const result: ScoreEdit[] = [];
    for (const part of originals) { const value = draft.get(part.id)!;
      if (value.name !== part.name || value.resetName) result.push({ type: 'set-part-name', partId: part.id, name: value.name, ...(value.resetName ? { resetDisplay: true } : {}) });
      if (value.abbreviation !== (part.abbreviation ?? '') || value.resetAbbreviation) result.push({ type: 'set-part-abbreviation', partId: part.id, abbreviation: value.abbreviation === (part.abbreviation ?? '') ? part.abbreviation : value.abbreviation, ...(value.resetAbbreviation ? { resetDisplay: true } : {}) });
    }
    if (order.some((id, i) => id !== originals[i]!.id)) result.push({ type: 'reorder-parts', partIds: [...order] });
    return result;
  }
  function edits(): ScoreEdit[] {
    const result = nameAndOrderEdits();
    for (const [partId, range] of rangeFields) {
      if (!range.dirty()) continue;
      try { result.push({type:'set-part-range', partId, range:range.read() ?? null}); }
      catch (error) {
        selected = partId; refresh(); range.element.open = true;
        range.element.querySelector<HTMLInputElement>('input:invalid')?.focus();
        throw error;
      }
    }
    return result;
  }
  function refresh() {
    const sorted = order.map(id => { const original = originals.find(part => part.id === id)!; return { ...original, name: draft.get(id)!.name }; });
    select.replaceChildren(); const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.textContent = t('Select part'); select.append(placeholder);
    for (const part of sorted) { const option = document.createElement('option'); option.value = part.id; option.textContent = scorePartLabel(sorted, part.id); select.append(option); } select.value = selected;
    position.replaceChildren(...order.map((_, i) => { const option = document.createElement('option'); option.value = String(i); option.textContent = `${i + 1} / ${order.length}`; return option; })); position.value = String(order.indexOf(selected));
    const part = originals.find(part => part.id === selected), value = draft.get(selected);
    if (part) {
      let range = rangeFields.get(part.id);
      if (!range) {
        range = createInstrumentRangeFields('part-range', part.range, () => { generation++; refresh(); });
        rangeFields.set(part.id, range);
      }
      if (range.element.parentNode !== rangeHost) {
        rangeHost.replaceChildren(range.element);
        for (const node of range.element.querySelectorAll<HTMLElement>('[data-label]')) node.textContent = t(node.dataset.label!);
      }
      range.setBusy(blocked || stale);
    } else rangeHost.replaceChildren();
    name.value = value?.name ?? ''; abbreviation.value = value?.abbreviation ?? ''; resetName.checked = value?.resetName ?? false; resetAbbreviation.checked = value?.resetAbbreviation ?? false;
    nameResetLabel.hidden = !part?.nameDisplay; abbreviationResetLabel.hidden = !part?.abbreviationDisplay;
    select.disabled = blocked || stale; position.disabled = blocked || stale || !part; resetName.disabled = resetAbbreviation.disabled = blocked || stale || !part;
    name.disabled = blocked || stale || !part; abbreviation.disabled = blocked || stale || !part;
    name.readOnly = !!part?.nameDisplay && !value?.resetName; abbreviation.readOnly = !!part?.abbreviationDisplay && !value?.resetAbbreviation;
    apply.disabled = blocked || stale || (!nameAndOrderEdits().length && ![...rangeFields.values()].some(fields => fields.dirty())); cancel.disabled = false; reload.disabled = blocked;
  }
  select.addEventListener('change', () => { selected = select.value; generation++; refresh(); });
  position.addEventListener('change', () => { const old = order.indexOf(selected); if (old >= 0) { order.splice(old, 1); order.splice(Number(position.value), 0, selected); generation++; refresh(); } });
  for (const [input, key] of [[name, 'name'], [abbreviation, 'abbreviation']] as const) input.addEventListener('input', () => { const value = draft.get(selected); if (value) { value[key] = input.value; generation++; const start = input.selectionStart, end = input.selectionEnd; refresh(); input.focus(); if (start !== null && end !== null) input.setSelectionRange(start, end); } });
  for (const [input, key, field] of [[resetName, 'resetName', 'name'], [resetAbbreviation, 'resetAbbreviation', 'abbreviation']] as const) input.addEventListener('change', () => { const value = draft.get(selected), original = originals.find(part => part.id === selected); if (value && original) { value[key] = input.checked; if (!input.checked) value[field] = original[field] ?? ''; generation++; refresh(); } });
  element.addEventListener('keydown', event => { if (isImeKeyboardEvent(event) || event.defaultPrevented) return; if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); options.onCancel(); } else if (event.key === 'Enter' && event.target instanceof HTMLInputElement && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) { event.preventDefault(); event.stopPropagation(); options.onSubmit(); } });
  refresh();
  return { element, edits, generation: () => generation, selected: () => selected, focus() { (selected ? name : select).focus(); }, setBusy(value: boolean) { blocked = value; refresh(); }, invalidate() { stale = true; message.hidden = false; reload.hidden = false; refresh(); }, translate() { refresh(); }, dispose() { element.remove(); } };
}
