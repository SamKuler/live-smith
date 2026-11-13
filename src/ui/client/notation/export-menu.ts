import type { ScoreFileFormat } from '../../../score/export-contracts.js';
import { createScoreActionMenu } from '../score/action-menu.js';

export const notationExportFormats = ['pdf', 'svg', 'musicxml'] as const;

/** A local action menu using the shared score controls. */
export function createScoreExportMenu<Format extends ScoreFileFormat | 'original'>(initialFormats: readonly Format[], run: (format: Format) => void) {
  let formats = [...initialFormats], items: HTMLButtonElement[] = [];
  const menu = createScoreActionMenu('Export score', []); menu.element.hidden = true;
  function renderItems() {
    items = formats.map(format => { const item = document.createElement('button'); item.type = 'button'; item.addEventListener('click', () => run(format)); return item; });
    menu.setItems(items);
  }
  renderItems();
  return { element: menu.element, button: menu.button, close: menu.close, dispose: menu.dispose,
    update(busy: boolean, available?: readonly Format[]) {
      const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;
      if (available && (available.length !== formats.length || available.some((value, index) => value !== formats[index]))) { formats = [...available]; renderItems(); }
      items.forEach((item, index) => { const format = formats[index]!; item.textContent = format === 'original' ? t('Original file') : format === 'musicxml' ? 'MusicXML' : format.toUpperCase(); });
      menu.translate(busy ? 'Exporting score…' : 'Export score');
      menu.button.disabled = false; menu.setBusy(busy);
    },
  };
}
