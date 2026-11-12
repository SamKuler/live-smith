import Fraction from 'fraction.js';
import { indexMusicXml, midiToPitch, pitchToMidi } from '../../../score/index.js';
import { parseMusicXml } from '../../../score/xml.js';
import type { ScoreDocument, ScoreEdit, ScoreNote, ScoreNoteInput, WrittenPitch } from '../../../score/types.js';
import type { ScoreWorkspaceState } from '../../../score/workspace-state.js';

export interface ScoreCanvasSelection { noteId: string; additive: boolean; range: boolean }
export interface ScoreCanvas {
  element: HTMLElement;
  update(document: ScoreDocument, selected: readonly string[]): Promise<void>;
  unresolvedNotes(): readonly ScoreNote[];
  dispose(): void;
}
export interface ScoreWorkspaceActions {
  edit(edits: readonly ScoreEdit[], revision: number): Promise<ScoreWorkspaceState>;
  history(direction: 'undo' | 'redo', revision: number): Promise<ScoreWorkspaceState>;
}

/** Shared editing controls for the trusted standalone window and embedded tool component. */
export function createScoreWorkspace(options: {
  initial: ScoreWorkspaceState;
  actions: ScoreWorkspaceActions;
  canvas(onSelect: (selection: ScoreCanvasSelection) => void): ScoreCanvas;
  toolbar?: HTMLElement;
}) {
  const t = (text: string, values?: Record<string, string>) => window.LiveSmithI18n?.t(text, values)
    ?? Object.entries(values ?? {}).reduce((result, [key, value]) => result.replaceAll(`{${key}}`, value), text);
  const element = document.createElement('section'); element.className = 'score-workspace';
  const toolbar = document.createElement('header'); toolbar.className = 'score-workspace-toolbar';
  const heading = document.createElement('h1'), selectedLabel = document.createElement('output');
  const noteList = document.createElement('select'); noteList.name = 'note-selection'; noteList.hidden = true;
  noteList.setAttribute('aria-label', t('Select note'));
  const undo = button('Undo'), redo = button('Redo'), remove = button('Delete note');
  const properties = document.createElement('form'); properties.className = 'score-note-properties';
  const inputMode = document.createElement('select'); inputMode.name = 'note-input-mode';
  for (const [value, label] of [['pitched', 'Written pitch'], ['tab', 'String / fret']]) {
    const option = document.createElement('option'); option.value = value!; option.dataset.label = label; option.textContent = t(label!); inputMode.append(option);
  }
  const string = document.createElement('select'); string.name = 'string';
  const fret = document.createElement('input'); fret.type = 'number'; fret.name = 'fret'; fret.min = '0'; fret.step = '1'; fret.required = true;
  const pitch = document.createElement('select'); pitch.name = 'pitch';
  for (const step of ['C', 'D', 'E', 'F', 'G', 'A', 'B']) { const entry = document.createElement('option'); entry.value = step; entry.textContent = step; pitch.append(entry); }
  const accidental = document.createElement('select'); accidental.name = 'accidental';
  for (const [value, text] of [[-2, '♭♭'], [-1, '♭'], [0, '♮'], [1, '♯'], [2, '𝄪']] as const) {
    const entry = document.createElement('option'); entry.value = String(value); entry.textContent = text; accidental.append(entry);
  }
  const octave = document.createElement('input'); octave.type = 'number'; octave.name = 'octave'; octave.min = '0'; octave.max = '9'; octave.step = '1'; octave.required = true;
  const addChord = button('Add chord tone'), apply = button('Set pitch'); apply.type = 'submit';
  const error = document.createElement('p'); error.className = 'score-error'; error.setAttribute('role', 'alert'); error.hidden = true;
  const canvas = options.canvas(select);
  toolbar.append(heading);
  if (options.toolbar) toolbar.append(options.toolbar);
  toolbar.append(noteList, undo, redo, selectedLabel, remove);
  const modeField = field('Input', inputMode);
  const pitchFields = [field('Pitch', pitch), field('Accidental', accidental), field('Octave', octave)];
  const tabFields = [field('String', string), field('Fret', fret)];
  properties.append(modeField, ...pitchFields, ...tabFields, apply, addChord);
  element.append(toolbar, properties, canvas.element, error);
  let state = options.initial, indexed = indexMusicXml(parseMusicXml(state.document.xml)), index = indexed.view, selected = new Set<string>(), anchor: string | undefined;
  let busy = false, readOnly = false, disposed = false, work = Promise.resolve(), mutation = Promise.resolve();
  let propertiesKey: string | undefined;
  let inputDirty = false, preferredMode: ScoreNoteInput['kind'] | undefined;

  function button(label: string): HTMLButtonElement {
    const node = document.createElement('button'); node.type = 'button'; node.className = 'secondary'; node.dataset.label = label; node.textContent = t(label); return node;
  }
  function field(label: string, input: HTMLElement): HTMLLabelElement {
    const node = document.createElement('label'), caption = document.createElement('span'); caption.dataset.label = label; caption.textContent = t(label); node.append(caption, input); return node;
  }
  function orderedNotes() {
    return [...index.notes].sort((left, right) => index.parts.findIndex(part => part.id === left.partId) - index.parts.findIndex(part => part.id === right.partId)
      || new Fraction(left.at).compare(right.at) || left.staff - right.staff || left.voice.localeCompare(right.voice)
      || (left.midiPitch ?? -1) - (right.midiPitch ?? -1));
  }
  function selectedNotes(): ScoreNote[] { return index.notes.filter(note => selected.has(note.id)); }
  function refreshControls() {
    heading.textContent = index.title || t('Untitled score');
    undo.disabled = busy || readOnly || !state.canUndo; redo.disabled = busy || readOnly || !state.canRedo;
    noteList.disabled = busy || readOnly;
    const notes = selectedNotes();
    remove.disabled = busy || readOnly || !notes.some(note => note.kind !== 'rest');
    selectedLabel.textContent = notes.length ? t('{count} selected', { count: String(notes.length) }) : '';
    const disabled = busy || readOnly || !notes.length || notes.some(note => note.kind === 'unpitched');
    for (const control of properties.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>('input,select,button')) control.disabled = disabled;
    const entries = notes.map(note => indexed.notes.get(note.id)!);
    const strings = (entries[0]?.tuning ?? []).flatMap((value, position) => value !== undefined && entries.every(entry => entry.tuning?.[position] !== undefined) ? [position + 1] : []);
    const hasTuning = strings.length > 0;
    const nextPropertiesKey = JSON.stringify(entries.map(entry => [entry.view.id, entry.view.pitch ?? null, entry.view.tab ?? null, entry.tuning, entry.clef]));
    if (propertiesKey !== nextPropertiesKey) {
      propertiesKey = nextPropertiesKey;
      const previousString = string.value;
      string.replaceChildren(...strings.map(value => { const option = document.createElement('option'); option.value = String(value); option.textContent = String(value); return option; }));
      if (inputDirty && strings.includes(Number(previousString))) string.value = previousString;
      if (!inputDirty) {
        const first = notes[0]?.pitch ?? { step: 'C', octave: 4 };
        for (const option of accidental.querySelectorAll('option[data-custom]')) option.remove();
        if (![...accidental.options].some(option => option.value === String(first.alter ?? 0))) {
          const option = document.createElement('option'); option.value = String(first.alter); option.textContent = String(first.alter); option.dataset.custom = 'true'; accidental.append(option);
        }
        pitch.value = first.step; accidental.value = String(first.alter ?? 0); octave.value = String(first.octave);
        string.value = String(notes[0]?.tab?.string ?? strings[0] ?? ''); fret.value = String(notes[0]?.tab?.fret ?? 0);
      }
    }
    inputMode.value = hasTuning ? preferredMode ?? (entries[0]?.clef === 'TAB' ? 'tab' : 'pitched') : 'pitched';
    modeField.hidden = !hasTuning;
    const tabMode = inputMode.value === 'tab';
    for (const label of pitchFields) label.hidden = tabMode;
    for (const label of tabFields) label.hidden = !tabMode;
    for (const control of [pitch, accidental, octave]) control.disabled = disabled || tabMode;
    for (const control of [string, fret]) control.disabled = disabled || !tabMode;
    apply.dataset.label = tabMode ? 'Set TAB position' : 'Set pitch'; apply.textContent = t(apply.dataset.label);
    addChord.disabled = busy || readOnly || notes.length !== 1 || notes[0]?.kind !== 'pitched';
    element.setAttribute('aria-busy', String(busy));
  }
  function render() {
    refreshControls();
    work = work.catch(() => {}).then(async () => {
      if (disposed) return;
      try {
        await canvas.update(state.document, [...selected]);
        if (disposed) return;
        const unresolved = canvas.unresolvedNotes();
        noteList.hidden = unresolved.length === 0; noteList.replaceChildren(); noteList.setAttribute('aria-label', t('Select note'));
        const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.textContent = t('Select note'); noteList.append(placeholder);
        for (const [position, note] of unresolved.entries()) {
          const option = document.createElement('option'); option.value = note.id;
          const part = index.parts.find(part => part.id === note.partId)!;
          const pitch = note.pitch ? `${note.pitch.step}${note.pitch.alter ? `(${note.pitch.alter})` : ''}${note.pitch.octave}` : t(note.kind === 'rest' ? 'Rest' : 'Unpitched');
          option.textContent = `${position + 1}. ${part.name} · ${t('Measure')} ${part.measures[note.measureIndex]!.number} · ${pitch}`;
          noteList.append(option);
        }
        noteList.value = selected.size === 1 && unresolved.some(note => selected.has(note.id)) ? [...selected][0]! : '';
      }
      catch (reason) { if (!disposed) showError(reason); }
    });
  }
  function showError(reason: unknown) {
    error.textContent = t(reason instanceof Error ? reason.message : 'The score could not be updated. Try again.'); error.hidden = false;
  }
  function clearError() { error.hidden = true; error.textContent = ''; }
  function select(selection: ScoreCanvasSelection) {
    if (busy || readOnly || disposed || !index.notes.some(note => note.id === selection.noteId)) return;
    if (selection.range && anchor) {
      const ordered = orderedNotes().map(note => note.id), from = ordered.indexOf(anchor), to = ordered.indexOf(selection.noteId);
      if (!selection.additive) selected.clear();
      if (from >= 0) for (const id of ordered.slice(Math.min(from, to), Math.max(from, to) + 1)) selected.add(id);
      else selected.add(selection.noteId);
    } else {
      if (!selection.additive) selected.clear();
      if (selection.additive && selected.has(selection.noteId)) selected.delete(selection.noteId); else selected.add(selection.noteId);
      anchor = selection.noteId;
    }
    render();
  }
  function run(operation: () => Promise<ScoreWorkspaceState>): Promise<void> {
    if (busy || readOnly || disposed) return mutation;
    busy = true; error.hidden = true; refreshControls();
    mutation = (async () => {
      try { const next = await operation(); if (!disposed) update(next); }
      catch (reason) { if (!disposed) showError(reason); }
      finally { if (!disposed) { busy = false; render(); } }
    })();
    return mutation;
  }
  function update(next: ScoreWorkspaceState) {
    if (disposed || next.document.revision < state.document.revision) return;
    if (next.document.xml !== state.document.xml) { indexed = indexMusicXml(parseMusicXml(next.document.xml)); index = indexed.view; }
    state = next;
    const present = new Set(index.notes.map(note => note.id)); selected = new Set([...selected].filter(id => present.has(id)));
    if (anchor && !present.has(anchor)) anchor = undefined;
    render();
  }
  function chosenPitch(): WrittenPitch {
    return { step: pitch.value as WrittenPitch['step'], alter: Number(accidental.value), octave: Number(octave.value) };
  }
  function chosenInput(): ScoreNoteInput {
    return inputMode.value === 'tab' ? { kind: 'tab', string: Number(string.value), fret: Number(fret.value) } : { kind: 'pitched', pitch: chosenPitch() };
  }
  function edit(edits: ScoreEdit[], commitInput = false) {
    if (edits.length) void run(async () => {
      const next = await options.actions.edit(edits, state.document.revision);
      if (commitInput) { inputDirty = false; propertiesKey = undefined; }
      return next;
    });
  }
  const deleteSelection = () => edit(selectedNotes().filter(note => note.kind !== 'rest').map(note => ({ type: 'delete-note', noteId: note.id })));
  noteList.addEventListener('change', () => { if (noteList.value) select({ noteId: noteList.value, additive: false, range: false }); });
  properties.addEventListener('input', event => { if (event.target !== inputMode) inputDirty = true; });
  properties.addEventListener('change', event => { if (event.target !== inputMode) inputDirty = true; });
  inputMode.addEventListener('change', () => { preferredMode = inputMode.value as ScoreNoteInput['kind']; refreshControls(); });
  properties.addEventListener('submit', event => {
    event.preventDefault();
    if (properties.reportValidity()) {
      const input = chosenInput();
      edit(selectedNotes().map(note => input.kind === 'tab' ? { type: 'set-tab', noteId: note.id, string: input.string, fret: input.fret } : { type: 'set-pitch', noteId: note.id, pitch: input.pitch }), true);
    }
  });
  addChord.addEventListener('click', () => { if (selected.size === 1 && properties.reportValidity()) edit([{ type: 'add-chord-note', noteId: [...selected][0]!, input: chosenInput() }], true); });
  remove.addEventListener('click', deleteSelection);
  undo.addEventListener('click', () => { void run(() => options.actions.history('undo', state.document.revision)); });
  redo.addEventListener('click', () => { void run(() => options.actions.history('redo', state.document.revision)); });
  element.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement || event.target instanceof HTMLTextAreaElement || event.isComposing) return;
    const modifier = event.metaKey || event.ctrlKey;
    if (modifier && event.key.toLowerCase() === 'z') {
      event.preventDefault(); const direction = event.shiftKey ? 'redo' : 'undo';
      if (direction === 'undo' ? state.canUndo : state.canRedo) void run(() => options.actions.history(direction, state.document.revision));
      return;
    }
    if (!(event.target instanceof Node) || !canvas.element.contains(event.target)) return;
    if (modifier && event.key.toLowerCase() === 'a') {
      event.preventDefault(); selected = new Set(orderedNotes().map(note => note.id)); render();
    } else if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); deleteSelection(); }
    else if (event.key === 'Escape') { selected.clear(); anchor = undefined; render(); }
    else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const offset = (event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 12 : 1);
      try { edit(selectedNotes().filter(note => note.pitch).map(note => ({ type: 'set-pitch', noteId: note.id, pitch: midiToPitch(pitchToMidi(note.pitch!) + offset) }))); }
      catch (reason) { showError(reason); }
    }
  });
  render();
  return {
    element, update, showError, clearError,
    setReadOnly(value: boolean) { readOnly = value; refreshControls(); },
    whenIdle: async () => { let pending, action; do { pending = work; action = mutation; await action; await pending; } while (pending !== work || action !== mutation); },
    selection: () => [...selected],
    translate() { for (const node of element.querySelectorAll<HTMLElement>('[data-label]')) node.textContent = t(node.dataset.label!); render(); },
    dispose() { disposed = true; canvas.dispose(); element.remove(); },
  };
}
