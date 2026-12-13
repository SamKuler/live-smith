import { isImeKeyboardEvent } from '../ime-keyboard.js';
import { positionScoreMenu, type ScoreActionMenu, type ScoreActionMenuAction } from './action-menu.js';
import { scoreCommandPresentation, type ScoreCommandId } from './command-presentation.js';
import type { ScoreFocusTarget } from './focus-ownership.js';
import { normalizeScoreSearchText as fold } from './search-text.js';

let nextList = 0;

export function createScoreCommandSearch(anchor: HTMLButtonElement, menus: readonly ScoreActionMenu[],
  present: (id: ScoreCommandId) => ReturnType<typeof scoreCommandPresentation>) {
  const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;
  const { label } = present('findCommands');
  const element = document.createElement('div');
  element.className = 'score-export-menu score-command-search';
  element.setAttribute('role', 'dialog');
  element.hidden = true;
  const input = document.createElement('input');
  input.type = 'search';
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'false');
  const list = document.createElement('div');
  list.id = `score-command-results-${++nextList}`;
  list.setAttribute('role', 'listbox');
  input.setAttribute('aria-controls', list.id);
  const empty = document.createElement('p');
  empty.setAttribute('role', 'status');
  empty.hidden = true;
  element.append(input, list, empty);

  type Result = {
    menu: ScoreActionMenu;
    action: ScoreActionMenuAction;
    option: HTMLElement;
    enabled: boolean;
  };
  let results: Result[] = [], selected: Result | undefined, origin: ScoreFocusTarget | undefined;
  let stopPositioning: (() => void) | undefined;
  const observer = new MutationObserver(render);

  function choose(result: Result | undefined, scroll = false) {
    selected?.option.setAttribute('aria-selected', 'false');
    selected = result;
    if (!result) {
      input.removeAttribute('aria-activedescendant');
      return;
    }
    result.option.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', result.option.id);
    if (scroll) result.option.scrollIntoView?.({ block: 'nearest' });
  }

  function render() {
    if (element.hidden) return;
    const terms = fold(input.value.trim()).split(/\s+/u).filter(Boolean);
    const previous = selected?.action;
    const next: Result[] = [];
    for (const menu of menus) {
      const group = t(menu.label);
      for (const action of menu.actions) {
        const item = action.button;
        const id = item.dataset.scoreCommand as ScoreCommandId | undefined;
        if (id === 'findCommands') continue;
        const shortcut = id && present(id);
        const text = item.querySelector<HTMLElement>(':scope > [data-label]') ?? item;
        const caption = text.textContent ?? '';
        const source = item.dataset.commandLabel ?? text.dataset.label ?? text.dataset.text;
        const path = action.group ? `${group} › ${t(action.group)}` : group;
        const searchable = fold([caption, source, shortcut?.label, path, menu.label, action.group, shortcut?.shortcut, shortcut?.spokenShortcut].join(' '));
        if (!terms.every(term => searchable.includes(term))) continue;

        const option = document.createElement('div');
        option.id = `${list.id}-${next.length}`;
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', 'false');
        const enabled = menu.canActivate(action);
        option.setAttribute('aria-disabled', String(!enabled));
        const name = document.createElement('span');
        name.className = 'score-command-result-name';
        name.textContent = caption;
        const context = document.createElement('span');
        context.className = 'score-command-result-context';
        context.textContent = path;
        option.append(name, context);
        if (shortcut?.shortcut) {
          const keys = document.createElement('kbd');
          keys.className = 'score-command-shortcut';
          keys.textContent = shortcut.shortcut;
          option.append(keys);
        }
        const result = { menu, action, option, enabled };
        option.addEventListener('mousedown', event => event.preventDefault());
        option.addEventListener('click', event => activate(result, event));
        next.push(result);
      }
    }
    results = next;
    list.replaceChildren(...results.map(result => result.option));
    empty.hidden = results.length > 0;
    choose(results.find(result => result.enabled && result.action === previous) ?? results.find(result => result.enabled));
  }

  function close(restore = false) {
    if (element.hidden) return;
    const returnFocus = restore && element.contains(document.activeElement);
    const target = origin?.isConnected && !origin.closest('[hidden]') && !origin.matches(':disabled') ? origin : anchor;
    origin = undefined;
    element.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    choose(undefined);
    results = [];
    list.replaceChildren();
    observer.disconnect();
    stopPositioning?.();
    stopPositioning = undefined;
    document.removeEventListener('pointerdown', outside);
    if (returnFocus && target.isConnected) target.focus({ preventScroll: true });
  }

  function activate(result: Result | undefined, event: MouseEvent | KeyboardEvent) {
    if (!result || element.hidden || !results.includes(result)) return;
    if (!result.menu.canActivate(result.action)) { render(); return; }
    close(true);
    result.menu.activate(result.action, event);
  }

  function outside(event: Event) {
    if (event.target instanceof Node && !element.contains(event.target)) close();
  }

  function open(prior: ScoreFocusTarget = anchor) {
    if (!element.hidden) return;
    origin = prior;
    element.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    input.value = '';
    render();
    list.scrollTop = 0;
    for (const menu of menus) observer.observe(menu.element, {
      childList: true, characterData: true, subtree: true, attributes: true,
      attributeFilter: ['hidden', 'disabled', 'aria-disabled'],
    });
    stopPositioning = positionScoreMenu(anchor, element, () => close(true));
    document.addEventListener('pointerdown', outside);
    input.focus({ preventScroll: true });
  }

  input.addEventListener('input', () => { choose(undefined); list.scrollTop = 0; render(); });
  element.addEventListener('focusout', event => {
    if (!element.contains(event.relatedTarget as Node | null)) close();
  });
  element.addEventListener('keydown', event => {
    if (event.defaultPrevented || isImeKeyboardEvent(event)) return;
    const { key } = event;
    if (key !== 'Escape' && key !== 'Enter' && key !== 'ArrowDown' && key !== 'ArrowUp') return;
    event.preventDefault();
    event.stopPropagation();
    if (key === 'Escape') close(true);
    else if (key === 'Enter') activate(selected, event);
    else {
      const choices = results.filter(result => result.enabled);
      const index = selected ? choices.indexOf(selected) : -1;
      const next = key === 'ArrowDown' ? choices[(index + 1) % choices.length]
        : choices[index <= 0 ? choices.length - 1 : index - 1];
      choose(next, true);
    }
  });

  function translate() {
    const name = t(label);
    input.placeholder = name;
    input.setAttribute('aria-label', name);
    element.setAttribute('aria-label', name);
    list.setAttribute('aria-label', name);
    empty.textContent = t('No matching commands.');
    render();
  }
  translate();
  return { element, open, translate, dispose: close };
}
