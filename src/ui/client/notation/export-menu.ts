import type { ScoreFileFormat } from './export.js';

export const notationExportFormats = ['pdf', 'svg', 'musicxml'] as const;

/** A local action menu using the existing toolbar controls and menu styling. */
export function createScoreExportMenu<Format extends ScoreFileFormat>(formats: readonly Format[], run: (format: Format) => void) {
  const element = document.createElement('div'); element.className = 'score-export'; element.hidden = true;
  const button = document.createElement('button'); button.type = 'button'; button.className = 'secondary';
  button.setAttribute('aria-haspopup', 'menu'); button.setAttribute('aria-expanded', 'false');
  const menu = document.createElement('div'); menu.className = 'score-export-menu'; menu.setAttribute('role', 'menu'); menu.hidden = true;
  const items = formats.map(format => {
    const item = document.createElement('button'); item.type = 'button'; item.setAttribute('role', 'menuitem');
    item.textContent = format === 'musicxml' ? 'MusicXML' : format.toUpperCase();
    item.addEventListener('click', () => { close(true); run(format); }); menu.append(item); return item;
  });
  function close(focus = false) {
    menu.hidden = true; button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside); document.removeEventListener('focusin', outside);
    if (focus && button.isConnected) button.focus();
  }
  const outside = (event: Event) => { if (!element.contains(event.target as Node)) close(); };
  function open(last = false) {
    if (button.disabled) return;
    menu.hidden = false; button.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', outside); document.addEventListener('focusin', outside);
    items[last ? items.length - 1 : 0]!.focus();
  }
  button.addEventListener('click', () => { if (menu.hidden) open(); else close(); });
  element.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !menu.hidden) { event.preventDefault(); event.stopPropagation(); close(true); }
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (menu.hidden) open(event.key === 'ArrowUp');
      else { const index = items.indexOf(document.activeElement as HTMLButtonElement); items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]!.focus(); }
    } else if (event.key === 'Tab') close();
  });
  element.append(button, menu);
  return { element, button, close, dispose: close,
    update(busy: boolean) {
      const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;
      button.textContent = `${t(busy ? 'Exporting score…' : 'Export score')} ▾`;
      button.disabled = busy; button.setAttribute('aria-busy', String(busy));
      menu.setAttribute('aria-label', t('Export score'));
    },
  };
}
