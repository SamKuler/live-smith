import { createScoreActionMenu } from './action-menu.js';
import { isImeKeyboardEvent } from '../ime-keyboard.js';
import Fraction from 'fraction.js';
import { indexMusicXml, midiToPitch, pitchToMidi } from '../../../score/index.js';
import { parseMusicXml } from '../../../score/xml.js';
import { NOTE_VALUES, type ScoreDocument, type ScoreEdit, type ScoreEditResult, type ScoreNote, type ScoreNoteInput, type ScorePosition, type WrittenDuration, type WrittenPitch } from '../../../score/types.js';
import type { ScoreWorkspaceState } from '../../../score/workspace-state.js';
import { indexScoreTies } from '../../../score/ties.js';
import { rational } from '../../../score/rhythm-time.js';
import { firstWritablePosition, notePosition, positionBeatType, positionContext, positionMeasure, selectionDuration, sustainStart } from './rhythm-context.js';

export interface ScoreCanvasSelection { noteId: string; additive: boolean; range: boolean }
export interface ScoreCanvas {
  element: HTMLElement;
  update(document: ScoreDocument, selected: readonly string[]): Promise<void>;
  unresolvedNotes(): readonly ScoreNote[];
  dispose(): void;
}
export interface ScoreWorkspaceActions {
  edit(edits: readonly ScoreEdit[], revision: number): Promise<ScoreWorkspaceUpdate>;
  history(direction: 'undo' | 'redo', revision: number): Promise<ScoreWorkspaceState>;
}
export type ScoreWorkspaceUpdate = ScoreWorkspaceState & { edit?: Pick<ScoreEditResult, 'selection' | 'cursor'> };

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
  const undo = historyButton('Undo', 'M9 5 4 10l5 5M4 10h10a6 6 0 0 1 6 6v3'), redo = historyButton('Redo', 'm15 5 5 5-5 5m5-5H10a6 6 0 0 0-6 6v3'), remove = button('Delete note');
  const properties = document.createElement('form'); properties.className = 'score-note-properties'; properties.noValidate = true;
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
  const addChord = button('Add chord tone'), apply = button('Apply');
  const entryToggle = button('Note input'), insertRest = button('Insert rest'), split = button('Split notation');
  split.dataset.title = 'Split at the chosen beat; sustained notes remain tied.'; split.title = t(split.dataset.title);
  const noteValue = document.createElement('select'); noteValue.name = 'note-value';
  for (const [value, label] of [['', 'Choose duration'], ...NOTE_VALUES.map(value => [value, value === 'quarter' ? 'Quarter' : value === 'eighth' ? 'Eighth' : value === 'whole' ? 'Whole' : value === 'half' ? 'Half' : value])]) {
    const option = document.createElement('option'); option.value = value!; option.dataset.label = label; option.textContent = t(label!); noteValue.append(option);
  }
  const dots = document.createElement('select'); dots.name = 'dots';
  for (let value = 0; value <= 3; value++) { const option = document.createElement('option'); option.value = String(value); option.textContent = String(value); dots.append(option); }
  const part = document.createElement('select'); part.name = 'cursor-part';
  const measure = document.createElement('input'); measure.type = 'number'; measure.name = 'cursor-measure'; measure.min = '1'; measure.step = '1'; measure.required = true;
  const beat = document.createElement('input'); beat.name = 'cursor-beat'; beat.required = true;
  const voice = document.createElement('input'); voice.name = 'cursor-voice'; voice.required = true;
  const staff = document.createElement('input'); staff.type = 'number'; staff.name = 'cursor-staff'; staff.min = '1'; staff.step = '1'; staff.required = true;
  const beatField = field('Beat', beat);
  const positionFields = [field('Part', part), field('Measure', measure), beatField, field('Voice', voice), field('Staff', staff)];
  const durationFields = [field('Length', noteValue), field('Dots', dots)];
  const error = document.createElement('p'); error.className = 'score-error'; error.setAttribute('role', 'alert'); error.hidden = true;
  const canvas = options.canvas(select);
  toolbar.append(heading);
  if (options.toolbar) toolbar.append(options.toolbar);
  const editMenu = createScoreActionMenu('Edit', [addChord, split, remove]);
  toolbar.append(noteList, undo, redo, entryToggle, editMenu.element);
  const modeField = field('Input', inputMode);
  const pitchFields = [field('Pitch', pitch), field('Accidental', accidental), field('Octave', octave)];
  const tabFields = [field('String', string), field('Fret', fret)];
  const pitchGroup = document.createElement('div'); pitchGroup.className = 'score-property-group'; pitchGroup.append(modeField, ...pitchFields, ...tabFields);
  const durationGroup = document.createElement('div'); durationGroup.className = 'score-property-group'; durationGroup.append(...durationFields);
  const position = document.createElement('details'); position.className = 'score-position';
  const positionSummary = document.createElement('summary'); positionSummary.dataset.label = 'Position'; positionSummary.textContent = t('Position');
  const positionContent = document.createElement('div'); positionContent.className = 'score-position-fields'; positionContent.append(...positionFields);
  position.append(positionSummary, positionContent);
  properties.append(selectedLabel, pitchGroup, durationGroup, apply, insertRest, position);
  element.append(toolbar, properties, canvas.element, error);
  let state = options.initial, indexed = indexMusicXml(parseMusicXml(state.document.xml)), index = indexed.view, selected = new Set<string>(), anchor: string | undefined;
  let ties = indexScoreTies(indexed.notes.values());
  let busy = false, readOnly = false, disposed = false, work = Promise.resolve(), mutation: Promise<unknown> = Promise.resolve();
  let propertiesKey: string | undefined;
  let inputDirty = false, preferredMode: ScoreNoteInput['kind'] | undefined;
  let entering = false, cursor: ScorePosition | undefined, durationDirty = false, durationKey = '', positionDirty = false;
  let inputDraftGeneration = 0, durationDraftGeneration = 0;
  let draining: Promise<void> | undefined, inserting = false;
  let entryIntent = 0;
  type ViewPosition = { cursor: ScorePosition | undefined; selection: string[]; anchor: string | undefined };
  type ViewEdit = { before: ViewPosition; after: ViewPosition };
  const cursorHistory: ViewEdit[] = [], cursorFuture: ViewEdit[] = [];
  let historyRevision = state.document.revision, historyPending: Promise<void> | undefined;
  let activeOperation: { revision: number; invalidated: boolean } | undefined;
  const inputs: { duration: WrittenDuration; content: Extract<ScoreEdit, { type: 'insert-event' }>['content'] }[] = [];

  function button(label: string): HTMLButtonElement {
    const node = document.createElement('button'); node.type = 'button'; node.className = 'secondary'; node.dataset.label = label; node.textContent = t(label); return node;
  }
  function historyButton(label: string, path: string): HTMLButtonElement {
    const node = button(label); node.className = 'icon-button'; delete node.dataset.label; node.dataset.iconLabel = label;
    node.textContent = ''; node.setAttribute('aria-label', t(label)); node.title = t(label);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false');
    const line = document.createElementNS(svg.namespaceURI, 'path'); line.setAttribute('d', path); svg.append(line); node.append(svg); return node;
  }
  function field(label: string, input: HTMLElement): HTMLLabelElement {
    const node = document.createElement('label'), caption = document.createElement('span'); caption.dataset.label = label; caption.textContent = t(label); node.append(caption, input); return node;
  }
  function orderedNotes() {
    return [...index.notes].sort((left, right) => index.parts.findIndex(part => part.id === left.partId) - index.parts.findIndex(part => part.id === right.partId)
      || new Fraction(left.at).compare(right.at) || left.staff - right.staff || left.voice.localeCompare(right.voice)
      || (left.midiPitch ?? -1) - (right.midiPitch ?? -1));
  }
  function expandSelection(ids: Iterable<string>): Set<string> {
    const groups = new Set([...ids].flatMap(id => ties.groups.get(id) ? [ties.groups.get(id)!] : []));
    return new Set([...groups].flatMap(group => group.map(note => note.view.id)));
  }
  function selectedNotes(): ScoreNote[] {
    const groups = new Set([...selected].map(id => ties.groups.get(id)!));
    return [...groups].map(group => (group.find(note => note.view.id === anchor) ?? group[0]!).view);
  }
  function inputPosition(): ScorePosition | undefined {
    if (cursor) return cursor;
    const note = selectedNotes()[0] ?? index.notes[0];
    return note ? notePosition(indexed, note) : firstWritablePosition(indexed);
  }
  function refreshControls() {
    heading.textContent = index.title || t('Untitled score');
    undo.disabled = (busy && !inserting) || readOnly || !!historyPending || (!state.canUndo && !inserting); redo.disabled = busy || readOnly || !!historyPending || !state.canRedo;
    noteList.disabled = busy || readOnly;
    const notes = selectedNotes();
    properties.hidden = !entering && !notes.length;
    position.hidden = !cursor;
    remove.disabled = busy || readOnly || !notes.some(note => note.kind !== 'rest');
    selectedLabel.textContent = notes.length ? t('{count} selected', { count: String(notes.length) }) : '';
    const disabled = (busy && !inserting) || !!historyPending || readOnly || (entering ? !cursor : !notes.length || notes.some(note => note.kind === 'unpitched'));
    for (const control of properties.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>('input,select,button')) control.disabled = disabled;
    const entries = entering && cursor ? [positionContext(indexed, cursor)].filter(entry => entry !== undefined) : notes.map(note => indexed.notes.get(note.id)!);
    const strings = (entries[0]?.tuning ?? []).flatMap((value, position) => value !== undefined && entries.every(entry => entry.tuning?.[position] !== undefined) ? [position + 1] : []);
    const hasTuning = strings.length > 0;
    const nextPropertiesKey = JSON.stringify([entering ? cursor : notes.map(note => [note.id, note.pitch, note.tab]), entries.map(entry => [entry.tuning, entry.clef])]);
    if (propertiesKey !== nextPropertiesKey) {
      propertiesKey = nextPropertiesKey;
      const previousString = string.value;
      string.replaceChildren(...strings.map(value => { const option = document.createElement('option'); option.value = String(value); option.textContent = String(value); return option; }));
      if ((inputDirty || entering) && strings.includes(Number(previousString))) string.value = previousString;
      if (!inputDirty && !entering) {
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
    apply.dataset.label = entering ? 'Insert note' : 'Apply'; apply.textContent = t(apply.dataset.label);
    addChord.disabled = busy || readOnly || notes.length !== 1 || notes[0]?.kind !== 'pitched'; addChord.hidden = entering;
    entryToggle.disabled = readOnly || !!historyPending || (busy && (!inserting || !entering)) || (!entering && !inputPosition());
    entryToggle.setAttribute('aria-pressed', String(entering));
    insertRest.hidden = !entering; split.hidden = entering;
    split.disabled = busy || readOnly || notes.length !== 1 || !!notes[0]?.grace;
    const nextDurationKey = JSON.stringify([state.document.revision, notes.map(note => note.id)]);
    if (!entering && !durationDirty && durationKey !== nextDurationKey) {
      const value = selectionDuration(ties, notes); noteValue.value = value?.value ?? ''; dots.value = String(value?.dots ?? 0); durationKey = nextDurationKey;
    }
    apply.disabled ||= !entering && !pitchChanged(notes) && !durationChanged(notes);
    editMenu.button.disabled = readOnly || !busy && ![addChord, split, remove].some(item => !item.hidden && !item.disabled);
    editMenu.setBusy(busy);
    for (const label of positionFields) label.hidden = !cursor;
    if (cursor) {
      if (!positionDirty) syncPositionFields();
      const unit = positionBeatType(indexed, cursor), caption = beatField.querySelector('span')!;
      caption.dataset.label = unit ? 'Beat (1/{unit})' : 'Quarter beat'; caption.textContent = t(caption.dataset.label, { unit: String(unit) });
    }
    for (const control of [part, measure, beat, voice, staff]) control.disabled = busy || readOnly || !cursor;
    if (cursor && staff.max === '0') { staff.disabled = true; if (entering) { apply.disabled = true; insertRest.disabled = true; } }
    element.setAttribute('aria-busy', String(busy));
  }
  function syncPositionFields() {
    if (!cursor) return;
    const identities = index.parts.map(value => value.id).join('\u0000');
    if (part.dataset.parts !== identities) {
      part.dataset.parts = identities;
      part.replaceChildren(...index.parts.map(value => { const option = document.createElement('option'); option.value = value.id; option.textContent = value.name; return option; }));
    }
    part.value = cursor.partId; measure.value = String(cursor.measureIndex + 1); voice.value = cursor.voice; staff.value = String(cursor.staff);
    staff.max = String(positionContext(indexed, cursor)?.staffCount ?? 0);
    measure.max = String(index.parts.find(value => value.id === cursor!.partId)!.measures.length + 1);
    beat.value = new Fraction(cursor.offset).mul(positionBeatType(indexed, cursor) ?? 4).div(4).add(1).toFraction();
    beat.setCustomValidity('');
  }
  function readPosition(): ScorePosition | undefined {
    try {
      const next = { partId: part.value, measureIndex: Number(measure.value) - 1, voice: voice.value.trim(), staff: Number(staff.value), offset: '0' };
      const value = rational(beat.value).sub(1).mul(4).div(positionBeatType(indexed, next) ?? 4);
      const target = positionMeasure(indexed, next);
      if (!target || target.span.compare(0) <= 0 || !measure.checkValidity() || !next.voice || value.compare(0) < 0 || (next.measureIndex > target.measureIndex ? !value.equals(0) : value.compare(target.span) > 0)) throw new Error('Choose an exact beat position within this measure.');
      next.offset = value.toFraction(); beat.setCustomValidity('');
      const staffCount = positionContext(indexed, next)?.staffCount ?? 0;
      staff.max = String(staffCount);
      if (staffCount === 0 || !staff.checkValidity()) return undefined;
      return next;
    } catch { beat.setCustomValidity(t('Choose an exact beat position within this measure.')); return undefined; }
  }
  function chosenDuration(): WrittenDuration | undefined {
    if (!noteValue.value) { showError(new Error('Choose a duration before editing.')); return undefined; }
    return { value: noteValue.value as WrittenDuration['value'], dots: Number(dots.value) };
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
        noteList.value = selectedNotes().length === 1 ? unresolved.find(note => selected.has(note.id))?.id ?? '' : '';
      }
      catch (reason) { if (!disposed) showError(reason); }
    });
  }
  function showError(reason: unknown) {
    error.textContent = t(reason instanceof Error ? reason.message : 'The score could not be updated. Try again.'); error.hidden = false;
  }
  function clearError() { error.hidden = true; error.textContent = ''; }
  function select(selection: ScoreCanvasSelection) {
    if (busy || readOnly || disposed || !indexed.notes.has(selection.noteId)) return;
    if (selection.range && anchor) {
      const ordered = orderedNotes().map(note => note.id), from = ordered.indexOf(anchor), to = ordered.indexOf(selection.noteId);
      if (!selection.additive) selected.clear();
      if (from >= 0) for (const id of ordered.slice(Math.min(from, to), Math.max(from, to) + 1)) selected.add(id);
      else selected.add(selection.noteId);
    } else {
      if (!selection.additive) selected.clear();
      if (selection.additive && selected.has(selection.noteId)) for (const note of ties.groups.get(selection.noteId)!) selected.delete(note.view.id);
      else selected.add(selection.noteId);
      anchor = selection.noteId;
    }
    selected = expandSelection(selected);
    cursor = notePosition(indexed, indexed.notes.get(selection.noteId)!.view); positionDirty = false;
    durationDirty = false; durationKey = '';
    render();
  }
  function capturePosition(): ViewPosition { return { cursor: cursor ? { ...cursor } : undefined, selection: [...selected], anchor }; }
  function clearCursorHistory() { cursorHistory.length = 0; cursorFuture.length = 0; historyRevision = state.document.revision; }
  function restorePosition(position: ViewPosition | undefined) {
    cursor = position?.cursor ? { ...position.cursor } : undefined; positionDirty = false;
    if (position) {
      const present = new Set(index.notes.map(note => note.id));
      selected = expandSelection(position.selection);
      anchor = position.anchor && present.has(position.anchor) ? position.anchor : undefined;
    } else if (entering) { entering = false; entryIntent++; inputs.length = 0; }
  }
  function run(operation: () => Promise<ScoreWorkspaceUpdate>, intent?: number, historyDirection?: 'undo' | 'redo'): Promise<boolean> {
    if (busy || readOnly || disposed || (historyPending && !historyDirection)) return Promise.resolve(false);
    const beforeRevision = state.document.revision, before = capturePosition();
    const tracked = historyRevision === beforeRevision;
    const historyEntry = tracked ? (historyDirection === 'undo' ? cursorHistory : cursorFuture).at(-1) : undefined;
    const active = { revision: beforeRevision, invalidated: false }; activeOperation = active;
    busy = true; error.hidden = true; refreshControls();
    const result = (async () => {
      try {
        const next = await operation();
        if (!disposed) {
          update(intent !== undefined && intent !== entryIntent ? { document: next.document, canUndo: next.canUndo, canRedo: next.canRedo } : next);
          if (next.document.revision === beforeRevision + 1 && state.document.revision === next.document.revision && !active.invalidated && tracked) {
            if (historyDirection) {
              if (historyEntry) {
                (historyDirection === 'undo' ? cursorHistory : cursorFuture).pop();
                (historyDirection === 'undo' ? cursorFuture : cursorHistory).push(historyEntry);
                restorePosition(historyDirection === 'undo' ? historyEntry.before : historyEntry.after);
              } else { clearCursorHistory(); restorePosition(undefined); }
            } else { cursorHistory.push({ before, after: capturePosition() }); cursorFuture.length = 0; }
            historyRevision = next.document.revision;
          } else if (next.document.revision !== beforeRevision || active.invalidated) {
            clearCursorHistory(); if (historyDirection) restorePosition(undefined);
          }
        }
        return true;
      }
      catch (reason) { if (!disposed) { if (state.document.revision !== beforeRevision || active.invalidated) clearCursorHistory(); showError(reason); } return false; }
      finally { activeOperation = undefined; if (!disposed) { busy = false; render(); } }
    })();
    mutation = result; return result;
  }
  function update(next: ScoreWorkspaceUpdate) {
    if (disposed || next.document.revision < state.document.revision) return;
    const advanced = next.document.revision !== state.document.revision;
    const replaced = !advanced && next.document.xml !== state.document.xml;
    if (advanced || replaced) {
      // State broadcasts can precede the RPC result for this operation.
      const awaitingResult = activeOperation && !replaced && next.document.revision === activeOperation.revision + 1;
      if (!awaitingResult) { if (activeOperation) activeOperation.invalidated = true; clearCursorHistory(); }
    }
    if (next.document.xml !== state.document.xml) { indexed = indexMusicXml(parseMusicXml(next.document.xml)); index = indexed.view; ties = indexScoreTies(indexed.notes.values()); }
    state = next;
    if (!activeOperation) historyRevision = state.document.revision;
    const present = new Set(index.notes.map(note => note.id));
    selected = expandSelection(next.edit?.selection ?? selected);
    if (next.edit && (!anchor || !selected.has(anchor))) anchor = next.edit.selection.find(id => indexed.notes.has(id));
    if (next.edit?.cursor) { cursor = { ...next.edit.cursor }; positionDirty = false; }
    if (anchor && !present.has(anchor)) anchor = undefined;
    render();
  }
  function chosenPitch(): WrittenPitch {
    return { step: pitch.value as WrittenPitch['step'], alter: Number(accidental.value), octave: Number(octave.value) };
  }
  function chosenInput(): ScoreNoteInput {
    return inputMode.value === 'tab' ? { kind: 'tab', string: Number(string.value), fret: Number(fret.value) } : { kind: 'pitched', pitch: chosenPitch() };
  }
  function validInput() { return (inputMode.value === 'tab' ? [string, fret] : [pitch, accidental, octave]).every(control => control.reportValidity()); }
  function pitchChanged(notes = selectedNotes()): boolean {
    if (!inputDirty) return !durationChanged(notes) && notes.some(note => note.kind === 'rest');
    const input = chosenInput();
    return notes.some(note => input.kind === 'tab' ? note.tab?.string !== input.string || note.tab?.fret !== input.fret
      : !note.pitch || note.pitch.step !== input.pitch.step || note.pitch.octave !== input.pitch.octave || (note.pitch.alter ?? 0) !== (input.pitch.alter ?? 0));
  }
  function durationChanged(notes = selectedNotes()): boolean {
    if (!durationDirty || !noteValue.value || notes.some(note => note.grace)) return false;
    const previous = selectionDuration(ties, notes);
    return previous?.value !== noteValue.value || previous?.dots !== Number(dots.value);
  }
  function edit(edits: ScoreEdit[], committedDraft?: 'pitch' | 'duration' | 'properties') {
    const pitchGeneration = inputDraftGeneration, rhythmGeneration = durationDraftGeneration;
    const commitPitch = committedDraft === 'pitch' || committedDraft === 'properties' && pitchChanged();
    const commitDuration = committedDraft === 'duration' || committedDraft === 'properties' && durationChanged();
    if (edits.length) void run(async () => {
      const next = await options.actions.edit(edits, state.document.revision);
      if (commitPitch && pitchGeneration === inputDraftGeneration) { inputDirty = false; propertiesKey = undefined; }
      if (commitDuration && rhythmGeneration === durationDraftGeneration) { durationDirty = false; durationKey = ''; }
      return next;
    });
  }
  function toggleEntry(value = !entering) {
    if (readOnly || disposed || (value && (busy || historyPending))) return;
    if (value && !inputPosition()) return;
    entering = value; entryIntent++; inputs.length = 0;
    if (entering) {
      cursor ??= inputPosition();
      if (!noteValue.value) { noteValue.value = 'quarter'; dots.value = '0'; }
      if (!octave.value) octave.value = '4';
      if (!fret.value) fret.value = '0';
      positionDirty = false;
    }
    render();
  }
  function enqueue(rest = false) {
    if (!entering || readOnly || disposed || historyPending || (busy && !inserting)) return;
    const duration = chosenDuration();
    if (!duration || !cursor || (!rest && !validInput())) return;
    if (!draining) { const position = readPosition(); if (!position) { staff.reportValidity(); beat.reportValidity(); return; } cursor = position; }
    inputs.push({ duration, content: rest ? { kind: 'rest' } : { kind: 'chord', notes: [chosenInput()] } });
    if (draining) return;
    const intent = entryIntent;
    draining = (async () => {
      while (inputs.length && entering && !readOnly && !disposed && intent === entryIntent) {
        const input = inputs.shift()!;
        inserting = true;
        const accepted = await run(async () => {
          const next = await options.actions.edit([{ type: 'insert-event', position: { ...cursor! }, ...input }], state.document.revision);
          if (!next.edit?.cursor) throw new Error('The score input position is unavailable. Select a note to continue.');
          return next;
        }, intent);
        inserting = false;
        if (!accepted) { inputs.length = 0; break; }
      }
    })().finally(() => { inputs.length = 0; draining = undefined; if (!disposed) refreshControls(); });
  }
  const deleteSelection = () => edit(selectedNotes().filter(note => note.kind !== 'rest').map(note => ({ type: 'delete-note', noteId: note.id })));
  noteList.addEventListener('change', () => { if (noteList.value) select({ noteId: noteList.value, additive: false, range: false }); });
  const pitchControls: EventTarget[] = [pitch, accidental, octave, string, fret];
  for (const name of ['input', 'change']) properties.addEventListener(name, event => {
    if (pitchControls.includes(event.target!)) { inputDirty = true; inputDraftGeneration++; refreshControls(); }
    if (event.target === noteValue || event.target === dots) { durationDirty = true; durationDraftGeneration++; refreshControls(); }
    if ([part, measure, beat, voice, staff].includes(event.target as HTMLInputElement)) {
      positionDirty = true;
      if (event.target === part) { measure.value = '1'; beat.value = '1'; measure.max = String(index.parts.find(value => value.id === part.value)!.measures.length + 1); }
      const position = readPosition(); if (position) cursor = position; refreshControls();
    }
  });
  function history(direction: 'undo' | 'redo') {
    if (historyPending || readOnly || disposed) return;
    inputs.length = 0;
    historyPending = (async () => {
      await draining; await mutation;
      if (disposed || readOnly || !(direction === 'undo' ? state.canUndo : state.canRedo)) return;
      await run(() => options.actions.history(direction, state.document.revision), undefined, direction);
    })().finally(() => { historyPending = undefined; if (!disposed) refreshControls(); });
    refreshControls();
  }
  inputMode.addEventListener('change', () => { preferredMode = inputMode.value as ScoreNoteInput['kind']; refreshControls(); });
  function submitInput() {
    if (apply.disabled || disposed) return;
    if (entering) { enqueue(); return; }
    const notes = selectedNotes(), edits: ScoreEdit[] = [];
    if (pitchChanged(notes)) {
      if (!validInput()) return;
      const input = chosenInput();
      edits.push(...notes.map((note): ScoreEdit => input.kind === 'tab' ? { type: 'set-tab', noteId: note.id, string: input.string, fret: input.fret } : { type: 'set-pitch', noteId: note.id, pitch: input.pitch }));
    }
    if (durationChanged(notes)) {
      const duration = chosenDuration(); if (!duration) return;
      edits.push({ type: 'set-duration', noteIds: notes.map(note => note.id), duration });
    }
    edit(edits, 'properties');
  }
  apply.addEventListener('click', submitInput);
  properties.addEventListener('submit', event => { event.preventDefault(); submitInput(); });
  properties.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.defaultPrevented || isImeKeyboardEvent(event) || event.ctrlKey || event.metaKey || event.altKey ||
        !(event.target instanceof HTMLInputElement) || !pitchControls.includes(event.target)) return;
    event.preventDefault(); submitInput();
  });
  entryToggle.addEventListener('click', () => toggleEntry());
  insertRest.addEventListener('click', () => enqueue(true));
  split.addEventListener('click', () => {
    const note = selectedNotes()[0], position = readPosition();
    if (!note || !position) { staff.reportValidity(); beat.reportValidity(); return; }
    try {
      if (position.partId !== note.partId || position.voice !== note.voice || position.staff !== note.staff) throw new Error('Choose a split point in the selected note.');
      const target = positionMeasure(indexed, position)!;
      const offset = target.start.add(position.offset).sub(sustainStart(ties, note));
      edit([{ type: 'split-event', noteId: note.id, offset: offset.toFraction() }]);
    } catch (reason) { showError(reason); }
  });
  addChord.addEventListener('click', () => { const notes = selectedNotes(); if (notes.length === 1 && validInput()) edit([{ type: 'add-chord-note', noteId: notes[0]!.id, input: chosenInput() }], 'pitch'); });
  remove.addEventListener('click', deleteSelection);
  undo.addEventListener('click', () => history('undo'));
  redo.addEventListener('click', () => history('redo'));
  element.addEventListener('keydown', event => {
    if (!entering || isImeKeyboardEvent(event) || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    const onCanvas = event.target instanceof Node && canvas.element.contains(event.target);
    if (onCanvas && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); toggleEntry(false); return; }
    if (event.key === 'Enter' && (onCanvas || (event.target instanceof HTMLInputElement && pitchControls.includes(event.target)))) { event.preventDefault(); event.stopPropagation(); submitInput(); }
  }, true);
  element.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement || event.target instanceof HTMLTextAreaElement || event.isComposing) return;
    const modifier = event.metaKey || event.ctrlKey;
    if (modifier && event.key.toLowerCase() === 'z') {
      event.preventDefault(); const direction = event.shiftKey ? 'redo' : 'undo';
      history(direction);
      return;
    }
    if (!(event.target instanceof Node) || !canvas.element.contains(event.target)) return;
    if (!modifier && !event.altKey && event.key.toLowerCase() === 'n') { event.preventDefault(); toggleEntry(); return; }
    if (entering && !modifier && !event.altKey && /^[a-g]$/iu.test(event.key) && inputMode.value === 'pitched') {
      event.preventDefault(); pitch.value = event.key.toUpperCase(); inputDirty = true; inputDraftGeneration++; enqueue(); return;
    }
    if (busy || readOnly || disposed) return;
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
    setReadOnly(value: boolean) { readOnly = value; if (value) inputs.length = 0; refreshControls(); },
    whenIdle: async () => { let pending, action, entry, traversal; do { pending = work; action = mutation; entry = draining; traversal = historyPending; await traversal; await entry; await action; await pending; } while (pending !== work || action !== mutation || entry !== draining || traversal !== historyPending); },
    selection: () => [...selected],
    translate() {
      for (const node of element.querySelectorAll<HTMLElement>('[data-label]')) node.textContent = t(node.dataset.label!);
      editMenu.translate();
      for (const node of [undo, redo]) { node.setAttribute('aria-label', t(node.dataset.iconLabel!)); node.title = t(node.dataset.iconLabel!); }
      for (const node of element.querySelectorAll<HTMLElement>('[data-title]')) node.title = t(node.dataset.title!);
      render();
    },
    dispose() { disposed = true; editMenu.dispose(); inputs.length = 0; entryIntent++; canvas.dispose(); element.remove(); },
  };
}
