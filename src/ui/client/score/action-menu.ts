import { autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom';

/** Shared score action menus use the existing export-menu keyboard and dismissal behavior. */
export function createScoreActionMenu(label: string, initialItems: readonly HTMLButtonElement[]) {
  const element = document.createElement('div'); element.className = 'score-export';
  const button = document.createElement('button'); button.type = 'button'; button.className = 'secondary score-menu-trigger';
  button.setAttribute('aria-haspopup', 'menu'); button.setAttribute('aria-expanded', 'false');
  const menu = document.createElement('div'); menu.className = 'score-export-menu'; menu.setAttribute('role', 'menu'); menu.hidden = true;
  let items = [...initialItems], generation = 0;
  let stopPositioning: (() => void) | undefined;
  Object.assign(menu.style, { position: 'fixed', right: 'auto', overflow: 'auto' });
  const available = () => items.filter(item => !item.disabled && !item.hidden);
  function close(focus = false) {
    generation++; stopPositioning?.(); stopPositioning = undefined;
    menu.hidden = true; button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside); document.removeEventListener('focusin', outside);
    if (focus && button.isConnected) button.focus();
  }
  const outside = (event: Event) => { if (!element.contains(event.target as Node)) close(); };
  function setItems(next: readonly HTMLButtonElement[]) {
    close(); items = [...next]; for (const item of items) item.setAttribute('role', 'menuitem'); menu.replaceChildren(...items);
  }
  function open(last = false) {
    if (button.disabled || button.getAttribute('aria-disabled') === 'true' || !available().length) return;
    menu.hidden = false; button.setAttribute('aria-expanded', 'true');
    const current = ++generation;
    stopPositioning = autoUpdate(button, menu, () => {
      void computePosition(button, menu, { strategy: 'fixed', placement: 'bottom-end', middleware: [
        offset(6), flip({ padding: 8 }), shift({ padding: 8 }), size({ padding: 8, apply({ availableHeight, availableWidth }) {
          if (current === generation) Object.assign(menu.style, { maxHeight: `${Math.max(0, availableHeight)}px`, maxWidth: `${Math.max(0, availableWidth)}px` });
        } }),
      ] }).then(({ x, y }) => { if (current === generation) Object.assign(menu.style, { left: `${x}px`, top: `${y}px` }); })
        .catch(() => { if (current === generation) close(true); });
    });
    document.addEventListener('pointerdown', outside); document.addEventListener('focusin', outside);
    const choices = available(); choices[last ? choices.length - 1 : 0]!.focus();
  }
  button.addEventListener('click', () => { if (menu.hidden) open(); else close(); });
  menu.addEventListener('click', event => { if (items.some(item => item === event.target || item.contains(event.target as Node))) close(true); }, true);
  element.addEventListener('keydown', event => {
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement || event.target instanceof HTMLTextAreaElement) return;
    if (event.key === 'Escape' && !menu.hidden) { event.preventDefault(); event.stopPropagation(); close(true); }
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault(); event.stopPropagation();
      if (menu.hidden) open(event.key === 'ArrowUp');
      else { const choices = available(), index = choices.indexOf(document.activeElement as HTMLButtonElement); if (choices.length) choices[(index + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length]!.focus(); }
    } else if (event.key === 'Tab') close();
  });
  function translate(value = label) {
    const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;
    button.textContent = `${t(value)} ▾`; menu.setAttribute('aria-label', t(label));
  }
  function setBusy(value: boolean) {
    if (value) close(menu.contains(document.activeElement));
    button.setAttribute('aria-disabled', String(value)); button.setAttribute('aria-busy', String(value));
  }
  setItems(items); translate(); element.append(button, menu);
  return { element, button, menu, close, setItems, setBusy, translate, dispose: close };
}
