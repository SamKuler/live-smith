import { autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom';
import { isImeKeyboardEvent } from '../ime-keyboard.js';
import { createScoreIcon } from './icon-button.js';

export interface ScoreActionMenuAction {
  readonly button: HTMLButtonElement;
  readonly group?: string;
  readonly onActivate?: (event: MouseEvent | KeyboardEvent) => void;
}

type MenuEntry = HTMLButtonElement | ScoreActionMenuAction | 'separator';
type ScoreActionMenuItem = MenuEntry | { label: string; items: readonly MenuEntry[] };
type Submenu = { label: string; trigger: HTMLButtonElement; panel: HTMLElement };
let nextSubmenu = 0;
export type ScoreActionMenu = ReturnType<typeof createScoreActionMenu>;

export function positionScoreMenu(anchor: HTMLElement, panel: HTMLElement, onError: () => void, submenu = false) {
  let active = true;
  const stop = autoUpdate(anchor, panel, () => {
    void computePosition(anchor, panel, { strategy: 'fixed', placement: submenu ? 'right-start' : 'bottom-end', middleware: [
      offset(6), flip({ padding: 8 }), shift({ padding: 8, crossAxis: submenu }), size({ padding: 8, apply({ availableHeight, availableWidth }) {
        if (active) Object.assign(panel.style, { maxHeight: `${Math.max(0, availableHeight)}px`, maxWidth: `${Math.max(0, availableWidth)}px` });
      } }),
    ] }).then(({ x, y }) => { if (active) Object.assign(panel.style, { left: `${x}px`, top: `${y}px` }); })
      .catch(() => { if (active) onError(); });
  });
  return () => { active = false; stop(); };
}

function menuPanel() {
  const panel = document.createElement('div');
  panel.className = 'score-export-menu';
  panel.setAttribute('role', 'menu');
  panel.hidden = true;
  Object.assign(panel.style, { position: 'fixed', right: 'auto', overflow: 'auto' });
  return panel;
}

export function createScoreActionMenu(label: string, initialItems: readonly ScoreActionMenuItem[], anchor?: HTMLButtonElement, beforeOpen?: () => void) {
  const element = document.createElement('div'); element.className = 'score-export';
  const button = document.createElement('button'); button.type = 'button'; button.className = 'secondary score-menu-trigger';
  button.setAttribute('aria-haspopup', 'menu'); button.setAttribute('aria-expanded', 'false');
  const menu = menuPanel();
  const focusTarget = anchor ?? button;
  const groups = new Map<HTMLButtonElement, Submenu>();
  let current: (Submenu & { stop: () => void }) | undefined;
  let items: ScoreActionMenuAction[] = [];
  let stopPositioning: (() => void) | undefined;
  const menuEnabled = () => !button.disabled && button.getAttribute('aria-disabled') !== 'true';
  const itemEnabled = (item: HTMLButtonElement) => !item.disabled && !item.hidden && item.getAttribute('aria-disabled') !== 'true';
  const visible = () => element.isConnected && !element.closest('[hidden]');
  const choices = (panel: HTMLElement) => [...panel.querySelectorAll<HTMLButtonElement>(':scope > button')].filter(itemEnabled);
  function canActivate(action: ScoreActionMenuAction) {
    return visible() && menuEnabled() && items.includes(action) && menu.contains(action.button) && itemEnabled(action.button);
  }
  function activate(action: ScoreActionMenuAction, event: MouseEvent | KeyboardEvent) {
    if (!canActivate(action)) return;
    if (action.onActivate) action.onActivate(event);
    else action.button.click();
  }
  function closeSubmenu(focus = false) {
    if (!current) return;
    const { trigger, panel, stop } = current;
    current = undefined;
    stop();
    panel.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (focus) trigger.focus();
  }
  function openSubmenu(group: Submenu) {
    const { trigger, panel } = group;
    const first = choices(panel)[0];
    if (!first || menu.hidden) return;
    closeSubmenu();
    updateSeparators(panel);
    panel.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    current = { ...group, stop: positionScoreMenu(trigger, panel, () => closeSubmenu(true), true) };
    first.focus();
  }
  function close(focus = false) {
    closeSubmenu();
    stopPositioning?.(); stopPositioning = undefined;
    menu.hidden = true; button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside);
    menu.querySelector('button[tabindex="0"]')?.setAttribute('tabindex', '-1');
    if (focus && focusTarget.isConnected) focusTarget.focus();
  }
  const outside = (event: Event) => { if (!element.contains(event.target as Node)) close(); };
  function entry(item: MenuEntry, group?: string) {
    if (item === 'separator') {
      const separator = document.createElement('div');
      separator.setAttribute('role', 'separator');
      return separator;
    }
    const action = item instanceof HTMLButtonElement ? { button: item } : item;
    items.push(group ? { ...action, group } : action);
    if (!action.button.hasAttribute('role')) action.button.setAttribute('role', 'menuitem');
    action.button.tabIndex = -1;
    return action.button;
  }
  function setItems(next: readonly ScoreActionMenuItem[]) {
    close(menu.contains(document.activeElement));
    items = [];
    groups.clear();
    menu.replaceChildren();
    for (const item of next) {
      if (item === 'separator' || !('items' in item)) { menu.append(entry(item)); continue; }
      const trigger = document.createElement('button'), panel = menuPanel();
      panel.id = `score-submenu-${++nextSubmenu}`;
      panel.style.width = 'max-content';
      trigger.type = 'button';
      trigger.tabIndex = -1;
      trigger.className = 'secondary score-submenu-trigger';
      trigger.setAttribute('role', 'menuitem');
      trigger.setAttribute('aria-haspopup', 'menu');
      trigger.setAttribute('aria-expanded', 'false');
      trigger.setAttribute('aria-controls', panel.id);
      trigger.append(document.createElement('span'), createScoreIcon('m9 6 6 6-6 6'));
      panel.append(...item.items.map(child => entry(child, item.label)));
      const group = { trigger, panel, label: item.label };
      groups.set(trigger, group);
      translateSubmenu(group);
      trigger.addEventListener('click', () => current?.trigger === trigger ? closeSubmenu(true) : openSubmenu(group));
      menu.append(trigger, panel);
    }
  }
  function updateSeparators(panel: HTMLElement) {
    let precededByItem = false;
    let pending: HTMLElement | undefined;
    for (const child of panel.querySelectorAll<HTMLElement>(':scope > button, :scope > [role=separator]')) {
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
  function refreshGroups() {
    for (const { trigger, panel } of groups.values()) {
      trigger.hidden = !panel.querySelector('button:not([hidden])');
      trigger.disabled = !choices(panel).length;
    }
    updateSeparators(menu);
  }
  function open(last = false) {
    refreshGroups();
    const available = choices(menu);
    if (!menuEnabled() || !available.length) return;
    beforeOpen?.();
    menu.hidden = false; button.setAttribute('aria-expanded', 'true');
    stopPositioning?.();
    stopPositioning = positionScoreMenu(focusTarget, menu, () => close(true));
    document.addEventListener('pointerdown', outside);
    available[last ? available.length - 1 : 0]!.focus();
  }
  button.addEventListener('click', () => { if (menu.hidden) open(); else close(); });
  element.addEventListener('focusout', event => {
    if (!menu.hidden && !element.contains(event.relatedTarget as Node | null)) close();
  });
  menu.addEventListener('focusin', event => {
    if (!(event.target instanceof HTMLButtonElement)) return;
    if (current && current.trigger !== event.target && !current.panel.contains(event.target)) closeSubmenu();
    menu.querySelector('button[tabindex="0"]')?.setAttribute('tabindex', '-1');
    event.target.tabIndex = 0;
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
    if (key === 'ArrowRight') {
      const group = groups.get(document.activeElement as HTMLButtonElement);
      if (group) { event.preventDefault(); event.stopPropagation(); openSubmenu(group); }
      return;
    }
    if (current && (key === 'ArrowLeft' || key === 'Escape')) {
      event.preventDefault(); event.stopPropagation(); closeSubmenu(true); return;
    }
    if (!arrow && key !== 'Home' && key !== 'End' && key !== 'Escape') return;
    event.preventDefault(); event.stopPropagation();
    if (key === 'Escape') { close(true); return; }
    if (menu.hidden) { open(key === 'ArrowUp'); return; }
    const available = choices(current?.panel ?? menu);
    const index = available.indexOf(document.activeElement as HTMLButtonElement);
    const next = key === 'Home' ? available[0] : key === 'End' ? available.at(-1)
      : key === 'ArrowDown' ? available[(index + 1) % available.length]
        : available[index <= 0 ? available.length - 1 : index - 1];
    next?.focus();
  });
  function translateSubmenu({ label, trigger, panel }: Submenu) {
    const caption = window.LiveSmithI18n?.t(label) ?? label;
    trigger.firstElementChild!.textContent = caption;
    panel.setAttribute('aria-label', caption);
  }
  function translate(value = label) {
    const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;
    button.textContent = `${t(value)} ▾`; menu.setAttribute('aria-label', t(label));
    groups.forEach(translateSubmenu);
  }
  function setBusy(value: boolean) {
    if (value) close(menu.contains(document.activeElement));
    else if (!menu.hidden) refreshGroups();
    button.setAttribute('aria-disabled', String(value)); button.setAttribute('aria-busy', String(value));
  }
  setItems(initialItems); translate(); element.append(button, menu);
  return {
    label, element, button, menu, open, close, setItems, setBusy, translate, dispose: close,
    get actions(): readonly ScoreActionMenuAction[] { return visible() ? items.filter(item => !item.button.hidden) : []; },
    hasAvailableActions: () => items.some(item => itemEnabled(item.button)), canActivate, activate,
  };
}
