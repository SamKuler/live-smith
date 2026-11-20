import { sectionMarkId,sectionDirectionId } from '../../../score/section-mark.js';
import { markedTuplets, type ScoreTupletGroup } from '../../../score/rhythm-tuplets.js';
import { createTupletProperties } from './tuplet-properties.js';
import { formatUiMessage } from '../../../i18n/ui-message.js';
import { measureTimeline } from '../../../score/measure-timeline.js';
import { createInsertMeasuresProperties } from './insert-measures-properties.js';
import { createDeletePartProperties } from './delete-part-properties.js';
import { createAddPartProperties } from './add-part-properties.js';
import { createPartProperties } from './part-properties.js';
import { createTransformProperties, createScoreSnap } from './transform-properties.js';
import { deriveTransformAnchorPitch, projectEventTransform, type ProjectedTransformNote } from '../../../score/event-transform-preview.js';
import { noteValueLabel, scorePartLabel } from './labels.js';
import { createAnnotationProperties, annotationLabel, type AnnotationCategory, type AnnotationTarget } from './annotation-properties.js';
import { createScoreActionMenu } from './action-menu.js';
import { isImeKeyboardEvent } from '../ime-keyboard.js';
import Fraction from 'fraction.js';
import { isScoreClipboard } from './clipboard-adapter.js';
import type { ScoreClipboardInspection } from '../../../score/clipboard-inspect.js';
import type { ClipboardLaneMapping } from '../../../score/clipboard-paste.js';
import { indexMusicXml, midiToPitch, pitchToMidi } from '../../../score/index.js';
import { parseMusicXml, child, childElements, childText } from '../../../score/xml.js';
import { NOTE_VALUES, type ScoreDocument, type ScoreEdit, type ScoreOwnerEdit, type ScoreEditFeedback, type ScoreTupletEdit, type ScoreNote, type ScoreNoteInput, type ScorePosition, type WrittenDuration, type WrittenPitch, type ScoreEventTransform } from '../../../score/types.js';
import type { ScoreWorkspaceState } from '../../../score/workspace-state.js';
import { indexScoreTies } from '../../../score/ties.js';
import { createClefProperties } from './clef-properties.js';
import { readClefNotation } from '../../../score/clefs.js';
import { initialClef } from '../../../score/measure-declarations.js';
import { noteInputSoundingPitch } from '../../../score/note-input-pitch.js';
import { durationBeats, rational } from '../../../score/rhythm-time.js';
import { firstWritablePosition, inputVoice, notePosition, positionBeatType, positionContext, positionMeasure, selectionDuration, sustainStart } from './rhythm-context.js';

export type ScoreCanvasSelection = { noteId: string; additive: boolean; range: boolean } | { annotationIds: readonly string[] } | { tupletId:string };
export interface ScoreCanvasDecoration { tupletId?: string; annotationId?: string; endpointNoteIds?: readonly string[]; revealAnnotation?: string }
export interface ScoreTransformTicket { revision: number; xml: string; noteIds: readonly string[]; anchorNoteId: string; mode: 'move' | 'copy'; snap: string; fragmentOffset?: string }
export type ScoreTransformDrop = { partId: string; staff: number; writtenPitch?: WrittenPitch; pitchIntent: 'preserve' | 'written' } & ({ measureIndex: number; offset: string } | { sharedAt: string });
export interface ScoreTransformPreview { target: ProjectedTransformNote['position']; notes: readonly ProjectedTransformNote[]; pitch?: ScoreEventTransform['pitch']; preserve: boolean }
export interface ScoreCanvasInteractions {
  entry?: {
    active(): boolean;
    current(): ScoreEntryControls | undefined;
    commit(target: ScoreEntryTarget): void;
  };
  clef?(target: { partId: string; staff: number }): void;
  transform?: {
    begin(noteId: string, mode: 'move' | 'copy', fragmentOffset?: string): ScoreTransformTicket | undefined;
    preview(ticket: ScoreTransformTicket, drop: ScoreTransformDrop): ScoreTransformPreview | undefined;
    commit(ticket: ScoreTransformTicket, drop: ScoreTransformDrop): void;
    cancel(ticket: ScoreTransformTicket): void;
  };
}
export interface ScoreEntryControls {
  snap: string;
  input: ScoreNoteInput | { kind: 'rest' };
  voiceAt(position: Pick<ScorePosition, 'partId' | 'staff' | 'measureIndex'>): string;
}
export type ScoreEntryTarget = { partId: string; staff: number; measureIndex: number; offset: string }
  & (ScoreNoteInput | { kind: 'rest' });
export interface ScoreCanvas {
  element: HTMLElement;
  update(document: ScoreDocument, selected: readonly string[], decoration?: ScoreCanvasDecoration): Promise<void>;
  unresolvedNotes(): readonly ScoreNote[];
  annotationBindings?(): import('./annotation-binding.js').AnnotationBindings;
  revealPosition?(position: ScorePosition): void;
  cancelInteraction?(): void;
  refreshEntry?(): void;
  focusNote?(noteId?: string, sharedAt?: string): void;
  dispose(): void;
}
export interface ScoreWorkspaceActions {
  sourceView?(id: string, revision: number): Promise<ScoreWorkspaceState>;
  edit(edits: readonly ScoreOwnerEdit[], revision: number): Promise<ScoreWorkspaceUpdate>;
  history(direction: 'undo' | 'redo', revision: number): Promise<ScoreWorkspaceState>;
  clipboard?: {
    write(input: { revision: number; noteIds: string[]; anchorNoteId: string }): Promise<void>;
    cut(input: { revision: number; noteIds: string[]; anchorNoteId: string }): Promise<ScoreWorkspaceUpdate>;
    read(): Promise<string | undefined>;
    inspect(text: string, target: ScorePosition, revision: number, lanes?: ClipboardLaneMapping[]): Promise<ScoreClipboardInspection>;
    paste(text: string, target: ScorePosition, revision: number, lanes?: ClipboardLaneMapping[]): Promise<ScoreWorkspaceUpdate>;
  };
}
export type ScoreWorkspaceUpdate = ScoreWorkspaceState & { edit?: ScoreEditFeedback };

