import type { ScorePart } from '../../../score/types.js';
import { scorePartLabel } from './labels.js';
import { closeScoreIcon } from './icon-button.js';
import { createScorePropertyFields, setScoreFieldChoices as setChoices, scoreFindVoiceChoices, scoreFindVoiceCriteria } from './property-fields.js';
import { matchScoreSymbols, type indexScoreSymbolFind, type SymbolFindEntry } from './symbol-find.js';

export type SymbolFindAction = 'previous' | 'next' | 'select' | 'close' | 'apply';
const t = (key: string, args?: Record<string, string>) => window.LiveSmithI18n?.t(key, args)
  ?? Object.entries(args ?? {}).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, value), key);

export function createSymbolFindPanel(options: {
  onCriteria(): void;
  onAction(action: SymbolFindAction, origin: HTMLButtonElement): void;
  iconButton(label: string, path: string): HTMLButtonElement;
}) {
  const element = document.createElement('div');
  element.className = 'score-note-properties score-note-find';
  element.setAttribute('role', 'search');
  const fields = document.createElement('div'), actions = document.createElement('div'), edit = document.createElement('div');
  fields.className = edit.className = 'score-property-group';
  actions.className = 'score-property-group score-find-actions';
  const form = createScorePropertyFields(fields, 'score-symbol-find');
  const kind = form.select('kind', [], '', 'Type'), part = form.select('part', [], '', 'Part');
  const staff = form.select('staff', [], '', 'Staff'), voice = form.select('voice', [], '', 'Voice');
  const from = form.select('from', [], '', 'From measure'), to = form.select('to', [], '', 'To measure');
  const strokes = form.select('strokes', [], '', 'Strokes', edit);
  const count = document.createElement('output');
  count.setAttribute('role', 'status');
  actions.append(count);

  function button(action: SymbolFindAction, node: HTMLButtonElement, parent = actions) {
    node.type = 'button';
    node.dataset.scoreSymbolFindAction = action;
    node.addEventListener('click', () => { if (!node.disabled) options.onAction(action, node); });
    parent.append(node);
    return node;
  }
  const previous = button('previous', options.iconButton('Previous match', 'm15 18-6-6 6-6'));
  const next = button('next', options.iconButton('Next match', 'm9 6 6 6-6 6'));
  const select = button('select', document.createElement('button'));
  button('close', options.iconButton('Close find', closeScoreIcon));
  const apply = button('apply', document.createElement('button'), edit);
  select.className = apply.className = 'secondary';
  element.append(fields, actions, edit);

  function matches(entries: readonly SymbolFindEntry[]) {
    return matchScoreSymbols(entries, {
      kind: kind.value, part: part.value, staff: staff.value, ...scoreFindVoiceCriteria(voice.value), from: from.value, to: to.value,
    });
  }
  for (const control of form.controls) control.addEventListener('change', options.onCriteria);
  let previousEntries: readonly SymbolFindEntry[] | undefined;
  function choices(entries: readonly SymbolFindEntry[], parts: readonly ScorePart[], measures: number) {
    const any = ['', t('Any')] as const;
    const numbered = (values: readonly (string | number)[]) => values.map(value => [String(value), String(value)] as const);
    const staves = [...new Set(entries.map(entry => entry.position.staff))].sort((a, b) => a - b);
    const voices = [...new Set(entries.map(entry => entry.position.voice))].sort((a, b) => a.localeCompare(b, undefined, {numeric: true}));
    setChoices(kind, [['', t('All tremolos')], ['single', t('Single-note tremolo')], ['paired', t('Two-note tremolo')]]);
    setChoices(part, [any, ...parts.map(p => [p.id, scorePartLabel(parts, p.id)] as const)]);
    setChoices(staff, [any, ...numbered(staves)]);
    setChoices(voice, [any, ...scoreFindVoiceChoices(voices)]);
    const range = [any, ...numbered(Array.from({length: measures}, (_, i) => i + 1))];
    setChoices(from, range);
    setChoices(to, range);
    setChoices(strokes, [['', t('Choose strokes')], ...numbered([0, 1, 2, 3, 4, 5, 6, 7, 8])]);
  }
  let previousSelection: readonly SymbolFindEntry[] = [];
  let previousRevision: number | undefined;
  return {
    element, matches, strokes: () => strokes.value === '' ? undefined : Number(strokes.value),
    focus() { kind.focus(); },
    translate() {
      previousEntries = undefined;
      element.setAttribute('aria-label', t('Find symbols'));
    },
    update(data: ReturnType<typeof indexScoreSymbolFind>, parts: readonly ScorePart[], state: {
      selected: readonly SymbolFindEntry[]; anchor: string | undefined; enabled: boolean; revision: number;
    }) {
      const { entries, measures } = data, { selected, anchor, enabled, revision } = state;
      if (previousEntries !== entries) {
        previousEntries = entries;
        choices(entries, parts, measures);
      }
      const hits = matches(entries), active = hits.findIndex(entry => entry.id === anchor);
      const status = !hits.length ? t('No matching symbols') : active < 0
        ? t('Matches: {count}', {count: String(hits.length)})
        : t('Matches: {count} / Match {position}', {count: String(hits.length), position: String(active + 1)});
      if (count.textContent !== status) count.textContent = status;
      select.textContent = t('Select matches ({count})', {count: String(hits.length)});
      for (const control of form.controls) control.disabled = !enabled;
      previous.disabled = next.disabled = select.disabled = !enabled || !hits.length;
      if (previousRevision !== revision || selected.length !== previousSelection.length || selected.some((entry, i) => entry !== previousSelection[i])) {
        previousRevision = revision;
        previousSelection = selected;
        const common = selected[0]?.strokes;
        strokes.value = common !== undefined && selected.every(entry => entry.strokes === common) ? String(common) : '';
      }
      edit.hidden = !selected.length || !selected.every(entry => entry.kind === selected[0]!.kind && entry.strokes !== undefined);
      apply.textContent = t('Apply strokes ({count})', {count: String(selected.length)});
      apply.disabled = !enabled || edit.hidden || !strokes.value || selected.every(entry => entry.strokes === Number(strokes.value));
    },
  };
}
