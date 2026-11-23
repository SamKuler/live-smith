import { autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom';
import { isImeKeyboardEvent } from '../ime-keyboard.js';

type ScoreActionMenuItem = HTMLButtonElement | 'separator';

export function createScoreActionMenu(label: string, initialItems: readonly ScoreActionMenuItem[], anchor?: HTMLButtonElement) {
  const element = document.createElement('div'); element.className = 'score-export';
  const button = document.createElement('button'); button.type = 'button'; button.className = 'secondary score-menu-trigger';
  button.setAttribute('aria-haspopup', 'menu'); button.setAttribute('aria-expanded', 'false');
  const menu = document.createElement('div'); menu.className = 'score-export-menu'; menu.setAttribute('role', 'menu'); menu.hidden = true;
  const focusTarget = anchor ?? button;
  let items: HTMLButtonElement[] = [], generation = 0;
  let stopPositioning: (() => void) | undefined;
  Object.assign(menu.style, { position: 'fixed', right: 'auto', overflow: 'auto' });
  const available = () => items.filter(item => !item.disabled && !item.hidden);
  function close(focus = false) {
    generation++; stopPositioning?.(); stopPositioning = undefined;
    menu.hidden = true; button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside);
    for (const item of items) item.tabIndex = -1;
    if (focus && focusTarget.isConnected) focusTarget.focus();
  }
  const outside = (event: Event) => { if (!element.contains(event.target as Node)) close(); };
  function setItems(next: readonly ScoreActionMenuItem[]) {
    close(menu.contains(document.activeElement));
    items = [];
    menu.replaceChildren(...next.map(item => {
      if (item === 'separator') {
        const separator = document.createElement('div');
        separator.setAttribute('role', 'separator');
        return separator;
      }
      items.push(item);
      if (!item.hasAttribute('role')) item.setAttribute('role', 'menuitem');
      item.tabIndex = -1;
      return item;
    }));
  }
  function updateSeparators() {
    let precededByItem = false;
    let pending: HTMLElement | undefined;
    for (const child of menu.querySelectorAll<HTMLElement>(':scope > *')) {
      if (child instanceof HTMLButtonElement) {
        if (child.hidden) continue;
        if (pending) pending.hidden = false;
        pending = undefined;
        precededByItem = true;
      } else {
        child.hidden = true;
        if (precededByItem) pending = child;
        precededByItem = false;
      }
    }
  }
  function open(last = false) {
    const choices = available();
    if (button.disabled || button.getAttribute('aria-disabled') === 'true' || !choices.length) return;
    updateSeparators();
    menu.hidden = false; button.setAttribute('aria-expanded', 'true');
    const current = ++generation;
    stopPositioning = autoUpdate(focusTarget, menu, () => {
      void computePosition(focusTarget, menu, { strategy: 'fixed', placement: 'bottom-end', middleware: [
        offset(6), flip({ padding: 8 }), shift({ padding: 8 }), size({ padding: 8, apply({ availableHeight, availableWidth }) {
          if (current === generation) Object.assign(menu.style, { maxHeight: `${Math.max(0, availableHeight)}px`, maxWidth: `${Math.max(0, availableWidth)}px` });
        } }),
      ] }).then(({ x, y }) => { if (current === generation) Object.assign(menu.style, { left: `${x}px`, top: `${y}px` }); })
        .catch(() => { if (current === generation) close(true); });
    });
    document.addEventListener('pointerdown', outside);
    choices[last ? choices.length - 1 : 0]!.focus();
  }
  button.addEventListener('click', () => { if (menu.hidden) open(); else close(); });
  element.addEventListener('focusout', event => {
    if (!menu.hidden && !element.contains(event.relatedTarget as Node | null)) close();
  });
  menu.addEventListener('focusin', event => {
    for (const item of items) item.tabIndex = item === event.target ? 0 : -1;
  });
  menu.addEventListener('click', event => { if (!menu.hidden && items.some(item => item.contains(event.target as Node))) close(true); }, true);
  element.addEventListener('keydown', event => {
    if (event.defaultPrevented || isImeKeyboardEvent(event)) return;
    const { key } = event;
    const arrow = key === 'ArrowDown' || key === 'ArrowUp';
    if (menu.hidden && !arrow) return;
    if (key === 'Tab') { close(true); return; }
    if (!arrow && key !== 'Home' && key !== 'End' && key !== 'Escape') return;
    event.preventDefault(); event.stopPropagation();
    if (key === 'Escape') { close(true); return; }
    if (menu.hidden) { open(key === 'ArrowUp'); return; }
    const choices = available();
    const index = choices.indexOf(document.activeElement as HTMLButtonElement);
    const next = key === 'Home' ? choices[0] : key === 'End' ? choices.at(-1)
      : key === 'ArrowDown' ? choices[(index + 1) % choices.length]
        : choices[index <= 0 ? choices.length - 1 : index - 1];
    next?.focus();
  });
  function translate(value = label) {
    const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;
    button.textContent = `${t(value)} ▾`; menu.setAttribute('aria-label', t(label));
  }
  function setBusy(value: boolean) {
    if (value) close(menu.contains(document.activeElement));
    button.setAttribute('aria-disabled', String(value)); button.setAttribute('aria-busy', String(value));
  }
  setItems(initialItems); translate(); element.append(button, menu);
  return { element, button, menu, open, close, setItems, setBusy, translate, dispose: close };
}
