import type { ScoreFileFormat } from '../../../score/export-contracts.js';
import { createScoreActionMenu } from '../score/action-menu.js';

export type OriginalChoice = 'original' | `original:${string}`;
export function originalChoices(files: readonly { id: string; metadata: { name: string } }[] | undefined, primary: boolean): OriginalChoice[] {
  return files ? files.map((file): OriginalChoice => `original:${file.id}`) : primary ? ['original'] : [];
}
export function originalChoiceId(choice: string): string | undefined { return choice.startsWith('original:') ? choice.slice('original:'.length) : undefined; }
export function isOriginalChoice(choice: string): choice is OriginalChoice { return choice === 'original' || choice.startsWith('original:'); }
export function originalChoiceLabel(files: readonly { id: string; metadata: { name: string } }[] | undefined, choice: string) {
  const id = originalChoiceId(choice), index = files?.findIndex(file => file.id === id) ?? -1;
  return index >= 0 ? (index + 1) + ' · ' + files![index]!.metadata.name : undefined;
}

export const notationExportFormats = ['pdf', 'svg', 'musicxml'] as const;

/** A local action menu using the shared score controls. */
export function createScoreExportMenu<Format extends ScoreFileFormat | OriginalChoice>(initialFormats: readonly Format[], run: (format: Format) => void, label?: (format: Format) => string | undefined, anchor?: HTMLButtonElement) {
  let formats = [...initialFormats], items: HTMLButtonElement[] = [];
  const menu = createScoreActionMenu('Export score', [], anchor); menu.element.hidden = !anchor;
  menu.button.hidden = !!anchor;
  function renderItems() {
    items = formats.map(format => { const item = document.createElement('button'); item.type = 'button'; item.addEventListener('click', () => run(format)); return item; });
    menu.setItems(items);
  }
  renderItems();
  return { element: menu.element, button: menu.button, open: menu.open, close: menu.close, dispose: menu.dispose,
    update(busy: boolean, available?: readonly Format[]) {
      const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;
      if (available && (available.length !== formats.length || available.some((value, index) => value !== formats[index]))) { formats = [...available]; renderItems(); }
      items.forEach((item, index) => { const format = formats[index]!; item.textContent = label?.(format) ?? (isOriginalChoice(format) ? t('Original file') : format === 'musicxml' ? 'MusicXML' : format.toUpperCase()); });
      menu.translate(busy ? 'Exporting score…' : 'Export score');
      menu.button.disabled = false; menu.setBusy(busy);
    },
  };
}
