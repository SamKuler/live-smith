import Fraction from 'fraction.js';
import { completeMeterDuration, measureDeclarations } from '../../../score/measure-declarations.js';
import { childElements } from '../../../score/xml.js';
import type { IndexedScoreMeasure } from '../../../score/index.js';
import type { ScoreEdit, ScorePosition } from '../../../score/types.js';
import { isImeKeyboardEvent } from '../ime-keyboard.js';

type Insert = Extract<ScoreEdit, { type: 'insert-measures' }>;
export function createInsertMeasuresProperties(options: { position: ScorePosition; measures: readonly IndexedScoreMeasure[]; onSubmit(): void; onCancel(): void; onReload(): void }) {
  const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;
  const element = document.createElement('div'); element.className = 'score-annotation-properties score-part-properties';
  let position = options.position, measures = options.measures, generation = 0, stale = false, blocked = false;
  const location = document.createElement('select'); location.name = 'insert-measures-location';
  for (const [value, label] of [['before', 'Before current measure'], ['after', 'After current measure'], ['end', 'End of score']]) { const option = document.createElement('option'); option.value = value!; option.dataset.label = label; option.textContent = t(label!); location.append(option); }
  const count = document.createElement('input'); count.name = 'insert-measures-count'; count.type = 'number'; count.min = '1'; count.max = '4096'; count.step = '1'; count.required = true; count.value = '1';
  const duration = document.createElement('input'); duration.name = 'insert-measures-duration'; duration.required = true;
  function field(label: string, input: HTMLElement) { const node = document.createElement('label'), caption = document.createElement('span'); caption.dataset.label = label; caption.textContent = t(label); node.append(caption, input); element.append(node); return node; }
  field('Position', location); field('Number of measures', count); const durationField = field('Duration per measure (quarter beats)', duration);
  const preview = document.createElement('output'); preview.dataset.scoreInsertPreview = ''; element.append(preview);
  function button(label: string, action: () => void) { const node = document.createElement('button'); node.type = 'button'; node.className = 'secondary'; node.dataset.label = label; node.textContent = t(label); node.addEventListener('click', action); element.append(node); return node; }
  const submit = button('Insert measures', options.onSubmit), cancel = button('Cancel', options.onCancel), reload = button('Reload measure fields', options.onReload); submit.dataset.scoreAction = 'insert-measures'; cancel.dataset.scoreAction = 'cancel-insert-measures'; reload.hidden = true;
  const message = document.createElement('output'); message.dataset.label = 'The score changed. Reload these fields before applying.'; message.textContent = t(message.dataset.label); message.hidden = true; element.prepend(message);
  function boundary() { return location.value === 'end' ? undefined : position.measureIndex + (location.value === 'after' ? 1 : 0); }
  function meter() { const at = boundary() ?? measures.length; return measureDeclarations(measures, at, at === 0).time(position.staff); }
  function length() { const complete = completeMeterDuration(meter()); if (complete) return complete; try { const value = new Fraction(duration.value); return value.compare(0) > 0 ? value : undefined; } catch { return undefined; } }
  function refresh() {
    const tail = position.measureIndex >= measures.length;
    location.options[1]!.disabled = tail;
    if (tail && location.value === 'after') location.value = 'before';
    const time = meter(), complete = completeMeterDuration(time), value = length(), n = Number(count.value);
    durationField.hidden = !!complete; duration.disabled = blocked || stale || !!complete;
    const fields = time && complete ? childElements(time) : [];
    const groups = fields.flatMap((field, i) => field.localName === 'beats' ? [{ beats: field.textContent ?? '', type: fields[i + 1]!.textContent ?? '' }] : []);
    const label = groups.length ? groups.map(group => `${groups.length > 1 && group.beats.includes('+') ? `(${group.beats})` : group.beats}/${group.type}`).join(' + ') : t('Free meter');
    preview.textContent = value && Number.isInteger(n) && n >= 1 && n <= 4096 ? `${label} · ${t('Total quarter beats')}: ${value.mul(n).toFraction()}` : label;
    location.disabled = count.disabled = blocked || stale; submit.disabled = blocked || stale || !value || !Number.isInteger(n) || n < 1 || n > 4096; reload.disabled = blocked;
  }
  for (const control of [location, count, duration]) control.addEventListener(control === location ? 'change' : 'input', () => { generation++; refresh(); });
  element.addEventListener('keydown', event => { if (isImeKeyboardEvent(event) || event.defaultPrevented) return; if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); options.onCancel(); } else if (event.key === 'Enter' && event.target instanceof HTMLInputElement && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) { event.preventDefault(); event.stopPropagation(); options.onSubmit(); } });
  refresh();
  return { element, command(): Insert | undefined { if (submit.disabled) return; const beforeMeasureIndex = boundary(), complete = completeMeterDuration(meter()); return { type: 'insert-measures', partId: position.partId, staff: position.staff, voice: position.voice, ...(beforeMeasureIndex === undefined ? {} : { beforeMeasureIndex }), count: Number(count.value), ...(complete ? {} : { durationBeats: length()!.toFraction() }) }; }, generation: () => generation, focus() { location.focus(); }, setBusy(value: boolean) { blocked = value; refresh(); }, invalidate() { stale = true; message.hidden = false; reload.hidden = false; refresh(); }, reload(next: ScorePosition, nextMeasures: readonly IndexedScoreMeasure[]) { position = next; measures = nextMeasures; stale = false; message.hidden = true; reload.hidden = true; refresh(); }, translate: refresh, dispose() { element.remove(); } };
}
