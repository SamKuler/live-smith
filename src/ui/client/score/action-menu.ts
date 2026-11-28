import { autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom';
import { isImeKeyboardEvent } from '../ime-keyboard.js';

export interface ScoreActionMenuAction {
  readonly button: HTMLButtonElement;
  readonly onActivate?: (event: MouseEvent | KeyboardEvent) => void;
}

type ScoreActionMenuItem = HTMLButtonElement | ScoreActionMenuAction | 'separator';
export type ScoreActionMenu = ReturnType<typeof createScoreActionMenu>;

export function positionScoreMenu(anchor: HTMLElement, panel: HTMLElement, onError: () => void) {
  let active = true;
  const stop = autoUpdate(anchor, panel, () => {
    void computePosition(anchor, panel, { strategy: 'fixed', placement: 'bottom-end', middleware: [
      offset(6), flip({ padding: 8 }), shift({ padding: 8 }), size({ padding: 8, apply({ availableHeight, availableWidth }) {
        if (active) Object.assign(panel.style, { maxHeight: `${Math.max(0, availableHeight)}px`, maxWidth: `${Math.max(0, availableWidth)}px` });
      } }),
    ] }).then(({ x, y }) => { if (active) Object.assign(panel.style, { left: `${x}px`, top: `${y}px` }); })
      .catch(() => { if (active) onError(); });
  });
  return () => { active = false; stop(); };
}

export function createScoreActionMenu(label: string, initialItems: readonly ScoreActionMenuItem[], anchor?: HTMLButtonElement, beforeOpen?: () => void) {
  const element = document.createElement('div'); element.className = 'score-export';
  const button = document.createElement('button'); button.type = 'button'; button.className = 'secondary score-menu-trigger';
  button.setAttribute('aria-haspopup', 'menu'); button.setAttribute('aria-expanded', 'false');
  const menu = document.createElement('div'); menu.className = 'score-export-menu'; menu.setAttribute('role', 'menu'); menu.hidden = true;
  const focusTarget = anchor ?? button;
  let items: ScoreActionMenuAction[] = [];
  let stopPositioning: (() => void) | undefined;
  Object.assign(menu.style, { position: 'fixed', right: 'auto', overflow: 'auto' });
  const menuEnabled = () => !button.disabled && button.getAttribute('aria-disabled') !== 'true';
  const itemEnabled = (item: HTMLButtonElement) => !item.disabled && !item.hidden && item.getAttribute('aria-disabled') !== 'true';
  const visible = () => element.isConnected && !element.closest('[hidden]');
  const available = () => items.map(item => item.button).filter(itemEnabled);
  function canActivate(action: ScoreActionMenuAction) {
    return visible() && menuEnabled() && items.includes(action) && action.button.parentElement === menu && itemEnabled(action.button);
  }
  function activate(action: ScoreActionMenuAction, event: MouseEvent | KeyboardEvent) {
    if (!canActivate(action)) return;
    if (action.onActivate) action.onActivate(event);
    else action.button.click();
  }
  function close(focus = false) {
    stopPositioning?.(); stopPositioning = undefined;
    menu.hidden = true; button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside);
    for (const item of items) item.button.tabIndex = -1;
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
      const action = item instanceof HTMLButtonElement ? { button: item } : item;
      items.push(action);
      if (!action.button.hasAttribute('role')) action.button.setAttribute('role', 'menuitem');
      action.button.tabIndex = -1;
      return action.button;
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
    if (!menuEnabled() || !choices.length) return;
    beforeOpen?.();
    updateSeparators();
    menu.hidden = false; button.setAttribute('aria-expanded', 'true');
    stopPositioning?.();
    stopPositioning = positionScoreMenu(focusTarget, menu, () => close(true));
    document.addEventListener('pointerdown', outside);
    choices[last ? choices.length - 1 : 0]!.focus();
  }
  button.addEventListener('click', () => { if (menu.hidden) open(); else close(); });
  element.addEventListener('focusout', event => {
    if (!menu.hidden && !element.contains(event.relatedTarget as Node | null)) close();
  });
  menu.addEventListener('focusin', event => {
    for (const item of items) item.button.tabIndex = item.button === event.target ? 0 : -1;
  });
  menu.addEventListener('click', event => {
    const action = items.find(item => item.button.contains(event.target as Node));
    if (!action) return;
    if (!menu.hidden) close(true);
    if (action.onActivate && canActivate(action)) action.onActivate(event);
  }, true);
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
  return {
    label, element, button, menu, open, close, setItems, setBusy, translate, dispose: close,
    get actions(): readonly ScoreActionMenuAction[] { return visible() ? items.filter(item => !item.button.hidden) : []; },
    hasAvailableActions: () => available().length > 0, canActivate, activate,
  };
}
