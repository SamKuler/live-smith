import { NOTE_VALUES, type WrittenDuration } from '../../../score/types.js';
import { noteValueLabel, writtenAccidentalLabels } from './labels.js';
import { createScoreSymbolPreview } from './symbol-preview.js';
import { symbolNote, symbolScore } from './symbol-score.js';
import { createScoreActionMenu } from './action-menu.js';

export interface NoteInputToolState {
  duration?: WrittenDuration | undefined;
  alter?: number | undefined;
  rest: boolean;
  chord: boolean;
  voice: string;
  voices: readonly string[];
  entering: boolean;
  durationEnabled: boolean;
  pitchEnabled: boolean;
  inputEnabled: boolean;
}
const primaryValues: WrittenDuration['value'][] = ['whole', 'half', 'quarter', 'eighth', '16th'];
const values: WrittenDuration['value'][] = [...primaryValues, '32nd', '64th'];
const alterations = [[-2, 'flat-flat'], [-1, 'flat'], [0, 'natural'], [1, 'sharp'], [2, 'double-sharp']] as const;
const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;

export function createNoteInputTools(options: {
  onDuration(value: WrittenDuration): void;
  onAlter(value: number): void;
  onRest(value: boolean): void;
  onChord(value: boolean): void;
  onVoice(value: string): void;
}) {
  const element = document.createElement('div'); element.className = 'score-input-tools';
  const controls: { button: HTMLButtonElement; label: string }[] = [];
  const previews: ReturnType<typeof createScoreSymbolPreview>[] = [];
  let state: NoteInputToolState | undefined, disposed = false;
  function group(label: string) { const node = document.createElement('div'); node.className = 'score-input-group'; node.setAttribute('role', 'group'); node.dataset.toolGroup = label; node.setAttribute('aria-label', t(label)); element.append(node); return node; }
  function button(parent: HTMLElement, label: string, xml: string, focus: Parameters<typeof createScoreSymbolPreview>[1], action: () => void) {
    const node = document.createElement('button'); node.type = 'button'; node.className = 'score-note-tool action-tooltip'; node.setAttribute('aria-pressed', 'false');
    const preview = createScoreSymbolPreview(xml, focus); previews.push(preview); node.append(preview.element);
    // Labels remain available if engraving fails; callers can still use the control.
    preview.ready.catch(() => { if (!disposed) { const fallback = document.createElement('span'); fallback.dataset.label = label; fallback.textContent = t(label); node.replaceChildren(fallback); } });
    node.addEventListener('click', () => { if (!disposed && !node.disabled) action(); });
    controls.push({ button: node, label }); parent.append(node); return node;
  }
  const lengths = group('Length');
  const durations = values.map(value => ({ value, button: button(lengths, noteValueLabel(value), symbolScore(symbolNote({ value, dots: 0 })), '.vf-stavenote', () => options.onDuration({ value, dots: state?.duration?.dots ?? 0 })) }));
  const compact = window.matchMedia?.('(max-width: 42rem)');
  const moreValues = NOTE_VALUES.filter(value => !primaryValues.includes(value)).map(value => {
    const button = document.createElement('button'); button.type = 'button'; button.dataset.label = noteValueLabel(value); button.textContent = t(button.dataset.label);
    button.value = value;
    button.addEventListener('click', () => { if (!disposed) options.onDuration({ value, dots: state?.duration?.dots ?? 0 }); }); return button;
  });
  const tripleDot = document.createElement('button'); tripleDot.type = 'button'; tripleDot.dataset.label = 'Triple-dotted'; tripleDot.textContent = t(tripleDot.dataset.label);
  tripleDot.addEventListener('click', () => { if (!disposed) options.onDuration({ value: state?.duration?.value ?? 'quarter', dots: state?.duration?.dots === 3 ? 0 : 3 }); });
  const more = createScoreActionMenu('More note values', [...moreValues, 'separator', tripleDot]);
  more.button.classList.add('score-note-tool', 'action-tooltip'); lengths.append(more.element);
  function arrangeLengths() {
    const shown = new Set<string>(compact?.matches ? primaryValues : values);
    if (!more.menu.hidden) more.close(true);
    for (const { value, button } of durations) {
      if (!shown.has(value) && document.activeElement === button) more.button.focus();
      button.hidden = !shown.has(value);
    }
    for (const button of moreValues) button.hidden = shown.has(button.value);
    if (state) update(state);
  }
  arrangeLengths();
  compact?.addEventListener('change', arrangeLengths);
  const dotted = group('Dots');
  const dotButtons = [1, 2].map(dots => {
    const node = document.createElement('button'); node.type = 'button'; node.className = 'score-note-tool action-tooltip';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < dots; i++) { const circle = document.createElementNS(svg.namespaceURI, 'circle'); circle.setAttribute('cx', String(12 + (i - (dots - 1) / 2) * 7)); circle.setAttribute('cy', '12'); circle.setAttribute('r', '1.8'); svg.append(circle); }
    node.append(svg); node.addEventListener('click', () => { if (!disposed && !node.disabled) options.onDuration({ value: state?.duration?.value ?? 'quarter', dots: state?.duration?.dots === dots ? 0 : dots }); });
    dotted.append(node); controls.push({ button: node, label: dots === 1 ? 'Dotted' : 'Double-dotted' }); return { dots, button: node };
  });
  const accidentals = group('Accidental');
  const alters = alterations.map(([alter, accidental]) => ({ alter, button: button(accidentals, writtenAccidentalLabels.get(accidental)!,
    symbolScore(symbolNote(undefined, `<pitch><step>B</step><alter>${alter}</alter><octave>4</octave></pitch>`, `<accidental>${accidental}</accidental>`)), { modifier: 'accidentals' }, () => options.onAlter(alter)) }));
  const entry = group('Input');
  const rest = button(entry, 'Rest input', symbolScore(symbolNote({ value: 'quarter', dots: 0 }, '<rest/>')), '.vf-stavenote', () => options.onRest(!state?.rest));
  const chord = button(entry, 'Chord input', symbolScore(symbolNote() + symbolNote(undefined, '<chord/><pitch><step>D</step><octave>5</octave></pitch>') + symbolNote(undefined, '<chord/><pitch><step>F</step><octave>5</octave></pitch>')), '.vf-stavenote', () => options.onChord(!state?.chord));
  const voice = document.createElement('select'); voice.name = 'input-voice'; voice.className = 'action-tooltip';
  voice.addEventListener('change', () => { if (!disposed && !voice.disabled) options.onVoice(voice.value); }); entry.append(voice);
  function translate() {
    for (const { button, label } of controls) { button.dataset.tooltip = t(label); button.setAttribute('aria-label', t(label)); }
    for (const node of element.querySelectorAll<HTMLElement>('[data-tool-group]')) node.setAttribute('aria-label', t(node.dataset.toolGroup!));
    voice.setAttribute('aria-label', t('Voice')); voice.dataset.tooltip = t('Voice');
    more.translate(); more.button.setAttribute('aria-label', t('More note values')); more.button.dataset.tooltip = t('More note values');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
    for (const x of [5, 12, 19]) { const dot = document.createElementNS(svg.namespaceURI, 'circle'); dot.setAttribute('cx', String(x)); dot.setAttribute('cy', '12'); dot.setAttribute('r', '1.8'); svg.append(dot); }
    more.button.replaceChildren(svg);
    for (const item of [...moreValues, tripleDot]) item.textContent = t(item.dataset.label!);
  }
  function update(next: NoteInputToolState) {
    state = next;
    more.button.disabled = !next.durationEnabled; if (!next.durationEnabled) more.close();
    more.button.setAttribute('aria-pressed', String(!!next.duration && (moreValues.some(item => !item.hidden && item.value === next.duration?.value) || next.duration.dots === 3)));
    for (const { value, button } of durations) { button.disabled = !next.durationEnabled; button.setAttribute('aria-pressed', String(next.duration?.value === value)); }
    for (const { dots, button } of dotButtons) { button.disabled = !next.durationEnabled; button.setAttribute('aria-pressed', String(next.duration?.dots === dots)); }
    for (const { alter, button } of alters) { button.disabled = !next.pitchEnabled; button.setAttribute('aria-pressed', String(next.alter === alter)); }
    rest.disabled = chord.disabled = !next.inputEnabled; rest.setAttribute('aria-pressed', String(next.entering && next.rest)); chord.setAttribute('aria-pressed', String(next.entering && next.chord));
    if (voice.options.length !== next.voices.length || next.voices.some((value, index) => voice.options[index]?.value !== value)) {
      voice.replaceChildren(...next.voices.map(value => { const option = document.createElement('option'); option.value = option.textContent = value; return option; }));
    }
    voice.value = next.voice; voice.disabled = !next.entering || !next.inputEnabled;
  }
  translate();
  return { element, update, translate, dispose() { disposed = true; compact?.removeEventListener('change', arrangeLengths); more.dispose(); for (const preview of previews) preview.dispose(); element.remove(); } };
}
