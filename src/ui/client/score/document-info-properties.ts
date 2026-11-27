import type { ScoreDocumentInfoChanges } from '../../../score/types.js';
import { isImeKeyboardEvent } from '../ime-keyboard.js';

const labels = {
  title: 'Title', subtitle: 'Subtitle', composers: 'Composer (one per line)',
  lyricists: 'Lyricist (one per line)', copyright: 'Copyright',
} as const;
const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;

export function createDocumentInfoProperties(options: {
  info: ScoreDocumentInfoChanges; onApply(changes: ScoreDocumentInfoChanges): void; onCancel(): void;
}) {
  const element = document.createElement('form');
  element.className = 'score-note-properties score-document-info-properties';
  const fields = Object.entries(labels).map(([name, caption]) => {
    const key = name as keyof ScoreDocumentInfoChanges;
    const label = document.createElement('label'), text = document.createElement('span'), input = document.createElement('textarea');
    text.dataset.label = caption;
    text.textContent = t(caption);
    input.name = 'document-info-' + key;
    input.rows = 2;
    const value = options.info[key];
    input.value = Array.isArray(value) ? value.join('\n') : value ?? '';
    label.append(text, input); element.append(label);
    return { key, input, initialValue: input.value };
  });
  const controls = document.createElement('div'); controls.className = 'score-property-group';
  const apply = document.createElement('button'), cancel = document.createElement('button');
  apply.type = 'submit'; apply.className = 'primary';
  cancel.type = 'button'; cancel.className = 'secondary';
  for (const [button, label] of [[apply, 'Apply'], [cancel, 'Cancel']] as const) {
    button.dataset.label = label; button.textContent = t(label);
    controls.append(button);
  }
  element.append(controls);
  let busy = false;
  const hasChanges = () => fields.some(({ input, initialValue }) => input.value !== initialValue);
  function refresh() { apply.disabled = busy || !hasChanges(); }
  element.addEventListener('input', refresh);
  element.addEventListener('submit', event => {
    event.preventDefault();
    if (busy || !hasChanges()) return;
    const changes: ScoreDocumentInfoChanges = {};
    for (const { key, input, initialValue } of fields) {
      if (input.value === initialValue) continue;
      if (key === 'composers' || key === 'lyricists') changes[key] = input.value.split('\n').filter(line => line.trim());
      else changes[key] = input.value;
    }
    options.onApply(changes);
  });
  cancel.addEventListener('click', options.onCancel);
  element.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || busy || isImeKeyboardEvent(event)) return;
    event.preventDefault(); event.stopPropagation(); options.onCancel();
  });
  const translate = () => element.setAttribute('aria-label', t('Score information'));
  translate(); refresh();
  return { element, translate, focus: () => fields[0]!.input.focus({ preventScroll: true }), setBusy(value: boolean) {
    busy = value;
    for (const { input } of fields) input.disabled = busy;
    cancel.disabled = busy;
    refresh();
  } };
}
