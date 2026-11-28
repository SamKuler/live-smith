import { formatUiMessage, type UiMessage } from '../../../i18n/ui-message.js';
import { formatScoreMessage } from './labels.js';
import { normalizeScoreSearchText as fold } from './search-text.js';

export interface ScoreSymbolChoice {
  id: string;
  category: string;
  label: UiMessage;
  keywords?: readonly string[];
}

export interface ScoreSymbolCategory { id: string; label: string }

/** Symbol choices are supplied by the commands supported by the current editor. */
export function createScoreSymbolPalette(options: {
  categories: readonly ScoreSymbolCategory[];
  choices: readonly ScoreSymbolChoice[];
  preview(choice: ScoreSymbolChoice): { element: HTMLElement; dispose(): void };
  onChoose(choice: ScoreSymbolChoice, preview: HTMLElement): void;
}) {
  const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;
  const choiceLabel = (choice: ScoreSymbolChoice) => typeof choice.label === 'string' ? t(choice.label) : formatScoreMessage(choice.label);
  const element = document.createElement('section'); element.className = 'score-symbol-palette';
  const search = document.createElement('input'); search.type = 'search'; search.name = 'score-symbol-search';
  const categories = document.createElement('div'); categories.className = 'score-symbol-categories';
  const results = document.createElement('div'); results.className = 'score-symbol-results';
  const empty = document.createElement('p'); empty.className = 'score-symbol-empty'; empty.setAttribute('role', 'status');
  const recent: string[] = [];
  let choices = options.choices;
  let selected: string | undefined, category = options.categories[0]?.id, enabled = true, disposed = false;
  const previews = new Map<string, ReturnType<typeof options.preview>>();
  const tiles = new Map<string, HTMLButtonElement>();
  const filters = new Map<string, HTMLButtonElement>();

  function filterButton(id: string, label: string) {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'secondary';
    button.dataset.symbolCategory = id; button.dataset.label = label; button.textContent = t(label);
    button.addEventListener('click', () => {
      if (disposed) return;
      category = id; search.value = ''; render();
    });
    categories.append(button); filters.set(id, button);
  }
  filterButton('recent', 'Recent');
  for (const entry of options.categories) filterButton(entry.id, entry.label);

  function tile(choice: ScoreSymbolChoice) {
    const previous = tiles.get(choice.id);
    if (previous) { previous.querySelector<HTMLElement>('.score-symbol-label')!.textContent = choiceLabel(choice); return previous; }
    const button = document.createElement('button'); button.type = 'button'; button.className = 'score-symbol-choice';
    button.dataset.symbolId = choice.id;
    const preview = options.preview(choice); previews.set(choice.id, preview);
    preview.element.classList.add('score-symbol-preview'); preview.element.setAttribute('aria-hidden', 'true'); preview.element.setAttribute('inert', '');
    const label = document.createElement('span'); label.className = 'score-symbol-label'; label.textContent = choiceLabel(choice);
    button.append(preview.element, label);
    button.addEventListener('click', () => {
      if (disposed || !enabled || !choices.includes(choice)) return;
      const prior = recent.indexOf(choice.id);
      if (prior >= 0) recent.splice(prior, 1);
      recent.unshift(choice.id); recent.length = Math.min(recent.length, 8);
      options.onChoose(choice, preview.element);
      render();
    });
    tiles.set(choice.id, button);
    return button;
  }

  function render() {
    if (disposed) return;
    const query = fold(search.value.trim());
    const recentChoices = recent.flatMap(id => choices.filter(choice => choice.id === id));
    const activeCategories = new Set(choices.map(choice => choice.category));
    if (category === 'recent' ? !recentChoices.length : !activeCategories.has(category ?? '')) {
      category = options.categories.find(entry => activeCategories.has(entry.id))?.id;
    }
    const shown = query ? choices.filter(choice => {
      const group = options.categories.find(group => group.id === choice.category);
      return [formatUiMessage(choice.label), choiceLabel(choice), ...(choice.keywords ?? []), ...(group ? [group.label, t(group.label)] : [])].some(text => fold(text).includes(query));
    }) : category === 'recent' ? recentChoices : choices.filter(choice => choice.category === category);
    for (const [id, button] of filters) {
      button.hidden = id === 'recent' ? !recentChoices.length : !activeCategories.has(id);
      button.setAttribute('aria-pressed', String(!query && id === category));
    }
    for (const [id, button] of tiles) { button.disabled = !enabled; button.setAttribute('aria-pressed', String(selected === id)); }
    const buttons = shown.map(choice => {
      const button = tile(choice);
      button.disabled = !enabled; button.setAttribute('aria-pressed', String(selected === choice.id));
      return button;
    });
    results.replaceChildren(...buttons);
    empty.hidden = shown.length > 0;
  }
  function translate() {
    search.placeholder = t('Search symbols'); search.setAttribute('aria-label', t('Search symbols'));
    categories.setAttribute('role', 'group'); categories.setAttribute('aria-label', t('Symbol categories'));
    results.setAttribute('aria-label', t('Symbols'));
    empty.textContent = t('No matching symbols.');
    for (const label of element.querySelectorAll<HTMLElement>('[data-label]')) label.textContent = t(label.dataset.label!);
    render();
  }
  search.addEventListener('input', render);
  element.append(search, categories, results, empty); translate();
  return {
    element,
    setChoices(value: readonly ScoreSymbolChoice[]) { if (choices === value) return; choices = value; render(); },
    setSelected(id: string | undefined) { if (selected === id) return; selected = id; render(); },
    setEnabled(value: boolean) { if (enabled === value) return; enabled = value; render(); },
    focusSearch() { search.focus(); },
    translate,
    dispose() {
      disposed = true;
      for (const preview of previews.values()) preview.dispose();
      previews.clear(); tiles.clear(); element.remove();
    },
  };
}
