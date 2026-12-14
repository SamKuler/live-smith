import type { Element as MusicXmlElement } from '@xmldom/xmldom';
import { fretForPitch, tabInputSoundingPitch } from '../../../score/note-input-pitch.js';
import { spellPitchInKey } from '../../../score/key-notation.js';
import { midiToPitch, pitchFraction, shiftedPitch } from '../../../score/pitch-arithmetic.js';
import type { ScoreNote, ScoreNoteInput, WrittenPitch } from '../../../score/types.js';
import { respellScorePitch } from '../../../score/event-transform-pitch.js';
import { isMidiBlackKey, midiNoteName } from '../midi-piano-roll.js';
import { closeScoreIcon, createScoreIconButton } from './icon-button.js';
import { writtenPitchLabel } from './labels.js';

export type ScreenNoteInputKind = 'piano' | 'fretboard';
export type ScreenNoteInput = { kind: 'sounding'; midi: number } | Extract<ScoreNoteInput, { kind: 'tab' }>;

export const screenInputLabels = { piano: 'Piano keyboard', fretboard: 'Fretboard' } as const;
export const screenInputIcons = {
  piano: 'M3 5h18v14H3zM7 5v8h3V5m4 0v8h3V5m-9 8v6m8-6v6',
  fretboard: 'M3 5h18v14H3zM3 9h18M3 15h18M8 5v14M15 5v14',
} as const;
const setTuning = 'Set the string tuning before changing this TAB position.';
const midiCeiling = 127;
const fretsPerWindow = 8;
const pitchName = (midi: number) => midiNoteName(midi, 4);

interface InputSurface {
  mode: ScreenNoteInputKind | undefined;
  enabled: boolean;
  waitingForView: boolean;
  tuning: readonly (number | undefined)[] | undefined;
  transpose: number;
  tabStaff: boolean;
  setupEnabled: boolean;
  diagnostic?: string | undefined;
}

function fretPitchLabel(sounding: number) {
  if (sounding < 0 || sounding > midiCeiling) return String(sounding);
  return Number.isInteger(sounding) ? pitchName(sounding)
    : writtenPitchLabel(respellScorePitch(pitchFraction(sounding), { step: 'C', octave: 4 }));
}

export function spellScreenPitch(midi: number, transpose: number, key: MusicXmlElement | undefined): WrittenPitch {
  const written = pitchFraction(midi).sub(pitchFraction(transpose));
  return spellPitchInKey(written, midiToPitch(midi), key);
}