/** Shared editing controls for the trusted standalone window and embedded tool component. */
export function createScoreWorkspace(options: {
  initial: ScoreWorkspaceState;
  actions: ScoreWorkspaceActions;
  canvas(onSelect: (selection: ScoreCanvasSelection) => void, options?: ScoreCanvasInteractions): ScoreCanvas;
  toolbar?: HTMLElement;
}) {
  const t = (text: string, values?: Record<string, string>) => window.LiveSmithI18n?.t(text, values)
    ?? Object.entries(values ?? {}).reduce((result, [key, value]) => result.replaceAll(`{${key}}`, value), text);
  const element = document.createElement('section'); element.className = 'score-workspace';
  const toolbar = document.createElement('header'); toolbar.className = 'score-workspace-toolbar';
  const documentBar = document.createElement('div'); documentBar.className = 'score-document-bar';
  const editBar = document.createElement('div'); editBar.className = 'score-edit-bar';
  toolbar.append(documentBar, editBar);
  const heading = document.createElement('h1'), selectedLabel = document.createElement('output');
  selectedLabel.className = 'score-selection-count';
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
  const addAnnotation = button('Add annotation…'), chooseAnnotation = button('Select annotation…');
  const entryToggle = button('Note input'), insertRest = button('Insert rest'), split = button('Split notation');
  const restInput = button('Rest input'); restInput.setAttribute('aria-pressed', 'false');
  split.dataset.title = 'Split at the chosen beat; sustained notes remain tied.'; split.title = t(split.dataset.title);
  const noteValue = document.createElement('select'); noteValue.name = 'note-value';
  for (const [value, label] of [['', 'Choose duration'], ...NOTE_VALUES.map(value => [value, noteValueLabel(value)])]) {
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
  const diagnostic = document.createElement('p'); diagnostic.className = 'score-diagnostic'; diagnostic.setAttribute('role','status');
  const error = document.createElement('p'); error.className = 'score-error'; error.setAttribute('role', 'alert'); error.hidden = true;
  const canvas = options.canvas(select, {
    transform: { begin: beginDrag, preview: previewDrag, commit: commitDrag, cancel: cancelDrag },
    entry: { active: () => entering && !hasContextDraft(), current: entryControls, commit: enterAt },
    clef: openClef,
  });
  const sourcePicker = document.createElement('select'); sourcePicker.name = 'score-source'; sourcePicker.setAttribute('aria-label', t('Score source'));
  documentBar.append(heading, sourcePicker);
  if (options.toolbar) documentBar.append(options.toolbar);
  const move = button('Move…'), copy = button('Copy to…'), partsButton = button('Parts…'), addPartButton = button('Add part…'), deletePartButton = button('Delete part…'), insertMeasuresButton = button('Insert measures…');
  const cutClipboard = button('Cut'), copyClipboard = button('Copy'), pasteClipboard = button('Paste');
  const arrange = button('Arrange sources…'), createTuplet = button('Create tuplet…'), editTuplet = button('Edit tuplet…');
  const editMenu = createScoreActionMenu('Edit', [cutClipboard, copyClipboard, pasteClipboard, move, copy, arrange, partsButton, addPartButton, deletePartButton, insertMeasuresButton, createTuplet, editTuplet, addChord, split, remove, addAnnotation, chooseAnnotation]);
  documentBar.append(editMenu.element);
  editBar.append(undo, redo, entryToggle, restInput, noteList);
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
  const propertyRow = document.createElement('div'); propertyRow.className = 'score-properties-dock'; propertyRow.append(properties);
  const feedback = document.createElement('div'); feedback.className = 'score-feedback'; feedback.append(diagnostic, error);
  element.append(toolbar, canvas.element, propertyRow, feedback);
  const arrangement = document.createElement('div'); arrangement.className = 'score-note-properties score-arrangement'; arrangement.hidden = true;
  const occurrence = document.createElement('select'); occurrence.name = 'score-occurrence';
  const startBeat = document.createElement('input'); startBeat.name = 'occurrence-start';
  const sourceStart = document.createElement('input'); sourceStart.name = 'occurrence-source-start';
  const sourceEnd = document.createElement('input'); sourceEnd.name = 'occurrence-source-end';
  const playSummary = document.createElement('output'); playSummary.hidden = true;
  const applyWindow = button('Apply source window'), clearWindow = button('Use full source');
  const windowRange = document.createElement('details'); windowRange.className = 'score-arrangement-window';
  const windowSummary = document.createElement('summary');
  const windowControls = document.createElement('form'); windowControls.className = 'score-arrangement-repeat';
  applyWindow.type = 'submit';
  windowControls.append(playSummary,field('Source start beat',sourceStart),field('Source end beat',sourceEnd),applyWindow,clearWindow);
  windowRange.append(windowSummary,windowControls);
  const moveOccurrence = button('Move occurrence'), placeOccurrence = button('Place another occurrence'), removeOccurrence = button('Remove occurrence'), closeArrangement = button('Close');
  const separate = document.createElement('input'); separate.type = 'checkbox'; separate.name = 'separate-occurrence-staff';
  const separateField = field('Place on a separate staff', separate);
  separateField.prepend(separate);
  const repeatControls = document.createElement('div'); repeatControls.className = 'score-arrangement-repeat';
  repeatControls.append(placeOccurrence, separateField);
  arrangement.append(field('Occurrence', occurrence), field('Project start beat', startBeat), moveOccurrence, repeatControls, removeOccurrence, windowRange, closeArrangement);
  propertyRow.append(arrangement);
  type ViewSelection = { kind: 'notes'; ids: Set<string>; anchor?: string | undefined } | { kind: 'annotation' | 'tuplet'; id: string };
  let pendingView: { id: string; revision: number; task: Promise<void> } | undefined;
  let sourceCache: { id: string; document: ScoreWorkspaceState['document'] } | undefined;
  let owner = options.initial, selectedSource: string | undefined, hostReadOnly = false;
  let state = options.initial, indexed = indexMusicXml(parseMusicXml(state.document.xml)), index = indexed.view;
  let selection: ViewSelection = { kind: 'notes', ids: new Set() };
  const selectedIds = () => selection.kind === 'notes' ? selection.ids : new Set<string>();
  const selectedAnchor = () => selection.kind === 'notes' ? selection.anchor : undefined;
  let partForm: ReturnType<typeof createPartProperties> | undefined, partRevision = state.document.revision, partIntent = 0, partStale = false;
  let addPartForm: ReturnType<typeof createAddPartProperties> | undefined, addPartRevision = state.document.revision, addPartStale = false;
  let deletePartForm: ReturnType<typeof createDeletePartProperties> | undefined, deletePartRevision = state.document.revision, deletePartStale = false;
  let insertForm: ReturnType<typeof createInsertMeasuresProperties> | undefined, insertRevision = state.document.revision, insertXml = state.document.xml, insertStale = false, insertSubmitted = false;
  let annotationForm: ReturnType<typeof createAnnotationProperties> | undefined, annotationRevision = state.document.revision;
  let annotationIntent = 0, pickingEndpoint = false, annotationStale = false, revealAnnotation: string | undefined;
  let annotationPrior: ViewPosition | undefined, translatePicker: (() => void) | undefined;
  let annotationSubmission: { form: ReturnType<typeof createAnnotationProperties>; generation: number } | undefined;
  const annotationPicker = document.createElement('div'); annotationPicker.className = 'score-property-group'; annotationPicker.hidden = true;
  properties.append(annotationPicker);
  const notePropertyNodes = [selectedLabel, pitchGroup, durationGroup, apply, insertRest, position];
  let ties = indexScoreTies(indexed.notes.values()), tuplets = markedTuplets(indexed.notes.values());
  let busy = false, readOnly = false, disposed = false, work = Promise.resolve(), mutation: Promise<unknown> = Promise.resolve();
  let propertiesKey: string | undefined;
  let inputDirty = false, preferredMode: ScoreNoteInput['kind'] | undefined;
  let entering = false, cursor: ScorePosition | undefined, durationDirty = false, durationKey = '', positionDirty = false;
  let enteringRest = false;
  let clefDraft: ReturnType<typeof createClefProperties> | undefined;
  let inputDraftGeneration = 0, durationDraftGeneration = 0;
  let draining: Promise<void> | undefined, inserting = false;
  let entryIntent = 0;
  type ViewPosition = { cursor: ScorePosition | undefined; selection: { kind: 'notes'; ids: string[]; anchor?: string | undefined } | { kind: 'annotation' | 'tuplet'; id: string } };
  let snapValue = '1';
  const snap = createScoreSnap(snapValue, value => { snapValue = value; }); positionContent.append(snap.element);
  let transformDraft: { ticket: ScoreTransformTicket; prior: ViewPosition; form: ReturnType<typeof createTransformProperties> } | undefined;
  let tupletDraft: ReturnType<typeof createTupletProperties> | undefined;
  let contextIntent = 0;
  let dragTicket: ScoreTransformTicket | undefined;
  let dragPrior: ViewPosition | undefined;
  let transformSubmitting = false;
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
    const groups = new Set([...selectedIds()].flatMap(id => ties.groups.has(id) ? [ties.groups.get(id)!] : []));
    return [...groups].map(group => (group.find(note => note.view.id === selectedAnchor()) ?? group[0]!).view);
  }
  function inputPosition(): ScorePosition | undefined {
    if (cursor) return cursor;
    const note = selectedNotes()[0] ?? index.notes[0];
    return note ? notePosition(indexed, note) : firstWritablePosition(indexed);
  }
  function selectedTuplet() {
    if (selection.kind==='tuplet') return tuplets.get(selection.id)?.view;
    if (selection.kind!=='notes' || !selection.ids.size) return undefined;
    const ids=selection.ids, groups=[...tuplets.values()].filter(group=>[...ids].every(id=>group.view.noteIds.includes(id)));
    return groups.length===1 ? groups[0]!.view : undefined;
  }
  const fullProject = () => !!owner.sources && !selectedSource;
  function hasContextDraft() {
    return !!clefDraft || !!partForm || !!addPartForm || !!deletePartForm || !!insertForm
      || !!tupletDraft || !!annotationForm || !annotationPicker.hidden || !!transformDraft || !!clipboardForm;
  }
  function refreshControls() {
    const currentDiagnostics = state.document.diagnostics ?? [];
    diagnostic.textContent = currentDiagnostics.map(message => window.LiveSmithI18n?.format(message) ?? formatUiMessage(message)).join('\n');
    diagnostic.hidden = !currentDiagnostics.length;
    updateWindowSummary();
    for (const control of [occurrence, startBeat, sourceStart, sourceEnd, separate, moveOccurrence, placeOccurrence, applyWindow, clearWindow]) control.disabled = busy || readOnly;
    heading.textContent = index.title || t('Untitled score');
    sourcePicker.disabled = busy || !!historyPending || hostReadOnly;
    undo.disabled = !!pendingView || (busy && !inserting) || hostReadOnly || !!historyPending || (!state.canUndo && !inserting); redo.disabled = !!pendingView || busy || hostReadOnly || !!historyPending || !state.canRedo;
    noteList.disabled = busy || readOnly;
    const notes = selectedNotes();
    const contextDraftActive = hasContextDraft();
    properties.hidden = !!clefDraft || !!tupletDraft || !arrangement.hidden || (!contextDraftActive && !entering && !notes.length);
    position.hidden = !cursor;
    const annotation = selectedTarget();
    remove.dataset.label = annotation ? !('kind' in annotation) ? 'Delete marking group' : annotation.kind === 'endpoint' ? 'Delete endpoint' : 'Delete annotation' : 'Delete note'; remove.textContent = t(remove.dataset.label);
    remove.disabled = busy || readOnly || (selection.kind === 'annotation' ? !selectedTarget() || selectedTarget()!.diagnostics.some(value => value.code === 'duplicate-id') : !notes.some(note => note.kind !== 'rest'));
    selectedLabel.textContent = clipboardFeedback ? t(clipboardFeedback) : notes.length ? t('{count} selected', { count: String(notes.length) }) : '';
    const disabled = (busy && !inserting) || !!historyPending || readOnly || (entering ? !cursor : !notes.length || notes.some(note => note.kind === 'unpitched'));
    for (const node of notePropertyNodes) for (const control of [node, ...node.querySelectorAll('input,select,button')]) if (control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLButtonElement) control.disabled = disabled || contextDraftActive;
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
    apply.dataset.label = entering ? enteringRest ? 'Insert rest' : 'Insert note' : 'Apply'; apply.textContent = t(apply.dataset.label);
    addChord.disabled = busy || readOnly || notes.length !== 1 || notes[0]?.kind !== 'pitched'; addChord.hidden = entering;
    entryToggle.disabled = readOnly || !!historyPending || (busy && (!inserting || !entering)) || (!entering && !inputPosition());
    entryToggle.setAttribute('aria-pressed', String(entering));
    restInput.hidden = !entering;
    restInput.disabled = busy || readOnly || !!historyPending || contextDraftActive;
    restInput.setAttribute('aria-pressed', String(enteringRest));
    if (entering && apply.parentElement !== positionContent) positionContent.append(apply, insertRest);
    else if (!entering && apply.parentElement !== properties) { properties.insertBefore(apply, position); properties.insertBefore(insertRest, position); }
    insertRest.hidden = !entering || enteringRest; split.hidden = entering;
    split.disabled = busy || readOnly || notes.length !== 1 || !!notes[0]?.grace;
    const nextDurationKey = JSON.stringify([state.document.revision, notes.map(note => note.id)]);
    if (!entering && !durationDirty && durationKey !== nextDurationKey) {
      const value = selectionDuration(ties, notes); noteValue.value = value?.value ?? ''; dots.value = String(value?.dots ?? 0); durationKey = nextDurationKey;
    }
    apply.disabled ||= !entering && !pitchChanged(notes) && !durationChanged(notes);
    if (transformDraft) { addChord.disabled = true; split.disabled = true; remove.disabled = true; }
    addAnnotation.disabled = busy || readOnly || !inputPosition(); chooseAnnotation.disabled = busy || !annotationTargets().length;
    for (const control of [cutClipboard, copyClipboard, pasteClipboard, insertMeasuresButton, deletePartButton, addPartButton]) control.hidden = fullProject();
    arrange.hidden = !fullProject() || !owner.occurrences?.length;
    arrange.disabled = busy || readOnly || !!historyPending;
    if (arrange.hidden) arrangement.hidden = true;
    cutClipboard.disabled = copyClipboard.disabled = !options.actions.clipboard || busy || readOnly || !!historyPending || !notes.length || !selectedAnchor();
    pasteClipboard.disabled = !options.actions.clipboard || busy || readOnly || !!historyPending;
    move.disabled = copy.disabled = busy || readOnly || !!historyPending || !notes.length;
    partsButton.disabled = addPartButton.disabled = busy || readOnly || !!historyPending || !index.parts.length;
    editTuplet.hidden = !selectedTuplet(); editTuplet.disabled = busy || readOnly || !!historyPending;
    createTuplet.disabled = busy || readOnly || !!historyPending || !inputPosition();
    for (const control of tupletDraft?.element.querySelectorAll('input,select,button') ?? []) (control as HTMLInputElement).disabled = busy || readOnly;
    insertMeasuresButton.disabled = busy || readOnly || !!historyPending || !insertPosition();
    insertMeasuresButton.title = insertMeasuresButton.disabled && !insertPosition() ? t('Select a score position first.') : '';
    deletePartButton.disabled = busy || readOnly || !!historyPending || index.parts.length < 2;
    editMenu.button.disabled = !busy && ![cutClipboard, copyClipboard, pasteClipboard, move, copy, arrange, partsButton, addPartButton, deletePartButton, insertMeasuresButton, createTuplet, editTuplet, addChord, split, remove, addAnnotation, chooseAnnotation].some(item => !item.hidden && !item.disabled);
    editMenu.setBusy(busy);
    for (const label of positionFields) label.hidden = !cursor;
    if (cursor) {
      syncPositionFields(!positionDirty);
      const unit = positionBeatType(indexed, cursor), caption = beatField.querySelector('span')!;
      caption.dataset.label = unit ? 'Beat (1/{unit})' : 'Quarter beat'; caption.textContent = t(caption.dataset.label, { unit: String(unit) });
    }
    for (const control of [part, measure, beat, voice, staff]) control.disabled = busy || readOnly || !cursor;
    if (cursor && staff.max === '0') { staff.disabled = true; if (entering) { apply.disabled = true; insertRest.disabled = true; } }
    if (contextDraftActive) for (const node of notePropertyNodes) { node.hidden = true; for (const control of [node, ...node.querySelectorAll('input,select,button')]) if (control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLButtonElement) control.disabled = true; }
    else { selectedLabel.hidden = !selectedLabel.textContent; pitchGroup.hidden = entering && enteringRest; durationGroup.hidden = false; apply.hidden = false; }
    snap.select.value = snapValue;
    transformDraft?.form.setBusy(busy || readOnly || !!historyPending);
    annotationForm?.setBusy(busy || readOnly || !!historyPending);
    partForm?.setBusy(busy || readOnly || !!historyPending);
    addPartForm?.setBusy(busy || readOnly || !!historyPending);
    deletePartForm?.setBusy(busy || readOnly || !!historyPending);
    insertForm?.setBusy(busy || readOnly || !!historyPending);
    clefDraft?.setBusy(busy || readOnly || !!historyPending);
    propertyRow.hidden = ![...propertyRow.children].some(child => !(child as HTMLElement).hidden);
    feedback.hidden = diagnostic.hidden && error.hidden;
    canvas.refreshEntry?.();
    element.setAttribute('aria-busy', String(busy));
  }
  function syncPositionFields(syncValues = true) {
    if (!cursor) return;
    const previous = part.value;
    const identities = index.parts.map(value => value.id).join('\u0000');
    if (part.dataset.parts !== identities) {
      part.dataset.parts = identities;
      part.replaceChildren(...index.parts.map(value => { const option = document.createElement('option'); option.value = value.id; option.textContent = value.name; return option; }));
    }
    for (const option of part.options) option.textContent = scorePartLabel(index.parts, option.value);
    if (!syncValues) { part.value = previous; return; }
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
      if (cursor && (next.partId !== cursor.partId || next.staff !== cursor.staff)) {
        next.voice = inputVoice(index, next, cursor);
        voice.value = next.voice;
      }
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
        await canvas.update(state.document, [...selectedIds()], { ...(selection.kind === 'annotation' ? { annotationId: selection.id } : selection.kind === 'tuplet' ? { tupletId:selection.id } : {}), ...(annotationForm && !annotationStale ? { endpointNoteIds: annotationForm.preview() } : {}), ...(revealAnnotation ? { revealAnnotation } : {}) });
        revealAnnotation = undefined;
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
        noteList.value = selectedNotes().length === 1 ? unresolved.find(note => selectedIds().has(note.id))?.id ?? '' : '';
      }
      catch (reason) { if (!disposed) showError(reason); }
    });
  }
  function frozenTransform(mode: 'move' | 'copy', anchor = selectedAnchor()): ScoreTransformTicket | undefined {
    if (!anchor || !indexed.notes.has(anchor)) return;
    const ids = selectedIds().has(anchor) ? [...selectedIds()] : [...expandSelection([anchor])];
    return { revision: state.document.revision, xml: state.document.xml, noteIds: ids, anchorNoteId: anchor, mode, snap: snapValue };
  }
  function validTicket(ticket: ScoreTransformTicket) { return !disposed && !readOnly && !busy && !historyPending && ticket.revision === state.document.revision && ticket.xml === state.document.xml; }
  function closeTransform(restore = false) {
    const previous = transformDraft; transformDraft = undefined; previous?.form.dispose();
    if (restore && previous) { restorePosition(previous.prior, false); canvas.focusNote?.(previous.prior.selection.kind === 'notes' ? previous.prior.selection.anchor : undefined); }
  }
  function cancelDrag() { dragTicket = undefined; dragPrior = undefined; }
  function cancelInteractions() { canvas.cancelInteraction?.(); cancelDrag(); }
  function openTransform(mode: 'move' | 'copy') {
    const ticket = frozenTransform(mode); if (!ticket || !validTicket(ticket)) return;
    const prior = transformDraft?.prior ?? capturePosition(); closeContextDrafts();
    entering = false; entryIntent++; inputs.length = 0;
    const note = indexed.notes.get(ticket.anchorNoteId)!.view, target = notePosition(indexed, note);
    const edit: ScoreEventTransform & { target: { partId: string; measureIndex: number; offset: string } } = { type: 'transform-events', mode, noteIds: [...ticket.noteIds], anchorNoteId: ticket.anchorNoteId, target };
    const form = createTransformProperties({ index: indexed, edit, snap: snapValue, count: selectedNotes().length, onSnap: value => { snapValue = value; snap.select.value = value; }, onSubmit: submitTransform, onCancel: () => { closeTransform(true); render(); } });
    transformDraft = { ticket, prior, form }; properties.append(form.element); render(); form.focus();
  }
  function unchangedTransform(command: ScoreEventTransform) {
    if (command.mode !== 'move' || command.lanes?.some(value => JSON.stringify([value.from.partId, value.from.voice, value.from.staff]) !== JSON.stringify([value.to.partId, value.to.voice, value.to.staff]) || value.to.instrumentId)) return false;
    const anchor = indexed.notes.get(command.anchorNoteId)!.view, original = notePosition(indexed, anchor);
    if (command.target.partId !== original.partId) return false;
    if ('sharedAt' in command.target) {
      const timeline = measureTimeline(indexed), measure = timeline.measureMap.get(JSON.stringify([original.partId, original.measureIndex]))!;
      if (!timeline.start(measure).add(original.offset).equals(command.target.sharedAt)) return false;
    } else if (command.target.measureIndex !== original.measureIndex || !new Fraction(command.target.offset).equals(original.offset)) return false;
    return !command.pitch || !command.pitch.chromatic && !command.pitch.diatonic;
  }
  function commitTransform(command: ScoreEventTransform, ticket: ScoreTransformTicket, before?: ViewPosition, focusTarget?: { partId: string; staff: number; sharedAt: string }) {
    if (!validTicket(ticket) || unchangedTransform(command)) return;
    if (before) restorePosition(before, false);
    const submitted = transformDraft, intent = contextIntent;
    const hadFocus = submitted ? submitted.form.element.contains(document.activeElement) : canvas.element.contains(document.activeElement);
    let completed: { revision: number; xml: string } | undefined;
    transformSubmitting = true;
    void run(async () => {
      const next = await options.actions.edit([command], ticket.revision);
      const owned = !disposed && !readOnly && intent === contextIntent && (!submitted || transformDraft === submitted);
      if (!owned) return { document: next.document, canUndo: next.canUndo, canRedo: next.canRedo };
      if (next.edit && !activeOperation?.invalidated && (next.document.revision === state.document.revision || next.document.revision === ticket.revision + 1)) {
        completed = { revision: next.document.revision, xml: next.document.xml }; if (submitted && transformDraft === submitted) closeTransform();
      }
      return next;
    }).then(async accepted => {
      if (!accepted || !completed) return;
      await work;
      if (intent !== contextIntent || disposed || readOnly || state.document.revision !== completed.revision || state.document.xml !== completed.xml || !hadFocus || !(document.activeElement === document.body || canvas.element.contains(document.activeElement))) return;
      let anchor = selectedAnchor();
      if (focusTarget) {
        const clock = measureTimeline(indexed), at = new Fraction(focusTarget.sharedAt);
        anchor = [...selectedIds()].map(id => indexed.notes.get(id)).filter(note => note && note.view.partId === focusTarget.partId && note.view.staff === focusTarget.staff).find(note => {
          const measure = clock.measureMap.get(JSON.stringify([note!.view.partId, note!.view.measureIndex]))!, start = clock.at(measure, new Fraction(note!.view.at));
          return start.compare(at) <= 0 && (start.add(note!.view.duration).compare(at) > 0 || note!.view.grace && start.equals(at));
        })?.view.id ?? anchor;
      }
      canvas.focusNote?.(anchor, focusTarget?.sharedAt);
    }).finally(() => {
      transformSubmitting = false;
      if (submitted && transformDraft === submitted && (ticket.revision !== state.document.revision || ticket.xml !== state.document.xml)) { closeTransform(); render(); }
    });
  }
  function submitTransform() {
    if (!transformDraft || !validTicket(transformDraft.ticket)) return;
    try { commitTransform(transformDraft.form.command(), transformDraft.ticket); } catch (reason) { showError(reason); }
  }
  function beginDrag(noteId: string, mode: 'move' | 'copy', fragmentOffset = '0') {
    if (entering || hasContextDraft()) return;
    const ticket = frozenTransform(mode, noteId); if (!ticket || !validTicket(ticket)) return;
    ticket.fragmentOffset = fragmentOffset; dragTicket = ticket; dragPrior = capturePosition(); return ticket;
  }
  function dragCommand(ticket: ScoreTransformTicket, drop: ScoreTransformDrop): ScoreEventTransform | undefined {
    const anchor = indexed.notes.get(ticket.anchorNoteId)!.view;
    const sourceLanes = new Set(ticket.noteIds.map(id => { const note = indexed.notes.get(id)!.view; return JSON.stringify([note.partId, note.voice, note.staff]); }));
    const crossing = drop.partId !== anchor.partId || drop.staff !== anchor.staff;
    if (crossing && sourceLanes.size > 1) return;
    const timeline = measureTimeline(indexed);
    const dropTime = 'sharedAt' in drop ? new Fraction(drop.sharedAt) : timeline.start(timeline.measureMap.get(JSON.stringify([drop.partId, drop.measureIndex]))!).add(drop.offset);
    const at = dropTime.sub(ticket.fragmentOffset ?? '0'), located = timeline.locate(drop.partId, at);
    const target = located.kind === 'measure' ? { partId: drop.partId, measureIndex: located.measure.measureIndex, offset: located.offset.toFraction() } : { partId: drop.partId, sharedAt: at.toFraction() };
    const command: ScoreEventTransform = { type: 'transform-events', mode: ticket.mode, noteIds: [...ticket.noteIds], anchorNoteId: ticket.anchorNoteId, target, ...(crossing ? { lanes: [{ from: { partId: anchor.partId, voice: anchor.voice, staff: anchor.staff }, to: { partId: drop.partId, voice: anchor.voice, staff: drop.staff } }] } : {}) };
    if (drop.pitchIntent === 'written' && drop.writtenPitch && ticket.noteIds.every(id => indexed.notes.get(id)!.view.kind === 'pitched')) {
      const pitch = deriveTransformAnchorPitch(indexed, command, drop.writtenPitch); if (pitch) command.pitch = pitch;
    }
    return command;
  }
  function previewDrag(ticket: ScoreTransformTicket, drop: ScoreTransformDrop): ScoreTransformPreview | undefined {
    if (ticket !== dragTicket || !validTicket(ticket)) return;
    try { const command = dragCommand(ticket, drop); if (!command) return; const projected = projectEventTransform(indexed, command); return { target: projected.anchor.position, notes: projected.notes, ...(command.pitch ? { pitch: command.pitch } : {}), preserve: !command.pitch }; } catch { return; }
  }
  function commitDrag(ticket: ScoreTransformTicket, drop: ScoreTransformDrop) {
    const prior = dragPrior, current = dragTicket; cancelDrag();
    if (current !== ticket || !validTicket(ticket)) return;
    try {
      const command = dragCommand(ticket, drop); if (!command) return;
      const timeline = measureTimeline(indexed), at = 'sharedAt' in drop ? new Fraction(drop.sharedAt) : timeline.start(timeline.measureMap.get(JSON.stringify([drop.partId, drop.measureIndex]))!).add(drop.offset);
      commitTransform(command, ticket, prior, { partId: drop.partId, staff: drop.staff, sharedAt: at.toFraction() });
    } catch (reason) { showError(reason); }
  }
  function showError(reason: unknown) {
    error.textContent = t(reason instanceof Error ? reason.message : 'The score could not be updated. Try again.'); error.hidden = false; feedback.hidden = false;
  }
  function clearError() { error.hidden = true; error.textContent = ''; feedback.hidden = diagnostic.hidden; }
  const projectSection = (id:string) => fullProject() ? owner.sections?.find(s=>sectionMarkId(s.id)===id || sectionDirectionId(s.id)===id) : undefined;
  function annotationTargets(): AnnotationTarget[] { return [...index.annotations, ...index.directions.filter(d=>!projectSection(d.id))]; }
  function pickerLabel(target:AnnotationTarget) {
    const section = projectSection(target.id);
    return section ? [t('Project section'),section.text,t('Project beat')+' '+section.at].join(' · ') : annotationLabel(target,index);
  }
  function uniqueTarget(id: string) { const matches = annotationTargets().filter(value => value.id === id); return matches.length === 1 ? matches[0] : undefined; }
  function selectedTarget() { return selection.kind === 'annotation' ? uniqueTarget(selection.id) : undefined; }
  function closeAnnotation(restore = false) {
    annotationIntent++; annotationForm?.dispose(); annotationForm = undefined; annotationPicker.hidden = true; annotationPicker.replaceChildren(); translatePicker = undefined; pickingEndpoint = false; annotationStale = false;
    const previous = annotationPrior; annotationPrior = undefined;
    if (restore && previous) restorePosition(previous, false);
  }
  function openAnnotation(category: AnnotationCategory = 'words', target?: AnnotationTarget, preservePrior = false, initialVerse?: string) {
    const previous = preservePrior ? annotationPrior : capturePosition();
    closeContextDrafts(); annotationPrior = previous; annotationRevision = state.document.revision;
    if (entering) { entering = false; entryIntent++; inputs.length = 0; }
    const anchor = selectedAnchor(), note = anchor ? index.notes.find(note => note.id === anchor) : undefined;
    const where = target?.position ?? inputPosition(); if (!where) return;
    const lyricNote = target && 'kind' in target && target.kind === 'lyric' ? index.notes.find(note => note.id === target.noteId) : note;
    const nextLyricNote = lyricNote ? orderedNotes().find(next => next.partId === lyricNote.partId && next.staff === lyricNote.staff && next.voice === lyricNote.voice && next.kind === 'pitched' && ties.groups.get(next.id) !== ties.groups.get(lyricNote.id) && new Fraction(next.at).equals(sustainStart(ties, next)) && new Fraction(next.at).compare(lyricNote.at) > 0) : undefined;
    if (target) selection = { kind: 'annotation', id: target.id };
    const clock = measureTimeline(indexed), measure = clock.measureMap.get(JSON.stringify([where.partId,where.measureIndex]));
    const projectBeat = !selectedSource && measure
      ? (note && owner.sectionAnchorBeats?.[note.id]) ?? clock.start(measure).add(where.offset).toFraction()
      : undefined;
    annotationForm = createAnnotationProperties({ index, target, category, initialVerse, projectBeat, section: target && projectSection(target.id), position: { ...where, staff: where.staff ?? 1, voice: where.voice ?? '1' }, note,
      onCategory: next => { openAnnotation(next, undefined, true); annotationForm?.focus(); },
      onSubmit: submitAnnotation, onCancel: () => { closeAnnotation(true); render(); canvas.element.focus({ preventScroll: true }); },
      onReload: () => { const current = annotationForm?.targetId ? uniqueTarget(annotationForm.targetId) : undefined; openAnnotation(category, current, true); },
      onPick: active => { pickingEndpoint = active; if (active) canvas.element.focus({ preventScroll: true }); render(); },
      onTarget: id => { const next = uniqueTarget(id); if (next) openAnnotation('words', next); },
      onNextLyric: nextLyricNote ? verse => { void submitAnnotation().then(accepted => {
        if (!accepted || disposed || readOnly || annotationStale || !indexed.notes.has(nextLyricNote.id)) return;
        select({ noteId: nextLyricNote.id, additive: false, range: false });
        const lyrics = index.annotations.filter(value => value.kind === 'lyric' && value.noteId === nextLyricNote.id && value.verse === verse);
        openAnnotation('lyric', lyrics.length === 1 ? lyrics[0] : undefined, false, verse); annotationForm?.focus();
      }); } : undefined,
    });
    properties.append(annotationForm.element); render();
  }
  function chooseAnnotations(ids?: readonly string[]) {
    const previous = capturePosition(); closeContextDrafts(); annotationPrior = previous; annotationPicker.hidden = false;
    const select = document.createElement('select'); select.name = 'annotation-selection'; select.setAttribute('aria-label', t('Select annotation'));
    const prompt = document.createElement('option'); prompt.value = ''; prompt.textContent = t('Select annotation'); select.append(prompt);
    const candidates = annotationTargets().filter(value => !ids || ids.includes(value.id));
    const visibility = canvas.annotationBindings?.();
    for (const [candidateIndex, target] of candidates.entries()) {
      const option = document.createElement('option'); option.value = String(candidateIndex); option.textContent = pickerLabel(target) + (visibility?.unrendered.includes(target.id) ? ` · ${t('Not displayed')}` : ''); select.append(option);
    }
    translatePicker = () => { select.setAttribute('aria-label', t('Select annotation')); prompt.textContent = t('Select annotation'); for (const option of [...select.options].slice(1)) { const target = candidates[Number(option.value)]!; option.textContent = pickerLabel(target) + (visibility?.unrendered.includes(target.id) ? ` · ${t('Not displayed')}` : ''); } };
    select.addEventListener('change', () => { const target = select.value ? candidates[Number(select.value)] : undefined; if (!target) return; revealAnnotation = target.id; openAnnotation('words', target, true); });
    const cancel = button('Cancel'); cancel.dataset.scoreAction = 'cancel-annotation'; cancel.addEventListener('click', () => { closeAnnotation(true); render(); }); annotationPicker.append(select, cancel); render(); select.focus();
  }
  function closeParts() { partIntent++; partForm?.dispose(); partForm = undefined; partStale = false; }
  function closeAddPart() { addPartForm?.dispose(); addPartForm = undefined; addPartStale = false; }
  function closeDeletePart() { deletePartForm?.dispose(); deletePartForm = undefined; deletePartStale = false; }
  function closeTuplet() { tupletDraft?.element.remove(); tupletDraft = undefined; }
  function closeContextDrafts() { closeClef(); closeTuplet(); arrangement.hidden = true; contextIntent++; cancelInteractions(); closeClipboard(); closeTransform(); closeAnnotation(); closeParts(); closeAddPart(); closeDeletePart(); closeInsert(); }
  function referencePart(): string | undefined {
    const target = selection.kind === 'annotation' ? selectedTarget()?.position.partId : (() => {
      const ids = new Set(selectedNotes().map(note => note.partId));
      if (ids.size === 1) return [...ids][0];
      if (ids.size > 1) return undefined;
      return cursor?.partId;
    })();
    return target ?? (index.parts.length === 1 ? index.parts[0]!.id : undefined);
  }
  function closeInsert() { insertForm?.dispose(); insertForm = undefined; insertStale = false; insertSubmitted = false; }
  function insertPosition(): ScorePosition | undefined {
    const annotation = selectedTarget()?.position;
    if (annotation) return { ...annotation, staff: annotation.staff ?? 1, voice: annotation.voice ?? '1' };
    if (cursor) return { ...cursor };
    const anchor = selectedAnchor(), note = anchor ? indexed.notes.get(anchor)?.view : undefined;
    return note ? notePosition(indexed, note) : index.parts.length === 1 ? firstWritablePosition(indexed, index.parts[0]!.id) : undefined;
  }
  function insertMeasuresFor(position: ScorePosition) { return indexed.measures.filter(value => value.partId === position.partId); }
  function openInsert() {
    if (busy || readOnly || disposed || historyPending) return;
    const position = insertPosition(); if (!position) return;
    closeContextDrafts(); entering = false; entryIntent++; inputs.length = 0; insertRevision = state.document.revision; insertXml = state.document.xml;
    insertForm = createInsertMeasuresProperties({ position, measures: insertMeasuresFor(position), onSubmit: submitInsert,
      onCancel: () => { closeContextDrafts(); render(); canvas.element.focus({ preventScroll: true }); },
      onReload: () => {
        if (!insertForm) return;
        if (insertSubmitted) { closeContextDrafts(); render(); return; }
        const current = insertPosition(); if (!current || !insertMeasuresFor(current).length) { closeContextDrafts(); render(); return; }
        insertRevision = state.document.revision; insertXml = state.document.xml; insertStale = false; insertForm.reload(current, insertMeasuresFor(current)); insertForm.focus();
      },
    });
    properties.append(insertForm.element); render(); insertForm.focus();
  }
  function submitInsert() {
    if (!insertForm || insertStale || insertRevision !== state.document.revision || insertXml !== state.document.xml || busy || readOnly || disposed || historyPending) return;
    const submitted = insertForm, command = submitted.command(); if (!command) return;
    const generation = submitted.generation(), intent = contextIntent, revision = insertRevision, hadFocus = submitted.element.contains(document.activeElement);
    let target: ScorePosition | undefined, targetXml: string | undefined, restoreFocus = false;
    insertSubmitted = true;
    void run(async () => {
      const next = await options.actions.edit([command], revision);
      const owned = !disposed && !readOnly && contextIntent === intent && insertForm === submitted && submitted.generation() === generation && !!activeOperation && !activeOperation.invalidated;
      if (!owned) return { document: next.document, canUndo: next.canUndo, canRedo: next.canRedo };
      if (next.edit?.cursor && (next.document.revision === state.document.revision || next.document.revision === revision + 1)) {
        restoreFocus = hadFocus && (submitted.element.contains(document.activeElement) || document.activeElement === document.body);
        target = next.edit.cursor; targetXml = next.document.xml; closeInsert();
      }
      return next;
    }).then(async accepted => {
      if (!accepted || !target || !restoreFocus || disposed || readOnly || contextIntent !== intent) return;
      await work;
      if (disposed || readOnly || contextIntent !== intent || state.document.revision !== revision + 1 || state.document.xml !== targetXml || document.activeElement !== document.body) return;
      canvas.revealPosition?.(target); canvas.element.focus({ preventScroll: true });
    });
  }
  function openDeletePart() {
    if (busy || readOnly || disposed || historyPending || index.parts.length < 2) return;
    const selected = referencePart(); closeContextDrafts(); entering = false; entryIntent++; inputs.length = 0; deletePartRevision = state.document.revision;
    deletePartForm = createDeletePartProperties({ parts: index.parts, ...(selected && index.parts.some(part => part.id === selected) ? { selected } : {}), onSubmit: submitDeletePart,
      onCancel: () => { closeContextDrafts(); render(); canvas.element.focus({ preventScroll: true }); },
      onReload: () => {
        if (!deletePartForm) return;
        const target = deletePartForm.target();
        if (index.parts.length < 2 || !index.parts.some(part => part.id === target)) { closeContextDrafts(); render(); return; }
        deletePartRevision = state.document.revision; deletePartStale = false; deletePartForm.reload(index.parts); deletePartForm.focus();
      },
    });
    properties.append(deletePartForm.element); render(); deletePartForm.focus();
  }
  function submitDeletePart() {
    if (!deletePartForm || deletePartStale || deletePartRevision !== state.document.revision || busy || readOnly || disposed || historyPending) return;
    const submitted = deletePartForm, partId = submitted.target();
    if (index.parts.length < 2 || !index.parts.some(part => part.id === partId)) return;
    const generation = submitted.generation(), intent = contextIntent, revision = deletePartRevision, hadFocus = submitted.element.contains(document.activeElement);
    let closed = false;
    void run(async () => {
      const next = await options.actions.edit([{ type: 'delete-part', partId }], revision);
      const owned = !disposed && !readOnly && contextIntent === intent && deletePartForm === submitted && submitted.generation() === generation && !activeOperation?.invalidated;
      if (!owned) return { document: next.document, canUndo: next.canUndo, canRedo: next.canRedo };
      if ((next.document.revision === state.document.revision || next.document.revision === revision + 1) && !indexMusicXml(parseMusicXml(next.document.xml)).view.parts.some(part => part.id === partId)) { closed = true; closeDeletePart(); }
      return next;
    }).then(accepted => { if (accepted && closed && !disposed && !readOnly && contextIntent === intent && hadFocus && document.activeElement === document.body) canvas.element.focus({ preventScroll: true }); });
  }
  function openAddPart() {
    if (busy || readOnly || disposed || historyPending || !index.parts.length) return;
    const selected = referencePart(); closeContextDrafts(); entering = false; entryIntent++; inputs.length = 0; addPartRevision = state.document.revision;
    addPartForm = createAddPartProperties({ parts: index.parts, ...(selected ? { selected } : {}), onSubmit: submitAddPart,
      onCancel: () => { closeAddPart(); render(); canvas.element.focus({ preventScroll: true }); },
      onReload: () => { if (!addPartForm) return; const id = addPartForm.id; if (index.parts.some(part => part.id === id)) { closeAddPart(); cursor = firstWritablePosition(indexed, id); selection = { kind: 'notes', ids: new Set() }; positionDirty = false; render(); canvas.element.focus({ preventScroll: true }); return; } addPartRevision = state.document.revision; addPartStale = false; addPartForm.reload(index.parts); addPartForm.focus(); },
    });
    properties.append(addPartForm.element); render(); addPartForm.focus();
  }
  function submitAddPart() {
    if (!addPartForm || addPartStale || addPartRevision !== state.document.revision || busy || readOnly || disposed) return;
    const submitted = addPartForm, command = submitted.command(); if (!command.referencePartId || index.parts.some(part => part.id === command.partId)) return;
    const generation = submitted.generation(), revision = addPartRevision, hadFocus = submitted.element.contains(document.activeElement);
    let closedBySubmission = false;
    void run(async () => {
      const next = await options.actions.edit([command], revision);
      if (next.edit && !activeOperation?.invalidated && addPartForm === submitted && submitted.generation() === generation && (next.document.revision === state.document.revision || next.document.revision === revision + 1) && indexMusicXml(parseMusicXml(next.document.xml)).view.parts.some(part => part.id === command.partId)) { closedBySubmission = true; closeAddPart(); }
      return next;
    }).then(accepted => { if (accepted && closedBySubmission && !disposed && !readOnly && !addPartForm && !partForm && !annotationForm && annotationPicker.hidden && !transformDraft && !clipboardForm && hadFocus && document.activeElement === document.body) canvas.element.focus({ preventScroll: true }); });
  }
  function openParts(selected?: string) {
    if (busy || readOnly || historyPending || !index.parts.length) return;
    const target = selected ?? (selection.kind === 'annotation' ? selectedTarget()?.position.partId : (() => {
      const ids = new Set(selectedNotes().map(note => note.partId));
      if (ids.size === 1) return [...ids][0];
      if (ids.size > 1) return undefined;
      return cursor?.partId;
    })()) ?? (index.parts.length === 1 ? index.parts[0]!.id : undefined);
    closeContextDrafts();
    entering = false; entryIntent++; inputs.length = 0; partRevision = state.document.revision;
    partForm = createPartProperties({ parts: index.parts, allowReorder: !fullProject(), ...(target && index.parts.some(part => part.id === target) ? { selected: target } : {}),
      onSubmit: submitParts, onCancel: () => { closeParts(); render(); canvas.element.focus({ preventScroll: true }); },
      onReload: id => { closeParts(); openParts(id && index.parts.some(part => part.id === id) ? id : ''); partForm?.focus(); },
    });
    properties.append(partForm.element); render(); partForm.focus();
  }
  function submitParts() {
    if (!partForm || partStale || partRevision !== state.document.revision || busy || readOnly || disposed) return;
    const edits = partForm.edits(); if (!edits.length) return;
    const submitted = partForm, intent = partIntent, generation = submitted.generation(), revision = partRevision;
    const hadFocus = submitted.element.contains(document.activeElement);
    let closedBySubmission = false;
    void run(async () => {
      const next = await options.actions.edit(edits, revision);
      if (!activeOperation?.invalidated && intent === partIntent && submitted.generation() === generation && (next.document.revision === state.document.revision || next.document.revision === revision + 1)) { closedBySubmission = true; closeParts(); }
      return next;
    }).then(accepted => { if (accepted && closedBySubmission && intent + 1 === partIntent && !disposed && !readOnly && hadFocus && document.activeElement === document.body) canvas.element.focus({ preventScroll: true }); });
  }
  function submitAnnotation(): Promise<boolean> {
    if (!annotationForm || annotationStale || annotationRevision !== state.document.revision || busy || readOnly || disposed) return Promise.resolve(false);
    try {
      const edits = annotationForm.edits(); if (!edits.length) return Promise.resolve(true);
      const intent = annotationIntent, revision = annotationRevision, submitted = annotationForm, hadFieldFocus = annotationForm.element.contains(document.activeElement);
      let owned = false;
      annotationSubmission = { form: submitted, generation: submitted.generation() };
      return run(async () => {
        const next = await options.actions.edit(edits, revision);
        owned = !disposed && !readOnly && intent === annotationIntent && annotationForm === submitted && !activeOperation?.invalidated;
        if (!owned) return { document: next.document, canUndo: next.canUndo, canRedo: next.canRedo };
        if (next.edit && annotationSubmission?.generation === submitted.generation() && (next.document.revision === state.document.revision || next.document.revision === revision + 1)) {
          closeAnnotation();
        }
        return next;
      }).then(accepted => {
        if (!accepted || !owned || disposed || readOnly) return false;
        const first = edits[0];
        if (!annotationStale && !annotationForm && first?.type === 'set-lyric') {
          const lyrics = index.annotations.filter(value => value.kind === 'lyric' && value.noteId === first.noteId && value.verse === first.verse);
          if (lyrics.length === 1) { const notes = selection; openAnnotation('lyric', lyrics[0]); selection = notes; render(); }
        }
        if (hadFieldFocus && document.activeElement === document.body) annotationForm?.focus(); return true;
      }).finally(() => { annotationSubmission = undefined; });
    } catch (reason) { showError(reason); return Promise.resolve(false); }
  }
  function select(hit: ScoreCanvasSelection) {
    if (busy || readOnly || disposed) return;
    if ('tupletId' in hit) {
      const group=tuplets.get(hit.tupletId)?.view;
      if (group) openTuplet(group);
      return;
    }
    if ('annotationIds' in hit) {
      const target = hit.annotationIds.length === 1 ? uniqueTarget(hit.annotationIds[0]!) : undefined;
      if (target) openAnnotation('words', target); else chooseAnnotations(hit.annotationIds);
      return;
    }
    if (!indexed.notes.has(hit.noteId)) return;
    if (pickingEndpoint && annotationForm && !annotationStale) { annotationForm.pick(indexed.notes.get(hit.noteId)!.view); render(); return; }
    closeContextDrafts();
    const selected = new Set(selectedIds()), anchor = selectedAnchor();
    if (hit.range && anchor) {
      const ordered = orderedNotes().map(note => note.id), from = ordered.indexOf(anchor), to = ordered.indexOf(hit.noteId);
      if (!hit.additive) selected.clear();
      if (from >= 0) for (const id of ordered.slice(Math.min(from, to), Math.max(from, to) + 1)) selected.add(id);
      else selected.add(hit.noteId);
    } else {
      if (!hit.additive) selected.clear();
      if (hit.additive && selected.has(hit.noteId)) for (const note of ties.groups.get(hit.noteId)!) selected.delete(note.view.id);
      else selected.add(hit.noteId);
    }
    selection = { kind: 'notes', ids: expandSelection(selected), anchor: hit.range && anchor ? anchor : hit.noteId };
    cursor = notePosition(indexed, indexed.notes.get(hit.noteId)!.view); positionDirty = false;
    durationDirty = false; durationKey = ''; render();
  }
  function capturePosition(): ViewPosition { return { cursor: cursor ? { ...cursor } : undefined, selection: selection.kind !== 'notes' ? { ...selection } : { kind: 'notes', ids: [...selection.ids], anchor: selection.anchor } }; }
  function clearCursorHistory() { cursorHistory.length = 0; cursorFuture.length = 0; historyRevision = state.document.revision; }
  function restorePosition(position: ViewPosition | undefined, openFields = true) {
    cursor = position?.cursor && positionMeasure(indexed, position.cursor) ? { ...position.cursor } : undefined; positionDirty = false;
    if (position) {
      const previous = position.selection;
      selection = (previous.kind === 'annotation' && uniqueTarget(previous.id) || previous.kind==='tuplet' && tuplets.has(previous.id)) ? { ...previous } : previous.kind === 'notes' ? { kind: 'notes', ids: expandSelection(previous.ids), ...(previous.anchor && indexed.notes.has(previous.anchor) ? { anchor: previous.anchor } : {}) } : { kind: 'notes', ids: new Set() };
      if (openFields && selection.kind === 'annotation') openAnnotation('words', uniqueTarget(selection.id));
    } else if (entering) { entering = false; entryIntent++; inputs.length = 0; }
  }
  function run(operation: () => Promise<ScoreWorkspaceUpdate>, intent?: number, historyDirection?: 'undo' | 'redo'): Promise<boolean> {
    if (busy || (historyDirection ? hostReadOnly : readOnly) || disposed || (historyPending && !historyDirection)) return Promise.resolve(false);
    const beforeRevision = state.document.revision, before = capturePosition();
    const tracked = historyRevision === beforeRevision;
    const historyEntry = tracked ? (historyDirection === 'undo' ? cursorHistory : cursorFuture).at(-1) : undefined;
    const active = { revision: beforeRevision, invalidated: false }; activeOperation = active;
    cancelInteractions(); busy = true; error.hidden = true; refreshControls();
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
  function syncSourcePicker() {
    const sources = owner.sources ?? [];
    sourcePicker.hidden = !sources.length;
    if (!sources.some(source => source.id === selectedSource)) selectedSource = undefined;
    if (selectedSource || !owner.occurrences?.length) arrangement.hidden = true;
    sourcePicker.replaceChildren();
    if (sources.length) {
      const all = document.createElement('option'); all.value = ''; all.textContent = t('Full score'); sourcePicker.append(all);
      for (const [index, source] of sources.entries()) {
        const option = document.createElement('option'); option.value = source.id; option.textContent = (index + 1) + ' · ' + (source.title || t('Untitled score')); sourcePicker.append(option);
      }
      sourcePicker.value = selectedSource ?? '';
    }
    readOnly = hostReadOnly || pendingView !== undefined;
  }
  sourcePicker.addEventListener('change', () => {
    if (busy || historyPending) { sourcePicker.value = selectedSource ?? ''; return; }
    closeContextDrafts(); selection = { kind: 'notes', ids: new Set() }; cursor = undefined;
    pendingView = undefined; selectedSource = sourcePicker.value || undefined; update(owner);
  });
  function update(next: ScoreWorkspaceUpdate) {
    if (disposed || next.document.revision < state.document.revision) return;
    if (!next.sourceId) owner = next;
    syncSourcePicker();
    if (selectedSource) {
      if (next.sourceId === selectedSource) { pendingView = undefined; sourceCache = { id: selectedSource, document: next.document }; readOnly = hostReadOnly; }
      if (sourceCache?.id === selectedSource && sourceCache.document.revision === owner.document.revision) {
        next = { ...owner, ...(next.edit ? { edit: next.edit } : {}), document: sourceCache.document };
      } else {
        const id = selectedSource, revision = owner.document.revision;
        if (pendingView?.id === id && pendingView.revision === revision) return;
        if (activeOperation && next.document.revision === activeOperation.revision + 1 && !next.sourceId) return;
        if (!options.actions.sourceView) return;
        const request = { id, revision, task: Promise.resolve() }; pendingView = request; readOnly = true; refreshControls();
        request.task = options.actions.sourceView(id, revision).then(result => {
          if (disposed || pendingView !== request || selectedSource !== id || owner.document.revision !== revision) return;
          pendingView = undefined; update(result);
        }, reason => {
          if (disposed || pendingView !== request) return;
          pendingView = undefined; selectedSource = undefined; update(owner); showError(reason);
        });
        return;
      }
    } else { pendingView = undefined; sourceCache = undefined; }

    const advanced = next.document.revision !== state.document.revision;
    const replaced = !advanced && next.document.xml !== state.document.xml;
    if (advanced || replaced) {
      closeClipboard(); cancelInteractions(); if (!transformSubmitting) closeTransform();
      // State broadcasts can precede the RPC result for this operation.
      const awaitingResult = activeOperation && !replaced && next.document.revision === activeOperation.revision + 1;
      if (!awaitingResult) { if (activeOperation) activeOperation.invalidated = true; clearCursorHistory(); }
    }
    if (next.document.xml !== state.document.xml) { indexed = indexMusicXml(parseMusicXml(next.document.xml)); index = indexed.view; ties = indexScoreTies(indexed.notes.values()); tuplets = markedTuplets(indexed.notes.values()); }
    if (advanced || replaced) { arrangement.hidden = true; closeTuplet(); closeClef(); }
    state = next;
    if (cursor && !index.parts.some(part => part.id === cursor!.partId)) { cursor = undefined; positionDirty = false; }
    if (!activeOperation) historyRevision = state.document.revision;
    if ((advanced || replaced) && !annotationPicker.hidden) { annotationPicker.hidden = true; annotationPicker.replaceChildren(); translatePicker = undefined; annotationPrior = undefined; }
    if ((advanced || replaced) && insertForm) { insertStale = true; insertForm.invalidate(); }
    if ((advanced || replaced) && deletePartForm) { deletePartStale = true; deletePartForm.invalidate(); }
    if ((advanced || replaced) && addPartForm) { addPartStale = true; addPartForm.invalidate(); }
    if ((advanced || replaced) && partForm) { partStale = true; partForm.invalidate(); }
    if ((advanced || replaced) && annotationForm) { annotationStale = true; pickingEndpoint = false; annotationForm.invalidate(); }
    const keepDraft = annotationForm && annotationSubmission?.form === annotationForm && annotationForm.generation() !== annotationSubmission.generation;
    if (next.edit) {
      if (next.edit.tupletSelection && tuplets.has(next.edit.tupletSelection)) {
        closeAnnotation(); selection={kind:'tuplet',id:next.edit.tupletSelection};
      } else if (next.edit.annotationSelection && uniqueTarget(next.edit.annotationSelection)) {
        const same = selection.kind === 'annotation' && selection.id === next.edit.annotationSelection && annotationForm && !annotationStale;
        selection = { kind: 'annotation', id: next.edit.annotationSelection };
        if (!same && !keepDraft) openAnnotation('words', uniqueTarget(next.edit.annotationSelection));
      } else {
        if (!keepDraft) closeAnnotation();
        const anchor = selectedAnchor();
        selection = { kind: 'notes', ids: expandSelection(next.edit.selection), anchor: next.edit.cursor ? next.edit.selection.find(id => indexed.notes.has(id)) : anchor && next.edit.selection.includes(anchor) ? anchor : next.edit.selection.find(id => indexed.notes.has(id)) };
      }
    } else if (selection.kind === 'notes') selection = { kind: 'notes', ids: expandSelection(selection.ids), ...(selection.anchor && indexed.notes.has(selection.anchor) ? { anchor: selection.anchor } : {}) };
    else if (selection.kind==='annotation' ? !uniqueTarget(selection.id) : !tuplets.has(selection.id)) { selection = { kind: 'notes', ids: new Set() }; }
    if (next.edit?.cursor) { cursor = { ...next.edit.cursor }; positionDirty = false; }
    render();
  }
  function chosenPitch(): WrittenPitch {
    return { step: pitch.value as WrittenPitch['step'], alter: Number(accidental.value), octave: Number(octave.value) };
  }
  function chosenInput(): ScoreNoteInput {
    return inputMode.value === 'tab' ? { kind: 'tab', string: Number(string.value), fret: Number(fret.value) } : { kind: 'pitched', pitch: chosenPitch() };
  }
  function noteInputFields() {
    return inputMode.value === 'tab' ? [string, fret] : [pitch, accidental, octave];
  }
  function validInput() { return noteInputFields().every(control => control.reportValidity()); }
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
  function edit(edits: ScoreOwnerEdit[], committedDraft?: 'pitch' | 'duration' | 'properties') {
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
    closeContextDrafts(); entering = value; entryIntent++; inputs.length = 0;
    if (entering) {
      if (selection.kind==='tuplet') selection={kind:'notes',ids:new Set()};
      cursor ??= inputPosition();
      if (!noteValue.value) { noteValue.value = 'quarter'; dots.value = '0'; }
      if (!octave.value) octave.value = '4';
      if (!fret.value) fret.value = '0';
      positionDirty = false;
    }
    render();
  }
  function entryControls(): ScoreEntryControls | undefined {
    if (!entering || hasContextDraft() || busy || draining || historyPending || readOnly || disposed || !noteValue.value) return;
    if (!dots.checkValidity() || !enteringRest && !noteInputFields().every(control => control.checkValidity())) return;
    return {
      snap: durationBeats({ value: noteValue.value as WrittenDuration['value'], dots: 0 }).div(2 ** Number(dots.value)).toFraction(),
      input: enteringRest ? { kind: 'rest' } : chosenInput(),
      voiceAt: target => inputVoice(index, target, cursor),
    };
  }
  function syncEntryPosition(position: ScorePosition, input: ScoreNoteInput | undefined) {
    cursor = position;
    positionDirty = false;
    refreshControls();
    if (input?.string !== undefined) {
      string.value = String(input.string);
      const context = positionContext(indexed, position)!;
      const value = input.kind === 'tab' ? input.fret : noteInputSoundingPitch(context, input) - context.tuning![input.string - 1]!;
      fret.value = String(value);
    }
  }
  function enterAt(target: ScoreEntryTarget) {
    const controls = entryControls();
    if (!controls) return;
    const duration = chosenDuration();
    if (!duration) return;
    const position: ScorePosition = {
      partId: target.partId, staff: target.staff, measureIndex: target.measureIndex, offset: target.offset,
      voice: controls.voiceAt(target),
    };
    const context = positionContext(indexed, position);
    if (!context || position.staff > context.staffCount) return;
    const input: ScoreNoteInput | undefined = target.kind === 'rest' ? undefined : target.kind === 'tab'
      ? { kind: 'tab', string: target.string, fret: target.fret }
      : { kind: 'pitched', pitch: target.pitch, ...(target.string === undefined ? {} : { string: target.string }) };
    if (input) preferredMode = input.kind;
    if (input?.kind === 'pitched') {
      pitch.value = input.pitch.step;
      accidental.value = String(input.pitch.alter ?? 0);
      octave.value = String(input.pitch.octave);
    }
    const at = positionMeasure(indexed, position)!.start.add(position.offset);
    const sounding = index.notes.filter(note => !note.grace && note.kind !== 'rest' && note.partId === position.partId && note.staff === position.staff && note.voice === position.voice && new Fraction(note.at).equals(at));
    const existing = sounding[0];
    const same = input && sounding.find(note => input.kind === 'tab' ? note.tab?.string === input.string && note.tab.fret === input.fret
      : note.pitch?.step === input.pitch.step && note.pitch.octave === input.pitch.octave && (note.pitch.alter ?? 0) === (input.pitch.alter ?? 0)
        && (input.string === undefined || note.tab?.string === input.string));
    if (same) {
      selection = { kind: 'notes', ids: expandSelection([same.id]), anchor: same.id };
      syncEntryPosition(position, input);
      render();
      return;
    }
    const previousDuration = existing && selectionDuration(ties, [existing]);
    const command: ScoreEdit = input && existing && previousDuration?.value === duration.value && previousDuration.dots === duration.dots && sustainStart(ties, existing).equals(at)
      ? { type: 'add-chord-note', noteId: existing.id, input }
      : { type: 'insert-event', position, duration, content: input ? { kind: 'chord', notes: [input] } : { kind: 'rest' } };
    const intent = entryIntent;
    canvas.element.focus({ preventScroll: true });
    void run(async () => {
      const next = await options.actions.edit([command], state.document.revision);
      if (intent === entryIntent) {
        syncEntryPosition(position, input);
      }
      return next;
    }, intent);
  }
  function closeClef() {
    clefDraft?.dispose();
    clefDraft = undefined;
  }
  function openClef(target: { partId: string; staff: number }) {
    if (busy || historyPending || readOnly || disposed) return;
    closeContextDrafts();
    entering = false;
    entryIntent++;
    inputs.length = 0;
    const initial = indexed.measures.find(measure => measure.partId === target.partId);
    const revision = state.document.revision;
    const form = createClefProperties({
      current: readClefNotation(initialClef(initial, target.staff)),
      labels: { t, field, button },
      onCancel() {
        closeClef();
        render();
        canvas.element.focus({ preventScroll: true });
      },
      onSubmit(clef) {
        if (clefDraft !== form || state.document.revision !== revision) return;
        canvas.element.focus({ preventScroll: true });
        void run(() => options.actions.edit([{ type: 'set-clef', ...target, clef }], revision))
          .then(accepted => {
            if (!accepted || disposed) return;
            if (clefDraft === form) closeClef();
            render();
          });
      },
    });
    clefDraft = form;
    propertyRow.append(form.element);
    render();
    form.focus();
  }
  function enqueue(rest = enteringRest) {
    if (!entering || hasContextDraft() || readOnly || disposed || historyPending || (busy && !inserting)) return;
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
  const deleteSelection = () => {
    const target = selectedTarget();
    const section = target && projectSection(target.id);
    if (section) edit([{type:'remove-section',sectionId:section.id}]);
    else if (target) edit([!('kind' in target) ? { type: 'delete-direction', directionId: target.id } : target.kind === 'endpoint' ? { type: 'delete-annotation-endpoint', endpointId: target.id } : { type: 'delete-annotation', annotationId: target.id }]);
    else edit(selectedNotes().filter(note => note.kind !== 'rest').map(note => ({ type: 'delete-note', noteId: note.id })));
  };
  let clipboardIntent = 0, clipboardForm: HTMLElement | undefined, clipboardFeedback = '', clipboardFeedbackTimer: ReturnType<typeof setTimeout> | undefined;
  function closeClipboard() { clipboardIntent++; clipboardForm?.remove(); clipboardForm = undefined; }
  async function whenIdle() { await pendingView?.task; let pending, action, entry, traversal; do { pending = work; action = mutation; entry = draining; traversal = historyPending; await traversal; await entry; await action; await pending; } while (pending !== work || action !== mutation || entry !== draining || traversal !== historyPending); }
  function pasteFocus(origin: HTMLElement | undefined) {
    const focused = document.activeElement;
    let eligible = document.hasFocus() && Boolean(focused && (canvas.element.contains(focused) || editMenu.element.contains(focused) || origin?.contains(focused)));
    const moved = (event: FocusEvent) => { if (event.target !== document.body && event.target !== focused && !(event.target instanceof Node && canvas.element.contains(event.target))) eligible = false; };
    const blurred = () => { eligible = false; };
    document.addEventListener('focusin', moved); window.addEventListener('blur', blurred);
    const dispose = () => { document.removeEventListener('focusin', moved); window.removeEventListener('blur', blurred); };
    return {
      dispose,
      restore(revision: number, anchor: string) {
        void (async () => {
          await whenIdle();
          const active = document.activeElement;
          if (eligible && !disposed && !readOnly && document.hasFocus() && state.document.revision === revision && selectedAnchor() === anchor &&
              (active === document.body || active === focused || Boolean(active && canvas.element.contains(active)))) canvas.focusNote?.(anchor);
        })().finally(dispose);
      },
    };
  }
  async function commitPaste(operation: () => Promise<ScoreWorkspaceUpdate>, focus: ReturnType<typeof pasteFocus>) {
    let result: ScoreWorkspaceUpdate | undefined;
    const accepted = await run(async () => { result = await operation(); return result; });
    const anchor = selectedAnchor();
    if (accepted && result?.edit && anchor && result.edit.selection.includes(anchor) && state.document.revision === result.document.revision) focus.restore(result.document.revision, anchor);
    else focus.dispose();
  }
  async function copyOrCut(cut: boolean) {
    const clipboard = options.actions.clipboard, anchor = selectedAnchor();
    if (!clipboard || !anchor || busy || readOnly || disposed || historyPending) return;
    const ticket = { revision: state.document.revision, noteIds: [...selectedIds()], anchorNoteId: anchor };
    const intent = ++clipboardIntent;
    if (cut) {
      await run(async () => {
        await clipboard.write(ticket);
        if (state.document.revision !== ticket.revision) throw new Error('Copied, but the score changed before it could be cut.');
        if (disposed || readOnly || intent !== clipboardIntent) throw new Error('Copied, but the score was not cut.');
        return clipboard.cut(ticket);
      });
    } else {
      busy = true; error.hidden = true; refreshControls();
      const task = (async () => { try { await clipboard.write(ticket); if (!disposed && intent === clipboardIntent) { clipboardFeedback = 'Copied'; clearTimeout(clipboardFeedbackTimer); clipboardFeedbackTimer = setTimeout(() => { clipboardFeedback = ''; if (!disposed) refreshControls(); }, 1800); } } catch (reason) { if (!disposed && intent === clipboardIntent) showError(reason); } finally { if (!disposed) { busy = false; render(); } } })();
      work = task; await task;
    }
  }
  function acceptPaste(read: Promise<string | undefined>) {
    const clipboard = options.actions.clipboard;
    if (!clipboard || busy || readOnly || disposed || historyPending) return;
    closeContextDrafts();
    const intent = ++clipboardIntent, revision = state.document.revision, destination = cursor ? { ...cursor } : undefined, focus = pasteFocus(undefined);
    let submitted = false;
    busy = true; refreshControls();
    const task = (async () => {
      try {
        const text = await read;
        if (!text || !isScoreClipboard(text) || disposed || readOnly || intent !== clipboardIntent || state.document.revision !== revision) return;
        if (!destination) { busy = false; showClipboardForm(text, revision, undefined); return; }
        const summary = await clipboard.inspect(text, destination, revision);
        if (disposed || readOnly || intent !== clipboardIntent || state.document.revision !== revision) return;
        busy = false; refreshControls();
        if (summary.lanes.length === 1 && summary.lanes[0]!.instrumentRequired === false) { submitted = true; await commitPaste(() => clipboard.paste(text, destination, revision), focus); return; }
        showClipboardForm(text, revision, destination, summary);
      } catch (reason) { if (!disposed && intent === clipboardIntent) showError(reason); }
      finally { if (!submitted) focus.dispose(); if (!disposed) { busy = false; render(); } }
    })(); work = task;
  }
  function showClipboardForm(text: string, revision: number, initial?: ScorePosition, inspection?: ScoreClipboardInspection) {
    closeContextDrafts(); const intent = clipboardIntent, clipboard = options.actions.clipboard!;
    const form = document.createElement('div'); clipboardForm = form; form.className = 'score-transform-properties';
    const group = document.createElement('div'); group.className = 'score-property-group'; form.append(group);
    const fieldInput = <T extends HTMLInputElement | HTMLSelectElement>(label: string, node: T, container = group) => { const labelNode = field(label, node); container.append(labelNode); return node; };
    const targetPart = document.createElement('select'); targetPart.required = true; targetPart.name = 'paste-part';
    const blank = document.createElement('option'); blank.value = ''; blank.textContent = t('Choose a part'); targetPart.append(blank);
    for (const value of index.parts) { const option = document.createElement('option'); option.value = value.id; option.textContent = scorePartLabel(index.parts, value.id); targetPart.append(option); }
    targetPart.value = initial?.partId ?? ''; fieldInput('Part', targetPart);
    const number = (name: string, value: string, label: string, type = 'text') => { const node = document.createElement('input'); node.name = name; node.type = type; node.required = true; node.value = value; return fieldInput(label, node); };
    const measureInput = number('paste-measure', initial ? String(initial.measureIndex + 1) : '', 'Measure', 'number'); measureInput.min = '1'; measureInput.step = '1';
    const beatInput = number('paste-beat', initial ? new Fraction(initial.offset).mul(positionBeatType(indexed, initial) ?? 4).div(4).add(1).toFraction() : '', 'Beat');
    const voiceInput = number('paste-voice', initial?.voice ?? '', 'Voice');
    const staffInput = number('paste-staff', initial ? String(initial.staff) : '', 'Staff', 'number'); staffInput.min = '1'; staffInput.step = '1';
    const rows = document.createElement('div'); form.append(rows);
    const submit = button('Apply'), cancel = button('Cancel'); group.append(submit, cancel); properties.append(form);
    let summary = inspection, draftVersion = 0;
    function target(): ScorePosition { const base = { partId: targetPart.value, measureIndex: Number(measureInput.value) - 1, offset: '0', voice: voiceInput.value.trim(), staff: Number(staffInput.value) }; return { ...base, offset: new Fraction(beatInput.value).sub(1).mul(4).div(positionBeatType(indexed, base) ?? 4).toFraction() }; }
    function renderRows(previous: ClipboardLaneMapping[] = []) {
      rows.replaceChildren();
      for (const lane of summary?.lanes ?? []) {
        const saved = previous.find(item => item.lane === lane.id)?.to;
        const row = document.createElement('div'); row.className = 'score-property-group'; row.dataset.lane = lane.id; rows.append(row);
        const label = document.createElement('output'); label.textContent = `${lane.partName} · ${t('Voice')} ${lane.voice} · ${t('Staff')} ${lane.staff}`; row.append(label);
        const partSelect = document.createElement('select'); partSelect.name = 'lane-part'; partSelect.required = true; partSelect.append(blank.cloneNode(true));
        for (const item of index.parts) { const option = document.createElement('option'); option.value = item.id; option.textContent = scorePartLabel(index.parts, item.id); partSelect.append(option); }
        partSelect.value = saved?.partId ?? (lane.id === summary?.anchorLane ? targetPart.value : ''); fieldInput('Part', partSelect, row);
        const voice = document.createElement('input'); voice.name = 'lane-voice'; voice.required = true; voice.value = saved?.voice ?? (lane.id === summary?.anchorLane ? voiceInput.value : ''); fieldInput('Voice', voice, row);
        const staff = document.createElement('input'); staff.name = 'lane-staff'; staff.type = 'number'; staff.min = '1'; staff.required = true; staff.value = saved ? String(saved.staff) : lane.id === summary?.anchorLane ? staffInput.value : ''; fieldInput('Staff', staff, row);
        if (lane.id === summary?.anchorLane) { partSelect.disabled = true; voice.disabled = true; staff.disabled = true; }
        const instrument = document.createElement('select'); instrument.name = 'lane-instrument'; instrument.required = true;
        const empty = document.createElement('option'); empty.value = ''; empty.textContent = t('Choose an instrument'); instrument.append(empty);
        const root = indexed.measures[0]?.element.ownerDocument?.documentElement;
        const declaration = root ? childElements(child(root, 'part-list')!, 'score-part').find(item => item.getAttribute('id') === partSelect.value) : undefined;
        for (const item of declaration ? childElements(declaration, 'score-instrument') : []) { const option = document.createElement('option'); option.value = item.getAttribute('id') ?? ''; option.textContent = childText(item, 'instrument-name') || option.value; instrument.append(option); }
        instrument.value = saved?.instrumentId ?? '';
        const instrumentField = field('Instrument', instrument); instrumentField.hidden = lane.instrumentRequired !== true; row.append(instrumentField);
        partSelect.addEventListener('change', () => { instrument.value = ''; instrumentField.hidden = true; });
      }
    }
    function lanes(): ClipboardLaneMapping[] { return [...rows.querySelectorAll<HTMLElement>('[data-lane]')].map(row => { const get = (name: string) => row.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)!; const instrument = get('lane-instrument'); return { lane: row.dataset.lane!, to: { partId: get('lane-part').value, voice: get('lane-voice').value.trim(), staff: Number(get('lane-staff').value), ...(!instrument.closest('label')!.hidden && instrument.value ? { instrumentId: instrument.value } : {}) } }; }); }
    renderRows();
    for (const control of [targetPart, voiceInput, staffInput]) control.addEventListener('input', () => {
      const row = [...rows.querySelectorAll<HTMLElement>('[data-lane]')].find(value => value.dataset.lane === summary?.anchorLane);
      if (!row) return;
      const name = control === targetPart ? 'lane-part' : control === voiceInput ? 'lane-voice' : 'lane-staff';
      row.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)!.value = control.value;
      if (control === targetPart) { const instrument = row.querySelector<HTMLSelectElement>('[name="lane-instrument"]')!; instrument.value = ''; instrument.closest('label')!.hidden = true; }
    });
    form.addEventListener('input', () => { draftVersion++; }); form.addEventListener('change', () => { draftVersion++; });
    cancel.addEventListener('click', () => { closeClipboard(); render(); });
    submit.addEventListener('click', () => { void (async () => {
      const focus = pasteFocus(form); let submitted = false;
      try {
        if (![targetPart, measureInput, beatInput, voiceInput, staffInput].every(node => node.reportValidity())) return;
        const where = target(), draft = lanes().filter(lane => lane.to.partId && lane.to.voice && lane.to.staff > 0), version = draftVersion;
        const next = await clipboard.inspect(text, where, revision, draft.length ? draft : undefined);
        if (disposed || intent !== clipboardIntent || revision !== state.document.revision || version !== draftVersion) return;
        if (!summary || next.lanes.some(lane => lane.instrumentRequired === true && !draft.find(value => value.lane === lane.id)?.to.instrumentId) || draft.length !== next.lanes.length) {
          summary = next; renderRows(draft); return;
        }
        closeClipboard(); submitted = true; await commitPaste(() => clipboard.paste(text, where, revision, draft), focus);
      } catch (reason) { showError(reason); }
      finally { if (!submitted) focus.dispose(); }
    })(); });
    render(); targetPart.focus();
  }
  cutClipboard.addEventListener('click', event => { if (event.isTrusted) void copyOrCut(true); });
  copyClipboard.addEventListener('click', event => { if (event.isTrusted) void copyOrCut(false); });
  pasteClipboard.addEventListener('click', event => { if (event.isTrusted && options.actions.clipboard) acceptPaste(options.actions.clipboard.read()); });
  for (const type of ['copy', 'cut', 'paste'] as const) element.addEventListener(type, event => {
    if (fullProject() || !event.isTrusted || event.defaultPrevented || !(event.target instanceof Node) || !canvas.element.contains(event.target) || (event.target instanceof HTMLElement && event.target.isContentEditable)) return;
    if (type === 'paste') { const text = event.clipboardData?.getData('text/plain') ?? ''; if (!isScoreClipboard(text)) return; event.preventDefault(); acceptPaste(Promise.resolve(text)); }
    else { event.preventDefault(); void copyOrCut(type === 'cut'); }
  });
  insertMeasuresButton.addEventListener('click', openInsert);
  function openTuplet(group?: ScoreTupletGroup) {
    const target=inputPosition(); if ((!target && !group) || busy || readOnly) return;
    const unit=group?.unit ?? (entering ? chosenDuration() : undefined) ?? {value:'eighth',dots:0} as const;
    closeContextDrafts(); entering=false; entryIntent++; inputs.length=0;
    if (group) selection={kind:'tuplet',id:group.id};
    const initial={actual:group?.actual??3,normal:group?.normal??2,unit};
    const changeTuplet = (change:ScoreTupletEdit['change']) => {
      if (group) edit([{type:'edit-tuplet',tupletId:group.id,change}]);
    };
    tupletDraft=createTupletProperties(initial,{t,field,button}, async value => {
      if (group) { changeTuplet({kind:'ratio',actual:value.actual,normal:value.normal}); return; }
      if (await run(async () => await options.actions.edit([{type:'create-tuplet',position:target!,...value}],state.document.revision))) {
        noteValue.value=value.unit.value; dots.value=String(value.unit.dots); toggleEntry(true); canvas.element.focus({preventScroll:true});
      }
    },() => { closeTuplet(); render(); canvas.element.focus({preventScroll:true}); },
    group && {bracket:group.bracket,canReshape:group.canReshape,edit:changeTuplet});
    propertyRow.append(tupletDraft.element); render(); tupletDraft.focus();
  }
  createTuplet.addEventListener('click', () => openTuplet());
  editTuplet.addEventListener('click', () => { const group=selectedTuplet(); if (group) openTuplet(group); });
  function selectedOccurrence() { return owner.occurrences?.find(item => item.id === occurrence.value); }
  function updateWindowSummary() {
    const item = selectedOccurrence();
    windowSummary.textContent = item?.sourceStart !== undefined && item.sourceEnd !== undefined
      ? t('Source range · {start}–{end}', { start:item.sourceStart, end:item.sourceEnd }) : t('Source range');
  }
  function chooseOccurrence() {
    const item = selectedOccurrence();
    startBeat.value = item?.at ?? '0';
    sourceStart.value = item?.sourceStart ?? ''; sourceEnd.value = item?.sourceEnd ?? '';
    windowRange.open = false; updateWindowSummary();
    playSummary.hidden = !item?.playLength;
    playSummary.textContent = item?.playLength ? item.repeatFrom
      ? t('Loop from {start} · {length} project beats', { start:item.repeatFrom, length:item.playLength })
      : t('Duration · {length} project beats', { length:item.playLength }) : '';
    applyWindow.hidden = !item; clearWindow.hidden = item?.sourceStart === undefined;
    separate.checked = false; separateField.hidden = !item;
    moveOccurrence.hidden = removeOccurrence.hidden = !item;
    removeOccurrence.disabled = (owner.occurrences?.length ?? 0) < 2;
  }
  arrange.addEventListener('click', () => {
    closeContextDrafts(); entering = false; entryIntent++; inputs.length = 0; occurrence.replaceChildren();
    for (const [i, source] of (owner.sources ?? []).entries()) {
      const items = owner.occurrences?.filter(item => item.sourceId === source.id) ?? [];
      const title = source.title || t('Untitled score');
      for (const [copy, item] of items.entries()) {
        const option = document.createElement('option'); option.value = item.id;
        const number = items.length > 1 ? (i + 1) + '.' + (copy + 1) : String(i + 1);
        option.textContent = t('Beat {beat} · {source}', { source: number + ' · ' + title, beat: item.at }); occurrence.append(option);
      }
      if (!items.length) {
        const option = document.createElement('option'); option.value = 'source:' + source.id; option.textContent = title; occurrence.append(option);
      }
    }
    chooseOccurrence(); arrangement.hidden = false; refreshControls(); occurrence.focus();
  });
  occurrence.addEventListener('change', chooseOccurrence);
  function dismissArrangement() {
    arrangement.hidden = true; refreshControls(); editMenu.button.focus();
  }
  closeArrangement.addEventListener('click', dismissArrangement);
  arrangement.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !isImeKeyboardEvent(event)) { event.preventDefault(); event.stopPropagation(); dismissArrangement(); }
  });
  moveOccurrence.addEventListener('click', () => { const item = selectedOccurrence(); if (item) edit([{ type: 'move-occurrence', occurrenceId: item.id, at: startBeat.value.trim() }]); });
  windowControls.addEventListener('submit', event => {
    event.preventDefault();
    const item = selectedOccurrence(), start = sourceStart.value.trim(), end = sourceEnd.value.trim();
    if (item) edit([{ type:'set-occurrence-window', occurrenceId:item.id, sourceStart:start || null, sourceEnd:end || null }]);
  });
  clearWindow.addEventListener('click', () => {
    const item = selectedOccurrence();
    if (item) edit([{ type:'set-occurrence-window', occurrenceId:item.id, sourceStart:null, sourceEnd:null }]);
  });
  placeOccurrence.addEventListener('click', () => {
    const item = selectedOccurrence();
    const start = sourceStart.value.trim(), end = sourceEnd.value.trim();
    const sameWindow = item && start === item.sourceStart && end === item.sourceEnd;
    edit([{ type: 'place-occurrence', sourceId: item?.sourceId ?? occurrence.value.slice(7), at: startBeat.value.trim(),
      ...(start ? { sourceStart:start } : {}), ...(end ? { sourceEnd:end } : {}),
      ...(item?.sourcePadding && start && end ? {sourcePadding:item.sourcePadding} : {}),
      ...(sameWindow && item.playLength ? { playLength: item.playLength } : {}), ...(sameWindow && item.repeatFrom ? { repeatFrom: item.repeatFrom } : {}),
      ...(item && !separate.checked ? { laneId: item.laneId ?? item.id } : {}) }]);
  });
  removeOccurrence.addEventListener('click', () => { const item = selectedOccurrence(); if (item) edit([{ type: 'remove-occurrence', occurrenceId: item.id }]); });
  partsButton.addEventListener('click', () => openParts());
  addPartButton.addEventListener('click', openAddPart);
  deletePartButton.addEventListener('click', openDeletePart);
  move.addEventListener('click', () => openTransform('move')); copy.addEventListener('click', () => openTransform('copy'));
  addAnnotation.addEventListener('click', () => { openAnnotation(); annotationForm?.focus(); });
  chooseAnnotation.addEventListener('click', () => chooseAnnotations());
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
    if (historyPending || hostReadOnly || disposed) return;
    const prior = transformDraft?.prior; closeContextDrafts(); if (prior) { restorePosition(prior, false); canvas.focusNote?.(prior.selection.kind === 'notes' ? prior.selection.anchor : undefined); } inputs.length = 0;
    historyPending = (async () => {
      await draining; await mutation; await pendingView?.task;
      if (disposed || hostReadOnly || !(direction === 'undo' ? state.canUndo : state.canRedo)) return;
      await run(() => options.actions.history(direction, state.document.revision), undefined, direction);
    })().finally(() => { historyPending = undefined; if (!disposed) refreshControls(); });
    refreshControls();
  }
  inputMode.addEventListener('change', () => { preferredMode = inputMode.value as ScoreNoteInput['kind']; refreshControls(); });
  function submitInput() {
    if (insertForm) { submitInsert(); return; }
    if (deletePartForm) { submitDeletePart(); return; }
    if (addPartForm) { submitAddPart(); return; }
    if (partForm) { submitParts(); return; }
    if (transformDraft) { submitTransform(); return; }
    if (annotationForm) { submitAnnotation(); return; }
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
  restInput.addEventListener('click', () => { enteringRest = !enteringRest; refreshControls(); });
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
    if (event.key === 'Escape' && !isImeKeyboardEvent(event)
      && (clefDraft || tupletDraft || partForm || addPartForm || deletePartForm || insertForm || dragTicket || transformDraft || clipboardForm)) {
      event.preventDefault();
      event.stopPropagation();
      if (clefDraft || tupletDraft) {
        if (clefDraft) closeClef();
        else closeTuplet();
        canvas.element.focus({ preventScroll: true });
      } else if (partForm || addPartForm || deletePartForm || insertForm) {
        if (insertForm || deletePartForm) closeContextDrafts();
        else if (partForm) closeParts();
        else closeAddPart();
        canvas.element.focus({ preventScroll: true });
      } else if (dragTicket) {
        cancelInteractions();
      } else if (clipboardForm) {
        closeClipboard();
      } else {
        closeTransform(true);
      }
      render();
      return;
    }
    if (!entering || isImeKeyboardEvent(event) || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    const onCanvas = event.target instanceof Node && canvas.element.contains(event.target);
    if (onCanvas && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); toggleEntry(false); return; }
    if (event.target instanceof Element && event.target.closest('[data-clef-part-id]')) return;
    if (event.key === 'Enter' && (onCanvas || (event.target instanceof HTMLInputElement && pitchControls.includes(event.target)))) { event.preventDefault(); event.stopPropagation(); submitInput(); }
  }, true);
  element.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLElement && event.target.isContentEditable || isImeKeyboardEvent(event)) return;
    const modifier = event.metaKey || event.ctrlKey;
    if (modifier && event.key.toLowerCase() === 'z') {
      event.preventDefault(); const direction = event.shiftKey ? 'redo' : 'undo';
      history(direction);
      return;
    }
    if (!(event.target instanceof Node) || !canvas.element.contains(event.target)) return;
    if (!fullProject() && event.isTrusted && modifier && !event.altKey && !event.shiftKey && options.actions.clipboard && ['x', 'c', 'v'].includes(event.key.toLowerCase())) {
      event.preventDefault();
      if (busy || readOnly || disposed || historyPending) return;
      if (event.key.toLowerCase() === 'v') acceptPaste(options.actions.clipboard.read());
      else void copyOrCut(event.key.toLowerCase() === 'x');
      return;
    }
    if (!modifier && !event.altKey && event.key.toLowerCase() === 'n') { event.preventDefault(); toggleEntry(); return; }
    if (entering && !modifier && !event.altKey && /^[a-g]$/iu.test(event.key) && inputMode.value === 'pitched') {
      event.preventDefault(); pitch.value = event.key.toUpperCase(); inputDirty = true; inputDraftGeneration++; enqueue(); return;
    }
    if (busy || readOnly || disposed) return;
    if (modifier && event.key.toLowerCase() === 'a') {
      event.preventDefault(); closeContextDrafts(); selection = { kind: 'notes', ids: new Set(orderedNotes().map(note => note.id)) }; render();
    } else if (transformDraft) return;
    else if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); deleteSelection(); }
    else if (event.key === 'Escape') { if (annotationForm || !annotationPicker.hidden) closeAnnotation(true); else selection = { kind: 'notes', ids: new Set() }; render(); }
    else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const offset = (event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 12 : 1);
      try { edit(selectedNotes().filter(note => note.pitch).map(note => ({ type: 'set-pitch', noteId: note.id, pitch: midiToPitch(pitchToMidi(note.pitch!) + offset) }))); }
      catch (reason) { showError(reason); }
    }
  });
  syncSourcePicker(); render();
  return {
    get sourceId() { return selectedSource; },
    element, update, showError, clearError,
    cancelDraft() { const transformPrior = transformDraft?.prior, prior = transformPrior ?? annotationPrior; closeContextDrafts(); if (prior) restorePosition(prior, false); if (transformPrior) canvas.focusNote?.(transformPrior.selection.kind === 'notes' ? transformPrior.selection.anchor : undefined); render(); },
    setReadOnly(value: boolean) { hostReadOnly = value; readOnly = value || !!pendingView; if (value) { closeContextDrafts(); inputs.length = 0; render(); } else refreshControls(); },
    whenIdle,
    selection: () => [...selectedIds()],
    translate() {
      for (const node of element.querySelectorAll<HTMLElement>('[data-label]')) node.textContent = t(node.dataset.label!);
      syncSourcePicker(); sourcePicker.setAttribute('aria-label', t('Score source'));
      editMenu.translate(); clefDraft?.translate(); transformDraft?.form.translate(); annotationForm?.translate(); partForm?.translate(); addPartForm?.translate(); deletePartForm?.translate(); insertForm?.translate(); translatePicker?.();
      for (const node of [undo, redo]) { node.setAttribute('aria-label', t(node.dataset.iconLabel!)); node.title = t(node.dataset.iconLabel!); }
      for (const node of element.querySelectorAll<HTMLElement>('[data-title]')) node.title = t(node.dataset.title!);
      render();
    },
    dispose() { disposed = true; clearTimeout(clipboardFeedbackTimer); closeContextDrafts(); editMenu.dispose(); inputs.length = 0; entryIntent++; canvas.dispose(); element.remove(); },
  };
}
