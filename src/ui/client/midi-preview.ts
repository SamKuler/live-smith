import type { ToolMidiView } from '../../tools/author-contract.js';
import { createMidiPianoRoll, type MidiPianoRollData } from './midi-piano-roll.js';
import { createGuitarFretboard, createGuitarTab } from './midi-guitar-views.js';
import { createMidiStaff } from './midi-staff-view.js';

/** Read-only MIDI views with shared controls and independent viewport state. */
export function createMidiPreview(input: { id: string; label(): string; focusLabel?(): string; view?: ToolMidiView;
  onViewChange?(view: ToolMidiView): void }) {
  const element = document.createElement('div'); element.className = 'midi-preview';
  const controls = document.createElement('div'); controls.className = 'midi-preview-toolbar';
  const picker = document.createElement('select'); picker.className = 'midi-preview-mode';
  const modes: Array<[ToolMidiView, string]> = [['piano-roll', 'Piano roll'], ['guitar-fretboard', 'Guitar fretboard'], ['guitar-tab', 'Guitar tablature'], ['staff', 'Staff notation']];
  for (const [value] of modes) { const option = document.createElement('option'); option.value = value; picker.append(option); }
  const views = {
    'piano-roll': createMidiPianoRoll(input),
    'guitar-fretboard': createGuitarFretboard({ ...input, id: `${input.id}-fretboard` }),
    'guitar-tab': createGuitarTab({ ...input, id: `${input.id}-tab` }),
    staff: createMidiStaff({ ...input, id: `${input.id}-staff` }),
  };
  let view = input.view ?? 'piano-roll', data: MidiPianoRollData | undefined;
  const resetViews = new Set<ToolMidiView>();
  const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;
  function render() {
    picker.setAttribute('aria-label', t('MIDI view')); picker.title = t('MIDI view'); picker.value = view;
    for (const [index, [, text]] of modes.entries()) picker.options[index]!.textContent = t(text);
    for (const [mode, component] of Object.entries(views)) component.element.hidden = mode !== view;
    if (data) views[view].update(data, resetViews.delete(view));
  }
  picker.addEventListener('change', () => { view = picker.value as ToolMidiView; input.onViewChange?.(view); render(); });
  controls.append(picker); element.append(controls, ...Object.values(views).map(component => component.element));
  render();
  return {
    element, controls, refresh: render,
    get view() { return view; },
    update(value: MidiPianoRollData, resetView = false) {
      data = value;
      if (resetView) for (const [mode] of modes) resetViews.add(mode);
      render();
    },
    dispose() { views['guitar-fretboard'].dispose(); views['guitar-tab'].dispose(); views.staff.dispose(); data = undefined; },
  };
}