export function createScreenNoteInput(options: {
  t(label: string, values?: Record<string, string>): string;
  onInput(input: ScreenNoteInput): void;
  onClose(): void;
  onTuning(): void;
}) {
  const { t } = options;
  const element = document.createElement('section');
  element.className = 'score-screen-input';
  element.hidden = true;

  const header = document.createElement('div');
  header.className = 'score-screen-input-header';
  const title = document.createElement('span');
  const previous = createScoreIconButton('', 'm14 5-7 7 7 7');
  const next = createScoreIconButton('', 'm10 5 7 7-7 7');
  const range = document.createElement('span');
  range.className = 'score-screen-input-range';
  range.setAttribute('aria-live', 'polite');
  const close = createScoreIconButton('', closeScoreIcon);
  const diagnostic = document.createElement('p');
  diagnostic.setAttribute('role', 'status');
  const tuningButton = document.createElement('button');
  tuningButton.type = 'button';
  tuningButton.className = 'secondary';
  tuningButton.addEventListener('click', options.onTuning);
  const board = document.createElement('div');
  board.className = 'score-screen-input-board';
  header.append(title, previous, range, next, close);
  element.append(header, diagnostic, tuningButton, board);

  let surface: InputSurface;
  let currentLayout: string | undefined;
  let octave = 4, fretStart = 0;
  let playable: HTMLButtonElement[] = [];
  let lowest = true, highest = true;
  const labelButton = (button: HTMLButtonElement, text: string) => {
    button.setAttribute('aria-label', text);
    button.dataset.tooltip = text;
  };

  function key(label: string, input: ScreenNoteInput, playableHere: boolean) {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-label', label);
    button.value = input.kind === 'sounding' ? String(input.midi) : `${input.string}:${input.fret}`;
    button.addEventListener('click', () => { if (surface.enabled && !button.disabled) options.onInput(input); });
    if (playableHere) playable.push(button);
    else button.disabled = true;
    return button;
  }

  function piano() {
    const start = (octave + 1) * 12, end = Math.min(start + 11, midiCeiling);
    range.textContent = `${pitchName(start)}–${pitchName(end)}`;
    lowest = octave === 0;
    highest = end === midiCeiling;
    const keyboard = document.createElement('div');
    keyboard.className = 'score-screen-piano';
    let white = 0;
    for (let midi = start; midi <= end; midi++) {
      const black = isMidiBlackKey(midi);
      const label = pitchName(midi);
      const button = key(label, { kind: 'sounding', midi }, !surface.tabStaff || !!surface.tuning?.some(open => fretForPitch(open, midi) !== undefined));
      button.className = black ? 'score-piano-black' : 'score-piano-white';
      button.title = label;
      button.style.setProperty('--key-column', String(black ? white : ++white));
      if (!black && midi === start) button.textContent = label;
      keyboard.append(button);
    }
    keyboard.style.setProperty('--white-keys', String(white));
    board.append(keyboard);
  }

  function fretboard() {
    const tuning = surface.tuning ?? [];
    const top = shiftedPitch(midiCeiling, surface.transpose);
    const bottom = shiftedPitch(0, surface.transpose);
    const limits = tuning.map(open => ({ from: fretForPitch(open, bottom) ?? 0, to: fretForPitch(open, top) }));
    const last = limits.reduce((maximum, limit) => Math.max(maximum, limit.to ?? 0), 0);
    fretStart = Math.min(fretStart, Math.floor(last / fretsPerWindow) * fretsPerWindow);
    const end = Math.min(fretStart + fretsPerWindow - 1, last);
    range.textContent = `${fretStart}–${end}`;
    lowest = fretStart === 0;
    highest = end === last;
    const grid = document.createElement('div');
    grid.className = 'score-screen-frets';
    grid.style.setProperty('--fret-columns', String(end - fretStart + 1));
    const heading = document.createElement('span');
    heading.textContent = t('Fret');
    grid.append(heading);
    for (let fret = fretStart; fret <= end; fret++) {
      const number = document.createElement('span');
      number.textContent = String(fret);
      grid.append(number);
    }
    for (const [index, open] of tuning.entries()) {
      const string = index + 1;
      const rowLabel = document.createElement('span');
      rowLabel.textContent = open === undefined ? String(string) : `${string} · ${fretPitchLabel(open)}`;
      rowLabel.title = t('String {string}', { string: String(string) });
      grid.append(rowLabel);
      for (let fret = fretStart; fret <= end; fret++) {
        const limit = limits[index]!;
        if (limit.to === undefined || fret < limit.from || fret > limit.to) {
          const blank = document.createElement('span');
          blank.className = 'score-fret-cell';
          grid.append(blank);
          continue;
        }
        const sounding = tabInputSoundingPitch({ tuning }, string, fret);
        const label = t('String {string}, fret {fret} ({pitch})', {
          string: String(string), fret: String(fret), pitch: fretPitchLabel(sounding),
        });
        const button = key(label, { kind: 'tab', string, fret }, true);
        button.className = 'score-fret-cell';
        button.title = label;
        grid.append(button);
      }
    }
    board.append(grid);
  }

  function refresh() {
    element.hidden = surface.mode === undefined;
    if (!surface.mode) { currentLayout = undefined; return; }
    title.textContent = t(screenInputLabels[surface.mode]);
    element.setAttribute('aria-label', title.textContent);
    const isPiano = surface.mode === 'piano';
    const missingTuning = (!isPiano || surface.tabStaff) && !surface.tuning?.some(open => open !== undefined);
    const warning = surface.diagnostic ?? (missingTuning ? setTuning : undefined);
    diagnostic.textContent = warning ? t(warning) : '';
    diagnostic.hidden = !warning;
    tuningButton.textContent = t('Tuning and capo…');
    tuningButton.hidden = !missingTuning || !surface.setupEnabled;
    board.hidden = missingTuning;
    range.hidden = previous.hidden = next.hidden = missingTuning;
    labelButton(previous, t(isPiano ? 'Previous octave' : 'Lower frets'));
    labelButton(next, t(isPiano ? 'Next octave' : 'Higher frets'));
    labelButton(close, t('Close screen input'));
    const layout = JSON.stringify(isPiano ? [surface.mode, octave, surface.tabStaff, surface.tabStaff ? surface.tuning : undefined]
      : [surface.mode, fretStart, surface.tuning, surface.transpose, t('Fret'), t('String {string}'), t('String {string}, fret {fret} ({pitch})')]);
    const focused = document.hasFocus() ? document.activeElement : null;
    const focusedKey = focused instanceof HTMLButtonElement && board.contains(focused) ? focused : undefined;
    if (layout !== currentLayout) {
      playable = [];
      board.replaceChildren();
      if (!missingTuning) {
        if (isPiano) piano();
        else fretboard();
      }
      currentLayout = layout;
    }
    previous.disabled = lowest;
    next.disabled = highest;
    for (const button of playable) {
      // Native disabling drops keyboard focus while the next projection is being requested.
      button.disabled = !surface.enabled && !surface.waitingForView;
      if (surface.waitingForView) button.setAttribute('aria-disabled', 'true');
      else button.removeAttribute('aria-disabled');
    }
    if (focusedKey && (!focusedKey.isConnected || focusedKey.disabled)) {
      (playable.find(button => button.value === focusedKey.value && !button.disabled) ?? close).focus({ preventScroll: true });
    }
  }

  function page(direction: number) {
    const focused = document.activeElement;
    if (surface.mode === 'piano') octave += direction;
    else fretStart += direction * fretsPerWindow;
    refresh();
    if (focused === previous && previous.disabled) next.focus({ preventScroll: true });
    if (focused === next && next.disabled) previous.focus({ preventScroll: true });
  }
  previous.addEventListener('click', () => page(-1));
  next.addEventListener('click', () => page(1));
  close.addEventListener('click', options.onClose);
  element.addEventListener('keydown', event => {
    if (event.target instanceof HTMLButtonElement && (event.key === 'Enter' || event.key === ' ')) event.stopPropagation();
  });

  return {
    element,
    update(value: InputSurface) { surface = value; refresh(); },
    translate: refresh,
    focus(note?: ScoreNote) {
      let target: string | undefined;
      if (surface.mode === 'piano' && note?.midiPitch !== undefined) {
        octave = Math.max(0, Math.min(9, Math.floor(note.midiPitch / 12) - 1));
        target = String(note.midiPitch);
      } else if (surface.mode === 'fretboard' && note?.tab) {
        fretStart = Math.floor(note.tab.fret / fretsPerWindow) * fretsPerWindow;
        target = `${note.tab.string}:${note.tab.fret}`;
      }
      if (target) refresh();
      const key = playable.find(button => button.value === target && !button.disabled) ?? playable.find(button => !button.disabled);
      (key ?? close).focus({ preventScroll: true });
    },
  };
}
