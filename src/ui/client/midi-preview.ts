import type { ToolMidiView } from '../../tools/author-contract.js';
import { createMidiPianoRoll, type MidiPianoRollData } from './midi-piano-roll.js';
import { createGuitarFretboard } from './midi-guitar-views.js';
import { createMidiNotation } from './midi-notation-view.js';
import { createScoreFile, isScoreView, type ScoreExportOptions } from './notation/export.js';
import { saveScoreFile } from './notation/save-file.js';
import { createScoreExportMenu, notationExportFormats } from './notation/export-menu.js';
import { GuitarNotationError } from '../../score/projection/guitar.js';
import { throwIfAborted } from '../../runtime/cancellation.js';
export { isScoreView } from './notation/export.js';

/** Read-only MIDI views with shared controls and independent viewport state. */
export function createMidiPreview(input: { id: string; label(): string; focusLabel?(): string; view?: ToolMidiView;
  heading?: HTMLElement; metadata?: HTMLElement;
  title?(): string; onViewChange?(view: ToolMidiView): void | Promise<void>;
  exportScore?(options: ScoreExportOptions, signal: AbortSignal): Promise<void> }) {
  const element = document.createElement('div'); element.className = 'midi-preview';
  const controls = document.createElement('div'); controls.className = 'midi-preview-toolbar';
  const displayControls = document.createElement('div'); displayControls.className = 'midi-preview-display-controls';
  const content = document.createElement('div'); content.className = 'midi-preview-content';
  const picker = document.createElement('select'); picker.className = 'midi-preview-mode';
  const modes: Array<[ToolMidiView, string]> = [['piano-roll', 'Piano roll'], ['guitar-fretboard', 'Guitar fretboard'], ['guitar-tab', 'Guitar tablature'], ['staff', 'Staff notation']];
  for (const [value] of modes) { const option = document.createElement('option'); option.value = value; picker.append(option); }
  const views = {
    'piano-roll': createMidiPianoRoll(input),
    'guitar-fretboard': createGuitarFretboard({ ...input, id: `${input.id}-fretboard` }),
    'guitar-tab': createMidiNotation({ id: `${input.id}-tab`, label: input.label, view: 'guitar-tab' }),
    staff: createMidiNotation({ id: `${input.id}-staff`, label: input.label, view: 'staff' }),
  };
  let view = input.view ?? 'piano-roll', data: MidiPianoRollData | undefined;
  let disposed = false, exportController: AbortController | undefined;
  let viewChange = 0, rendered = Promise.resolve();
  const status = document.createElement('p'); status.className = 'field-hint'; status.setAttribute('role', 'status'); status.hidden = true;
  const exportMenu = createScoreExportMenu(notationExportFormats, format => { void exportScore(format); });
  const resetViews = new Set<ToolMidiView>();
  const t = (text: string, values?: Record<string, string>) => window.LiveSmithI18n?.t(text, values)
    ?? Object.entries(values ?? {}).reduce((message, [key, value]) => message.replaceAll(`{${key}}`, value), text);
  async function exportScore(format: ScoreExportOptions['format']) {
    if (!data || !isScoreView(view) || disposed || exportController) return;
    const options = { format, view, grid: views[view].grid };
    const controller = new window.AbortController(); exportController = controller;
    const locked = [...controls.querySelectorAll<HTMLButtonElement | HTMLSelectElement>('button,select')].map(control => [control, control.disabled] as const);
    for (const [control] of locked) control.disabled = true;
    status.hidden = true; exportMenu.update(true);
    try {
      if (input.exportScore) await input.exportScore(options, controller.signal);
      else {
        const file = await createScoreFile(data, options, input.title?.() ?? input.label(), controller.signal);
        throwIfAborted(controller.signal); await saveScoreFile(file);
      }
    } catch (error) {
      if (!disposed && !controller.signal.aborted) {
        status.hidden = false;
        status.textContent = t(error instanceof Error ? error.message : 'The score could not be exported. Try again.',
          error instanceof GuitarNotationError ? { count: String(error.count) } : undefined);
      }
    } finally {
      if (exportController === controller) exportController = undefined;
      for (const [control, disabled] of locked) control.disabled = disabled;
      if (!disposed) exportMenu.update(false);
    }
  }
  function render() {
    picker.setAttribute('aria-label', t('MIDI view')); picker.title = t('MIDI view'); picker.value = view;
    for (const [index, [, text]] of modes.entries()) picker.options[index]!.textContent = t(text);
    for (const [mode, component] of Object.entries(views)) component.element.hidden = mode !== view;
    exportMenu.element.hidden = !isScoreView(view); exportMenu.update(!!exportController);
    rendered = Promise.resolve(data ? views[view].update(data, resetViews.delete(view)) : undefined);
  }
  picker.addEventListener('change', async () => {
    const change = ++viewChange;
    content.style.minHeight = `${content.getBoundingClientRect().height}px`;
    exportMenu.close(); status.hidden = true; view = picker.value as ToolMidiView;
    try {
      const sourceReady = input.onViewChange?.(view); render();
      await sourceReady;
      let pending: Promise<void>;
      do { pending = rendered; await pending; } while (pending !== rendered);
    } finally {
      if (change === viewChange) content.style.minHeight = '';
    }
  });
  if (input.heading) { input.heading.classList.add('midi-preview-heading'); controls.append(input.heading); }
  displayControls.append(picker, exportMenu.element); controls.append(displayControls); element.append(controls);
  if (input.metadata) { input.metadata.classList.add('midi-preview-metadata'); element.append(input.metadata); }
  content.append(...Object.values(views).map(component => component.element), status); element.append(content);
  render();
  return {
    element, controls, displayControls, content, refresh: render,
    get view() { return view; },
    update(value: MidiPianoRollData, resetView = false) {
      data = value;
      if (resetView) { exportController?.abort(); status.hidden = true; for (const [mode] of modes) resetViews.add(mode); }
      render();
    },
    dispose() { disposed = true; ++viewChange; content.style.minHeight = ''; exportController?.abort(); exportMenu.dispose(); views['guitar-fretboard'].dispose(); views['guitar-tab'].dispose(); views.staff.dispose(); data = undefined; },
  };
}
