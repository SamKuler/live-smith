import { createPassagePreview } from './passage-preview.js';
import type { PassagePreviewMode, PassagePreviewContent } from '../../../score/passage-preview.js';
import { createMidiControlDialog } from './midi-control-dialog.js';
import type { ScoreMidiControlInspection, ScoreMidiControlQuery, ScoreMidiControlScope } from '../../../score/midi-control-types.js';
import { createVoiceExchangeProperties } from './voice-exchange-properties.js';
import type { ScoreDistribution, ScoreVoiceExchange } from '../../../score/types.js';
import { staffDistributionSelection } from '../../../score/staff-distribution-selection.js';
import { voiceDistributionSelection } from '../../../score/voice-distribution-selection.js';
import { isInstrumentChangeElement, supportsInstrumentChanges } from '../../../score/instrument-change-read.js';
import { createInstrumentChangeProperties, createStaffDistributionProperties, createVoiceDistributionProperties } from './orchestration-properties.js';
import { declaredScoreInstruments, scoreMeasureChoices, setInstrumentChoices } from './property-fields.js';
import { createDocumentInfoProperties } from './document-info-properties.js';
import { readScoreDocumentInfo } from '../../../score/document-info.js';
import { percussionAt, percussionAtNote } from '../../../score/percussion-position.js';
import { entryInstrumentTarget, restInstrumentTarget } from './pitched-instrument-input.js';
import { createPercussionFields } from './percussion-input.js';
import { createLayoutProperties } from './layout-properties.js';
import { FULL_SCORE_LAYOUT_ID, namedScoreLayout, printScoreLayout } from '../../../score/layouts.js';
import { hasAnnotationContent } from '../../../score/annotation-types.js';
import { wordKey, layoutWordLookup } from '../../../score/layout-words.js';
import { layoutXml, projectScoreLayout } from '../../../score/layout-xml.js';
import type { HiddenLayoutWord, ScoreLayoutWord, ScoreLayoutEdit, ScoreLayoutRead, ScorePitchView } from '../../../score/types.js';
import { sectionMarkId,sectionDirectionId } from '../../../score/section-mark.js';
import { markedTuplets, tupletEntryGrid, type ScoreTupletGroup } from '../../../score/rhythm-tuplets.js';
import { beamSelection } from '../../../score/manual-beaming.js';
import { createVelocityProperties } from './velocity-properties.js';
import { createBeamProperties } from './beam-properties.js';
import { createTupletProperties } from './tuplet-properties.js';
import { lyricFlowProperties, type LyricDraft } from './lyric-flow-properties.js';
import { lyricAttacks } from '../../../score/lyric-attacks.js';
import { formatUiMessage, isUiMessage } from '../../../i18n/ui-message.js';
import { measureTimeline } from '../../../score/measure-timeline.js';
import { createInsertMeasuresProperties } from './insert-measures-properties.js';
import { createDeletePartProperties } from './delete-part-properties.js';
import { createStaffStructureProperties } from './staff-structure-properties.js';
import { readScoreStaffStructure } from '../../../score/staff-structure-context.js';
import { mapStaffNumber, type ScoreStaffChange, type ScoreStaffStructureEdit } from '../../../score/staff-structure-types.js';
import { createAddPartProperties, type AddPartReferences, type ScoreStaffReference } from './add-part-properties.js';
import { createPartProperties } from './part-properties.js';
import { createRhythmPassageProperties } from './rhythm-scale-properties.js';
import type { ScoreRetrograde, ScoreRhythmScale } from '../../../score/types.js';
import { createTransformProperties, createScoreSnap } from './transform-properties.js';
import { deriveTransformAnchorPitch, projectEventTransform, type ProjectedTransformNote } from '../../../score/event-transform-preview.js';
import { disambiguateScoreLabels, formatScoreMessage, scoreBarChoiceLabels, scorePositionLabel, noteValueLabel, scorePartLabel, notePitchLabel, sourceFingeringLabel, rangeWarningLabel } from './labels.js';
import { createSymbolProperties, isDeclaration, isNoteOwnedSymbol, symbolLabel, symbolPosition, type ScoreSymbolCategory, type ScoreSymbolTarget, type ScoreSymbolProperties, type ScoreSymbolPreset } from './symbol-properties.js';
import { editableDeclaration } from './declaration-properties.js';
import { createNoteInputTools } from './note-input-tools.js';
import { createScreenNoteInput, screenInputIcons, screenInputLabels, spellScreenPitch, type ScreenNoteInput, type ScreenNoteInputKind } from './screen-note-input.js';
import { createScoreSidebar } from './sidebar.js';
import type { ScoreSymbolCatalogChoice } from './symbol-catalog.js';
import { displayedScorePitch, octaveLineOffset } from './octave-context.js';
import { isProjectTiming, projectTimingTargets } from './project-timing-properties.js';
import { createScoreActionMenu, type ScoreActionMenu } from './action-menu.js';
import { decorateScoreCommand, scoreCommandPresentation, updateScoreCommandShortcut } from './command-presentation.js';
import { createScoreShortcutSettings } from './shortcut-settings.js';
import { DEFAULT_SCORE_SHORTCUTS, isScoreEntryNavigationKey, scoreShortcutCommand, type ScoreCommandId, type ScoreShortcutConfig, type ScoreShortcutPreferences } from '../../../score/shortcuts.js';
import { createScoreCommandSearch } from './command-search.js';
import { createInlineHelp } from '../inline-help.js';
import { isImeKeyboardEvent } from '../ime-keyboard.js';
import Fraction from 'fraction.js';
import { isScoreClipboard } from './clipboard-adapter.js';
import type { ScoreClipboardInspection } from '../../../score/clipboard-inspect.js';
import type { ScorePasteCue } from '../../../score/clipboard-cue.js';
import type { ClipboardLaneMapping } from '../../../score/clipboard-paste.js';
import { respellScorePitch } from '../../../score/event-transform-pitch.js';
import { mapViewPitch } from '../../../score/layout-pitch-interval.js';
import { contextAt, indexScoreView, soundingPitchFraction, soundingPitchInView } from '../../../score/index.js';
import { nativePitchView } from '../../../score/layout-pitch.js';
import { createScoreIcon, createScoreIconButton } from './icon-button.js';
import { childText, parseMusicXml } from '../../../score/xml.js';
import { NOTE_VALUES, ScoreError, type ScoreDocumentView, type ScoreEdit, type ScoreOwnerEdit, type ScoreEditFeedback, type ScoreTupletEdit, type ScoreNote, type ScoreNoteInput, type ScorePosition, type ScoreInsertion, type ScorePasteTarget, type WrittenDuration, type WrittenPitch, type ScoreEventTransform } from '../../../score/types.js';
import type { ScoreWorkspaceState } from '../../../score/workspace-state.js';
import { indexScoreTies } from '../../../score/ties.js';
import { createClefProperties } from './clef-properties.js';
import { createTuningProperties } from './tuning-properties.js';
import { createStaffRoleProperties } from './staff-role-properties.js';
import type { ScoreStaffRoleInspection, ScoreStaffRolePosition, ScoreStaffRoleScope } from '../../../score/staff-role-types.js';
import type { ScoreStaffTuningInspection, ScoreStaffTuningPosition, ScoreStaffTuningScope } from '../../../score/staff-tuning-types.js';
import { readClefNotation } from '../../../score/clefs.js';
import { initialClef } from '../../../score/measure-declarations.js';
import { noteInputSoundingPitch } from '../../../score/note-input-pitch.js';
import { durationBeats, rational } from '../../../score/rhythm-time.js';
import { firstWritablePosition, inputVoice, notePosition, positionBeatType, positionContext, positionMeasure, retainsStaffPosition, selectionDuration, sustainStart } from './rhythm-context.js';
import { createReviewCommentPanel, reviewPosition } from './review-comments.js';
import type { ReviewCommentView, ReviewTarget } from '../../../score/types.js';
import { layoutNativeStaff, layoutPartChoices } from '../../../score/layout-selection.js';
import { layoutAllowsStructure } from '../../../score/layout-structure-scope.js';
import { indexScoreNoteFind, matchScoreNotes, type ScoreNoteFindEntry } from './note-find.js';
import { createScoreNoteFindPanel, type ScoreNoteFindAction } from './note-find-panel.js';
import { indexScoreSymbolFind, strokeEdits } from './symbol-find.js';
import { createSymbolFindPanel, type SymbolFindAction } from './symbol-find-panel.js';
import { isScoreFocusTarget, watchScoreFocus } from './focus-ownership.js';

export type ScoreCanvasSelection = { noteId: string; additive: boolean; range: boolean } | { annotationIds: readonly string[] } | { declarationIds: readonly string[]; staff?: number } | { tupletId:string };
export interface ScoreCanvasDecoration extends Pick<ScoreDocumentView, 'frontMatter' | 'pageOverrides'> {
  reviewComments?: readonly ReviewCommentView[]; showRangeWarnings?: boolean; viewId?: string; pageView?: boolean;
  tupletId?: string; annotationId?: string; annotationIds?: readonly string[]; declarationId?: string;
  projectSymbolIds?: readonly string[]; endpointNoteIds?: readonly string[]; revealAnnotation?: string;
}
interface ScoreSelectionTicket { revision: number; xml: string; noteIds: readonly string[]; anchorNoteId: string }
export interface ScoreTransformTicket extends ScoreSelectionTicket { mode: 'move' | 'copy'; snap: string; fragmentOffset?: string }
export type ScoreTransformDrop = { partId: string; staff: number; writtenPitch?: WrittenPitch; pitchIntent: 'preserve' | 'written' } & ({ measureIndex: number; offset: string } | { sharedAt: string });
export interface ScoreTransformPreview { target: ProjectedTransformNote['position']; notes: readonly ProjectedTransformNote[]; pitch?: ScoreEventTransform['pitch']; preserve: boolean }
export interface ScoreCanvasInteractions {
  review?:{open(id:string):void; grid?():string|undefined;pick?(target:ReviewTarget):void};
  restDisplayChanged?():void;
  keyboardCommand?(event: KeyboardEvent): ScoreCommandId | undefined;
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
  input: Exclude<ScoreNoteInput, { kind: 'tab' }> | { kind: 'tab'; string?: number; fret?: number } | { kind: 'rest' };
  cursor?: ScorePosition;
  symbol?: { label: string; noteOwned: boolean; artwork?: SVGSVGElement | undefined };
  voiceAt(position: Pick<ScorePosition, 'partId' | 'staff' | 'measureIndex'>): string;
}
export type ScoreEntryTarget = { partId: string; staff: number; measureIndex: number; offset: string }
  & (ScoreNoteInput | { kind: 'rest' });
export interface ScoreCanvas {
  element: HTMLElement;
  update(document: Pick<ScoreDocumentView, 'xml' | 'revision' | 'sourceFingerings' | 'rangeStatusOverrides' | 'measureSpacing'>, selected: readonly string[], decoration?: ScoreCanvasDecoration): Promise<void>;
  unresolvedNotes(): readonly ScoreNote[];
  annotationBindings?(): import('./annotation-binding.js').AnnotationBindings;
  declarationBindings?(): import('./declaration-binding.js').DeclarationBindings;
  revealPosition?(position: ScorePosition): void;
  unfoldPosition?(position:ScorePosition):Promise<void>|undefined;
  setRestExpansion?(expanded:boolean):Promise<void>;
  restDisplay?():{available:boolean;expanded:boolean};
  cancelInteraction?(): void;
  refreshEntry?(): void;
  focusAnnotation?(id: string): boolean;
  focusNote?(noteId?: string, sharedAt?: string): void;
  dispose(): void;
}
interface ScoreClipboardSelection { revision: number; noteIds: string[]; anchorNoteId: string; layoutId?: string }

interface ScorePasteActions {
  inspect(value: string, target: ScorePasteTarget, revision: number, lanes?: ClipboardLaneMapping[], scope?: { cue?: ScorePasteCue; layoutId?: string }): Promise<ScoreClipboardInspection>;
  paste(value: string, target: ScorePasteTarget, revision: number, lanes?: ClipboardLaneMapping[], scope?: { cue?: ScorePasteCue; layoutId?: string }): Promise<ScoreWorkspaceUpdate>;
}
type SourceSelection = Omit<ScoreClipboardSelection, 'revision'> & { sourceId: string };

export interface ScoreWorkspaceActions {
  notationPresets?: import('./notation-preset-browser.js').NotationPresetActions;
  passages?: ScorePasteActions & {
    save(selection: ScoreClipboardSelection, label: string): Promise<void>;
    sources(selection: ScoreClipboardSelection): Promise<SourceSelection[]>;
    preview(id: string, revision: number,view:PassagePreviewMode): Promise<PassagePreviewContent>;
    list(query: string, offset: number, revision: number, selectedId?: string): Promise<Awaited<ReturnType<typeof import('../../../app/score/passage-library.js').listPassages>>>;
  };
  sourceView?(id: string | undefined, revision: number, pitchView?: ScorePitchView, layoutId?: string): Promise<ScoreWorkspaceState>;
  inspectMidiControls?(query: ScoreMidiControlQuery, revision: number, scope: ScoreMidiControlScope): Promise<ScoreMidiControlInspection>;
  inspectStaffRole?(position: ScoreStaffRolePosition, revision: number, scope: ScoreStaffRoleScope): Promise<ScoreStaffRoleInspection>;
  inspectStaffTuning?(position: ScoreStaffTuningPosition, revision: number, scope: ScoreStaffTuningScope): Promise<ScoreStaffTuningInspection>;
  edit(edits: readonly ScoreOwnerEdit[], revision: number, pitchView?: ScorePitchView, layoutId?:string): Promise<ScoreWorkspaceUpdate>;
  history(direction: 'undo' | 'redo', revision: number): Promise<ScoreWorkspaceState>;
  clipboard?: ScorePasteActions & {
    write(input: ScoreClipboardSelection): Promise<void>;
    cut(input: ScoreClipboardSelection & { insertion?: ScoreInsertion }): Promise<ScoreWorkspaceUpdate>;
    read(): Promise<string | undefined>;
  };
}
export type ScoreWorkspaceUpdate = ScoreWorkspaceState & { edit?: Partial<ScoreEditFeedback>; superseded?: true };

function identifiedPitchView(snapshot: ScoreWorkspaceState): ScoreWorkspaceState {
  if (snapshot.document.pitchView) return snapshot;
  const pitchView = nativePitchView(parseMusicXml(snapshot.document.xml, true).documentElement!);
  return {...snapshot, document: {...snapshot.document, pitchView}};
}

export interface ScoreWorkspacePitchPreferences {
  layouts: ReadonlyMap<string, ScorePitchView>;
  sources: ReadonlyMap<string, ScorePitchView>;
}

function nudgePitch(pitch: WrittenPitch, offset: number): WrittenPitch {
  return Math.abs(offset) === 12
    ? mapViewPitch(pitch, {chromatic: offset, diatonic: Math.sign(offset) * 7})
    : respellScorePitch(soundingPitchFraction(pitch, offset), pitch);
}

/** Shared editing controls for the trusted standalone window and embedded tool component. */
export function createScoreWorkspace(options: {
  initial: ScoreWorkspaceState;
  pitchPreferences?: ScoreWorkspacePitchPreferences;
  shortcutPreferences?: ScoreShortcutPreferences;
  saveShortcuts?(config: ScoreShortcutConfig, expectedRevision: number): Promise<void>;
  actions: ScoreWorkspaceActions;
  canvas(onSelect: (selection: ScoreCanvasSelection) => void, options?: ScoreCanvasInteractions): ScoreCanvas;
  onLayoutChange?(): void;
  toolbar?: HTMLElement;
  fileMenu?: { element: HTMLElement; actions: ScoreActionMenu; refresh(): void };
  liveMenu?: ScoreActionMenu;
  liveLinked?(): boolean;
  projectContext?: HTMLElement;
}) {
  const t = (text: string, values?: Record<string, string>) => window.LiveSmithI18n?.t(text, values)
    ?? Object.entries(values ?? {}).reduce((result, [key, value]) => result.replaceAll(`{${key}}`, value), text);
  const element = document.createElement('section'); element.className = 'score-workspace';
  let shortcutPreferences = options.shortcutPreferences;
  const shortcutConfig = () => shortcutPreferences?.config ?? DEFAULT_SCORE_SHORTCUTS;
  const present = (id: ScoreCommandId) => scoreCommandPresentation(id, undefined, shortcutConfig());
  const keyboardCommand = (event: KeyboardEvent) => scoreShortcutCommand(event, shortcutConfig());
  const commandControls = new Map<HTMLButtonElement, ScoreCommandId>();
  const inlineHelp = createInlineHelp();
  const toolbar = document.createElement('header'); toolbar.className = 'score-workspace-toolbar';
  const documentBar = document.createElement('div'); documentBar.className = 'score-document-bar';
  const editBar = document.createElement('div'); editBar.className = 'score-edit-bar';
  toolbar.append(documentBar, editBar);
  const heading = document.createElement('h1'), selectedLabel = document.createElement('output');
  selectedLabel.className = 'score-selection-count';
  const noteList = document.createElement('select'); noteList.name = 'note-selection'; noteList.hidden = true;
  noteList.setAttribute('aria-label', t('Select note'));
  const undo = iconButton('Undo', 'M9 5 4 10l5 5M4 10h10a6 6 0 0 1 6 6v3'), redo = iconButton('Redo', 'm15 5 5 5-5 5m5-5H10a6 6 0 0 0-6 6v3'), remove = button('Delete note');
  const properties = document.createElement('form'); properties.className = 'score-note-properties'; properties.noValidate = true;
  const inputMode = document.createElement('select'); inputMode.name = 'note-input-mode';
  for (const [value, label] of [['pitched', 'Pitch'], ['tab', 'String / fret'], ['unpitched', 'Percussion']]) {
    const option = document.createElement('option'); option.value = value!; option.dataset.label = label; option.textContent = t(label!); inputMode.append(option);
  }
  const string = document.createElement('select'); string.name = 'string'; string.required = true;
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
  const insertToggle = button('Insert mode');
  insertToggle.addEventListener('click', toggleInsertion);
  const restInput = button('Rest input'); restInput.setAttribute('aria-pressed', 'false');
  split.dataset.title = 'Split at the chosen beat; sustained notes remain tied.'; split.title = t(split.dataset.title);
  const noteValue = document.createElement('select'); noteValue.name = 'note-value';
  for (const [value, label] of [['', 'Choose duration'], ...NOTE_VALUES.map(value => [value, noteValueLabel(value)])]) {
    const option = document.createElement('option'); option.value = value!; option.dataset.label = label; option.textContent = t(label!); noteValue.append(option);
  }
  const dots = document.createElement('select'); dots.name = 'dots';
  for (let value = 0; value <= 3; value++) { const option = document.createElement('option'); option.value = String(value); option.textContent = String(value); dots.append(option); }
  const part = document.createElement('select'); part.name = 'cursor-part';
  const measure = document.createElement('select'); measure.name = 'cursor-measure';
  const cursorMeasures = scoreMeasureChoices(measure, { allowEnd: true });
  const beat = document.createElement('input'); beat.name = 'cursor-beat'; beat.required = true;
  const voice = document.createElement('input'); voice.name = 'cursor-voice'; voice.required = true;
  const staff = document.createElement('input'); staff.type = 'number'; staff.name = 'cursor-staff'; staff.min = '1'; staff.step = '1'; staff.required = true;
  const beatField = field('Beat', beat);
  const positionFields = [field('Part', part), field('Measure', measure), beatField, field('Voice', voice), field('Staff', staff)];
  const durationFields = [field('Length', noteValue), field('Dots', dots)];
  const diagnostic = document.createElement('p'); diagnostic.className = 'score-diagnostic'; diagnostic.setAttribute('role','status');
  const error = document.createElement('p'); error.className = 'score-error'; error.setAttribute('role', 'alert'); error.hidden = true;
  const canvas = options.canvas(select, {
    keyboardCommand,
    review:{open:id=>{reviewNavigation++;reviewPanel.open(id);render();},grid:()=>reviewPanel.picking()?snapValue:undefined,pick:target=>{reviewPanel.pick(target);}},
    transform: { begin: beginDrag, preview: previewDrag, commit: commitDrag, cancel: cancelDrag },
    entry: { active: () => (entering || !!pendingSymbol) && !hasContextDraft(), current: () => pendingSymbol ? {
      snap: snapValue, input: { kind: 'rest' },
      symbol: { label: typeof pendingSymbol.label === 'string' ? t(pendingSymbol.label) : formatScoreMessage(pendingSymbol.label), noteOwned: isNoteOwnedSymbol(pendingSymbol.kind), artwork: pendingSymbolPreview?.querySelector('svg') ?? undefined },
      voiceAt: target => entryVoice(target),
    } : entryControls(), commit: target => pendingSymbol ? placeSymbol(target) : enterAt(target) },
    clef: openClef, restDisplayChanged:render,
  });
  const sourcePicker = document.createElement('select'); sourcePicker.name = 'score-source'; sourcePicker.setAttribute('aria-label', t('Score source'));
  documentBar.append(heading, sourcePicker);
  if (options.toolbar) documentBar.append(options.toolbar);
  const swapVoices = commandButton('swapVoices', () => openVoiceExchange());
  swapVoices.prepend(createScoreIcon('M4 7h14m-4-4 4 4-4 4M20 17H6m4-4-4 4 4 4'));
  const splitVoices = distributionButton('split-voices', 'Split into voices…', 'M3 12h4c5 0 4-7 9-7h5m-3-3 3 3-3 3M7 12c5 0 4 7 9 7h5m-3-3 3 3-3 3');
  const mergeVoices = distributionButton('merge-voices', 'Merge voices…', 'M3 5h4c5 0 4 7 9 7h5m-4-4 4 4-4 4M3 19h4c5 0 4-7 9-7');
  const splitStaves = distributionButton('split-staves', 'Split across two staves…', 'M2 9h5M2 12h5M2 15h5M10 9l3 3-3 3M16 3h6M16 6h6M16 9h6M16 15h6M16 18h6M16 21h6');
  const mergeStaves = distributionButton('merge-staves', 'Merge onto one staff…', 'M2 3h6M2 6h6M2 9h6M2 15h6M2 18h6M2 21h6M11 9l3 3-3 3M17 9h5M17 12h5M17 15h5');
  const scaleRhythm = button('Scale rhythm…'), retrograde = button('Retrograde…');
  const addStaffButton = button('Add staff…'), deleteStaffButton = button('Delete staff…');
  const move = button('Move…'), copy = button('Copy to…'), partsButton = button('Parts…'), addPartButton = button('Add part…'), deletePartButton = button('Delete part…'), insertMeasuresButton = button('Insert measures…');
  const cutClipboard = button('Cut'), copyClipboard = button('Copy'), pasteClipboard = button('Paste'), pasteCue = button('Paste as cue');
  const savePassage = button('Save selection to Library…'), insertPassage = button('Insert passage from Library…');
  savePassage.addEventListener('click', () => openPassage('save'));
  insertPassage.addEventListener('click', () => openPassage('insert'));
  const arrange = button('Arrange sources…'), createTuplet = button('Create tuplet…'), editTuplet = button('Edit tuplet…');
  const projectMeter = button('Project time signature…'), projectTempo = button('Project tempo…');
  const tuningButton = menuIconButton('Tuning and capo…', 'M5 4v16M12 4v16M19 4v16M3 8h4M10 15h4M17 10h4');
  tuningButton.addEventListener('click', () => openTuning(tuningPosition()));
  const staffRoleButton = menuIconButton('Staff playback…', 'M3 6h18M3 10h18M3 14h18M3 18h18M9 16V7m6 11V9');
  staffRoleButton.addEventListener('click', () => openStaffRole(staffPosition(focusedStaffPosition() ?? inputPosition())));
  const instrumentChange = menuIconButton('Instrument change…', 'M9 16V4l6-1M9 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0M12 13h9m-4-4 4 4-4 4');
  instrumentChange.addEventListener('click', () => openInstrumentChange(staffPosition(focusedStaffPosition() ?? inputPosition())));
  projectMeter.addEventListener('click', () => { openSymbol('project-meter'); symbolForm?.focus(); });
  projectTempo.addEventListener('click', () => { openSymbol('project-tempo'); symbolForm?.focus(); });
  const menuUndo = commandButton('undo', () => history('undo')), menuRedo = commandButton('redo', () => history('redo'));
  const selectAll = commandButton('selectAll', selectAllNotes);
  const menuFindSymbols = button('Find symbols…');
  menuFindSymbols.dataset.scoreAction = 'find-symbols';
  menuFindSymbols.addEventListener('click', openSymbolFind);
  const menuFind = commandButton('findNotes', openNoteFind);
  for (const [control, id] of [[cutClipboard, 'cut'], [copyClipboard, 'copy'], [pasteClipboard, 'paste'], [remove, 'delete']] as const) {
    decorateCommand(control, id);
  }
  const deleteLabel = remove.querySelector<HTMLElement>('[data-label]')!;
  const beaming = menuIconButton('Beaming…', 'M8 17V6l13-3v11M8 9l13-3M8 17a3 2.4-20 1 1-6 2 3 2.4-20 1 1 6-2M21 14a3 2.4-20 1 1-6 2 3 2.4-20 1 1 6-2');
  const velocityButton = button('Velocity…');
  const midiButton = menuIconButton('MIDI events…', 'M3 6h5m4 0h9M3 12h10m4 0h4M3 18h2m4 0h12M8 4v4h4V4zM13 10v4h4v-4zM5 16v4h4v-4z');
  midiButton.setAttribute('aria-haspopup', 'dialog');
  midiButton.addEventListener('click', openMidiControls);
  let midiControls: ReturnType<typeof createMidiControlDialog> | undefined;
  const cueNote = button('Cue note');
  cueNote.setAttribute('role','menuitemcheckbox');
  cueNote.addEventListener('click', () => {
    if (cueNote.disabled) return;
    const enabled = cueNote.getAttribute('aria-checked') !== 'true';
    edit(selectedNotes().map(note => ({ type: 'set-cue', noteId: note.id, enabled })));
    canvas.element.focus({ preventScroll: true });
  });
  const transposeCommands = [
    ['transposeUp', 1], ['transposeDown', -1], ['octaveUp', 12], ['octaveDown', -12],
  ] as const;
  const transposeItems = transposeCommands.map(([id, offset]) => commandButton(id, () => transposeSelection(offset)));
  const editMenu = createScoreActionMenu('Edit', [menuUndo, menuRedo, 'separator',
    { button: cutClipboard, onActivate: event => { if (event.isTrusted) void copyOrCut(true); } },
    { button: copyClipboard, onActivate: event => { if (event.isTrusted) void copyOrCut(false); } },
    { button: pasteClipboard, onActivate: event => { if (event.isTrusted && options.actions.clipboard) acceptPaste(options.actions.clipboard.read()); } },
    { button: pasteCue, onActivate: event => { if (event.isTrusted && options.actions.clipboard) acceptPaste(options.actions.clipboard.read(), undefined, {}); } },
    savePassage, insertPassage, 'separator', selectAll, remove, menuFind, menuFindSymbols, 'separator',
    ...transposeItems, 'separator', cueNote, beaming, midiButton, move, copy, swapVoices, splitVoices, mergeVoices,
    splitStaves, mergeStaves, scaleRhythm, retrograde, split]);
  const documentInfoButton = button('Score information…');
  documentInfoButton.addEventListener('click', openDocumentInfo);
  const newLayout = button('New part layout…'), layoutSettings = button('Layout settings…'), pageViewButton = button('Page view');
  newLayout.addEventListener('click', () => openLayout(true)); layoutSettings.addEventListener('click', () => openLayout(false));
  pageViewButton.setAttribute('role', 'menuitemcheckbox');
  pageViewButton.addEventListener('click', () => { pageView = !pageView; cancelNoteNavigation(); cancelInteractions(); render(); });
  const rangeWarnings = button('Show range warnings');
  let showRangeWarnings = false;
  rangeWarnings.setAttribute('role', 'menuitemcheckbox');
  rangeWarnings.setAttribute('aria-checked', 'false');
  rangeWarnings.addEventListener('click', () => {
    showRangeWarnings = !showRangeWarnings;
    rangeWarnings.setAttribute('aria-checked', String(showRangeWarnings));
    render();
  });
  const expandRests=button('Expand multi-measure rests');
  expandRests.setAttribute('role','menuitemcheckbox');
  function refreshRestMenu() {
    const display=canvas.restDisplay?.();
    expandRests.disabled=!display?.available || busy || !!pendingView;
    expandRests.setAttribute('aria-checked',String(!!display?.expanded));
  }
  expandRests.addEventListener('click',()=>{
    if (expandRests.disabled) return;
    void canvas.setRestExpansion?.(!canvas.restDisplay?.().expanded).catch(showError);
  });
  const pitchItems = (['concert', 'written'] as const).map(mode => {
    const item = button(mode === 'concert' ? 'Concert pitch' : 'Written pitch');
    item.dataset.pitchView = mode;
    item.setAttribute('role', 'menuitemradio');
    item.addEventListener('click', () => selectPitch(mode));
    return item;
  });
  const addReview=button('Add review comment'),listReview=button('Review comments…'),showReview=button('Show comment markers');
  let showComments=true;
  showReview.setAttribute('role','menuitemcheckbox');
  addReview.addEventListener('click',()=>{if(!reviewPanel.canReplaceDraft())return;closeContextDrafts();stopEntry();showComments=true;reviewPanel.add();render();});
  listReview.addEventListener('click',()=>{
    if(!reviewPanel.element.hidden){closeReviewPanel(scoreMenu.button);return;}
    reviewPanel.open();render();
  });
  showReview.addEventListener('click',()=>{showComments=!showComments;render();});
  const scoreMenu = createScoreActionMenu('Score', [documentInfoButton,addReview,listReview,showReview, 'separator', newLayout, layoutSettings, pageViewButton, expandRests, rangeWarnings, 'separator', ...pitchItems, 'separator', partsButton, addPartButton, deletePartButton, addStaffButton, deleteStaffButton, insertMeasuresButton, instrumentChange, tuningButton, staffRoleButton, 'separator', createTuplet, editTuplet, addAnnotation, chooseAnnotation, 'separator', projectMeter, projectTempo, arrange]);
  const menuInput = commandButton('noteInput', () => toggleEntry()), endInput = commandButton('endInput', () => toggleEntry(false));
  const menuEnter = commandButton('enterNote', () => submitInput()), menuRest = button('Rest input');
  addChord.setAttribute('role', 'menuitemcheckbox');
  menuRest.addEventListener('click', () => { restInput.click(); canvas.element.focus({ preventScroll: true }); });
  const menuInsert = commandButton('insertMode', toggleInsertion);
  menuInsert.setAttribute('role', 'menuitemcheckbox');
  const insertionScopes = ([['voice', 'Current voice'], ['part', 'Current part'], ['score', 'Entire source score']] as const).map(([scope, label]) => {
    const item = button(label);
    item.setAttribute('role', 'menuitemradio');
    item.addEventListener('click', () => {
      if (item.disabled) return;
      insertionScope = scope;
      refreshControls();
      canvas.element.focus({ preventScroll: true });
    });
    return { scope, label, item };
  });
  const screenItems = (['piano', 'fretboard'] as const).map(kind => {
    const item = menuIconButton(screenInputLabels[kind], screenInputIcons[kind]);
    item.setAttribute('role', 'menuitemcheckbox');
    item.addEventListener('click', () => toggleScreenInput(kind));
    return { kind, item };
  });
  const inputCommands = [menuInput, endInput, 'separator', ...screenItems.map(({ item }) => item), 'separator',
    menuEnter, menuRest, addChord, 'separator', menuInsert, ...insertionScopes.map(({ item }) => item)] as const;
  const inputMenu = createScoreActionMenu('Input', inputCommands);
  let menuVoices: HTMLButtonElement[] = [];
  const showShortcuts = button('Keyboard shortcuts');
  const findCommands = commandButton('findCommands', () => commandSearch.open());
  findCommands.setAttribute('aria-haspopup', 'dialog');
  findCommands.prepend(createScoreIcon('M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0m-1.75 4.25L20 20'));
  const helpMenu = createScoreActionMenu('Help', [findCommands, showShortcuts]);
  const commandSearch = createScoreCommandSearch(helpMenu.button,
    [options.fileMenu?.actions, editMenu, inputMenu, scoreMenu, options.liveMenu, helpMenu].filter(menu => menu !== undefined), present);
  const shortcutSettings = createScoreShortcutSettings({
    preferences: () => shortcutPreferences,
    ...(options.saveShortcuts ? { save: options.saveShortcuts } : {}),
    closed: () => canvas.element.focus({ preventScroll: true }),
  });
  const shortcutDialog = shortcutSettings.element;
  showShortcuts.setAttribute('aria-haspopup', 'dialog');
  showShortcuts.addEventListener('click', shortcutSettings.open);
  documentBar.replaceChildren(...(options.fileMenu ? [options.fileMenu.element] : []), editMenu.element, inputMenu.element, scoreMenu.element,
    ...(options.liveMenu ? [options.liveMenu.element] : []), helpMenu.element, commandSearch.element, heading, ...(options.toolbar ? [options.toolbar] : []));
  editBar.append(undo, redo, entryToggle, insertToggle, restInput, noteList);
  const noteTools = createNoteInputTools({
    onDuration(duration) {
      noteValue.value = duration.value; dots.value = String(duration.dots); durationDirty = true; durationDraftGeneration++;
      if (!entering) edit([durationCommand(selectedNotes(), duration)], 'duration');
      refreshControls(); canvas.element.focus({ preventScroll: true });
    },
    onAlter(alter) {
      accidental.value = String(alter); inputDirty = true; inputDraftGeneration++;
      if (!entering) edit(selectedNotes().filter(note => note.pitch).map(note => ({ type: 'set-pitch', noteId: note.id, pitch: { ...note.pitch!, alter } })), 'pitch');
      refreshControls(); canvas.element.focus({ preventScroll: true });
    },
    onRest(value) { if (!entering) toggleEntry(true); enteringRest = value; if (value) enteringChord = false; refreshControls(); canvas.element.focus({ preventScroll: true }); },
    onChord: toggleChordInput,
    onVoice: chooseVoice,
  });
  editBar.append(noteTools.element);
  const drums = createPercussionFields(t, () => entering || selectedNotes().every(note => note.kind === 'rest'));
  const drumFields = [field('Drum piece',drums.instrument),field('Display step',drums.step),field('Display octave',drums.octave),field('Notehead',drums.head)];
  const modeField = field('Input', inputMode);
  const noteInstrument = document.createElement('select'); noteInstrument.name = 'note-instrument';
  const instrumentField = field('Instrument', noteInstrument); instrumentField.hidden = true;
  const pitchFields = [field('Pitch', pitch), field('Accidental', accidental), field('Octave', octave)];
  const tabFields = [field('String', string), field('Fret', fret)];
  const pitchGroup = document.createElement('div'); pitchGroup.className = 'score-property-group'; pitchGroup.append(modeField, ...pitchFields, ...tabFields, ...drumFields, instrumentField);
  const fingering = document.createElement('span'); fingering.dataset.sourceFingering = '';
  const goToSource = iconButton('Go to source note', 'M10 6H5v14h14v-5M13 4h7v7M20 4l-9 9');
  goToSource.addEventListener('click', locateSourceNote);
  const sourceReference = document.createElement('div'); sourceReference.className = 'score-fingering-reference';
  sourceReference.append(fingering, goToSource); pitchGroup.append(sourceReference);
  const durationGroup = document.createElement('div'); durationGroup.className = 'score-property-group'; durationGroup.append(...durationFields);
  const position = document.createElement('details'); position.className = 'score-position';
  const positionSummary = document.createElement('summary'); positionSummary.dataset.label = 'Position'; positionSummary.textContent = t('Position');
  const positionContent = document.createElement('div'); positionContent.className = 'score-position-fields'; positionContent.append(...positionFields);
  position.append(positionSummary, positionContent);
  const rangeHint = document.createElement('output');
  rangeHint.className = 'score-range-hint';
  properties.append(selectedLabel, rangeHint, pitchGroup, durationGroup, apply, velocityButton, insertRest, position);
  const screenInput = createScreenNoteInput({
    t, onInput: input => enqueue(false, input), onClose: closeScreenInput,
    onTuning: () => openTuning(tuningPosition()),
  });
  const propertyRow = document.createElement('div'); propertyRow.className = 'score-properties-dock'; propertyRow.append(screenInput.element, properties);
  const currentPosition = document.createElement('output'); currentPosition.className = 'score-current-position';
  const feedback = document.createElement('div'); feedback.className = 'score-feedback'; feedback.append(diagnostic, error);
  const footer = document.createElement('footer'); footer.append(feedback, currentPosition);
  const scoreBody = document.createElement('div'); scoreBody.className = 'score-workspace-body';
  const symbolsButton = iconButton('Sidebar', 'M3 4h18v16H3zM9 4v16'); editBar.insertBefore(symbolsButton, undo);
  const sidebar = createScoreSidebar({ button: symbolsButton, sourcePicker, ...(options.projectContext ? { context: options.projectContext } : {}),
    onOpen(value) { scoreBody.dataset.sidebar = String(value); },
    onChoose(choice, preview) {
      if (busy || readOnly || historyPending) return;
      if (choice.preset?.kind === 'time-signature' && fullProject() && state.timing?.meter) {
        choice = { ...choice, kind: 'project-meter', preset: { ...choice.preset, kind: 'project-meter' } };
      }
      closeContextDrafts(); stopEntry();
      pendingSymbol = choice; pendingSymbolPreview = preview; sidebar.setPending(choice.id); render(); canvas.element.focus({ preventScroll: true });
    },
    onPart(id) {
      const first = firstWritablePosition(indexed, id); if (!first) return;
      closeContextDrafts(); cursor = first; selection = { kind: 'notes', ids: new Set() }; positionDirty = false;
      canvas.revealPosition?.(first); render(); canvas.element.focus({ preventScroll: true });
    },
    onLayout: selectLayout,
    onTiming(id) { const target = uniqueTarget(id); if (target) { revealAnnotation = id; openSymbol('words', target); } },
  });
  scoreBody.append(sidebar.element, canvas.element);
  element.append(toolbar, scoreBody, propertyRow, footer, shortcutDialog);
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
  type FoundAnnotations = { kind: 'annotations'; ids: readonly string[]; anchor: string };
  type ViewSelection = FoundAnnotations | { kind: 'notes'; ids: Set<string>; writtenIds?: string[] | undefined; anchor?: string | undefined } | { kind: 'symbol' | 'tuplet'; id: string };
  type ViewRequest = {
    sourceId: string | undefined; layoutId: string | undefined; mode: ScorePitchView | undefined; revision: number;
    task: Promise<void>; finish(next?: Promise<void> | void): void; edit?: Partial<ScoreEditFeedback>;
  };
  let pendingView: ViewRequest | undefined;
  let sourceReceipt: ScoreWorkspaceState | undefined;
  let queriedView: {layoutId: string | undefined; state: ScoreWorkspaceState} | undefined;
  const layoutPitches = new Map(options.pitchPreferences?.layouts), sourcePitches = new Map(options.pitchPreferences?.sources);
  const openingLayout = options.initial.openingLayoutId ?? FULL_SCORE_LAYOUT_ID;
  if (!options.pitchPreferences && options.initial.openingPitchView)
    layoutPitches.set(openingLayout, options.initial.openingPitchView);
  let requestedPitch: ScorePitchView | undefined;
  let owner = identifiedPitchView(options.initial), displayedOwner = owner.document;
  let selectedSource: string | undefined, viewGeneration = 0, hostReadOnly = false;
  let layoutId = openingLayout, displayedLayout = layoutId, pageView = false;
  function pitchViewForLayout(id = FULL_SCORE_LAYOUT_ID): ScorePitchView | undefined {
    return layoutPitches.get(id) ?? (id === FULL_SCORE_LAYOUT_ID ? owner.document.pitchView : undefined);
  }
  function activeMode() { return state.document.pitchView ?? 'written'; }
  function rememberPitch(mode: ScorePitchView | undefined) {
    const preferences = selectedSource ? sourcePitches : layoutPitches;
    const id = selectedSource ?? layoutId;
    if (mode) preferences.set(id, mode);
    else preferences.delete(id);
  }
  function namedLayoutId() {
    return !selectedSource && layoutId !== FULL_SCORE_LAYOUT_ID ? layoutId : undefined;
  }
  function layoutScope() {
    const id = namedLayoutId();
    return id ? { layoutId: id } : {};
  }
  async function submitEdits(edits: readonly ScoreOwnerEdit[], revision: number) {
    const id = edits.some(({ type }) => type !== 'set-layout' && type !== 'remove-layout') ? namedLayoutId() : undefined;
    const receipt = id ? await options.actions.edit(edits, revision, activeMode(), id) : await options.actions.edit(edits, revision, activeMode());
    const next = currentCommandReceipt(receipt);
    if (activeOperation && !next.superseded && next.document.revision === revision + 1) {
      activeOperation.keepsStaffNumbers = !edits.some(({type}) => type === 'add-staff' || type === 'delete-staff' || type === 'add-part' || type === 'delete-part');
    }
    return next;
  }
  let documentInfoForm: ReturnType<typeof createDocumentInfoProperties> | undefined;
  let layoutForm: ReturnType<typeof createLayoutProperties> | undefined;
  function layoutRead(snapshot: ScoreWorkspaceState, id = layoutId) {
    return snapshot.layouts?.find(item => item.layout.id === id);
  }
  function layoutDocument(snapshot: ScoreWorkspaceState, id = layoutId) {
    const item = layoutRead(snapshot, id);
    return projectScoreLayout(snapshot.document, item ? [printScoreLayout(item)] : undefined, id);
  }
  let state: ScoreWorkspaceState = { ...owner, document: layoutDocument(owner) }, indexed = indexScoreView(state.document, true), index = indexed.view;
  let selection: ViewSelection = { kind: 'notes', ids: new Set() };
  let continuousSelection:ViewSelection|undefined;
  function reviewTarget():ReviewTarget[] {
    if(selection.kind!=='notes')return [];
    const ids=selection.writtenIds??(selection.anchor?[selection.anchor]:[]);
    const notes=ids.flatMap(id=>indexed.notes.get(id)?.view??[]);
    if(continuousSelection!==selection||notes.length<2||notes.every(n=>n.partId===notes[0]!.partId&&n.at===notes[0]!.at))return notes.map(n=>({kind:'note',noteId:n.id}));
    const groups=new Map<string,typeof notes>();
    for(const n of notes){const key=JSON.stringify([n.partId,n.staff]),row=groups.get(key)??[];row.push(n);groups.set(key,row);}
    const ranges:ReviewTarget[]=[];
    for(const row of groups.values()) {
      const first=row.reduce((a,b)=>new Fraction(a.at).compare(b.at)<=0?a:b),last=row.reduce((a,b)=>new Fraction(a.at).add(a.duration).compare(new Fraction(b.at).add(b.duration))>=0?a:b);
      const start=notePosition(indexed,first),p=notePosition(indexed,last),end={...p,offset:new Fraction(p.offset).add(last.duration).toFraction()};
      const {partId,staff,measureIndex,offset}=start;
      if(new Fraction(first.at).compare(new Fraction(last.at).add(last.duration))<0)
        ranges.push({kind:'range',start:{partId,staff,measureIndex,offset},end:{partId,staff,measureIndex:end.measureIndex,offset:end.offset}});
      else ranges.push(...row.map(n=>({kind:'note' as const,noteId:n.id})));
    }
    return ranges;
  }
  let reviewNavigation=0;
  const reviewPanel=createReviewCommentPanel({
    comments:()=>state.document.reviewCommentViews??[],parts:()=>index.parts,scope:()=>JSON.stringify([viewGeneration,state.document.revision,layoutId,selectedSource]),
    writable:()=>!readOnly&&!busy&&!disposed&&!historyPending,readOnly:()=>hostReadOnly,target:reviewTarget,
    notePosition:id=>{const note=indexed.notes.get(id);return note?notePosition(indexed,note.view):undefined;},
    submit:async edit=>{
      const generation=viewGeneration,revision=state.document.revision;
      let id:string|undefined;
      const ok=await run(async()=>{if(viewGeneration!==generation||state.document.revision!==revision)throw Error(t('The score changed. Select the target again.'));
        const result=await submitEdits([edit],revision);id=result.edit?.createdCommentIds?.[0];return result;});
      if(!ok || disposed || generation!==viewGeneration)throw Error(t('The score changed. Select the target again.'));
      return id;
    },
    reveal:c=>{void revealReview(c);},cancelReveal:()=>{reviewNavigation++;},close:()=>closeReviewPanel(canvas.element),
  });
  propertyRow.append(reviewPanel.element);
  function closeReviewPanel(focus:HTMLElement) {
    reviewNavigation++;reviewPanel.close();render();focus.focus({preventScroll:true});
  }
  async function revealReview(comment:ReviewCommentView) {
    const ticket=++reviewNavigation,revision=state.document.revision,focus=watchScoreFocus();
    let view=viewGeneration;
    const current=()=>!disposed && ticket===reviewNavigation && revision===state.document.revision && view===viewGeneration;
    async function switchTo(source:string|undefined) {
      setEditingView(owner,source,FULL_SCORE_LAYOUT_ID);
      view=viewGeneration;
      await refreshView();
      return current() && selectedSource===source && layoutId===FULL_SCORE_LAYOUT_ID;
    }
    try {
      let marker=comment.markers[0];
      if(!marker && comment.detached<comment.segments){
        const source=layoutId!==FULL_SCORE_LAYOUT_ID || selectedSource?undefined:comment.sourceIds[0];
        if(!await switchTo(source))return;
        marker=state.document.reviewCommentViews?.find(c=>c.id===comment.id)?.markers[0];
        if(!marker && !source && comment.sourceIds[0]){
          if(!await switchTo(comment.sourceIds[0]))return;
          marker=state.document.reviewCommentViews?.find(c=>c.id===comment.id)?.markers[0];
        }
        if(!reviewPanel.open(comment.id,focus.isHeld()))return;
      }
      if(!marker)return;
      const p=reviewPosition(marker);
      await canvas.unfoldPosition?.(p);
      if(!current())return;
      canvas.revealPosition?.(p);
      if(marker.noteId&&focus.isHeld())canvas.focusNote?.(marker.noteId);
    }finally{focus.dispose();}
  }
  const selectedIds = () => selection.kind === 'notes' ? selection.ids : new Set<string>();
  const selectedAnchor = () => selection.kind === 'notes' ? selection.anchor : undefined;
  let noteFind: ReturnType<typeof createScoreNoteFindPanel> | undefined;
  let symbolFind: ReturnType<typeof createSymbolFindPanel> | undefined;
  let symbolFindIndex: { source: typeof indexed; data: ReturnType<typeof indexScoreSymbolFind> } | undefined;
  let findIndex: { source: typeof indexed; overrides: ScoreDocumentView['soundingPitchOverrides']; entries: readonly ScoreNoteFindEntry[] } | undefined;
  let noteNavigation: { focus: ReturnType<typeof watchScoreFocus>; task: Promise<void>; originId: string | undefined } | undefined;
  let partForm: ReturnType<typeof createPartProperties> | undefined, partRevision = state.document.revision, partIntent = 0, partStale = false;
  let addPartForm: ReturnType<typeof createAddPartProperties> | undefined, addPartRevision = state.document.revision, addPartStale = false;
  let deletePartForm: ReturnType<typeof createDeletePartProperties> | undefined, deletePartRevision = state.document.revision, deletePartStale = false;
  let staffStructureDraft: { form: ReturnType<typeof createStaffStructureProperties>; revision: number } | undefined;
  let insertForm: ReturnType<typeof createInsertMeasuresProperties> | undefined, insertRevision = state.document.revision, insertXml = state.document.xml, insertStale = false, insertSubmitted = false;
  type SymbolForm = ScoreSymbolProperties | ReturnType<typeof lyricFlowProperties>;
  let symbolForm: SymbolForm | undefined, symbolRevision = state.document.revision;
  let symbolIntent = 0, pickingEndpoint = false, symbolStale = false, revealAnnotation: string | undefined;
  let symbolMenuOrigin = false;
  let symbolPrior: ViewPosition | undefined, translatePicker: (() => void) | undefined;
  let symbolSubmission: { form: SymbolForm; generation: number } | undefined;
  const symbolPicker = document.createElement('div'); symbolPicker.className = 'score-property-group'; symbolPicker.hidden = true;
  properties.append(symbolPicker);
  const notePropertyNodes = [selectedLabel, rangeHint, pitchGroup, durationGroup, apply, velocityButton, insertRest, position];
  let ties = indexScoreTies(indexed.notes.values()), tuplets = markedTuplets(indexed.notes.values());
  let entryGrid=tupletEntryGrid(indexed.notes.values(),tuplets.values());
  let busy = false, readOnly = false, disposed = false, work = Promise.resolve(), mutation: Promise<unknown> = Promise.resolve();
  let propertiesKey: string | undefined;
  let sourceDraft: {targets: string; locations: string | undefined} | undefined;
  let inputDirty = false, preferredMode: ScoreNoteInput['kind'] | undefined;
  let entering = false, cursor: ScorePosition | undefined, durationDirty = false, durationKey = '', positionDirty = false;
  let enteringRest = false, enteringChord = false;
  let screenMode: ScreenNoteInputKind | undefined;
  let insertionMode = false, insertionScope: ScoreInsertion['scope'] = 'voice';
  let pendingSymbol: ScoreSymbolCatalogChoice | undefined;
  let pendingSymbolPreview: HTMLElement | undefined;
  let clefDraft: ReturnType<typeof createClefProperties> | undefined;
  type StaffInspection = ScoreStaffTuningInspection | ScoreStaffRoleInspection;
  type StaffPropertiesForm = Omit<ReturnType<typeof createTuningProperties>, 'show' | 'command'> & { command(): ScoreOwnerEdit | undefined };
  let staffProperties: { form: StaffPropertiesForm; revision: number; stale: boolean; inspection?: StaffInspection;
    reopen(position: ScoreStaffRolePosition, focusForm?: boolean): void } | undefined;
  let staffPropertiesTask: { done: Promise<void>; finish(): void } | undefined;
  let inputDraftGeneration = 0, durationDraftGeneration = 0;
  let propertiesBeforeEntry: { selection: ViewSelection; revision: number; pitch: string | undefined; rhythm: string | undefined } | undefined;
  let draining: Promise<void> | undefined, inserting = false;
  let entryIntent = 0;
  type ViewPosition = { cursor: ScorePosition | undefined; selection: FoundAnnotations | { kind: 'notes'; ids: string[]; writtenIds?: string[] | undefined; anchor?: string | undefined } | { kind: 'symbol' | 'tuplet'; id: string } };
  let snapValue = '1';
  const snap = createScoreSnap(snapValue, value => { snapValue = value; }); positionContent.append(snap.element);
  let transformDraft: { ticket: ScoreSelectionTicket; prior: ViewPosition; form: ReturnType<typeof createTransformProperties | typeof createRhythmPassageProperties | typeof createVoiceExchangeProperties> } | undefined;
  let selectionForm: (ReturnType<typeof createBeamProperties> & { refresh?(busy: boolean): void }) | undefined;
  function inspectSelectedNotes<T>(minimum: number, inspect: (index: typeof indexed, ids: string[]) => T) {
    let checked: { index: typeof indexed; selection: ViewSelection; result?: T };
    return () => {
      if (checked?.index === indexed && checked.selection === selection) return checked.result;
      checked = { index: indexed, selection };
      if (selection.kind === 'notes' && selection.ids.size >= minimum) {
        try { checked.result = inspect(indexed, [...selection.ids]); }
        catch (error) { if (!(error instanceof ScoreError)) throw error; }
      }
      return checked.result;
    };
  }
  const currentBeamSelection = inspectSelectedNotes(2, beamSelection);
  const currentVoiceSelection = inspectSelectedNotes(1, voiceDistributionSelection);
  const currentStaffSelection = inspectSelectedNotes(1, staffDistributionSelection);
  let instrumentPart: { index: typeof indexed; partId: string; supported: boolean } | undefined;
  function supportsChanges(partId: string) {
    if (instrumentPart?.index !== indexed || instrumentPart.partId !== partId)
      instrumentPart = { index: indexed, partId, supported: supportsInstrumentChanges(indexed, partId) };
    return instrumentPart.supported;
  }
  let tupletDraft: ReturnType<typeof createTupletProperties> | undefined;
  let contextIntent = 0;
  let dragTicket: ScoreTransformTicket | undefined;
  let dragPrior: ViewPosition | undefined;
  let transformSubmitting = false;
  type ViewEdit = { before: ViewPosition; after: ViewPosition };
  const cursorHistory: ViewEdit[] = [], cursorFuture: ViewEdit[] = [];
  let historyRevision = state.document.revision, historyPending: Promise<void> | undefined;
  type CursorCheckpoint = { revision: number; before: ViewPosition };
  let addPartSubmission: CursorCheckpoint | undefined;
  let activeOperation: { revision: number; generation: number; invalidated: boolean; keepsStaffNumbers: boolean; propertyTargets: string | undefined } | undefined;
  type EntryInput = {
    duration: WrittenDuration;
    input: ScoreNoteInput | { kind: 'screen'; note: ScreenNoteInput } | undefined;
    chord: boolean;
    position?: ScorePosition;
  };
  type InstrumentChoice = { scope: string; id: string };
  let instrumentChoice: InstrumentChoice | undefined;
  const inputs: (EntryInput & { insertion?: ScoreInsertion; instrument: InstrumentChoice | undefined })[] = [];

  function button(label: string): HTMLButtonElement {
    const node = document.createElement('button'); node.type = 'button'; node.className = 'secondary'; node.dataset.label = label; node.textContent = t(label); return node;
  }
  function menuIconButton(label: string, path: string) {
    const item = button(label), caption = document.createElement('span');
    caption.dataset.label = label; caption.textContent = item.textContent;
    delete item.dataset.label;
    item.replaceChildren(createScoreIcon(path), caption);
    return item;
  }
  function iconButton(label: string, path: string): HTMLButtonElement {
    const node = createScoreIconButton(t(label), path); node.dataset.iconLabel = label; return node;
  }
  function field(label: string, input: HTMLElement): HTMLLabelElement {
    const node = document.createElement('label'), caption = document.createElement('span'); caption.dataset.label = label; caption.textContent = t(label); node.append(caption, input); return node;
  }
  function decorateCommand(control: HTMLButtonElement, id: ScoreCommandId) {
    decorateScoreCommand(control, id, undefined, shortcutConfig());
    commandControls.set(control, id);
  }
  function commandButton(id: ScoreCommandId, action: () => void): HTMLButtonElement {
    const control = button(present(id).label);
    decorateCommand(control, id);
    control.addEventListener('click', action);
    return control;
  }
  function commandTooltip(control: HTMLButtonElement, id: ScoreCommandId) {
    const presentation = present(id);
    control.classList.add('action-tooltip'); control.removeAttribute('title');
    control.dataset.tooltip = [t(presentation.label), presentation.shortcut].filter(Boolean).join(' · ');
    updateScoreCommandShortcut(control, presentation);
  }
  function transposeSelection(offset: number) {
    if (entering || busy || readOnly || disposed || transformDraft) return;
    try { edit(selectedNotes().filter(note => note.pitch).map(note => ({ type: 'set-pitch', noteId: note.id, pitch: nudgePitch(note.pitch!, offset) }))); }
    catch (reason) { showError(reason); }
  }
  function selectAllNotes() {
    if (busy || readOnly || disposed) return;
    closeContextDrafts();
    stopEntry();
    const ids = orderedNotes().map(note => note.id), anchor = selectedAnchor();
    selection = { kind: 'notes', ids: new Set(ids), writtenIds:ids, anchor: anchor && ids.includes(anchor) ? anchor : ids[0] };
    render();
  }
  function discardPitchDraft() { drums.reset(); inputDirty = false; propertiesKey = undefined; inputDraftGeneration++; }
  function discardDurationDraft() { durationDirty = false; durationKey = ''; durationDraftGeneration++; }
  function discardNotePropertyDrafts() {
    discardPitchDraft();
    discardDurationDraft();
  }
  const pitchFieldValues = () => JSON.stringify([inputMode.value, pitch.value, accidental.value, octave.value, string.value, fret.value, drums.input()]);
  const durationFieldValues = () => JSON.stringify([noteValue.value, dots.value]);
  function stopEntry() {
    if (entering) {
      const prior = propertiesBeforeEntry;
      if (prior?.selection === selection && prior.revision === state.document.revision) {
        if (prior.pitch !== pitchFieldValues()) discardPitchDraft();
        if (prior.rhythm !== durationFieldValues()) discardDurationDraft();
      } else discardNotePropertyDrafts();
      propertiesBeforeEntry = undefined;
    }
    entering = false;
    retireInputGestures();
  }
  function retireInputGestures() {
    instrumentChoice = undefined;
    entryIntent++;
    inputs.length = 0;
  }
  function orderedNotes() {
    return [...index.notes].sort((left, right) => index.parts.findIndex(part => part.id === left.partId) - index.parts.findIndex(part => part.id === right.partId)
      || new Fraction(left.at).compare(right.at) || left.staff - right.staff || left.voice.localeCompare(right.voice)
      || (left.midiPitch ?? -1) - (right.midiPitch ?? -1));
  }
  function expandSelection(ids: Iterable<string>): Set<string> {
    return new Set([...selectionGroups(ids)].flatMap(group => group.map(note => note.view.id)));
  }
  function selectionGroups(ids: Iterable<string>) {
    return new Set([...ids].flatMap(id => ties.groups.has(id) ? [ties.groups.get(id)!] : []));
  }
  function canFindNotes() { return !busy && !readOnly && !historyPending && !disposed; }
  function cancelNoteNavigation() {
    noteNavigation?.focus.dispose();
    noteNavigation = undefined;
  }
  function closeFind(restoreFocus = false) {
    if (!noteFind && !symbolFind) return;
    symbolFind?.element.remove();
    symbolFind = undefined;
    cancelNoteNavigation();
    noteFind?.dispose();
    noteFind = undefined;
    findIndex = undefined;
    symbolFindIndex = undefined;
    if (restoreFocus) {
      canvas.element.focus({ preventScroll: true });
      render();
    }
  }
  function openNoteFind() {
    if (!canFindNotes()) return;
    if (symbolFind) closeFind();
    if (!noteFind || entering) {
      closeContextDrafts();
      stopEntry();
      if (!noteFind) {
        noteFind = createScoreNoteFindPanel({
          iconButton,
          onCriteria() { cancelNoteNavigation(); refreshNoteFind(); },
          onAction: findAction,
        });
        propertyRow.prepend(noteFind.element);
        noteFind.translate();
      }
      render();
    }
    noteFind.focus();
  }
  function symbolIndex() {
    if (symbolFindIndex?.source !== indexed) symbolFindIndex = { source: indexed, data: indexScoreSymbolFind(indexed) };
    return symbolFindIndex.data;
  }
  function selectedAnnotations() {
    if (selection.kind !== 'annotations') return [];
    const { byId } = symbolIndex();
    return selection.ids.flatMap(id => byId.get(id) ?? []);
  }
  function reconcileAnnotations(previous: FoundAnnotations): ViewSelection {
    const { byId } = symbolIndex();
    const ids = previous.ids.filter(id => byId.has(id));
    return ids.length ? { kind: 'annotations', ids, anchor: ids.includes(previous.anchor) ? previous.anchor : ids[0]! }
      : { kind: 'notes', ids: new Set() };
  }
  function openSymbolFind() {
    if (!canFindNotes()) return;
    if (noteFind) closeFind();
    closeContextDrafts(); stopEntry();
    if (!symbolFind) {
      symbolFind = createSymbolFindPanel({
        iconButton, onCriteria() { cancelNoteNavigation(); refreshControls(); }, onAction: symbolFindAction,
      });
      propertyRow.prepend(symbolFind.element); symbolFind.translate();
    }
    render(); symbolFind.focus();
  }
  function updateAnnotations(edits: readonly ScoreOwnerEdit[]) {
    if (!edits.length || !canFindNotes() || selection.kind !== 'annotations') return;
    const revision = state.document.revision;
    void run(async () => {
      // The owner returns one target. Reconcile the complete selection against the confirmed projection.
      const { edit: _singleTarget, ...snapshot } = await submitEdits(edits, revision);
      return snapshot;
    });
  }
  function symbolFindAction(action: SymbolFindAction, origin: HTMLButtonElement) {
    if (action === 'close') { closeFind(true); return; }
    if (!symbolFind || !canFindNotes()) return;
    if (action === 'apply') {
      const targets = selectedAnnotations(), strokes = symbolFind.strokes();
      if (strokes !== undefined && targets.length && targets.every(e => e.kind === targets[0]!.kind && e.strokes !== undefined))
        updateAnnotations(strokeEdits(targets, strokes));
      return;
    }
    const hits = symbolFind.matches(symbolIndex().entries);
    if (!hits.length) return;
    const active = selection.kind === 'annotations' ? selection.anchor : undefined;
    const current = hits.findIndex(e => e.id === active);
    const next = action === 'select' ? Math.max(0, current) : nextMatchIndex(current, hits.length, action);
    const anchor = hits[next]!;
    closeContextDrafts(); stopEntry(); discardNotePropertyDrafts();
    selection = { kind:'annotations', ids: action === 'select' ? hits.map(e => e.id) : [anchor.id], anchor: anchor.id };
    cursor = anchor.position; positionDirty = false;
    render(); origin.focus({preventScroll:true});
    trackNoteNavigation(current => revealFindPosition(anchor.position, current, () => {
      if (!canvas.focusAnnotation?.(anchor.id)) canvas.element.focus({preventScroll:true});
    }));
  }
  function nextMatchIndex(active: number, count: number, direction: 'previous' | 'next') {
    if (active < 0) return direction === 'next' ? 0 : count - 1;
    return (active + (direction === 'next' ? 1 : -1) + count) % count;
  }
  function findMatches(panel: ReturnType<typeof createScoreNoteFindPanel>) {
    const overrides = state.document.soundingPitchOverrides;
    if (!findIndex || findIndex.source !== indexed || findIndex.overrides !== overrides)
      findIndex = { source: indexed, overrides, entries: indexScoreNoteFind(indexed, overrides) };
    const { entries } = findIndex;
    const criteria = panel.criteria();
    const matches = criteria ? matchScoreNotes(entries, criteria) : [];
    const selected = selectedIds(), anchor = selectedAnchor();
    const filtered = matches.filter(({ note }) => selected.has(note.id));
    const active = matches.findIndex(({ note }) => note.id === anchor);
    return { entries, matches, filtered, active, anchor, canFilter: criteria !== undefined && selected.size > 0 };
  }
  function refreshNoteFind() {
    if (!noteFind) return;
    const { entries, matches, filtered, active, canFilter } = findMatches(noteFind);
    const summarize = (hits: readonly ScoreNoteFindEntry[]) => {
      const groups = selectionGroups(hits.map(({ note }) => note.id));
      return { count: groups.size, includesTies: [...groups].reduce((total, group) => total + group.length, 0) > hits.length };
    };
    const all = summarize(matches), narrowed = summarize(filtered);
    noteFind.update(entries, index.parts, {
      enabled: canFindNotes(), matchCount: matches.length, activeMatch: active < 0 ? undefined : active,
      selectCount: all.count, filterCount: narrowed.count, selectIncludesTies: all.includesTies, filterIncludesTies: narrowed.includesTies,
      canFilter,
    });
  }
  function findAction(action: ScoreNoteFindAction, origin: HTMLButtonElement) {
    if (action === 'close') { closeFind(true); return; }
    if (!noteFind || !canFindNotes()) return;
    const { matches, filtered, active, anchor: current, canFilter } = findMatches(noteFind);
    let hits = matches;
    if (action === 'filter') {
      if (!canFilter) return;
      hits = filtered;
    } else if (!matches.length) {
      return;
    } else if (action === 'next' || action === 'previous') {
      hits = [matches[nextMatchIndex(active, matches.length, action)]!];
    }
    closeContextDrafts();
    stopEntry();
    discardNotePropertyDrafts();
    const anchor = hits.find(({ note }) => note.id === current) ?? hits[0];
    selection = { kind: 'notes', ids: expandSelection(hits.map(({ note }) => note.id)), writtenIds:hits.map(({note})=>note.id), anchor: anchor?.note.id };
    if (anchor) cursor = anchor.position;
    positionDirty = false;
    cancelNoteNavigation();
    render();
    if (anchor) {
      origin.focus({ preventScroll: true });
      locateFindResult(anchor);
    }
  }
  function trackNoteNavigation(action: (current: () => boolean) => Promise<void>, originId?: string) {
    cancelNoteNavigation();
    const focus = watchScoreFocus(), view = viewGeneration, ownerDocument = owner.document, paginated = pageView;
    const request = {focus, task: Promise.resolve(), originId};
    noteNavigation = request;
    const current = () => noteNavigation === request && canFindNotes() && focus.isHeld()
      && view === viewGeneration && paginated === pageView
      && ownerDocument.revision === owner.document.revision && ownerDocument.xml === owner.document.xml;
    request.task = action(current).catch(reason => { if (current()) showError(reason); })
      .finally(() => { if (noteNavigation === request) cancelNoteNavigation(); });
  }
  async function revealFindPosition(position: ScorePosition, current: () => boolean, focus: () => void) {
    const originalSelection = selection, original = state.document;
    const ownsSelection = () => current() && originalSelection === selection
      && original.revision === state.document.revision && original.xml === state.document.xml;
    await work;
    if (!ownsSelection()) return;
    const unfolding = canvas.unfoldPosition?.(position);
    if (unfolding) { await unfolding; await work; }
    if (!ownsSelection()) return;
    canvas.revealPosition?.(position);
    focus();
  }
  function revealSelectedNote(id: string, position: ScorePosition, current: () => boolean) {
    return revealFindPosition(position, current, () => {
      if (canvas.unresolvedNotes().some(note => note.id === id)) {
        noteList.value = id; noteList.focus({preventScroll:true});
      } else if (canvas.focusNote) canvas.focusNote(id);
      else canvas.element.focus({preventScroll:true});
    });
  }
  function locateFindResult(anchor: ScoreNoteFindEntry) {
    trackNoteNavigation(current => revealSelectedNote(anchor.note.id, anchor.position, current));
  }
  function locateSourceNote() {
    const notes = selectedNotes(), mark = notes.length === 1 && state.document.sourceFingerings?.[notes[0]!.id];
    if (!mark || !canFindNotes() || !options.actions.sourceView || !owner.sources?.some(source => source.id === mark.sourceId)) return;
    const revision = state.document.revision;
    canvas.element.focus({preventScroll:true});
    setEditingView(owner, mark.sourceId, FULL_SCORE_LAYOUT_ID);
    trackNoteNavigation(async current => {
      await update(owner);
      const source = state.document, awaitingSelection = selection;
      await work;
      if (!current() || selection !== awaitingSelection || state.sourceId !== mark.sourceId || source.revision !== revision
        || source.xml !== state.document.xml || source.revision !== state.document.revision) return;
      const note = indexed.notes.get(mark.localNoteId)?.view;
      if (!note) return;
      selection = {kind:'notes', ids:expandSelection([note.id]), anchor:note.id};
      cursor = notePosition(indexed, note); positionDirty = false;
      render();
      await revealSelectedNote(note.id, cursor, current);
    }, notes[0]!.id);
  }
  function selectedNotes(): ScoreNote[] {
    const groups = selectionGroups(selectedIds());
    return [...groups].map(group => (group.find(note => note.view.id === selectedAnchor()) ?? group[0]!).view);
  }
  function propertyTargets(notes: readonly ScoreNote[]) {
    return JSON.stringify([editingView(state), displayedLayout, activeMode(), selectedAnchor(), notes.map(note => note.id)]);
  }
  function retirePropertyTarget() {
    if (activeOperation) activeOperation.propertyTargets = undefined;
    discardNotePropertyDrafts();
  }
  function refreshFingering(notes: readonly ScoreNote[]) {
    const marks = state.document.sourceFingerings;
    const marked = marks ? notes.filter(note => marks[note.id]) : [];
    if (marked.length || sourceDraft || activeOperation?.propertyTargets !== undefined) {
      const targets = propertyTargets(notes);
      const locations = marked.length ? JSON.stringify(marked.map(({id}) => {
        const mark = marks![id]!;
        return [id, mark.sourceId, mark.localNoteId, mark.measureIndex, mark.staff];
      })) : undefined;
      const sameTargets = (sourceDraft?.targets ?? activeOperation?.propertyTargets) === targets;
      // A local property receipt can resolve the reference while either property group has newer input.
      const resolvedHere = !locations && activeOperation?.propertyTargets === targets && isLocalRevision(state.document.revision);
      if (!entering && (!sameTargets || sourceDraft?.locations !== locations && !resolvedHere)) retirePropertyTarget();
      const keepDraft = sourceDraft && sameTargets && (inputDirty || durationDirty);
      sourceDraft = locations || keepDraft ? {targets, locations} : undefined;
    }
    sourceReference.hidden = entering || !marked.length;
    if (sourceReference.hidden) return;
    const note = notes.length === 1 ? marked[0] : undefined;
    const mark = note && state.document.sourceFingerings![note.id]!;
    const sources = owner.sources ?? [], ordinal = sources.findIndex(item => item.id === mark?.sourceId);
    const source = sources[ordinal];
    const location = mark ? t('Source {number} · bar in source order {measure} · staff {staff} · {source}', {
      number: ordinal >= 0 ? String(ordinal + 1) : mark.sourceId, measure: String(mark.measureIndex + 1),
      staff: String(mark.staff), source: source?.title || t('Untitled score'),
    }) : '';
    fingering.textContent = note ? sourceFingeringLabel(state.document, note) ?? '' : t('Source fingerings: {count}', {count:String(marked.length)});
    goToSource.hidden = !source || !options.actions.sourceView;
    const label = [t('Go to source note'), location].filter(Boolean).join(' · ');
    goToSource.setAttribute('aria-label', label); goToSource.dataset.tooltip = label;
    fingering.title = goToSource.hidden ? location : '';
  }
  function activeNamedLayout() {
    return namedLayoutId() ? layoutRead(owner)?.layout : undefined;
  }
  function allowedVoices(position: Pick<ScorePosition, 'partId' | 'staff'>) {
    const layout = activeNamedLayout();
    if (!layout?.partSelections) return;
    const staff = layoutNativeStaff(layout, position.partId, position.staff);
    return layout.partSelections.find(part => part.partId === position.partId)?.staves.find(row => row.staff === staff)?.voices;
  }
  function entryVoice(position: Pick<ScorePosition, 'partId' | 'staff' | 'measureIndex'>, current = cursor) {
    const candidate = inputVoice(index, position, current);
    const allowed = allowedVoices(position);
    return allowed && !allowed.includes(candidate) ? allowed[0]! : candidate;
  }
  function inputPosition(): ScorePosition | undefined {
    const note = selectedNotes()[0] ?? index.notes[0];
    const position = cursor ?? (note ? notePosition(indexed, note) : firstWritablePosition(indexed));
    return position && { ...position, voice: entryVoice(position, position) };
  }
  function selectedTuplets():ScoreTupletGroup[] {
    if(selection.kind==='tuplet') {
      const group=tuplets.get(selection.id);
      return group?[group.view]:[];
    }
    if(selection.kind!=='notes' || !selection.ids.size)return [];
    const ids=[...selection.ids];
    return [...tuplets.values()].map(group=>group.view).filter(group=>ids.every(id=>group.noteIds.includes(id))).sort((a,b)=>b.depth-a.depth);
  }
  function editingView(snapshot: ScoreWorkspaceState, sourceId = snapshot.sourceId) {
    if (!snapshot.sources) return 'leaf';
    return sourceId === undefined ? 'project' : `source:${sourceId}`;
  }
  const fullProject = () => editingView(owner, selectedSource) === 'project';
  function insertionFields() {
    return insertionMode && !fullProject() ? { insertion: { scope: insertionScope } } : {};
  }
  function toggleInsertion() {
    if (insertToggle.disabled || disposed) return;
    insertionMode = !insertionMode;
    refreshControls();
    canvas.element.focus({ preventScroll: true });
  }
  function deletableNotes(notes = selectedNotes()) {
    return insertionMode && !fullProject() ? notes : notes.filter(note => note.kind !== 'rest');
  }
  function hasContextDraft() {
    return !!documentInfoForm || !!layoutForm || !!clefDraft || !!partForm || !!addPartForm || !!deletePartForm || !!staffStructureDraft || !!insertForm
      || !!selectionForm || !!tupletDraft || !!symbolForm || !symbolPicker.hidden || !!transformDraft || !!clipboardForm || !!staffProperties;
  }
  function showPitchFields(value: WrittenPitch) {
    const alter = String(value.alter ?? 0);
    for (const option of accidental.querySelectorAll('option[data-custom]')) option.remove();
    if (![...accidental.options].some(option => option.value === alter)) {
      const option = document.createElement('option');
      option.value = option.textContent = alter;
      option.dataset.custom = 'true'; accidental.append(option);
    }
    pitch.value = value.step; accidental.value = alter; octave.value = String(value.octave);
  }
  function workspaceFocus() {
    const focused = document.activeElement;
    return element.contains(focused) && document.hasFocus() ? focused : undefined;
  }
  function operationFocus() {
    // Context forms own their asynchronous handoff to the edited score position.
    return activeOperation?.propertyTargets !== undefined || historyPending ? workspaceFocus() : undefined;
  }
  function refreshControls(focused = operationFocus()) {
    const currentDiagnostics = state.document.diagnostics ?? [];
    diagnostic.textContent = currentDiagnostics.map(message => window.LiveSmithI18n?.format(message) ?? formatUiMessage(message)).join('\n');
    diagnostic.hidden = !currentDiagnostics.length;
    updateWindowSummary();
    for (const control of [occurrence, startBeat, sourceStart, sourceEnd, separate, moveOccurrence, placeOccurrence, applyWindow, clearWindow]) control.disabled = busy || readOnly;
    heading.textContent = index.title || t('Untitled score');
    sourcePicker.disabled = viewNavigationBusy();
    undo.disabled = !!pendingView || (busy && !inserting) || hostReadOnly || !!historyPending || (!state.canUndo && !inserting); redo.disabled = !!pendingView || busy || hostReadOnly || !!historyPending || !state.canRedo;
    noteList.disabled = busy || readOnly;
    const notes = selectedNotes();
    addReview.disabled=busy||readOnly||!!historyPending;showReview.setAttribute('aria-checked',String(showComments));reviewPanel.refresh();
    const contextDraftActive = hasContextDraft();
    cueNote.disabled = busy || readOnly || !!historyPending || contextDraftActive || !notes.length;
    const cueFlags = [...selectedIds()].map(id => indexed.notes.get(id)!.view.cue);
    const cueChecked = cueFlags.some(Boolean) ? cueFlags.every(Boolean) ? 'true' : 'mixed' : 'false';
    cueNote.setAttribute('aria-checked', cueChecked);
    properties.hidden = (!reviewPanel.element.hidden && !contextDraftActive) || !!selectionForm || !!documentInfoForm || !!layoutForm || !!clefDraft || !!tupletDraft || !arrangement.hidden || (!contextDraftActive && !entering && !notes.length);
    position.hidden = !cursor;
    const annotation = selectedTarget();
    const found = selectedAnnotations();
    deleteLabel.dataset.label = found.length ? 'Delete selected symbols' : annotation ? isDeclaration(annotation) || isProjectTiming(annotation) ? 'Delete symbol' : !('kind' in annotation) ? 'Delete marking group' : annotation.kind === 'endpoint' ? 'Delete endpoint' : 'Delete annotation' : 'Delete note'; deleteLabel.textContent = t(deleteLabel.dataset.label);
    const canDeleteSymbol = annotation && (isProjectTiming(annotation) || projectSection(annotation.id) || (isDeclaration(annotation)
      ? editableDeclaration(annotation) && !(symbolForm && 'createsMeter' in symbolForm && symbolForm.createsMeter())
      : !('generated' in annotation && annotation.generated) && !annotation.diagnostics.some(value => value.code === 'duplicate-id')));
    const filtered = !layoutAllowsStructure(activeNamedLayout());
    const sourceRequired = instrumentChangeRestriction();
    const lockedStructure = annotation && (filtered && (isProjectTiming(annotation) || projectSection(annotation.id))
      || sourceRequired && instrumentMarker(annotation));
    remove.disabled = busy || readOnly || !!historyPending || !!lockedStructure
      || (selection.kind === 'annotations' ? !found.length || found.some(e => !e.removable)
        : selection.kind === 'symbol' ? !canDeleteSymbol : !deletableNotes(notes).length);
    remove.title = lockedStructure ? t('Open the full score or its source to change the score structure.') : found.some(e => !e.removable) ? t('The written rhythm of a selected tremolo cannot be restored.') : '';
    selectedLabel.textContent = clipboardFeedback ? t(clipboardFeedback) : notes.length ? t('{count} selected', { count: String(notes.length) }) : '';
    rangeHint.textContent = !entering && notes.length === 1 ? rangeWarningLabel(notes[0]!.rangeStatus) ?? '' : '';
    rangeHint.hidden = !rangeHint.textContent;
    refreshFingering(notes);
    const locked = !!historyPending || readOnly || (entering ? !cursor : !notes.length);
    const disabled = locked || (busy && !inserting), unavailable = disabled || contextDraftActive;
    const editingSameTargets = activeOperation?.propertyTargets !== undefined && !activeOperation.invalidated
      && activeOperation.generation === viewGeneration && activeOperation.propertyTargets === propertyTargets(notes);
    const draftDisabled = locked || contextDraftActive || (busy && !inserting && !editingSameTargets);
    goToSource.setAttribute('aria-disabled', String(unavailable));
    for (const node of notePropertyNodes) for (const control of [node, ...node.querySelectorAll('input,select,button')]) {
      if (control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLButtonElement) {
        control.disabled = node === pitchGroup || node === durationGroup ? draftDisabled : unavailable;
      }
    }
    const entryContext = entering && cursor ? positionContext(indexed, cursor) : undefined;
    const entries = entering && cursor ? entryContext ? [entryContext] : [] : notes.map(note => indexed.notes.get(note.id)!);
    const strings = (entries[0]?.tuning ?? []).flatMap((value, position) => value !== undefined && entries.every(entry => entry.tuning?.[position] !== undefined) ? [position + 1] : []);
    const hasTuning = strings.length > 0;
    const nextPropertiesKey = JSON.stringify([state.document.revision, entering ? cursor : notes.map(note => [note.id, note.pitch, note.tab]), entries.map(entry => [entry.tuning, entry.clef])]);
    if (propertiesKey !== nextPropertiesKey) {
      propertiesKey = nextPropertiesKey;
      const previousString = string.value;
      const emptyOption = !!sourceDraft || (entering || inputDirty) && previousString === '' && string.options[0]?.value === '';
      string.replaceChildren(...strings.map(value => { const option = document.createElement('option'); option.value = String(value); option.textContent = String(value); return option; }));
      if (emptyOption && hasTuning) string.prepend(document.createElement('option'));
      if ((inputDirty || entering) && (previousString === '' && emptyOption || strings.includes(Number(previousString)))) string.value = previousString;
      if (!inputDirty && !entering) {
        const first: WrittenPitch = notes[0]?.pitch ? displayedScorePitch(index, notePosition(indexed, notes[0]), notes[0].pitch) ?? notes[0].pitch : { step: 'C', octave: 4 };
        showPitchFields(first);
        string.value = sourceDraft?.locations ? '' : String(notes[0]?.tab?.string ?? strings[0] ?? '');
        fret.value = sourceDraft?.locations ? '' : String(notes[0]?.tab?.fret ?? 0);
      }
    }
    const partId = entering ? cursor?.partId : notes[0]?.partId;
    const entryPart = index.parts.find(part => part.id === partId);
    let catalog = entryPart?.percussion;
    if (catalog?.some(item => item.keys)) {
      try { catalog = entering && cursor ? percussionAt(indexed,cursor) : notes[0] && percussionAtNote(indexed,indexed.notes.get(notes[0].id)!); }
      catch (reason) { catalog = undefined; showError(reason); }
    }
    const hasDrums = !!catalog?.length && (entering || notes.every(note => note.partId === partId && note.kind !== 'pitched'));
    const editedDrum = !entering && notes.some(note => note.kind === 'unpitched');
    const percussionStaff = hasDrums && entries.every(entry => entry.clef === 'percussion');
    drums.update(catalog,index.notes,!entering && !inputDirty ? notes[0]?.percussion : undefined);
    const available = (mode: string) => mode === 'unpitched' ? hasDrums : !editedDrum && !percussionStaff && (mode !== 'tab' || hasTuning);
    for (const item of inputMode.options) item.disabled = !available(item.value);
    const defaultMode = hasDrums && (editedDrum || entries[0]?.clef === 'percussion' || !notes.some(note => note.kind === 'pitched')) ? 'unpitched' : entries[0]?.clef === 'TAB' && hasTuning ? 'tab' : 'pitched';
    inputMode.value = preferredMode && available(preferredMode) ? preferredMode : defaultMode;
    modeField.hidden = [...inputMode.options].filter(item => !item.disabled).length < 2;
    const drumMode = inputMode.value === 'unpitched';
    for (const label of drumFields) label.hidden = !drumMode;
    for (const control of drums.controls) control.disabled = draftDisabled || !drumMode;

    const pitchedEntry = entering && !enteringRest && (!drumMode || screenMode && entryContext?.clef !== 'percussion') ? cursor : undefined;
    try { refreshEntryInstruments(pitchedEntry, !entering && !drumMode ? notes : [], draftDisabled); }
    catch (reason) { refreshEntryInstruments(undefined, [], true); showError(reason); }
    const tabMode = inputMode.value === 'tab';
    for (const label of pitchFields) label.hidden = tabMode || drumMode || editedDrum;
    for (const label of tabFields) label.hidden = !tabMode;
    const pitchContextKnown = entering ? !cursor || octaveLineOffset(index, cursor) !== undefined : notes.every(note => octaveLineOffset(index, notePosition(indexed, note)) !== undefined);
    for (const control of [pitch, accidental, octave]) control.disabled = draftDisabled || tabMode || drumMode || editedDrum || !pitchContextKnown;
    for (const control of [string, fret]) control.disabled = draftDisabled || !tabMode;
    apply.dataset.label = entering ? enteringRest ? 'Insert rest' : 'Insert note' : 'Apply'; apply.textContent = t(apply.dataset.label);
    entryToggle.disabled = readOnly || !!historyPending || (busy && (!inserting || !entering)) || (!entering && !inputPosition());
    entryToggle.setAttribute('aria-pressed', String(entering));
    restInput.hidden = true;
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
    if (transformDraft) { split.disabled = true; remove.disabled = true; }
    addAnnotation.disabled = busy || readOnly || !inputPosition(); chooseAnnotation.disabled = busy || !symbolTargets().length && !state.document.layoutWords?.hidden.length;
    for (const control of [cutClipboard, copyClipboard, pasteClipboard, insertMeasuresButton, deletePartButton, addPartButton]) control.hidden = fullProject();
    arrange.hidden = !fullProject() || !owner.occurrences?.length;
    arrange.disabled = busy || readOnly || !!historyPending;
    for (const control of [projectMeter, projectTempo]) { control.hidden = !!selectedSource; control.disabled = busy || readOnly || !!historyPending || !inputPosition(); }
    if (arrange.hidden) arrangement.hidden = true;
    cutClipboard.disabled = copyClipboard.disabled = !options.actions.clipboard || busy || readOnly || !!historyPending || !notes.length || !selectedAnchor();
    savePassage.hidden = insertPassage.hidden = !options.actions.passages;
    savePassage.disabled = busy || readOnly || !!historyPending || !notes.length || !selectedAnchor();
    insertPassage.disabled = busy || readOnly || !!historyPending;
    pasteCue.disabled = pasteClipboard.disabled = !options.actions.clipboard || busy || readOnly || !!historyPending;
    swapVoices.disabled = entering || busy || readOnly || !!historyPending || !notes.length;
    const canDistribute = !filtered && !swapVoices.disabled;
    const distribution = canDistribute ? currentVoiceSelection() : undefined;
    splitVoices.disabled = !distribution || distribution.width < 2;
    mergeVoices.disabled = !distribution?.multipleVoices;
    const staves = canDistribute ? currentStaffSelection() : undefined;
    splitStaves.disabled = !staves || staves.staffCount < 2;
    mergeStaves.disabled = !staves || staves.selectedStaves.length < 2;
    retrograde.disabled = scaleRhythm.disabled = move.disabled = copy.disabled = busy || readOnly || !!historyPending || !notes.length;
    newLayout.hidden = layoutSettings.hidden = !!selectedSource;
    newLayout.disabled = layoutSettings.disabled = busy || readOnly || !!historyPending;
    refreshRestMenu();
    for (const item of pitchItems) {
      item.disabled = !options.actions.sourceView || viewNavigationBusy();
      item.setAttribute('aria-checked', String(item.dataset.pitchView === activeMode()));
    }
    pageViewButton.disabled = busy || !!pendingView; pageViewButton.setAttribute('aria-checked', String(pageView));
    documentInfoButton.disabled = busy || readOnly || !!historyPending;
    documentInfoForm?.setBusy(documentInfoButton.disabled);
    layoutForm?.setBusy(busy || readOnly || !!historyPending);
    partsButton.disabled = addPartButton.disabled = busy || readOnly || !!historyPending || !index.parts.length;
    for (const control of [addStaffButton, deleteStaffButton]) {
      control.disabled = busy || readOnly || !!historyPending || fullProject() || !indexed.measures.length;
      control.title = fullProject() ? t('Choose a score source to change its structure.') : '';
    }
    midiButton.hidden = !state.hasMidiTracks || !!namedLayoutId() || !options.actions.inspectMidiControls;
    midiButton.disabled = busy || readOnly || !!historyPending;
    tuningButton.hidden = !options.actions.inspectStaffTuning;
    tuningButton.disabled = busy || readOnly || !!historyPending || !inputPosition() && !tuningPosition();
    staffRoleButton.hidden = !options.actions.inspectStaffRole;
    const staffFocus = focusedStaffPosition() ?? inputPosition();
    staffRoleButton.disabled = busy || readOnly || !!historyPending || !staffFocus;
    const instrumentHint = sourceRequired || (!staffFocus ? 'Select a score position first.'
      : !supportsChanges(staffFocus.partId) ? 'Choose a single pitched staff with one MIDI instrument.' : '');
    instrumentChange.disabled = busy || readOnly || !!historyPending || !!instrumentHint;
    instrumentChange.title = instrumentHint && t(instrumentHint);
    velocityButton.hidden = entering || selection.kind !== 'notes' || !selection.ids.size;
    const velocityNotes = velocitySelection();
    velocityButton.disabled = unavailable || (['attack','release'] as const).every(field => velocityNotes.some(note => note[field] === 'unavailable'));
    beaming.disabled = busy || readOnly || !!historyPending || !currentBeamSelection();
    if (selectionForm?.refresh) selectionForm.refresh(busy || readOnly || !!historyPending);
    else for (const control of selectionForm?.element.querySelectorAll<HTMLButtonElement | HTMLSelectElement>('button,select') ?? []) control.disabled = busy || readOnly;
    editTuplet.hidden = !selectedTuplets().length; editTuplet.disabled = busy || readOnly || !!historyPending;
    createTuplet.disabled = busy || readOnly || !!historyPending || !inputPosition();
    for (const control of tupletDraft?.element.querySelectorAll('input,select,button') ?? []) (control as HTMLInputElement).disabled = busy || readOnly;
    insertMeasuresButton.disabled = busy || readOnly || !!historyPending || !insertPosition();
    insertMeasuresButton.title = insertMeasuresButton.disabled && !insertPosition() ? t('Select a score position first.') : '';
    deletePartButton.disabled = busy || readOnly || !!historyPending || index.parts.length < 2;
    const structureHint = filtered ? t('Open the full score or its source to change the score structure.') : '';
    splitVoices.title = structureHint || (splitVoices.disabled ? t('Select simultaneous notes on the same staff to split voices.') : '');
    mergeVoices.title = structureHint || (mergeVoices.disabled ? t('Select notes from at least two voices on the same staff to merge.') : '');
    splitStaves.title = structureHint || (splitStaves.disabled ? t('Select pitched notes in one multi-staff part.') : '');
    mergeStaves.title = structureHint || (mergeStaves.disabled ? t('Select notes on two or more staves in the same part.') : '');
    for (const control of [partsButton, addPartButton, deletePartButton, staffRoleButton, arrange, projectMeter, projectTempo]) {
      control.disabled ||= filtered;
      control.title = structureHint;
    }
    if (filtered) for (const control of [addStaffButton, deleteStaffButton, insertMeasuresButton]) {
      control.disabled = true;
      control.title = structureHint;
    }
    for (const label of positionFields) label.hidden = !cursor;
    if (cursor) {
      syncPositionFields(!positionDirty);
      const unit = positionBeatType(indexed, cursor), caption = beatField.querySelector('span')!;
      caption.dataset.label = unit ? 'Beat (1/{unit})' : 'Quarter beat'; caption.textContent = t(caption.dataset.label, { unit: String(unit) });
    }
    for (const control of [part, measure, beat, voice, staff]) control.disabled = busy || readOnly || !cursor;
    if (cursor && staff.max === '0') { staff.disabled = true; if (entering) { apply.disabled = true; insertRest.disabled = true; } }
    if (contextDraftActive) for (const node of notePropertyNodes) { node.hidden = true; for (const control of [node, ...node.querySelectorAll('input,select,button')]) if (control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLButtonElement) control.disabled = true; }
    else { selectedLabel.hidden = !selectedLabel.textContent; pitchGroup.hidden = entering && enteringRest; durationGroup.hidden = entering; apply.hidden = !entering && (instrumentField.hidden || !inputDirty && !noteInstrument.value); }
    snap.select.value = snapValue;
    transformDraft?.form.setBusy(busy || readOnly || !!historyPending);
    if (symbolForm) {
      const summaryOnly = 'summaryOnly' in symbolForm && symbolForm.summaryOnly;
      symbolForm.setBusy(busy || !!historyPending || !!pendingView || hostReadOnly && !summaryOnly);
    }
    partForm?.setBusy(busy || readOnly || !!historyPending);
    addPartForm?.setBusy(busy || readOnly || !!historyPending);
    deletePartForm?.setBusy(busy || readOnly || !!historyPending);
    staffStructureDraft?.form.setBusy(busy || readOnly || !!historyPending);
    insertForm?.setBusy(busy || readOnly || !!historyPending);
    staffProperties?.form.setBusy(busy || readOnly || !!historyPending);
    clefDraft?.setBusy(busy || readOnly || !!historyPending);
    refreshNoteFind();
    if (symbolFind) {
      symbolFind.update(symbolIndex(), index.parts, { selected: found, anchor: selection.kind === 'annotations' ? selection.anchor : undefined,
        enabled: canFindNotes(), revision: state.document.revision });
    }
    const screenPlacement = cursor && entryContext && cursor.staff <= entryContext.staffCount;
    const screenFocus = document.hasFocus() && screenInput.element.contains(document.activeElement);
    const targetDiagnostic = screenTargetDiagnostic(entryContext?.clef, screenMode !== 'piano' || pitchContextKnown);
    screenInput.update({
      mode: entering && !contextDraftActive ? screenMode : undefined,
      enabled: !!screenPlacement && canQueueAtCursor() && !enteringRest && !!noteValue.value && !targetDiagnostic &&
        (!positionDirty || !!draining || [measure, beat, voice, staff].every(field => field.validity.valid)),
      waitingForView: !!pendingView && !hostReadOnly,
      tuning: entryContext?.tuning,
      transpose: entryContext?.transpose ?? 0,
      tabStaff: entryContext?.clef === 'TAB',
      setupEnabled: !!screenPlacement && entryContext?.clef !== 'percussion' && !tuningButton.hidden && !tuningButton.disabled,
      diagnostic: targetDiagnostic,
    });
    if (screenFocus && screenInput.element.hidden) canvas.element.focus({ preventScroll: true });
    propertyRow.hidden = ![...propertyRow.children].some(child => !(child as HTMLElement).hidden);
    feedback.hidden = diagnostic.hidden && error.hidden;
    commandTooltip(undo, 'undo'); commandTooltip(redo, 'redo'); commandTooltip(entryToggle, 'noteInput');
    commandTooltip(insertToggle, 'insertMode');
    for (const item of transposeItems) item.disabled = entering || busy || readOnly || !!historyPending || !!transformDraft || !notes.some(note => note.pitch);
    menuUndo.disabled = undo.disabled; menuRedo.disabled = redo.disabled;
    selectAll.disabled = busy || readOnly || !index.notes.length;
    menuFindSymbols.disabled = menuFind.disabled = !canFindNotes();
    menuInput.disabled = entryToggle.disabled; menuInput.setAttribute('aria-pressed', String(entering));
    endInput.disabled = !entering;
    menuEnter.disabled = !entering || apply.disabled;
    menuRest.disabled = restInput.disabled; menuRest.setAttribute('aria-pressed', String(enteringRest));
    const where = annotation ? staffFocus : inputPosition(), inputEnabled = !busy && !readOnly && !historyPending && !contextDraftActive && !!where;
    for (const { kind, item } of screenItems) {
      item.disabled = !inputEnabled;
      item.setAttribute('aria-checked', String(kind === screenMode && !screenInput.element.hidden));
    }
    insertToggle.disabled = (busy && !inserting) || readOnly || !!historyPending || contextDraftActive || !where || fullProject();
    menuInsert.disabled = !inputEnabled || fullProject();
    insertToggle.setAttribute('aria-pressed', String(insertionMode));
    menuInsert.setAttribute('aria-checked', String(insertionMode));
    if (fullProject()) insertToggle.dataset.tooltip = t('Open a source score to use Insert mode.');
    for (const { scope, label, item } of insertionScopes) {
      item.disabled = menuInsert.disabled;
      item.setAttribute('aria-checked', String(scope === insertionScope));
      if (insertionMode && scope === insertionScope) insertToggle.dataset.tooltip += ` · ${t(label)}`;
    }
    addChord.dataset.label = !entering && notes.length === 1 && notes[0]?.kind === 'pitched' ? 'Add chord tone' : 'Chord input';
    addChord.textContent = t(addChord.dataset.label);
    addChord.disabled = !inputEnabled; addChord.setAttribute('aria-checked', String(entering && enteringChord));
    const activeVoice = where?.voice ?? '1';
    const voices = (where && allowedVoices(where)) ?? [...new Set([...index.notes.filter(note => note.partId === where?.partId && note.staff === where.staff).map(note => note.voice), '1', '2', '3', '4', activeVoice])];
    if (voices.length !== menuVoices.length || voices.some((value, index) => value !== menuVoices[index]?.dataset.voice)) {
      menuVoices = voices.map(value => {
        const item = button('Voice'); delete item.dataset.label; item.dataset.voice = value;
        item.dataset.commandLabel = `Voice ${value}`;
        item.setAttribute('role', 'menuitemradio');
        item.addEventListener('click', () => chooseVoice(value));
        return item;
      });
      inputMenu.setItems([...inputCommands, 'separator', ...menuVoices]);
    }
    for (const item of menuVoices) {
      item.textContent = t('Voice {voice}', { voice: item.dataset.voice! });
      item.setAttribute('aria-checked', String(item.dataset.voice === activeVoice));
      item.disabled = !entering || !inputEnabled;
    }
    currentPosition.textContent = where ? [
      scorePartLabel(index.parts, where.partId),
      t('Staff {staff}', { staff: String(where.staff) }),
      t('Voice {voice}', { voice: where.voice }),
      scorePositionLabel(indexed, where),
    ].join(' · ') : '';
    noteTools.update({
      duration: noteValue.value ? { value: noteValue.value as WrittenDuration['value'], dots: Number(dots.value) } : undefined,
      alter: entering || notes.length && notes.every(note => note.pitch && (note.pitch.alter ?? 0) === Number(accidental.value)) ? Number(accidental.value) : undefined,
      rest: enteringRest, chord: enteringChord, entering, voice: activeVoice, voices,
      durationEnabled: !busy && !readOnly && !historyPending && !contextDraftActive && (entering || !!notes.length && notes.every(note => !note.grace)),
      pitchEnabled: !busy && !readOnly && !historyPending && !contextDraftActive && (entering ? !enteringRest && inputMode.value === 'pitched' : !!notes.length && notes.every(note => !!note.pitch)),
      inputEnabled,
    });
    sidebar.updateLayouts(owner.layouts ?? [], selectedSource ? undefined : layoutId, !viewNavigationBusy());
    sidebar.update(index.parts, cursor?.partId, !busy && !readOnly && !historyPending,
      projectTimingTargets(state.timing, state.timingGlyphs, index).map(target => ({ id: target.id, label: pickerLabel(target) })), selection.kind === 'symbol' ? selection.id : undefined, !!selectedSource);
    for (const menu of [editMenu, scoreMenu, inputMenu]) {
      menu.button.disabled = !busy && !menu.hasAvailableActions();
      menu.setBusy(menu === scoreMenu ? viewNavigationBusy() : busy);
    }
    canvas.refreshEntry?.();
    element.setAttribute('aria-busy', String(busy));
    options.fileMenu?.refresh();
    if (focused && (!focused.isConnected || focused.matches(':disabled') || focused.closest('[hidden]'))
      && document.hasFocus() && (document.activeElement === focused || document.activeElement === document.body)) canvas.element.focus({preventScroll:true});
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
    part.value = syncValues ? cursor.partId : previous;
    cursorMeasures(index.parts.find(item => item.id === part.value), syncValues ? String(cursor.measureIndex + 1) : undefined);
    if (!syncValues) return;
    voice.value = cursor.voice; voice.setCustomValidity(''); staff.value = String(cursor.staff);
    staff.max = String(positionContext(indexed, cursor)?.staffCount ?? 0);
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
        next.voice = entryVoice(next);
        voice.value = next.voice;
      }
      voice.setCustomValidity('');
      const allowed = allowedVoices(next);
      if (allowed && !allowed.includes(next.voice)) {
        voice.setCustomValidity(t('Choose a visible staff and voice in this layout.')); return;
      }
      return next;
    } catch { beat.setCustomValidity(t('Choose an exact beat position within this measure.')); return undefined; }
  }
  function chosenDuration(): WrittenDuration | undefined {
    if (!noteValue.value) { showError(new Error('Choose a duration before editing.')); return undefined; }
    return { value: noteValue.value as WrittenDuration['value'], dots: Number(dots.value) };
  }
  function decorateSelection(): ScoreCanvasDecoration {
    if (selection.kind === 'annotations') return { annotationIds: selection.ids };
    if (selection.kind === 'tuplet') return { tupletId: selection.id };
    if (selection.kind === 'notes') return {};
    const target = selectedTarget();
    if (target && isProjectTiming(target)) return { projectSymbolIds: target.glyphIds };
    return target && isDeclaration(target) ? { declarationId: selection.id } : { annotationId: selection.id };
  }
  function render(focused = operationFocus()) {
    refreshControls(focused);
    work = work.catch(() => {}).then(async () => {
      if (disposed) return;
      try {
        const renderedIndex = indexed;
        await canvas.update(state.document, [...selectedIds()], {
          ...(showComments&&state.document.reviewCommentViews?{reviewComments:state.document.reviewCommentViews}:{}),
          viewId: JSON.stringify([layoutId, selectedSource]), ...(showRangeWarnings ? {showRangeWarnings} : {}), ...decorateSelection(),
          ...(pageView && {
            pageView,
            ...(state.document.frontMatter && { frontMatter: state.document.frontMatter }),
            ...(state.document.pageOverrides && { pageOverrides: state.document.pageOverrides }),
          }),
          ...(symbolForm && !symbolStale && 'preview' in symbolForm ? { endpointNoteIds: symbolForm.preview() } : {}),
          ...(revealAnnotation ? { revealAnnotation } : {}),
        });
        if (disposed || renderedIndex !== indexed) return;
        revealAnnotation = undefined;
        refreshRestMenu();
        const unresolved = canvas.unresolvedNotes();
        noteList.hidden = unresolved.length === 0; noteList.replaceChildren(); noteList.setAttribute('aria-label', t('Select note'));
        const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.textContent = t('Select note'); noteList.append(placeholder);
        for (const [position, {id}] of unresolved.entries()) {
          const note = renderedIndex.notes.get(id)!.view;
          const option = document.createElement('option'); option.value = id;
          const part = index.parts.find(part => part.id === note.partId)!;
          const pitch = notePitchLabel(index, note);
          option.textContent = [`${position + 1}. ${scorePartLabel(index.parts, part.id)} · ${scorePositionLabel(indexed, notePosition(indexed, note))} · ${pitch}`,
            note.cue && t('Cue note'), showRangeWarnings && rangeWarningLabel(note.rangeStatus), sourceFingeringLabel(state.document, note)].filter(Boolean).join(' · ');
          noteList.append(option);
        }
        const representatives = selectedNotes();
        const fallback = representatives.length === 1
          ? unresolved.find(note => note.id === representatives[0]!.id) ?? unresolved.find(note => selectedIds().has(note.id))
          : undefined;
        noteList.value = fallback?.id ?? '';
      }
      catch (reason) { if (!disposed) showError(reason); }
    });
  }
  function frozenSelection(anchor = selectedAnchor()): ScoreSelectionTicket | undefined {
    if (!anchor || !indexed.notes.has(anchor)) return;
    const ids = selectedIds().has(anchor) ? [...selectedIds()] : [...expandSelection([anchor])];
    return { revision: state.document.revision, xml: state.document.xml, noteIds: ids, anchorNoteId: anchor };
  }
  function frozenTransform(mode: 'move' | 'copy', anchor: string): ScoreTransformTicket | undefined {
    const selection=frozenSelection(anchor);
    return selection && {...selection,mode,snap:snapValue};
  }
  function validTicket(ticket: ScoreSelectionTicket) { return !disposed && !readOnly && !busy && !historyPending && ticket.revision === state.document.revision && ticket.xml === state.document.xml; }
  function closeTransform(restore = false) {
    const previous = transformDraft; transformDraft = undefined; previous?.form.dispose();
    if (restore && previous) { restorePosition(previous.prior, false); canvas.focusNote?.(previous.prior.selection.kind === 'notes' ? previous.prior.selection.anchor : undefined); }
  }
  function cancelDrag() { dragTicket = undefined; dragPrior = undefined; }
  function cancelInteractions() { canvas.cancelInteraction?.(); cancelDrag(); }
  function openVoiceExchange() {
    if (swapVoices.disabled || selection.kind !== 'notes') return;
    const written=selection.writtenIds ?? [...selection.ids], anchor=selectedAnchor();
    if (!anchor || !written.length) return;
    const ticket:ScoreSelectionTicket={revision:state.document.revision,xml:state.document.xml,noteIds:written,anchorNoteId:anchor};
    if (!validTicket(ticket)) return;
    const continuous=continuousSelection===selection;
    const prior=transformDraft?.prior??capturePosition();closeContextDrafts();stopEntry();
    try {
      const form=createVoiceExchangeProperties(indexed,written,continuous,()=>{if(transformDraft?.ticket===ticket)submitTransform();},()=>{if(transformDraft?.ticket===ticket){closeTransform(true);render();}},state.document.soundTieSources);
      transformDraft={ticket,prior,form};properties.append(form.element);render();form.focus();
    } catch(reason) { showError(reason); }
  }
  function openTransform(mode: 'move' | 'copy' | 'scale' | 'retrograde') {
    const ticket = frozenSelection(); if (!ticket || !validTicket(ticket)) return;
    const prior = transformDraft?.prior ?? capturePosition(); closeContextDrafts();
    stopEntry();
    const cancel = () => { closeTransform(true); render(); };
    if (mode === 'scale' || mode === 'retrograde') {
      const form = createRhythmPassageProperties(indexed,ticket.noteIds,mode,submitTransform,cancel);
      transformDraft = { ticket, prior, form }; properties.append(form.element); render(); form.focus();
      return;
    }
    const note = indexed.notes.get(ticket.anchorNoteId)!.view, target = notePosition(indexed, note);
    const edit: ScoreEventTransform & { target: { partId: string; measureIndex: number; offset: string } } = { type: 'transform-events', mode, noteIds: [...ticket.noteIds], anchorNoteId: ticket.anchorNoteId, target };
    const form = createTransformProperties({ index: indexed, edit, snap: snapValue, count: selectedNotes().length, onSnap: value => { snapValue = value; snap.select.value = value; }, onSubmit: submitTransform, onCancel: cancel });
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
  function matchesCurrentReceipt(document: ScoreWorkspaceState['document']) {
    const canonical = selectedSource ? sourceReceipt?.document : owner.document;
    return document.revision === canonical?.revision && document.xml === canonical.xml;
  }
  function commitTransform(command: ScoreEventTransform | ScoreRhythmScale | ScoreRetrograde | ScoreVoiceExchange, ticket: ScoreSelectionTicket, before?: ViewPosition, focusTarget?: { partId: string; staff: number; sharedAt: string }) {
    if (!validTicket(ticket) || command.type === 'transform-events' && unchangedTransform(command)) return;
    if (before) restorePosition(before, false);
    const submitted = transformDraft, intent = contextIntent;
    const hadFocus = submitted ? submitted.form.element.contains(document.activeElement) : canvas.element.contains(document.activeElement);
    let completed: ScoreWorkspaceState['document'] | undefined;
    transformSubmitting = true;
    void run(async () => {
      const next = await submitEdits([command], ticket.revision);
      const owned = !disposed && !hostReadOnly && intent === contextIntent && (!submitted || transformDraft === submitted);
      if (!owned) { const { edit: _edit, ...snapshot } = next; return snapshot; }
      if (next.edit && !activeOperation?.invalidated && (next.document.revision === state.document.revision || next.document.revision === ticket.revision + 1)) {
        completed = next.document; if (submitted && transformDraft === submitted) closeTransform();
      }
      return next;
    }).then(async accepted => {
      if (!accepted || !completed) return;
      await work;
      if (intent !== contextIntent || disposed || readOnly || !matchesCurrentReceipt(completed) || !hadFocus || !(document.activeElement === document.body || canvas.element.contains(document.activeElement))) return;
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
      const pitch = deriveTransformAnchorPitch(indexed, command, drop.writtenPitch);
      if (!pitch) return;
      command.pitch = pitch;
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
  function errorText(reason: unknown) {
    const display = reason && typeof reason === 'object' && 'displayMessage' in reason && isUiMessage(reason.displayMessage) ? reason.displayMessage : undefined;
    return display === undefined ? t(reason instanceof Error ? reason.message : 'The score could not be updated. Try again.')
      : window.LiveSmithI18n?.format?.(display) ?? formatUiMessage(display);
  }
  function showError(reason: unknown) {
    error.textContent = errorText(reason);
    error.hidden = false; feedback.hidden = false;
  }
  function clearError() { error.hidden = true; error.textContent = ''; feedback.hidden = diagnostic.hidden; }
  const projectSection = (id:string) => fullProject() ? owner.sections?.find(s=>sectionMarkId(s.id)===id || sectionDirectionId(s.id)===id) : undefined;
  function symbolTargets(): ScoreSymbolTarget[] {
    const emptyWords = new Set(index.annotations.filter(mark => !hasAnnotationContent(mark)).map(mark => mark.id));
    const directions = index.directions.filter(d => !projectSection(d.id)).flatMap(direction => {
      if (!direction.childIds.some(id => emptyWords.has(id))) return [direction];
      const childIds = direction.childIds.filter(id => !emptyWords.has(id));
      return childIds.length || direction.hasSound || direction.hasListening || direction.otherTypes.length ? [{...direction, childIds}] : [];
    });
    return [...[...index.declarations, ...index.annotations.filter(hasAnnotationContent), ...directions].filter(value => !state.timingGlyphs?.[value.id]),
      ...projectTimingTargets(state.timing, state.timingGlyphs, index)];
  }
  function pickerLabel(target:ScoreSymbolTarget) {
    const section = projectSection(target.id);
    return section ? [t('Project section'),section.text,t('Project beat')+' '+section.at].join(' · ') : symbolLabel(target,indexed);
  }
  function uniqueTarget(id: string) { const matches = symbolTargets().filter(value => value.id === id); return matches.length === 1 ? matches[0] : undefined; }
  function selectedTarget() { return selection.kind === 'symbol' ? uniqueTarget(selection.id) : undefined; }
  function instrumentChangeRestriction() {
    if (fullProject()) return 'Choose a score source to change its structure.';
    if (namedLayoutId()) return 'Open the full score or its source to change the score structure.';
  }
  function instrumentMarker(target: ScoreSymbolTarget) {
    const entry = isDeclaration(target) ? indexed.declarations.find(item => item.view.id === target.id)
      : !('kind' in target) ? indexed.annotations.directions.find(item => item.view.id === target.id)
      : target.kind === 'words' ? indexed.annotations.annotations.find(item => item.view.id === target.id) : undefined;
    if (!entry || !isInstrumentChangeElement(entry.element)) return;
    const { partId, measureIndex, offset, staff } = symbolPosition(target);
    return { partId, measureIndex, offset, staff: staff ?? 1 };
  }
  function placeSymbol(position: Pick<ScorePosition, 'partId' | 'measureIndex' | 'offset' | 'staff'>, target?: ScoreSymbolTarget, head?: ScoreNote) {
    const choice = pendingSymbol; if (!choice || busy || readOnly || historyPending) return;
    const voice = head?.voice ?? entryVoice(position), measure = indexed.measures.find(measure => measure.partId === position.partId && measure.measureIndex === position.measureIndex);
    if (!measure) return;
    cursor = { ...position, voice }; positionDirty = false;
    const at = measure.start.add(position.offset);
    const note = head ?? (isNoteOwnedSymbol(choice.kind) ? index.notes.find(note => note.partId === position.partId && note.staff === position.staff && note.voice === voice
      && (choice.kind !== 'figured-bass' || !note.grace) && new Fraction(note.at).equals(at)) : undefined);
    selection = { kind: 'notes', ids: new Set(note ? [note.id] : []), ...(note ? { anchor: note.id } : {}) };
    const replace = target && 'kind' in target && target.kind === choice.kind && !(isDeclaration(target) && target.generated) ? target : undefined;
    openSymbol(choice.kind, replace, { preset: choice.preset, staff: position.staff }); symbolForm?.focus();
  }
  function closeSymbol(restore = false) {
    symbolIntent++; symbolForm?.dispose(); symbolForm = undefined; symbolPicker.hidden = true; symbolPicker.replaceChildren(); translatePicker = undefined; pickingEndpoint = false; symbolStale = false;
    const previous = symbolPrior; symbolPrior = undefined;
    if (restore && previous) restorePosition(previous, false);
  }
  function openLyricFlow(position: ScorePosition, noteIds: string[], verse: string, draft?: LyricDraft) {
    if (fullProject()) {
      chooseClipboardSource(state.document.revision, () => {
        const where = inputPosition();
        if (where) openLyricFlow(where, selectedNotes().map(note => note.id), verse);
      });
      return;
    }
    const prior = symbolPrior ?? capturePosition(), menuOrigin = symbolMenuOrigin;
    closeContextDrafts(); symbolPrior = prior; symbolMenuOrigin = menuOrigin; symbolRevision = state.document.revision;
    symbolForm = lyricFlowProperties({ index: indexed, position, noteIds, verse, iconButton, ...(draft ? { draft } : {}),
      onSubmit: submitSymbol, onCancel: dismissSymbol, onReload: next => openLyricFlow(position, noteIds, verse, next) });
    properties.append(symbolForm.element); render(); symbolForm.focus();
  }
  function meterCursor({ partId, measureIndex, offset }: Pick<ScorePosition, 'partId' | 'measureIndex' | 'offset'>, staff: number) {
    const at = { partId, measureIndex, offset, staff };
    cursor = { ...at, voice: entryVoice(at) };
    positionDirty = false;
    return cursor;
  }
  function openSymbol(category: ScoreSymbolCategory = 'words', target?: ScoreSymbolTarget, draft: {
    preservePrior?: boolean; initialVerse?: string; appendFigures?: boolean; preset?: ScoreSymbolPreset | undefined; moving?: boolean; staff?: number | undefined;
  } = {}) {
    const { preservePrior = false, initialVerse, preset, moving = false } = draft;
    const projectTiming = category === 'project-meter' || category === 'project-tempo' || target && isProjectTiming(target);
    const allowsStructure = layoutAllowsStructure(activeNamedLayout()), section = target && projectSection(target.id);
    if (selectedSource && projectTiming) { showError(new Error('Open the project view to edit project timing.')); return; }
    if (!allowsStructure && (projectTiming || category === 'section' || section)) {
      showError(new Error('Open the full score or its source to change the score structure.')); return;
    }
    const previous = preservePrior ? symbolPrior : capturePosition(), menuOrigin = preservePrior && symbolMenuOrigin;
    closeContextDrafts(); symbolPrior = previous; symbolMenuOrigin = menuOrigin; symbolRevision = state.document.revision;
    if (entering) { stopEntry(); }
    const anchor = selectedAnchor(), selected = anchor ? indexed.notes.get(anchor) : undefined;
    const kind = target && 'kind' in target ? target.kind : category;
    const figureOwner = target && 'kind' in target && target.kind === 'figured-bass' ? target.noteId : selected?.chordLeaderId;
    const note = kind === 'figured-bass' && figureOwner ? indexed.notes.get(figureOwner)?.view : selected?.view;
    if (kind === 'figured-bass' && !target && !draft.appendFigures && note) {
      target = index.annotations.find(mark => mark.kind === 'figured-bass' && mark.noteId === note.id);
    }
    let where = target ? symbolPosition(target) : inputPosition(); if (!where) return;
    if (target && isDeclaration(target) && target.kind === 'time-signature') {
      const here = cursor?.partId === where.partId && cursor.measureIndex === where.measureIndex && cursor.offset === where.offset;
      where = meterCursor(where, target.staff ?? draft.staff ?? (here ? cursor!.staff : 1));
    }
    const change = target && instrumentMarker(target);
    if (change && target) {
      selection = { kind: 'symbol', id: target.id };
      cursor = { ...change, voice: entryVoice(change) }; positionDirty = false;
      const restriction = instrumentChangeRestriction();
      if (restriction) showMarkingSummary(() => [pickerLabel(target), t(restriction)].join(' · '), wordTarget(target));
      else openInstrumentChange(change);
      return;
    }
    const entryNote = target && 'kind' in target && target.kind === 'lyric' ? indexed.notes.get(target.noteId)?.view : note;
    const entryPosition = entryNote ? notePosition(indexed, entryNote) : {...where, staff:where.staff ?? 1, voice:where.voice ?? '1'};
    const lyricSelection = selection.kind === 'notes' && selection.writtenIds || selectedNotes().map(n => n.id);
    const nextAttack = entryNote && (kind === 'lyric' || kind === 'figured-bass') ?
      lyricAttacks(indexed, { kind: 'voice', position: entryPosition }, ties).eligible.find(slot => slot.at.compare(entryNote.at) > 0 && !slot.ambiguous)?.attack?.view : undefined;
    async function continueAt(destination: ScoreNote, open: () => void) {
      const accepted = await submitSymbol();
      if (!accepted || disposed || readOnly || symbolStale || !indexed.notes.has(destination.id)) return;
      const focused = document.activeElement;
      const focusNext = focused === document.body || symbolForm?.element.contains(focused);
      select({ noteId: destination.id, additive: false, range: false });
      open();
      if (focusNext) symbolForm?.focus();
      if (cursor) canvas.revealPosition?.(cursor);
    }
    if (target) selection = { kind: 'symbol', id: target.id };
    const clock = measureTimeline(indexed), measure = clock.measureMap.get(JSON.stringify([where.partId,where.measureIndex]));
    const projectBeat = allowsStructure && !selectedSource && measure
      ? (note && owner.sectionAnchorBeats?.[note.id]) ?? clock.start(measure).add(where.offset).toFraction()
      : undefined;
    const ref = wordTarget(target);
    const toggle = ref && wordVisibilityAction(ref, false);
    symbolForm = createSymbolProperties({ index: indexed, clock, target, onHideWord:toggle, category, initialVerse, preset, moving, fullProject: fullProject(), onMove: () => openSymbol(category, target, { preservePrior: true, moving: true }), projectBeat, section, position: { ...where, staff: where.staff ?? 1, voice: where.voice ?? '1' }, note,
      onMeterStaff: staff => { meterCursor(where, staff); refreshControls(); },
      projectBeatAt: allowsStructure && fullProject() ? position => { const measure = clock.measureMap.get(JSON.stringify([position.partId, position.measureIndex])); if (!measure) throw new Error('Choose an existing score measure.'); return clock.start(measure).add(position.offset).toFraction(); } : undefined,
      onCategory: next => { openSymbol(next, undefined, { preservePrior: true }); symbolForm?.focus(); },
      onSubmit: submitSymbol, onCancel: dismissSymbol,
      onReload: () => {
        const id = symbolForm?.targetId, current = id ? uniqueTarget(id) : undefined;
        if (id && !current) { closeSymbol(); showError(new Error('This symbol is no longer in the score. Select another symbol.')); render(); return; }
        openSymbol(symbolForm?.category ?? category, current, { ...draft, preservePrior: true });
      },
      onPick: active => { pickingEndpoint = active; if (active) canvas.element.focus({ preventScroll: true }); render(); },
      onTarget: id => { const next = uniqueTarget(id); if (next) openSymbol('words', next, { preservePrior: true }); },
      onLyricFlow: verse => openLyricFlow(target ? entryPosition : inputPosition() ?? entryPosition,
        lyricSelection.length ? lyricSelection : entryNote ? [entryNote.id] : [], verse),
      onNextLyric: nextAttack ? verse => continueAt(nextAttack, () => {
        const lyrics = index.annotations.filter(value => value.kind === 'lyric' && value.noteId === nextAttack.id && value.verse === verse);
        openSymbol('lyric', lyrics.length === 1 ? lyrics[0] : undefined, { initialVerse: verse });
      }) : undefined,
      onNextFigures: nextAttack ? () => continueAt(nextAttack, () => openSymbol('figured-bass')) : undefined,
      onAppendFigures: note ? () => continueAt(note, () => openSymbol('figured-bass', undefined, { appendFigures: true })) : undefined,
    });
    properties.append(symbolForm.element); render();
  }
  function chooseSymbols(ids?: readonly string[]) {
    const previous = capturePosition(); closeContextDrafts(); symbolPrior = previous; symbolMenuOrigin = !ids; symbolPicker.hidden = false;
    const select = document.createElement('select'); select.name = 'annotation-selection'; select.setAttribute('aria-label', t('Select annotation'));
    const prompt = document.createElement('option'); prompt.value = ''; prompt.textContent = t('Select annotation'); select.append(prompt);
    const targets = symbolTargets().filter(value => !ids || ids.includes(value.id));
    const unrendered = new Set([...(canvas.annotationBindings?.().unrendered ?? []), ...(canvas.declarationBindings?.().unrendered ?? [])]);
    const choices = [
      ...targets.map(target => ({
        label: () => pickerLabel(target) + (unrendered.has(target.id) ? ' · ' + t('Not displayed') : ''),
        open() { revealAnnotation = target.id; openSymbol('words', target, { preservePrior: true }); symbolForm?.focus(); },
      })),
      ...(ids ? [] : state.document.layoutWords?.hidden ?? []).map(word => ({
        label: () => hiddenWordLabel(word), open() { showMarkingSummary(() => hiddenWordLabel(word), word.ref, true); },
      })),
    ];
    for (const [i] of choices.entries()) { const option = document.createElement('option'); option.value = String(i); select.append(option); }
    translatePicker = () => {
      select.setAttribute('aria-label', t('Select annotation')); prompt.textContent = t('Select annotation');
      const labels = choices.map(item => item.label()), totals = new Map<string, number>(), seen = new Map<string, number>();
      for (const label of labels) totals.set(label, (totals.get(label) ?? 0) + 1);
      for (const [i,label] of labels.entries()) {
        const n = (seen.get(label) ?? 0) + 1; seen.set(label,n);
        select.options[i+1]!.textContent = totals.get(label)! > 1 ? label + ' (' + n + '/' + totals.get(label) + ')' : label;
      }
    };
    translatePicker();
    select.addEventListener('change', () => { if (symbolPicker.contains(select) && select.value) choices[Number(select.value)]?.open(); });
    const cancel = button('Cancel'); cancel.dataset.scoreAction = 'cancel-annotation'; cancel.addEventListener('click', dismissSymbol);
    symbolPicker.append(select, cancel); render(); select.focus();
  }
  function dismissSymbol() {
    const origin = symbolMenuOrigin ? scoreMenu.button : canvas.element;
    closeSymbol(true); render(); origin.focus({preventScroll:true});
  }
  function wordTarget(target?: ScoreSymbolTarget): ScoreLayoutWord | undefined {
    if (selectedSource || layoutId === FULL_SCORE_LAYOUT_ID || !target || !('kind' in target) || target.kind !== 'words'
      || !hasAnnotationContent(target) || target.diagnostics.some(d => d.code === 'duplicate-id')) return;
    if (owner.sources) {
      const visible = state.document.layoutWords?.visible;
      return visible && Object.hasOwn(visible,target.id) ? visible[target.id] : undefined;
    }
    const ref = {annotationId:target.id};
    return layoutWordLookup(()=>indexScoreView(owner.document,true))(ref) ? ref : undefined;
  }
  function hiddenWordLabel(word: HiddenLayoutWord) {
    const source = owner.sources?.find(source => source.id === word.ref.sourceId);
    const position = word.positionLabel ? formatScoreMessage(word.positionLabel) : [
      t('Bar in score order {number}', { number: String(word.measureIndex + 1) }), t('Quarter beat') + ' ' + new Fraction(word.offset).add(1).toFraction(),
    ].join(' · ');
    return [t('Hidden in this layout'), word.text, source?.title, word.partName, position].filter(Boolean).join(' · ');
  }
  function showMarkingSummary(text: () => string, ref?: ScoreLayoutWord, restore = false) {
    const label = document.createElement('span');
    translatePicker = () => { label.textContent = text(); }; translatePicker();
    symbolPicker.hidden = false;
    symbolPicker.replaceChildren(label);
    const visibility = ref && button(restore ? 'Restore visibility' : 'Hide in this layout');
    if (visibility && ref) {
      visibility.dataset.scoreAction = restore ? 'restore-layout-word' : 'hide-layout-word';
      visibility.addEventListener('click', wordVisibilityAction(ref, restore));
      symbolPicker.append(visibility);
    }
    const cancel = button(ref ? 'Cancel' : 'Close'); cancel.dataset.scoreAction = 'cancel-annotation';
    cancel.addEventListener('click', dismissSymbol);
    symbolPicker.append(cancel); render(); (visibility ?? cancel).focus();
  }
  function wordVisibilityAction(ref: ScoreLayoutWord, restore: boolean) {
    const revision = state.document.revision, generation = viewGeneration, intent = symbolIntent;
    const layout = layoutRead(owner)?.layout ?? namedScoreLayout(undefined, layoutId);
    const origin = symbolMenuOrigin ? scoreMenu.button : canvas.element;
    return () => {
      if (disposed || readOnly || busy || historyPending || intent !== symbolIntent || generation !== viewGeneration
        || revision !== state.document.revision || revision !== owner.document.revision || selectedSource || layout.id !== layoutId) return;
      const {hiddenWords = [],...settings} = layout;
      const refs = restore ? hiddenWords.filter(item => wordKey(item) !== wordKey(ref)) : [...hiddenWords,ref];
      void run(() => submitEdits([{type:'set-layout',layout:{...settings,...(refs.length ? {hiddenWords:refs} : {})}}],revision)).then(accepted => {
        if (!accepted || disposed || generation !== viewGeneration || intent !== symbolIntent) return;
        closeSymbol(true); render();
        if (document.activeElement === document.body || document.activeElement === canvas.element) origin.focus({preventScroll:true});
      });
    };
  }
  function closeDocumentInfo() {
    documentInfoForm?.element.remove();
    documentInfoForm = undefined;
  }
  function openDocumentInfo() {
    if (busy || readOnly || historyPending || disposed) return;
    closeContextDrafts(); stopEntry(); clearError();
    const { revision, xml } = state.document, generation = viewGeneration;
    const form = createDocumentInfoProperties({
      info: readScoreDocumentInfo(parseMusicXml(xml, true).documentElement!),
      onApply: changes => {
        if (disposed || busy || readOnly || historyPending || documentInfoForm !== form ||
            generation !== viewGeneration || state.document.revision !== revision) return;
        void run(() => submitEdits([{ type: 'set-document-info', changes }], revision)).then(accepted => {
          if (!accepted || disposed || generation !== viewGeneration) return;
          if (documentInfoForm === form) closeDocumentInfo();
          if (document.activeElement === document.body || document.activeElement === canvas.element)
            scoreMenu.button.focus({ preventScroll: true });
          render();
        });
      },
      onCancel: () => {
        closeDocumentInfo(); render(); scoreMenu.button.focus({ preventScroll: true });
      },
    });
    documentInfoForm = form;
    propertyRow.append(form.element); render(); form.focus();
  }
  function closeLayout() { layoutForm?.element.remove(); layoutForm = undefined; }
  function selectLayout(id: string) {
    if (disposed || viewNavigationBusy() || !selectedSource && id === layoutId) return;
    setEditingView(owner, undefined, id); update(owner);
  }
  function openLayout(creating: boolean) {
    if (selectedSource || busy || readOnly || historyPending) return;
    closeContextDrafts(); stopEntry();
    const revision = owner.document.revision, view = viewGeneration;
    const parts = indexScoreView(owner.document, fullProject()).view.parts;
    const item: ScoreLayoutRead = (creating ? undefined : layoutRead(owner)) ?? {
      layout: creating ? { id: 'layout-' + window.crypto.randomUUID(), name: '', ...(referencePart() ? { partIds: [referencePart()!] } : {}) }
        : namedScoreLayout(undefined, layoutId),
      positions: { breaks: [], splitBefore: [] },
    };
    const { layout } = item;
    let form: ReturnType<typeof createLayoutProperties>;
    const cancel = () => { if (layoutForm !== form) return; closeLayout(); render(); scoreMenu.button.focus({ preventScroll: true }); };
    const submit = (edits: readonly ScoreLayoutEdit[]) => {
      if (disposed || layoutForm !== form || view !== viewGeneration || revision !== owner.document.revision || selectedSource || busy || readOnly) return;
      let receiptRevision: number | undefined;
      void run(async () => {
        const { edit: _feedback, ...next } = await submitEdits(edits, revision);
        receiptRevision = next.document.revision;
        return next;
      }).then(accepted => {
        if (!accepted || disposed || selectedSource || owner.document.revision !== receiptRevision) return;
        const viewChanged = view !== viewGeneration;
        if (receiptRevision === revision) {
          if (viewChanged || layoutForm !== form) return;
        } else if (receiptRevision !== revision + 1 || (creating && viewChanged) || (layoutForm && layoutForm !== form)) return;
        if (layoutForm === form) closeLayout();
        if (creating && layoutRead(owner, layout.id)) selectLayout(layout.id);
        if (document.activeElement === document.body) scoreMenu.button.focus({ preventScroll: true });
        render();
      });
    };
    try {
      const { page: _page, ...documentLayout } = printScoreLayout(item);
      const targets = creating ? [] : [layoutRead(owner, FULL_SCORE_LAYOUT_ID)?.layout ?? namedScoreLayout(undefined),
        ...(owner.layouts ?? []).map(item => item.layout).filter(layout => layout.id !== FULL_SCORE_LAYOUT_ID)];
      form = createLayoutProperties({ item, parts, partChoices: owner.layoutPartChoices ?? (fullProject() ? [] : layoutPartChoices(owner.document.xml)), xml: layoutXml(owner.document.xml, documentLayout), creating, targets,
        onApply: submit, onCancel: cancel,
        onRemove: () => submit([{ type: 'remove-layout', layoutId: layout.id }]),
      });
      layoutForm = form; propertyRow.append(form.element); render(); form.focus();
    } catch (reason) { showError(reason); render(); }
  }
  function closeParts() { partIntent++; partForm?.dispose(); partForm = undefined; partStale = false; }
  function closeAddPart() { addPartSubmission = undefined; addPartForm?.dispose(); addPartForm = undefined; addPartStale = false; }
  function closeDeletePart() { deletePartForm?.dispose(); deletePartForm = undefined; deletePartStale = false; }
  function closeSelectionForm() { selectionForm?.element.remove(); selectionForm = undefined; }
  function closeTuplet() { tupletDraft?.element.remove(); tupletDraft = undefined; }
  function closeContextDrafts() { closeMidiControls(); cancelNoteNavigation(); closeDocumentInfo(); closeLayout(); pendingSymbol = undefined; pendingSymbolPreview = undefined; sidebar.setPending(undefined); closeClef(); closeStaffProperties(); closeSelectionForm(); closeTuplet(); arrangement.hidden = true; contextIntent++; cancelInteractions(); closeClipboard(); closeTransform(); closeSymbol(); closeParts(); closeAddPart(); closeDeletePart(); closeStaffStructure(); closeInsert(); }
  function closeMidiControls() {
    midiControls?.dispose();
    midiControls = undefined;
  }
  function openMidiControls() {
    const inspect = options.actions.inspectMidiControls;
    if (!inspect || disposed || midiButton.hidden || midiButton.disabled) return;
    closeContextDrafts(); stopEntry(); clearError(); render();
    const scope = selectedSource ? { sourceId: selectedSource } : layoutScope();
    let revision = state.document.revision;
    const dialog = createMidiControlDialog({
      t, errorText,
      inspect: query => inspect(query, revision, scope),
      async submit(command, onError) {
        let focusEventId = command.type === 'update-midi-control' ? command.eventId : undefined;
        const accepted = await run(async () => {
          const receipt = await submitEdits([command], revision);
          focusEventId = receipt.edit?.midiControlSelection ?? focusEventId;
          return receipt;
        }, { onError(reason) {
          if (dialog.element.open && revision === state.document.revision) onError(reason);
          else {
            if (midiControls === dialog) closeMidiControls();
            showError(reason);
          }
        } });
        if (!accepted) return false;
        revision = state.document.revision;
        return focusEventId ? { focusEventId } : {};
      },
      onClose() {
        closeMidiControls();
        canvas.element.focus({ preventScroll: true });
      },
    });
    midiControls = dialog;
    element.append(dialog.element);
    dialog.open();
  }
  function focusedStaffPosition() {
    const target = selectedTarget();
    if (target) {
      if (isDeclaration(target) && target.kind === 'time-signature' && cursor) return cursor;
      const position = symbolPosition(target);
      return { ...position, staff: position.staff ?? 1, voice: position.voice ?? '1' };
    }
    const anchor = selectedAnchor(), note = anchor ? indexed.notes.get(anchor)?.view : selectedNotes()[0];
    return cursor ?? (note && notePosition(indexed, note));
  }
  function tuningPosition(): ScoreStaffTuningPosition | undefined {
    const current = focusedStaffPosition();
    if (!current) for (const measure of indexed.measures) {
      for (const [i, context] of measure.contexts.entries()) {
        if (measure.contexts[i + 1]?.at.equals(context.at)) continue;
        for (const [staff, clef] of context.clefs) if (staff <= context.staffCount && childText(clef, 'sign') === 'TAB') {
          return { partId: measure.partId, measureIndex: measure.measureIndex, offset: context.at.toFraction(), staff };
        }
      }
    }
    return staffPosition(current ?? inputPosition());
  }
  function staffPosition(position: ScorePosition | undefined): ScoreStaffRolePosition | undefined {
    if (!position) return;
    const { partId, measureIndex, staff, offset } = position;
    return { partId, measureIndex, staff, offset };
  }
  function finishStaffPropertiesTask() { staffPropertiesTask?.finish(); staffPropertiesTask = undefined; }
  function closeStaffProperties() { finishStaffPropertiesTask(); staffProperties?.form.dispose(); staffProperties = undefined; }
  function cancelStaffProperties() { closeContextDrafts(); render(); canvas.element.focus({ preventScroll: true }); }
  function trackStaffPropertiesTask(action: (focusHeld: () => boolean) => Promise<void>, onError: (reason: unknown) => void) {
    finishStaffPropertiesTask();
    let finish!: () => void;
    const done = new Promise<void>(resolve => { finish = resolve; });
    const focus = watchScoreFocus();
    const request = { done, finish() { focus.dispose(); finish(); } };
    const current = () => staffPropertiesTask === request;
    staffPropertiesTask = request;
    void action(focus.isHeld).catch(reason => { if (current()) onError(reason); }).finally(() => { if (current()) finishStaffPropertiesTask(); });
  }
  function openTuning(position: ScoreStaffTuningPosition | undefined) {
    openStaffProperties(position, options.actions.inspectStaffTuning, createTuningProperties);
  }
  function openStaffRole(position: ScoreStaffRolePosition | undefined) {
    openStaffProperties(position, options.actions.inspectStaffRole, createStaffRoleProperties);
  }
  function openStaffProperties<Inspection extends StaffInspection>(
    position: ScoreStaffRolePosition | undefined,
    inspect: ((position: ScoreStaffRolePosition, revision: number, scope: ScoreStaffRoleScope) => Promise<Inspection>) | undefined,
    createForm: (options: Parameters<typeof createTuningProperties>[0]) =>
      StaffPropertiesForm & { show(inspection: Inspection, sourceAvailable: boolean, projectView: boolean): void },
    focusForm = true,
  ) {
    if (!position || !inspect || busy || readOnly || historyPending || disposed) return;
    closeContextDrafts(); stopEntry(); clearError();
    const revision = state.document.revision, sourceId = selectedSource, pitchView = activeMode();
    const sourceScope: ScoreStaffRoleScope = sourceId ? { sourceId, pitchView }
      : { ...(layoutId !== FULL_SCORE_LAYOUT_ID ? { layoutId } : {}), pitchView };
    const reopen = (at: ScoreStaffRolePosition, focus?: boolean) => openStaffProperties(at, inspect, createForm, focus);
    const form = createForm({ index: indexed, position, t, onSubmit: submitStaffProperties, onCancel: cancelStaffProperties,
      onReload: () => reopen(position), onOpenSource: openStaffSource });
    const draft: NonNullable<typeof staffProperties> = { form, revision, stale: false, reopen };
    staffProperties = draft; properties.append(form.element); render();
    if (focusForm) form.focus();
    trackStaffPropertiesTask(async focused => {
      const result = await inspect(position, revision, sourceScope);
      if (staffProperties !== draft || !staffPropertiesCurrent(draft)) return;
      if (result.documentRevision !== revision || result.pitchView !== pitchView || !fullProject() && result.source.sourceId !== sourceId) {
        throw new Error('The score revision changed. Reload before editing.');
      }
      draft.inspection = result;
      form.show(result, canOpenStaffSource(result), fullProject());
      if (focusForm && focused()) form.focus();
      refreshControls();
    }, reason => {
      if (staffProperties !== draft || !staffPropertiesCurrent(draft)) return;
      const restoreFocus = form.element.contains(document.activeElement);
      closeStaffProperties(); showError(reason); render();
      if (restoreFocus) canvas.element.focus({ preventScroll: true });
    });
  }
  function staffPropertiesCurrent(draft: NonNullable<typeof staffProperties>) {
    return !draft.stale && draft.revision === state.document.revision && draft.revision >= owner.document.revision;
  }
  function canOpenStaffSource(inspection: StaffInspection) {
    return fullProject() && Boolean(options.actions.sourceView && owner.sources?.some(source => source.id === inspection.source.sourceId));
  }
  function openStaffSource() {
    const draft = staffProperties, inspection = draft?.inspection;
    if (!draft || !inspection || !staffPropertiesCurrent(draft) || !canOpenStaffSource(inspection)) return;
    const { sourceId, position } = inspection.source, revision = draft.revision;
    if (draft.form.element.contains(document.activeElement)) canvas.element.focus({ preventScroll: true });
    setEditingView(owner, sourceId, FULL_SCORE_LAYOUT_ID);
    const generation = viewGeneration, intent = contextIntent;
    const current = () => !disposed && !hostReadOnly && contextIntent === intent && generation === viewGeneration
      && selectedSource === sourceId && state.sourceId === sourceId && state.document.revision === revision && owner.document.revision === revision;
    trackStaffPropertiesTask(async focused => {
      await update(owner); await work;
      if (!current()) return;
      const target = { ...position, voice: inputVoice(index, position) };
      const unfolding = canvas.unfoldPosition?.(target);
      if (unfolding) { await unfolding; await work; }
      if (!current()) return;
      cursor = target; positionDirty = false;
      canvas.revealPosition?.(target);
      draft.reopen(position, focused());
    }, reason => { if (current()) showError(reason); });
  }
  function submitStaffProperties() {
    const draft = staffProperties;
    if (!draft || !staffPropertiesCurrent(draft) || busy || readOnly || historyPending) return;
    try {
      const command = draft.form.command(); if (!command) return;
      const hadFocus = draft.form.element.contains(document.activeElement);
      void run(async () => {
        const { edit: _selection, ...receipt } = await submitEdits([command], draft.revision);
        if (staffProperties === draft && !hostReadOnly && !activeOperation?.invalidated) {
          const restore = hadFocus && (draft.form.element.contains(document.activeElement) || document.activeElement === document.body);
          closeStaffProperties();
          if (restore) canvas.element.focus({ preventScroll: true });
        }
        return receipt;
      });
    } catch (reason) { showError(reason); }
  }
  function referencePart(): string | undefined {
    const target = selection.kind === 'symbol' ? (selectedTarget() ? symbolPosition(selectedTarget()!).partId : undefined) : (() => {
      const ids = new Set(selectedNotes().map(note => note.partId));
      if (ids.size === 1) return [...ids][0];
      if (ids.size > 1) return undefined;
      return cursor?.partId;
    })();
    return target ?? (index.parts.length === 1 ? index.parts[0]!.id : undefined);
  }
  function closeInsert() { insertForm?.dispose(); insertForm = undefined; insertStale = false; insertSubmitted = false; }
  function insertPosition(): ScorePosition | undefined {
    return focusedStaffPosition() ?? (index.parts.length === 1 ? firstWritablePosition(indexed, index.parts[0]!.id) : undefined);
  }
  function insertMeasuresFor(position: ScorePosition) { return indexed.measures.filter(value => value.partId === position.partId); }
  function openInsert() {
    if (busy || readOnly || disposed || historyPending) return;
    const position = insertPosition(); if (!position) return;
    closeContextDrafts(); stopEntry(); insertRevision = state.document.revision; insertXml = state.document.xml;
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
    let completed: { document: ScoreWorkspaceState['document']; cursor: ScorePosition } | undefined, restoreFocus = false;
    insertSubmitted = true;
    void run(async () => {
      const next = await submitEdits([command], revision);
      const owned = !disposed && !hostReadOnly && contextIntent === intent && insertForm === submitted && submitted.generation() === generation && !!activeOperation && !activeOperation.invalidated;
      if (!owned) { const { edit: _edit, ...snapshot } = next; return snapshot; }
      if (next.edit?.cursor && (next.document.revision === state.document.revision || next.document.revision === revision + 1)) {
        restoreFocus = hadFocus && (submitted.element.contains(document.activeElement) || document.activeElement === document.body);
        completed = { document: next.document, cursor: next.edit.cursor }; closeInsert();
      }
      return next;
    }).then(async accepted => {
      if (!accepted || !completed || !restoreFocus || disposed || readOnly || contextIntent !== intent) return;
      await work;
      if (disposed || readOnly || contextIntent !== intent || completed.document.revision !== revision + 1 || !matchesCurrentReceipt(completed.document) || document.activeElement !== document.body) return;
      canvas.revealPosition?.(completed.cursor); canvas.element.focus({ preventScroll: true });
    });
  }
  function openDeletePart() {
    if (busy || readOnly || disposed || historyPending || index.parts.length < 2) return;
    const selected = referencePart(); closeContextDrafts(); stopEntry(); deletePartRevision = state.document.revision;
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
      const next = await submitEdits([{ type: 'delete-part', partId }], revision);
      const owned = !disposed && !hostReadOnly && contextIntent === intent && deletePartForm === submitted && submitted.generation() === generation && !activeOperation?.invalidated;
      if (!owned) { const { edit: _edit, ...snapshot } = next; return snapshot; }
      if ((next.document.revision === state.document.revision || next.document.revision === revision + 1) && !indexScoreView(next.document, fullProject()).view.parts.some(part => part.id === partId)) { closed = true; closeDeletePart(); }
      return next;
    }).then(accepted => { if (accepted && closed && !disposed && !readOnly && contextIntent === intent && hadFocus && document.activeElement === document.body) canvas.element.focus({ preventScroll: true }); });
  }
  function closeStaffStructure() {
    staffStructureDraft?.form.dispose();
    staffStructureDraft = undefined;
  }
  function staffStructureParts() {
    const measured = new Set(indexed.measures.map(measure => measure.partId));
    return index.parts.filter(part => measured.has(part.id)).map(part => ({ part, structure: readScoreStaffStructure(indexed, part.id) }));
  }
  function openStaffStructure(mode: ScoreStaffStructureEdit['type']) {
    if ((mode === 'add-staff' ? addStaffButton : deleteStaffButton).disabled || disposed) return;
    const parts = staffStructureParts();
    const reference = selectedReference({parts: parts.map(({part}) => part), staves: parts.flatMap(({structure}) =>
      structure.staves.map(({staff}) => ({partId:structure.partId, staff})) )});
    const partId = reference?.partId ?? referencePart();
    closeContextDrafts(); stopEntry();
    const form = createStaffStructureProperties({mode, parts, selected: {...(partId ? {partId} : {}), ...(reference ? {staff:reference.staff} : {})},
      t, liveLinked: () => options.liveLinked?.() === true, onSubmit: submitStaffStructure,
      onCancel: () => { closeContextDrafts(); render(); canvas.element.focus({preventScroll:true}); },
      onReload: () => {
        if (staffStructureDraft?.form !== form || busy || readOnly) return;
        staffStructureDraft.revision = state.document.revision;
        form.reload(staffStructureParts()); form.focus();
      },
    });
    staffStructureDraft = {form, revision:state.document.revision};
    properties.append(form.element); render(); form.focus();
  }
  function staffStructurePosition(index: typeof indexed, previous: ScorePosition | undefined, changes: readonly ScoreStaffChange[]) {
    let partId = previous?.partId, staff = previous?.staff, retainVoice = true;
    for (const change of changes) {
      if (change.type === 'add') {
        partId = change.partId; staff = change.staff; retainVoice = false;
      } else if (partId === undefined || staff === undefined) {
        partId = change.partId; staff = change.staff; retainVoice = false;
      } else if (partId === change.partId) {
        const surviving = mapStaffNumber(change, staff);
        retainVoice &&= surviving !== undefined;
        staff = surviving ?? change.staff;
      }
    }
    if (partId === undefined || staff === undefined) return;
    if (previous) {
      const candidate = {...previous, partId, staff};
      const measure = positionMeasure(index, candidate), context = positionContext(index, candidate);
      if (measure && measure.span.compare(0) > 0 && new Fraction(candidate.offset).compare(measure.span) <= 0 && context?.staffCount) {
        const target = {...candidate, staff:Math.min(staff, context.staffCount)};
        return {...target, voice:retainVoice && target.staff === staff ? previous.voice : inputVoice(index.view, target)};
      }
    }
    const first = firstWritablePosition(index, partId);
    const count = first && positionContext(index, first)?.staffCount;
    return count ? firstWritablePosition(index, partId, Math.min(staff, count)) : first;
  }
  function captureEditReceipt(revision: number) {
    const generation = viewGeneration, intent = contextIntent, sourceId = selectedSource;
    const previous = state.document.revision === revision && state.sourceId === sourceId ? focusedStaffPosition() : undefined;
    return (receipt: ScoreWorkspaceUpdate): ScoreWorkspaceUpdate['edit'] => {
      const {edit, document} = receipt;
      if (!edit || disposed || hostReadOnly || generation !== viewGeneration || intent !== contextIntent
          || sourceId !== receipt.sourceId || document.revision < revision || document.revision > revision + 1 || !isCurrentCommandReceipt(receipt)) return;
      if (edit.cursor || !edit.staffChanges?.length) return edit;
      const position = staffStructurePosition(indexScoreView(document, true), previous, edit.staffChanges);
      return position ? {...edit, cursor:position} : edit;
    };
  }
  async function submitStaffStructure() {
    const draft = staffStructureDraft;
    if (!draft || draft.revision !== state.document.revision || disposed || busy || readOnly || historyPending) return;
    const command = draft.form.command(); if (!command) return;
    const {form, revision} = draft, intent = contextIntent, source = selectedSource, generation = viewGeneration;
    const resolveReceipt = captureEditReceipt(revision);
    const focused = document.activeElement;
    const ownsFocus = form.element.contains(focused);
    if (ownsFocus) form.element.focus({preventScroll:true});
    const focus = ownsFocus ? watchScoreFocus() : undefined;
    const ownsView = () => !disposed && !hostReadOnly && intent === contextIntent && generation === viewGeneration && source === selectedSource;
    let completed: ScoreWorkspaceState['document'] | undefined;
    try {
      const accepted = await run(async () => {
        const next = await submitEdits([command], revision);
        const {edit: _edit, ...snapshot} = next;
        if (staffStructureDraft !== draft || activeOperation?.invalidated) return snapshot;
        const edit = resolveReceipt(next);
        if (!edit?.staffChanges?.length) return snapshot;
        completed = snapshot.document;
        closeStaffStructure();
        return {...snapshot, edit};
      });
      await work;
      if (!ownsView() || readOnly || !focus?.isHeld()) return;
      if (accepted && completed && matchesCurrentReceipt(completed) && document.activeElement === document.body) {
        if (cursor) canvas.revealPosition?.(cursor);
        canvas.element.focus({preventScroll:true});
      } else if (staffStructureDraft === draft && document.activeElement === form.element) {
        if (state.document.revision === revision && focused instanceof HTMLElement && form.element.contains(focused) && !focused.matches(':disabled')) focused.focus();
        else form.focus();
      }
    } finally { focus?.dispose(); }
  }
  function addPartReferences(): AddPartReferences {
    const staves = indexed.measures.filter(measure => measure.measureIndex === 0).flatMap(measure =>
      Array.from({ length: contextAt(measure, new Fraction(0), 1).staffCount }, (_, index) => ({partId: measure.partId, staff: index + 1})));
    return { parts: index.parts, staves };
  }
  function selectedReference(references: AddPartReferences): ScoreStaffReference | undefined {
    const notes = [...selectedIds()].map(id => indexed.notes.get(id)!.view);
    const symbol = selectedTarget();
    const target = symbol ? symbolPosition(symbol) : notes.length ? notes[0] : cursor;
    if (notes.some(note => note.partId !== target?.partId || note.staff !== target?.staff)) return;
    const partId = target?.partId ?? (references.parts.length === 1 ? references.parts[0]!.id : undefined);
    const choices = references.staves.filter(staff => staff.partId === partId);
    return target?.staff ? choices.find(choice => choice.staff === target.staff) : choices.length === 1 ? choices[0] : undefined;
  }
  function openAddPart() {
    if (busy || readOnly || disposed || historyPending || !index.parts.length) return;
    const references = addPartReferences(), selected = selectedReference(references);
    closeContextDrafts(); stopEntry(); addPartRevision = state.document.revision;
    addPartForm = createAddPartProperties({ references, presets:options.actions.notationPresets, ...(selected ? { selected } : {}), onSubmit: submitAddPart,
      onCancel: () => { closeAddPart(); render(); canvas.element.focus({ preventScroll: true }); }, onReload: reloadAddPart,
    });
    properties.append(addPartForm.element); render(); addPartForm.focus();
  }
  function refreshAddPartFields(form: NonNullable<typeof addPartForm>) {
    addPartRevision = state.document.revision; addPartStale = false; addPartSubmission = undefined;
    form.reload(addPartReferences());
  }
  function reloadAddPart() {
    if (!addPartForm || busy || readOnly || disposed) return;
    if (!addPartSubmission) { refreshAddPartFields(addPartForm); addPartForm.focus(); return; }
    const revision = Math.max(owner.document.revision, state.document.revision), source = selectedSource;
    void showAddedPart(addPartForm, async () => {
      if (!source) return owner;
      if (sourceReceipt?.sourceId === source && sourceReceipt.document.revision === revision) return sourceReceipt;
      return await options.actions.sourceView!(source, revision);
    }, addPartSubmission);
  }
  function submitAddPart() {
    if (!addPartForm || addPartStale || addPartRevision !== state.document.revision || busy || readOnly || disposed || historyPending) return;
    const command = addPartForm.command(); if (!command) return;
    const revision = addPartRevision;
    addPartSubmission = {revision, before:capturePosition()};
    void showAddedPart(addPartForm, () => submitEdits([command], revision));
  }
  async function showAddedPart(form: NonNullable<typeof addPartForm>, read: () => Promise<ScoreWorkspaceUpdate>, recovery?: CursorCheckpoint) {
    const revision = addPartRevision, source = selectedSource, intent = contextIntent, generation = form.generation();
    const focused = document.activeElement;
    const ownsFocus = form.element.contains(focused);
    if (ownsFocus) form.element.focus({preventScroll:true});
    const focus = ownsFocus ? watchScoreFocus() : undefined;
    let completed: ScoreWorkspaceState['document'] | undefined;
    try {
      const accepted = await run(async () => {
        const {edit, ...receipt} = await read();
        const current = !disposed && !hostReadOnly && form === addPartForm && intent === contextIntent && generation === form.generation()
          && !activeOperation?.invalidated && source === selectedSource && receipt.sourceId === source
          && receipt.document.revision >= Math.max(state.document.revision, owner.document.revision);
        if (!current || !recovery && (!edit || receipt.document.revision !== revision + 1)) return receipt;
        const canonical = indexScoreView(receipt.document, true), position = firstWritablePosition(canonical, form.id);
        if (!position) { if (recovery) refreshAddPartFields(form); return receipt; }
        const members = layoutRead(owner)?.layout.partIds;
        if (!source && members && !members.includes(form.id)) { layoutId = FULL_SCORE_LAYOUT_ID; options.onLayoutChange?.(); }
        completed = receipt.document; closeAddPart();
        return {...receipt, edit: {selection:[], cursor:position, ...edit}};
      }, {recovery});
      await work;
      if (disposed || readOnly || contextIntent !== intent) return;
      if (accepted && completed && matchesCurrentReceipt(completed) && cursor?.partId === form.id) {
        canvas.revealPosition?.(cursor);
        if (focus?.isHeld() && document.activeElement === document.body) canvas.element.focus({preventScroll:true});
      } else if (addPartForm === form && focus?.isHeld() && document.activeElement === form.element) {
        if (!addPartStale && focused instanceof HTMLElement && form.element.contains(focused) && focused !== form.element) focused.focus();
        else form.focus();
      }
    } finally { focus?.dispose(); }
  }
  function openParts(selected?: string) {
    if (busy || readOnly || historyPending || !index.parts.length) return;
    const target = selected ?? (selection.kind === 'symbol' ? (selectedTarget() ? symbolPosition(selectedTarget()!).partId : undefined) : (() => {
      const ids = new Set(selectedNotes().map(note => note.partId));
      if (ids.size === 1) return [...ids][0];
      if (ids.size > 1) return undefined;
      return cursor?.partId;
    })()) ?? (index.parts.length === 1 ? index.parts[0]!.id : undefined);
    closeContextDrafts();
    stopEntry(); partRevision = state.document.revision;
    partForm = createPartProperties({ parts: index.parts, allowReorder: !fullProject() && (selectedSource !== undefined || !layoutRead(owner)?.layout.partIds), ...(target && index.parts.some(part => part.id === target) ? { selected: target } : {}),
      onSubmit: submitParts, onCancel: () => { closeParts(); render(); canvas.element.focus({ preventScroll: true }); },
      onReload: id => { closeParts(); openParts(id && index.parts.some(part => part.id === id) ? id : ''); partForm?.focus(); },
    });
    properties.append(partForm.element); render(); partForm.focus();
  }
  function submitParts() {
    if (!partForm || partStale || partRevision !== state.document.revision || busy || readOnly || disposed) return;
    let edits: ScoreEdit[];
    try { edits = partForm.edits(); } catch (error) { showError(error); return; }
    if (!edits.length) return;
    const submitted = partForm, intent = partIntent, generation = submitted.generation(), revision = partRevision;
    const hadFocus = submitted.element.contains(document.activeElement);
    let closedBySubmission = false;
    void run(async () => {
      const next = await submitEdits(edits, revision);
      if (!activeOperation?.invalidated && intent === partIntent && submitted.generation() === generation && (next.document.revision === state.document.revision || next.document.revision === revision + 1)) { closedBySubmission = true; closeParts(); }
      return next;
    }).then(accepted => { if (accepted && closedBySubmission && intent + 1 === partIntent && !disposed && !readOnly && hadFocus && document.activeElement === document.body) canvas.element.focus({ preventScroll: true }); });
  }
  function submitSymbol(): Promise<boolean> {
    if (!symbolForm || symbolStale || symbolRevision !== state.document.revision || busy || readOnly || disposed) return Promise.resolve(false);
    try {
      const edits = symbolForm.edits(); if (!edits.length) return Promise.resolve(true);
      const previousView = editingView(state), generation = viewGeneration;
      const savedLyricsPosition = edits[0]?.type === 'flow-lyrics' ? symbolPrior : undefined;
      const intent = symbolIntent, revision = symbolRevision, submitted = symbolForm, hadFieldFocus = symbolForm.element.contains(document.activeElement);
      let owned = false;
      symbolSubmission = { form: submitted, generation: submitted.generation() };
      return run(async () => {
        const next = await submitEdits(edits, revision);
        // A first project symbol promotes the leaf and retires its form before the command receipt.
        const promoted = previousView === 'leaf' && fullProject() && generation + 1 === viewGeneration
          && next.document.revision === revision + 1 && owner.document.revision === next.document.revision
          && editingView(next) === 'project' && !!(next.edit?.annotationSelection || next.edit?.projectTimingSelection);
        owned = !disposed && !hostReadOnly && (promoted || intent === symbolIntent && symbolForm === submitted && !activeOperation?.invalidated);
        if (!owned) { const { edit: _edit, ...snapshot } = next; return snapshot; }
        if (next.edit && symbolSubmission?.generation === submitted.generation() && (next.document.revision === state.document.revision || next.document.revision === revision + 1)) {
          closeSymbol();
          if (savedLyricsPosition) { restorePosition(savedLyricsPosition,false); const { edit: _edit, ...snapshot } = next; return snapshot; }
        }
        return next;
      }).then(accepted => {
        if (!accepted || !owned || disposed || readOnly) return false;
        const first = edits[0];
        if (!symbolStale && !symbolForm && first?.type === 'set-lyric') {
          const lyrics = index.annotations.filter(value => value.kind === 'lyric' && value.noteId === first.noteId && value.verse === first.verse);
          if (lyrics.length === 1) { const notes = selection; openSymbol('lyric', lyrics[0]); selection = notes; render(); }
        }
        if (hadFieldFocus && document.activeElement === document.body) { if (savedLyricsPosition) canvas.element.focus({preventScroll:true}); else symbolForm?.focus(); } return true;
      }).finally(() => { symbolSubmission = undefined; });
    } catch (reason) { showError(reason); return Promise.resolve(false); }
  }
  function select(hit: ScoreCanvasSelection) {
    if (busy || readOnly || disposed) return;
    if ('tupletId' in hit) {
      const group=tuplets.get(hit.tupletId)?.view;
      if (group) openTuplet(group);
      return;
    }
    if ('annotationIds' in hit || 'declarationIds' in hit) {
      const ids = [...new Set(('annotationIds' in hit ? hit.annotationIds : hit.declarationIds).map(id => state.timingGlyphs?.[id] ?? id))];
      const target = ids.length === 1 ? uniqueTarget(ids[0]!) : undefined;
      const staff = 'declarationIds' in hit ? hit.staff : undefined;
      if (pendingSymbol && target) { const position = symbolPosition(target); placeSymbol({ ...position, staff: position.staff ?? staff ?? 1 }, target); return; }
      if (target) openSymbol('words', target, { staff }); else chooseSymbols(ids);
      return;
    }
    if (!indexed.notes.has(hit.noteId)) return;
    if(reviewPanel.pick({kind:'note',noteId:hit.noteId}))return;
    if (pendingSymbol) {
      const head = indexed.notes.get(hit.noteId)!.view;
      placeSymbol(notePosition(indexed, head), undefined, isNoteOwnedSymbol(pendingSymbol.kind) ? head : undefined); return;
    }
    if (pickingEndpoint && symbolForm && 'pick' in symbolForm && !symbolStale) { symbolForm.pick(indexed.notes.get(hit.noteId)!.view); render(); return; }
    closeContextDrafts();
    const selected = new Set(selection.kind === 'notes' && selection.writtenIds || selectedNotes().map(n => n.id)), anchor = selectedAnchor();
    if (hit.range && anchor) {
      const ordered = orderedNotes().map(note => note.id), from = ordered.indexOf(anchor), to = ordered.indexOf(hit.noteId);
      if (!hit.additive) selected.clear();
      if (from >= 0) for (const id of ordered.slice(Math.min(from, to), Math.max(from, to) + 1)) selected.add(id);
      else selected.add(hit.noteId);
    } else {
      if (!hit.additive) selected.clear();
      if (hit.additive && selectedIds().has(hit.noteId)) for (const note of ties.groups.get(hit.noteId)!) selected.delete(note.view.id);
      else selected.add(hit.noteId);
    }
    selection = { kind: 'notes', ids: expandSelection(selected), writtenIds:[...selected], anchor: hit.range && anchor ? anchor : hit.noteId };
    continuousSelection=hit.range&&!hit.additive?selection:undefined;
    cursor = notePosition(indexed, indexed.notes.get(hit.noteId)!.view); positionDirty = false;
    durationDirty = false; durationKey = ''; render();
  }
  function capturePosition(): ViewPosition { return { cursor: cursor ? { ...cursor } : undefined, selection: selection.kind !== 'notes' ? { ...selection } : { kind: 'notes', ids: [...selection.ids], writtenIds:selection.writtenIds, anchor: selection.anchor } }; }
  function clearCursorHistory() { cursorHistory.length = 0; cursorFuture.length = 0; historyRevision = state.document.revision; }
  function restorePosition(position: ViewPosition | undefined, openFields = true) {
    cursor = position?.cursor && positionMeasure(indexed, position.cursor) ? { ...position.cursor } : undefined; positionDirty = false;
    if (position) {
      const previous = position.selection;
      if (previous.kind === 'annotations') selection = reconcileAnnotations(previous);
      else if (previous.kind === 'notes') {
        selection = { kind: 'notes', ids: expandSelection(previous.ids), writtenIds:previous.writtenIds?.filter(id=>indexed.notes.has(id)), anchor: previous.anchor && indexed.notes.has(previous.anchor) ? previous.anchor : undefined };
      } else if (previous.kind === 'symbol' ? uniqueTarget(previous.id) : tuplets.has(previous.id)) selection = previous;
      else selection = { kind: 'notes', ids: new Set() };
      if (openFields && selection.kind === 'symbol') openSymbol('words', uniqueTarget(selection.id));
    } else if (entering) { stopEntry(); }
  }
  function isCurrentCommandReceipt(next: ScoreWorkspaceUpdate) {
    const revision = Math.max(owner.document.revision, state.document.revision);
    if (next.document === state.document || next.document.revision > revision) return true;
    // Source replies carry a complete source in the requested pitch view. Compare like views only.
    const current = next.sourceId ? [sourceReceipt, queriedView?.state].find(view => view?.sourceId === next.sourceId &&
      view?.document.revision === revision && view.document.pitchView === next.document.pitchView) : owner;
    return next.document.revision >= revision && (!next.sourceId || next.sourceId === selectedSource && !activeOperation?.invalidated)
      && (current?.document.revision !== revision || current.document.xml === next.document.xml);
  }
  function currentCommandReceipt(next: ScoreWorkspaceUpdate): ScoreWorkspaceUpdate {
    if (!isCurrentCommandReceipt(next)) throw new Error('The score revision changed. Reload before editing.');
    return next;
  }
  function run(operation: () => Promise<ScoreWorkspaceUpdate>, context: {
    onError?(reason: unknown): void;
    entryIntent?: number; cursorEntry?: boolean; historyDirection?: 'undo' | 'redo'; recovery?: CursorCheckpoint | undefined; propertyTargets?: string;
  } = {}): Promise<boolean> {
    const {entryIntent: intent, historyDirection, recovery} = context;
    if (busy || (historyDirection ? hostReadOnly : readOnly) || disposed || (historyPending && !historyDirection)) return Promise.resolve(false);
    const beforeRevision = recovery?.revision ?? state.document.revision, before = recovery?.before ?? capturePosition();
    const generation = viewGeneration;
    const tracked = historyRevision === (recovery ? state.document.revision : beforeRevision);
    const historyEntry = tracked ? (historyDirection === 'undo' ? cursorHistory : cursorFuture).at(-1) : undefined;
    const active = { revision: beforeRevision, generation, invalidated: false, keepsStaffNumbers: false, propertyTargets: context.propertyTargets }; activeOperation = active;
    cancelNoteNavigation(); cancelInteractions(); busy = true; error.hidden = true; refreshControls();
    const result = (async () => {
      try {
        const result = await operation();
        if (!disposed) {
          const next = currentCommandReceipt(result);
          if (generation !== viewGeneration && editingView(next) !== editingView(owner, selectedSource)) return false;
          if (intent !== undefined && (intent !== entryIntent || context.cursorEntry && active.invalidated)) {
            const { edit: _edit, ...snapshot } = next;
            await update(snapshot);
          } else if (!next.superseded && next.document === state.document) display(next);
          else await update(next);
          const committed = !next.superseded && next.document.revision === beforeRevision + 1 && state.document.revision === next.document.revision && !active.invalidated;
          const keepsStaffNumbers = active.keepsStaffNumbers || next.edit && !next.edit.staffChanges?.length;
          if (committed && generation === viewGeneration && !cursor && before.cursor && keepsStaffNumbers
              && before.cursor.staff <= (positionContext(indexed, before.cursor)?.staffCount ?? 0)) {
            cursor = before.cursor; positionDirty = false;
          }
          if (committed && tracked && (!recovery || next.edit)) {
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
      catch (reason) {
        if (!disposed && generation === viewGeneration) {
          if (state.document.revision !== beforeRevision || active.invalidated) {
            clearCursorHistory();
            if (sourceDraft || active.propertyTargets !== undefined) retirePropertyTarget();
          }
          (context.onError ?? showError)(reason);
        }
        return false;
      }
      finally { activeOperation = undefined; if (!disposed) { busy = false; render(); } }
    })();
    mutation = result; return result;
  }
  function syncSourcePicker() {
    const sources = owner.sources ?? [];
    sourcePicker.hidden = !sources.length;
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
  function setEditingView(nextOwner: ScoreWorkspaceState, id: string | undefined, nextLayout = id ? FULL_SCORE_LAYOUT_ID : layoutId) {
    if (nextLayout !== FULL_SCORE_LAYOUT_ID && !layoutRead(nextOwner, nextLayout)) nextLayout = FULL_SCORE_LAYOUT_ID;
    const sourceChanged = editingView(nextOwner, id) !== editingView(owner, selectedSource);
    const changed = sourceChanged || nextLayout !== layoutId;
    owner = nextOwner;
    if (!changed) return;
    requestedPitch = undefined;
    retireViewIntent();
    if (sourceChanged) { selection = { kind: 'notes', ids: new Set() }; cursor = undefined; }
    selectedSource = id; layoutId = nextLayout;
    options.onLayoutChange?.();
    if (fullProject()) insertionMode = false;
  }
  function finishViewRequest() {
    pendingView?.finish();
    pendingView = undefined;
  }
  let excerptLifetime: AbortController | undefined;
  function invalidateExcerpt() { excerptLifetime?.abort(); excerptLifetime=undefined; }
  function retireViewIntent() {
    invalidateExcerpt();
    viewGeneration++;
    finishViewRequest();
    closeFind();
    closeContextDrafts();
    clearError();
    stopEntry();
    discardNotePropertyDrafts();
    positionDirty = false;
  }
  function viewNavigationBusy() { return busy && !readingPaste || !!historyPending; }
  function selectPitch(mode: ScorePitchView) {
    if (disposed || viewNavigationBusy() || !pendingView && activeMode() === mode) return;
    retireViewIntent();
    requestedPitch = mode;
    refreshView();
  }
  sourcePicker.addEventListener('change', () => {
    if (viewNavigationBusy()) { sourcePicker.value = selectedSource ?? ''; return; }
    setEditingView(owner, sourcePicker.value || undefined, FULL_SCORE_LAYOUT_ID); update(owner);
  });
  function update(next: ScoreWorkspaceUpdate) {
    if (disposed || next.document.revision < Math.max(state.document.revision, owner.document.revision) || next.sourceId && next.sourceId !== selectedSource) return;
    const { edit, superseded: _superseded, ...payload } = next;
    const snapshot = identifiedPitchView(payload);
    if (snapshot.sourceId) {
      sourceReceipt = snapshot;
    } else {
      const originId = noteNavigation?.originId;
      if (originId) {
        const previous = owner.document.sourceFingerings?.[originId], next = snapshot.document.sourceFingerings?.[originId];
        if (previous?.sourceId !== next?.sourceId || previous?.localNoteId !== next?.localNoteId
          || previous?.staff !== next?.staff || previous?.measureIndex !== next?.measureIndex) cancelNoteNavigation();
      }
      const replaced = snapshot.document.revision === owner.document.revision && snapshot.document.xml !== owner.document.xml;
      if (replaced) {
        viewGeneration++;
        finishViewRequest(); queriedView = undefined; sourceReceipt = undefined;
        closeFind(); clearCursorHistory();
        if (activeOperation) activeOperation.invalidated = true;
      }
      setEditingView(snapshot, snapshot.sources?.some(source => source.id === selectedSource) ? selectedSource : undefined);
    }
    return refreshView(edit);
  }
  function refreshView(edit?: Partial<ScoreEditFeedback>): Promise<void> | void {
    const base = selectedSource ? sourceReceipt : owner;
    const currentBase = base?.sourceId === selectedSource ? base : undefined;
    const revision = Math.max(owner.document.revision, currentBase?.document.revision ?? 0);
    const namedLayout = options.actions.sourceView && !selectedSource && layoutId !== FULL_SCORE_LAYOUT_ID ? layoutId : undefined;
    const preferred = selectedSource ? sourcePitches.get(selectedSource) : pitchViewForLayout(layoutId);
    const mode = requestedPitch ?? preferred;
    const cached = queriedView?.layoutId === namedLayout ? queriedView?.state : undefined;
    const ready = [namedLayout ? undefined : currentBase, cached].find(view => view && view.sourceId === selectedSource
      && view.document.revision === revision && (mode ? view.document.pitchView === mode : !options.actions.sourceView));
    if (ready) { applyView(ready, edit, namedLayout); return; }
    if (pendingView && pendingView.sourceId === selectedSource && pendingView.layoutId === namedLayout
      && pendingView.revision === revision && pendingView.mode === mode) {
      if (edit) pendingView.edit = edit;
      return pendingView.task;
    }
    if (!options.actions.sourceView) return;
    finishViewRequest();
    let finish!: ViewRequest['finish'];
    const task = new Promise<void>(resolve => { finish = resolve; });
    const request: ViewRequest = {sourceId: selectedSource, layoutId: namedLayout, revision, mode, task, finish, ...(edit ? {edit} : {})};
    pendingView = request;
    invalidateExcerpt();
    syncSourcePicker();
    refreshControls();
    void options.actions.sourceView(selectedSource, revision, mode, namedLayout).then(result => {
      if (disposed || pendingView !== request) return;
      if (result.sourceId !== request.sourceId || result.document.revision !== request.revision)
        throw new Error('The score revision changed. Reload before editing.');
      queriedView = {layoutId: request.layoutId, state: identifiedPitchView(result)};
      applyView(queriedView.state, request.edit, request.layoutId);
    }).catch(reason => {
      if (disposed || pendingView !== request) return;
      pendingView = undefined;
      const explicit = requestedPitch !== undefined;
      requestedPitch = undefined;
      const sameDocument = revision === state.document.revision && displayedOwner.xml === owner.document.xml;
      if (sameDocument && selectedSource === state.sourceId && (selectedSource || layoutId === displayedLayout)) {
        rememberPitch(activeMode());
        syncSourcePicker();
        render();
        showError(reason);
        request.finish();
        return;
      }
      if (!mode) setEditingView(owner, undefined, FULL_SCORE_LAYOUT_ID);
      else if (mode === preferred) rememberPitch(undefined);
      // An edit receipt still owns its selection and history while the scope resolves its default.
      request.finish(refreshView(request.edit));
      if (explicit || !mode) showError(reason);
    });
    return request.task;
  }
  function applyView(snapshot: ScoreWorkspaceState, edit?: Partial<ScoreEditFeedback>, projectedLayout?: string) {
    finishViewRequest();
    requestedPitch = undefined;
    syncSourcePicker();
    const base = selectedSource ? snapshot : owner;
    let document = snapshot.document;
    if (!selectedSource && !projectedLayout) {
      try { document = layoutDocument({...owner, document}); }
      catch (reason) {
        setEditingView(owner, undefined, FULL_SCORE_LAYOUT_ID);
        if (layoutId !== displayedLayout || document.revision !== state.document.revision) refreshView(edit);
        showError(reason);
        return;
      }
    }
    const previousMode = activeMode(), resolved = document.pitchView ?? 'written';
    const history = owner.document.revision === document.revision ? owner : snapshot;
    display({...base, document, canUndo: history.canUndo, canRedo: history.canRedo, ...(edit ? {edit} : {})});
    rememberPitch(resolved);
    if (previousMode !== resolved) options.onLayoutChange?.();
  }
  function isLocalRevision(revision: number) {
    return activeOperation?.generation === viewGeneration && !activeOperation.invalidated && revision === activeOperation.revision + 1;
  }
  function display(next: ScoreWorkspaceUpdate) {
    const focused = operationFocus();
    const advanced = next.document.revision !== state.document.revision;
    if (advanced || next.document.xml!==state.document.xml) invalidateExcerpt();
    const viewChanged = editingView(next) !== editingView(state);
    const xmlChanged = next.document.xml !== state.document.xml;
    const reindex = viewChanged || xmlChanged || next.document.rangeStatusOverrides !== state.document.rangeStatusOverrides;
    const pitchChanged = (next.document.pitchView ?? 'written') !== activeMode();
    const layoutChanged = displayedLayout !== layoutId;
    const ownerReplaced = displayedOwner.revision === owner.document.revision && displayedOwner.xml !== owner.document.xml;
    displayedLayout = layoutId; displayedOwner = owner.document;
    // The same canonical revision can be rendered through another layout by its command receipt.
    const ownedProjection = layoutChanged && next.edit && activeOperation?.generation === viewGeneration && !activeOperation.invalidated
      && next.document.revision === activeOperation.revision + 1;
    const replaced = viewChanged || ownerReplaced || !advanced && xmlChanged && !ownedProjection && (layoutChanged || !pitchChanged);
    if (replaced || pitchChanged || layoutChanged || advanced && !(inserting && isLocalRevision(next.document.revision))) instrumentChoice = undefined;
    if (replaced || pitchChanged) closeFind();
    if (replaced || !next.hasMidiTracks || advanced && !isLocalRevision(next.document.revision)) closeMidiControls();
    if (advanced || ownerReplaced || !viewChanged && replaced) cancelNoteNavigation();
    if (advanced || replaced) {
      closeClipboard(); cancelInteractions(); if (!transformSubmitting) closeTransform();
      // State broadcasts can precede the RPC result for this operation.
      if (replaced || !isLocalRevision(next.document.revision)) {
        if (activeOperation) activeOperation.invalidated = true;
        // Relative gestures cannot inherit a cursor from an unrelated revision. Explicit canvas positions remain bound.
        for (let i = inputs.length - 1; i >= 0; i--) if (!inputs[i]!.position) inputs.splice(i, 1);
        if (sourceDraft || activeOperation?.propertyTargets !== undefined) retirePropertyTarget();
        clearCursorHistory();
      }
    }
    const previousIndex = indexed;
    if (reindex) { indexed = indexScoreView(next.document, true); index = indexed.view; ties = indexScoreTies(indexed.notes.values()); tuplets = markedTuplets(indexed.notes.values()); entryGrid=tupletEntryGrid(indexed.notes.values(),tuplets.values()); }
    if (advanced || replaced) { closeDocumentInfo(); closeLayout(); arrangement.hidden = true; closeSelectionForm(); closeTuplet(); closeClef(); }
    state = next;
    // Broadcasts may arrive from another view while a local command is still pending.
    if (cursor && ((ownerReplaced || xmlChanged && advanced)
        && !retainsStaffPosition(previousIndex, indexed, cursor) || !index.parts.some(part => part.id === cursor!.partId))) {
      cursor = undefined; positionDirty = false;
    }
    if (!activeOperation || viewChanged) historyRevision = state.document.revision;
    if ((advanced || replaced) && !symbolPicker.hidden) { symbolPicker.hidden = true; symbolPicker.replaceChildren(); translatePicker = undefined; symbolPrior = undefined; }
    if ((advanced || replaced) && insertForm) { insertStale = true; insertForm.invalidate(); }
    if ((advanced || replaced) && staffProperties) {
      const restoreFocus = !busy && staffProperties.form.element.contains(document.activeElement);
      finishStaffPropertiesTask(); staffProperties.stale = true; staffProperties.form.invalidate();
      if (restoreFocus) staffProperties.form.focus();
    } else if (next.edit && staffProperties) closeStaffProperties();
    if ((advanced || replaced) && staffStructureDraft) {
      const {form} = staffStructureDraft, restoreFocus = !busy && form.element.contains(document.activeElement);
      form.invalidate();
      if (restoreFocus) form.focus();
    }
    if ((advanced || replaced) && deletePartForm) { deletePartStale = true; deletePartForm.invalidate(); }
    if ((advanced || replaced) && addPartForm) { addPartStale = true; addPartForm.invalidate(); }
    if ((advanced || replaced) && partForm) { partStale = true; partForm.invalidate(); }
    if ((advanced || replaced) && symbolForm) { symbolStale = true; pickingEndpoint = false; symbolForm.invalidate(); }
    const keepDraft = symbolForm && symbolSubmission?.form === symbolForm && symbolForm.generation() !== symbolSubmission.generation;
    const edit = next.edit;
    const symbol = edit?.projectTimingSelection ?? edit?.declarationSelection ?? edit?.annotationSelection;
    if (edit?.tupletSelection && tuplets.has(edit.tupletSelection)) {
      closeSymbol(); selection = {kind:'tuplet', id:edit.tupletSelection};
    } else if (symbol && uniqueTarget(symbol)) {
      const same = selection.kind === 'symbol' && selection.id === symbol && symbolForm && !symbolStale;
      selection = {kind:'symbol', id:symbol};
      if (!same && !keepDraft) openSymbol('words', uniqueTarget(symbol));
    } else if (edit?.selection !== undefined) {
      if (!keepDraft) closeSymbol();
      const anchor = selectedAnchor();
      const writtenIds = edit.selection.filter(id => indexed.notes.has(id));
      selection = {kind:'notes', ids:expandSelection(edit.selection), writtenIds, anchor:!edit.cursor && anchor && edit.selection.includes(anchor) ? anchor : writtenIds[0]};
    } else if (selection.kind === 'notes') {
      if (reindex) selection = { kind: 'notes', ids: expandSelection(selection.ids), writtenIds:selection.writtenIds?.filter(id=>indexed.notes.has(id)), ...(selection.anchor && indexed.notes.has(selection.anchor) ? { anchor: selection.anchor } : {}) };
    } else if (selection.kind === 'annotations') {
      if (reindex) selection = reconcileAnnotations(selection);
    } else if (selection.kind==='symbol' ? !uniqueTarget(selection.id) : !tuplets.has(selection.id)) { selection = { kind: 'notes', ids: new Set() }; }
    if (next.edit?.cursor && index.parts.some(part => part.id === next.edit!.cursor!.partId)) { cursor = { ...next.edit.cursor }; positionDirty = false; }
    render(focused);
  }
  function chosenPitch(): WrittenPitch {
    return { step: pitch.value as WrittenPitch['step'], alter: Number(accidental.value), octave: Number(octave.value) };
  }
  function chosenInput(): ScoreNoteInput {
    if (inputMode.value === 'unpitched') return drums.input();
    return inputMode.value === 'tab' ? { kind: 'tab', string: Number(string.value), fret: Number(fret.value) } : { kind: 'pitched', pitch: chosenPitch() };
  }
  const octaveEntryError = 'This octave line cannot be mapped for pitch entry. Edit or remove it first.';
  function screenTargetDiagnostic(clef: string | undefined, pitchContextKnown: boolean) {
    if (clef === 'percussion') return 'Choose a pitched staff to use screen input.';
    if (!pitchContextKnown) return octaveEntryError;
  }
  function resolveScreenEntry(input: ScreenNoteInput, position: ScorePosition, context: ReturnType<typeof contextAt>): ScoreNoteInput {
    const diagnostic = screenTargetDiagnostic(context.clef, input.kind === 'tab' || octaveLineOffset(index, position) !== undefined);
    if (diagnostic) throw new Error(diagnostic);
    if (input.kind === 'tab') return input;
    // MusicXML stores the pitch before the octave line moves its glyph.
    return { kind: 'pitched', pitch: spellScreenPitch(input.midi, context.transpose, context.key) };
  }
  function inputAt(input: ScoreNoteInput, position: ScorePosition): ScoreNoteInput {
    if (input.kind !== 'pitched') return input;
    const offset = octaveLineOffset(index, position);
    if (offset === undefined) throw new Error(octaveEntryError);
    return { ...input, pitch: { ...input.pitch, octave: input.pitch.octave + offset } };
  }
  function noteInputFields() {
    if (inputMode.value === 'unpitched') return drums.controls;
    return inputMode.value === 'tab' ? [string, fret] : [pitch, accidental, octave];
  }
  function validInput() {
    if (!entering && inputMode.value === 'unpitched' && drums.changed && selectedNotes().every(note => note.kind === 'unpitched')) return true;
    if (inputMode.value === 'pitched' && cursor && octaveLineOffset(index, cursor) === undefined) { showError(new Error(octaveEntryError)); return false; }
    return noteInputFields().every(control => control.reportValidity());
  }
  function pitchChanged(notes = selectedNotes()): boolean {
    if (!inputDirty) return !sourceDraft && !durationChanged(notes) && notes.some(note => note.kind === 'rest');
    if (sourceDraft && inputMode.value === 'tab') {
      if (!string.value || fret.value === '' || !fret.validity.valid) return false;
      if (sourceDraft.locations) return true;
    }
    const input = chosenInput();
    if (input.kind === 'unpitched') return drums.changed || notes.some(note => note.kind === 'rest');
    return notes.some(note => {
      if (input.kind === 'tab') return note.tab?.string !== input.string || note.tab?.fret !== input.fret;
      const shown = note.pitch && displayedScorePitch(index, notePosition(indexed, note), note.pitch);
      return !note.pitch || !!shown && (shown.step !== input.pitch.step || shown.octave !== input.pitch.octave || (shown.alter ?? 0) !== (input.pitch.alter ?? 0));
    });
  }
  function durationChanged(notes = selectedNotes()): boolean {
    if (!durationDirty || !noteValue.value || notes.some(note => note.grace)) return false;
    const previous = selectionDuration(ties, notes);
    return previous?.value !== noteValue.value || previous?.dots !== Number(dots.value);
  }
  function durationCommand(notes: readonly ScoreNote[], duration: WrittenDuration): ScoreEdit {
    return { type: 'set-duration', noteIds: notes.map(note => note.id), duration, ...insertionFields() };
  }
  function edit(edits: ScoreOwnerEdit[], committedDraft?: 'pitch' | 'duration' | 'properties') {
    const pitchGeneration = inputDraftGeneration, rhythmGeneration = durationDraftGeneration;
    const commitPitch = committedDraft === 'pitch' || committedDraft === 'properties' && pitchChanged();
    const commitDuration = committedDraft === 'duration' || committedDraft === 'properties' && durationChanged();
    if (edits.length) void run(async () => {
      const next = await submitEdits(edits, state.document.revision);
      if (commitPitch && pitchGeneration === inputDraftGeneration) discardPitchDraft();
      if (commitDuration && rhythmGeneration === durationDraftGeneration) discardDurationDraft();
      return next;
    }, committedDraft ? {propertyTargets:propertyTargets(selectedNotes())} : {});
  }
  function toggleScreenInput(kind: ScreenNoteInputKind) {
    if (kind === screenMode && !screenInput.element.hidden) { closeScreenInput(); return; }
    screenMode = kind;
    if (entering) refreshControls();
    else toggleEntry(true);
    if (!screenInput.element.hidden) screenInput.focus();
  }
  function closeScreenInput() {
    screenMode = undefined;
    canvas.element.focus({ preventScroll: true });
    refreshControls();
  }
  function toggleEntry(value = !entering) {
    if (readOnly || disposed || (value && (busy || historyPending))) return;
    if (value && !inputPosition()) return;
    closeContextDrafts();
    if (value) {
      if (!entering && (inputDirty || durationDirty)) {
        propertiesBeforeEntry = { selection, revision: state.document.revision,
          pitch: inputDirty ? pitchFieldValues() : undefined,
          rhythm: durationDirty ? durationFieldValues() : undefined };
      }
      entering = true;
      retireInputGestures();
      if (selection.kind!=='notes') selection={kind:'notes',ids:new Set()};
      cursor = inputPosition();
      if (cursor) canvas.revealPosition?.(cursor);
      if (!noteValue.value) { noteValue.value = 'quarter'; dots.value = '0'; }
      if (!octave.value) octave.value = '4';
      if (!fret.value && !sourceDraft) fret.value = '0';
      positionDirty = false;
    } else stopEntry();
    render();
    if (entering) canvas.element.focus({ preventScroll: true });
  }
  function canQueueEntry() {
    return entering && !hasContextDraft() && (!busy || inserting) && !historyPending && !readOnly && !disposed;
  }
  function canQueueAtCursor() {
    return canQueueEntry() && !(inserting && activeOperation?.invalidated);
  }
  function entryControls(): ScoreEntryControls | undefined {
    if (!canQueueEntry() || !noteValue.value) return;
    if (!dots.checkValidity()) return;
    let input: ScoreEntryControls['input'];
    if (enteringRest) input = {kind:'rest'};
    else if (inputMode.value === 'tab' && string.options[0]?.value === '') {
      if (fret.validity.badInput || fret.value !== '' && !fret.validity.valid) return;
      input = {kind:'tab', ...(string.value ? {string:Number(string.value)} : {}), ...(fret.value !== '' ? {fret:fret.valueAsNumber} : {})};
    } else {
      if (!noteInputFields().every(control => control.checkValidity())) return;
      input = chosenInput();
    }
    return {
      snap: durationBeats({ value: noteValue.value as WrittenDuration['value'], dots: 0 }).div(2 ** Number(dots.value)).toFraction(),
      input,
      ...(cursor ? { cursor: { ...cursor } } : {}),
      voiceAt: target => entryVoice(target),
    };
  }
  function chooseVoice(value: string) {
    if (!entering || !cursor || allowedVoices(cursor)?.includes(value) === false) return;
    cursor = { ...cursor, voice: value }; positionDirty = false;
    refreshControls(); canvas.element.focus({ preventScroll: true });
  }
  function toggleChordInput(value: boolean) {
    if (busy || readOnly || historyPending || disposed) return;
    if (!entering) {
      const anchor = selectedAnchor(), note = anchor ? indexed.notes.get(anchor)?.view : undefined;
      if (note) cursor = notePosition(indexed, note);
      toggleEntry(true);
    }
    enteringChord = value; if (value) enteringRest = false;
    refreshControls(); canvas.element.focus({ preventScroll: true });
  }
  function syncEntryPosition(position: ScorePosition, input: ScoreNoteInput | undefined) {
    cursor = position;
    positionDirty = false;
    refreshControls();
    if (input && input.kind !== 'unpitched' && input.string !== undefined) {
      string.value = String(input.string);
      const context = positionContext(indexed, position)!;
      const value = input.kind === 'tab' ? input.fret : noteInputSoundingPitch(context, input) - context.tuning![input.string - 1]!;
      fret.value = String(value);
    }
  }
  function navigateEntry(key: string, octaveStep: boolean) {
    if (!cursor || busy || draining || historyPending || readOnly || hasContextDraft()) return;
    if (key === 'ArrowUp' || key === 'ArrowDown') {
      const change = (key === 'ArrowUp' ? 1 : -1) * (octaveStep ? 12 : 1);
      if (inputMode.value === 'tab') {
        if (fret.value === '') return;
        fret.value = String(Math.max(0, Number(fret.value) + change));
      }
      else if (inputMode.value === 'unpitched') {
        const i = drums.instrument.selectedIndex + Math.sign(change);
        if (i < 0 || i >= drums.instrument.options.length) return;
        drums.instrument.selectedIndex = i;
        drums.instrument.dispatchEvent(new Event('change',{bubbles:true}));
      } else {
        showPitchFields(nudgePitch(chosenPitch(), change));
      }
      inputDirty = true; inputDraftGeneration++; refreshControls(); return;
    }
    const measures = indexed.measures.filter(measure => measure.partId === cursor!.partId && measure.span.compare(0) > 0);
    const first = measures[0], last = measures.at(-1), current = positionMeasure(indexed, cursor);
    if (!first || !last || !current) return;
    const step = new Fraction(entryControls()?.snap ?? '1'), end = last.start.add(last.span);
    const at = cursor.measureIndex === current.measureIndex ? current.start.add(cursor.offset) : end;
    const forward=key==='ArrowRight';
    const grid=entryGrid(cursor.partId,cursor.staff,cursor.voice,at,step,forward?'right':'left');
    let next = key === 'Home' ? first.start : key === 'End' ? end : forward ? grid?.later??at.add(step) : grid?.earlier??at.sub(step);
    if (next.compare(first.start) < 0) next = first.start;
    if (next.compare(end) > 0) next = end;
    const measure = measures.find(measure => next.compare(measure.start) >= 0 && next.compare(measure.start.add(measure.span)) < 0) ?? last;
    cursor = { ...cursor, measureIndex: measure.measureIndex, offset: next.sub(measure.start).toFraction() };
    positionDirty = false; selection = { kind: 'notes', ids: new Set() };
    render(); canvas.revealPosition?.(cursor);
  }
  function entryInstrumentScope(position: ScorePosition, chord: boolean) {
    return JSON.stringify([viewGeneration, position.partId, position.staff, position.voice,
      chord ? [position.measureIndex, position.offset] : null]);
  }
  function entryTarget(position: ScorePosition, chord: boolean, insertTime: boolean) {
    const anchor = selection.kind === 'notes' && selection.writtenIds?.length === 1 ? selectedAnchor() : undefined;
    return entryInstrumentTarget(indexed, position, chord, insertTime, anchor);
  }
  function refreshEntryInstruments(position: ScorePosition | undefined, notes: readonly ScoreNote[], disabled: boolean) {
    const part = position && index.parts.find(part => part.id === position.partId);
    const target = position && part?.requiresNoteInstrument && entryTarget(position, enteringChord, !!insertionFields().insertion);
    const rest = notes.length ? restInstrumentTarget(indexed, notes) : undefined;
    const choices = target ? target.part.pitchedInstruments : rest?.choices;
    const scope = !choices?.length ? undefined : position ? entryInstrumentScope(position, enteringChord) : propertyTargets(notes);
    if (scope !== instrumentChoice?.scope) instrumentChoice = scope ? {scope, id:''} : undefined;
    const visible = !!scope && !!choices?.length && (!target || target.inherited === null || enteringChord && choices.length > 1);
    const restoreFocus = !visible && document.hasFocus() && document.activeElement === noteInstrument;
    instrumentField.hidden = !visible;
    noteInstrument.disabled = disabled || !visible;
    if (instrumentChoice?.id && !choices?.some(choice => choice.id === instrumentChoice?.id)) instrumentChoice = {scope: instrumentChoice.scope, id:''};
    if (visible) setInstrumentChoices(noteInstrument, choices, 'Choose an instrument',
      instrumentChoice?.id || (target && target.inherited) || '');
    else noteInstrument.value = '';
    if (restoreFocus) canvas.element.focus({ preventScroll: true });
  }
  function planEntry(position: ScorePosition, entry: typeof inputs[number], requested: ScoreNoteInput | undefined): ScoreEdit | ScoreNote {
    const target = requested && entryTarget(position, entry.chord, !!entry.insertion);
    const choice = (entry.chord || target?.inherited === null) && entry.instrument?.scope === entryInstrumentScope(position, entry.chord)
      ? entry.instrument.id || undefined : undefined;
    if (entry.chord && requested && target) {
      const sounding = target.slot;
      const screen = entry.input?.kind === 'screen' ? entry.input.note : undefined;
      const same = sounding.find(note => {
        if (choice && requested.kind !== 'unpitched' && note.instrumentId !== choice) return false;
        if (screen?.kind === 'sounding') {
          return soundingPitchInView(indexed.notes.get(note.id)!, state.document.soundingPitchOverrides)?.equals(screen.midi);
        }
        if (requested.kind === 'unpitched') return note.percussion?.instrumentId === requested.instrumentId;
        if (requested.kind === 'tab') return !state.document.sourceFingerings?.[note.id] && note.tab?.string === requested.string && note.tab.fret === requested.fret;
        return note.pitch?.step === requested.pitch.step && note.pitch.octave === requested.pitch.octave && (note.pitch.alter ?? 0) === (requested.pitch.alter ?? 0)
          && (requested.string === undefined || !state.document.sourceFingerings?.[note.id] && note.tab?.string === requested.string);
      });
      if (same) return same;
    }
    let input = requested;
    if (input && input.kind !== 'unpitched' && target) {
      const instrumentId = choice ?? target.inherited;
      if (instrumentId === null) {
        preferredMode = input.kind;
        const displayed = input.kind === 'pitched' && displayedScorePitch(index, position, input.pitch);
        if (displayed) showPitchFields(displayed);
        syncEntryPosition(position, input);
        if (!instrumentField.hidden) noteInstrument.focus({ preventScroll: true });
        throw new ScoreError('invalid-edit', target.part.pitchedInstruments?.length ? 'Choose an instrument for this note.' : 'No pitched instrument is available here.');
      }
      if (instrumentId !== undefined) input = { ...input, instrumentId };
    }
    if (entry.chord && input && target) {
      const instrumentId = input.instrumentId;
      const anchor = input.kind === 'unpitched' ? target.slot[0]
        : target.anchor ?? target.slot.find(note => note.kind === 'pitched' && note.instrumentId === instrumentId)
          ?? target.slot.find(note => note.kind === 'pitched') ?? target.slot[0];
      if (anchor) return { type: 'add-chord-note', noteId: anchor.id, input };
    }
    return { type: 'insert-event', position, duration: entry.duration, content: input ? { kind: 'chord', notes: [input] } : { kind: 'rest' },
      placement: 'overwrite', ...(entry.insertion ? { insertion: entry.insertion } : {}) };
  }
  function retainChordCursor(next: ScoreWorkspaceUpdate, position: ScorePosition, chord: boolean): ScoreWorkspaceUpdate {
    return chord && next.edit ? { ...next, edit: { ...next.edit, cursor: { ...position } } } : next;
  }
  function enterAt(target: ScoreEntryTarget) {
    const controls = entryControls();
    const duration = controls && chosenDuration();
    if (!controls || !duration) return;
    const position: ScorePosition = {
      partId: target.partId, staff: target.staff, measureIndex: target.measureIndex, offset: target.offset,
      voice: controls.voiceAt(target),
    };
    let input: ScoreNoteInput | undefined;
    if (target.kind === 'unpitched') input = {kind:target.kind, instrumentId:target.instrumentId, displayStep:target.displayStep,displayOctave:target.displayOctave,notehead:target.notehead};
    if (target.kind === 'tab') input = { kind: 'tab', string: target.string, fret: target.fret };
    if (target.kind === 'pitched') {
      const displayed = displayedScorePitch(index, position, target.pitch);
      if (!displayed) return;
      input = { kind: 'pitched', pitch: displayed, ...(target.string === undefined ? {} : { string: target.string }) };
    }
    canvas.element.focus({ preventScroll: true });
    queueEntry({ position, duration, input, chord: enteringChord && !!input });
  }
  function closeClef() {
    clefDraft?.dispose();
    clefDraft = undefined;
  }
  function openClef(target: { partId: string; staff: number }) {
    if (busy || historyPending || readOnly || disposed) return;
    closeContextDrafts();
    stopEntry();
    const initial = indexed.measures.find(measure => measure.partId === target.partId);
    if (!initial) return;
    const revision = state.document.revision;
    const form = createClefProperties({
      current: readClefNotation(initialClef(initial, target.staff)),
      labels: { t, field, button },
      onCancel() {
        closeClef();
        render();
        canvas.element.focus({ preventScroll: true });
      },
      onSubmit(clef, octaveChange) {
        if (clefDraft !== form || state.document.revision !== revision) return;
        canvas.element.focus({ preventScroll: true });
        void run(() => submitEdits([{ type: 'set-clef', ...target, measureIndex: initial.measureIndex, offset: '0', clef, ...(octaveChange === undefined ? {} : { octaveChange }) }], revision))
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
  function enqueue(rest = enteringRest, screen?: ScreenNoteInput) {
    if (!canQueueAtCursor() || screen && enteringRest) return;
    const duration = chosenDuration();
    if (!duration || !cursor || (!rest && !screen && !validInput())) return;
    if (!draining) { const position = readPosition(); if (!position) { staff.reportValidity(); beat.reportValidity(); voice.reportValidity(); return; } cursor = position; }
    const input = rest ? undefined : screen ? { kind: 'screen' as const, note: screen } : chosenInput();
    queueEntry({ duration, input, chord: !rest && enteringChord });
  }
  function queueEntry(entry: EntryInput) {
    inputs.push({ ...entry, ...insertionFields(), instrument: instrumentChoice });
    if (draining) return;
    const intent = entryIntent;
    draining = (async () => {
      while (inputs.length && entering && !readOnly && !disposed && intent === entryIntent) {
        const entry = inputs.shift()!;
        const position = entry.position ?? cursor;
        const revision = state.document.revision, view = viewGeneration;
        const sourceIndex = indexed, ownerDocument = owner.document;
        const unfolding = position && canvas.unfoldPosition?.(position);
        if (unfolding) {
          try { await unfolding; }
          catch (reason) { if (!disposed && view === viewGeneration) showError(reason); break; }
          if (disposed || !entering || readOnly || intent !== entryIntent || view !== viewGeneration ||
            revision !== state.document.revision || sourceIndex !== indexed ||
            ownerDocument.revision !== owner.document.revision || ownerDocument.xml !== owner.document.xml) break;
        }
        inserting = true;
        const accepted = await run(async () => {
          const measure = position && positionMeasure(indexed, position);
          const offset = position && new Fraction(position.offset);
          const context = position && positionContext(indexed, position);
          if (!position || !measure || !context || position.staff > context.staffCount || !offset || offset.compare(0) < 0 ||
            (entry.position ? position.measureIndex !== measure.measureIndex || offset.compare(measure.span) >= 0 : offset.compare(measure.span) > 0)) {
            throw new Error('The score input position is unavailable. Select a note to continue.');
          }
          const requested = entry.input;
          const input = requested?.kind === 'screen' ? resolveScreenEntry(requested.note, position, context)
            : requested && inputAt(requested, position);
          const command = planEntry(position, entry, input);
          const next = 'type' in command
            ? retainChordCursor(await submitEdits([command], revision), position, entry.chord)
            : { ...state, edit: { selection: [command.id], cursor: position } };
          if (!next.edit?.cursor) {
            // An adapter can return the latest score without feedback from a superseded edit.
            if (intent !== entryIntent || activeOperation?.invalidated || next.document.revision > revision + 1) return next;
            throw new Error('The score input position is unavailable. Select a note to continue.');
          }
          // Queued gestures follow a newly inherited instrument until the user makes another choice.
          if (entry.instrument && !entry.chord && entry.instrument.scope === entryInstrumentScope(position, false)
            && 'type' in command && command.type === 'insert-event' && command.content.kind === 'chord') {
            const applied = command.content.notes[0]!;
            if (applied.kind !== 'unpitched' && applied.instrumentId) entry.instrument.id = applied.instrumentId;
          }
          if (entry.position && intent === entryIntent && next.document.revision >= state.document.revision && input) {
            preferredMode = input.kind;
            if (entry.input?.kind === 'pitched') {
              showPitchFields(entry.input.pitch);
            }
            syncEntryPosition(position, input);
          }
          return next;
        }, { entryIntent: intent, cursorEntry: !entry.position });
        inserting = false;
        if (!accepted) { inputs.length = 0; break; }
      }
    })().finally(() => { inputs.length = 0; draining = undefined; if (!disposed) refreshControls(); });
  }
  const deleteSelection = () => {
    if (remove.disabled || disposed) return;
    if (selection.kind === 'annotations') {
      updateAnnotations(selection.ids.map(annotationId => ({type:'delete-annotation', annotationId})));
      return;
    }
    const target = selectedTarget();
    const section = target && projectSection(target.id);
    const change = target && instrumentMarker(target);
    if (change) edit([{ type: 'set-instrument-change', position: change, presetId: null }]);
    else if (section) edit([{type:'remove-section',sectionId:section.id}]);
    else if (target) edit([isProjectTiming(target) ? { type: 'remove-project-timing', eventId: target.id } : isDeclaration(target) ? { type: 'delete-declaration', declarationId: target.id } : !('kind' in target) ? { type: 'delete-direction', directionId: target.id } : target.kind === 'endpoint' ? { type: 'delete-annotation-endpoint', endpointId: target.id } : { type: 'delete-annotation', annotationId: target.id }]);
    else {
      const noteIds = deletableNotes().map(note => note.id), { insertion } = insertionFields();
      edit(insertion ? [{ type: 'delete-events', noteIds, insertion }] : noteIds.map(noteId => ({ type: 'delete-note', noteId })));
    }
  };
  let readingPaste: { done: Promise<void>; retire(): void } | undefined;
  let clipboardIntent = 0, clipboardForm: HTMLElement | undefined, clipboardFeedback = '', clipboardFeedbackTimer: ReturnType<typeof setTimeout> | undefined;
  let passagePreview: ReturnType<typeof createPassagePreview> | undefined;
  let refreshPassages: (() => void) | undefined;
  let translateClipboard: (() => void) | undefined;
  function closeClipboard() {
    clipboardIntent++;
    passagePreview?.dispose(); passagePreview = undefined; refreshPassages = undefined;
    readingPaste?.retire();
    clipboardForm?.remove(); clipboardForm = undefined; translateClipboard = undefined;
  }
  function dismissClipboard() {
    closeClipboard(); render();
    canvas.element.focus({ preventScroll: true });
  }
  async function whenIdle() {
    let pending, action, entry, traversal, navigation, view, paste, staffTask, midiTask;
    do {
      view = pendingView; paste = readingPaste; pending = work; action = mutation; entry = draining; traversal = historyPending; navigation = noteNavigation; staffTask = staffPropertiesTask; midiTask = midiControls?.pending;
      await view?.task; await paste?.done; await traversal; await entry; await action; await pending; await navigation?.task; await staffTask?.done; await midiTask;
    } while (view !== pendingView || paste !== readingPaste || pending !== work || action !== mutation || entry !== draining || traversal !== historyPending || navigation !== noteNavigation || staffTask !== staffPropertiesTask || midiTask !== midiControls?.pending);
  }
  function pasteFocus(origin: HTMLElement | undefined) {
    const focused = document.activeElement;
    let eligible = document.hasFocus() && Boolean(focused && (canvas.element.contains(focused) || [editMenu, scoreMenu, inputMenu].some(menu => menu.element.contains(focused)) || origin?.contains(focused)));
    const moved = (event: FocusEvent) => { if (event.target !== document.body && event.target !== focused && !(event.target instanceof Node && canvas.element.contains(event.target))) eligible = false; };
    const blurred = () => { eligible = false; };
    document.addEventListener('focusin', moved); window.addEventListener('blur', blurred);
    const dispose = () => { document.removeEventListener('focusin', moved); window.removeEventListener('blur', blurred); };
    return {
      dispose,
      held: () => eligible,
      releaseForm() {
        if (eligible && origin?.contains(document.activeElement)) canvas.element.focus({preventScroll:true});
      },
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
    if (accepted && anchor && result?.edit?.selection?.includes(anchor) && state.document.revision === result.document.revision) focus.restore(result.document.revision, anchor);
    else focus.dispose();
  }
  async function copyOrCut(cut: boolean) {
    const clipboard = options.actions.clipboard, anchor = selectedAnchor();
    if (!clipboard || !anchor || busy || readOnly || disposed || historyPending || fullProject()) return;
    const ticket = { revision: state.document.revision, noteIds: [...selectedIds()], anchorNoteId: anchor, ...layoutScope() };
    const intent = ++clipboardIntent;
    if (cut) {
      const cutTicket = { ...ticket, ...insertionFields() };
      await run(async () => {
        await clipboard.write(ticket);
        if (state.document.revision !== ticket.revision) throw new Error('Copied, but the score changed before it could be cut.');
        if (disposed || readOnly || intent !== clipboardIntent) throw new Error('Copied, but the score was not cut.');
        return clipboard.cut(cutTicket);
      });
    } else {
      busy = true; error.hidden = true; refreshControls();
      const task = (async () => { try { await clipboard.write(ticket); if (!disposed && intent === clipboardIntent) { clipboardFeedback = 'Copied'; clearTimeout(clipboardFeedbackTimer); clipboardFeedbackTimer = setTimeout(() => { clipboardFeedback = ''; if (!disposed) refreshControls(); }, 1800); } } catch (reason) { if (!disposed && intent === clipboardIntent) showError(reason); } finally { if (!disposed) { busy = false; render(); } } })();
      work = task; await task;
    }
  }
  function chooseClipboardSource(revision: number, resume: () => void, selectionRequest?: Promise<SourceSelection[]>, takeFocus = true) {
    closeContextDrafts();
    const form = document.createElement('div'); form.className = 'score-property-group'; clipboardForm = form; properties.append(form);
    const cancel = button('Cancel'); cancel.addEventListener('click', dismissClipboard);
    const current = () => !disposed && !readOnly && !busy && !historyPending && clipboardForm === form && revision === state.document.revision;
    const choices = document.createElement('select'); choices.name = 'passage-source';
    const choose = button('Open source');
    const empty = document.createElement('option'); empty.value = ''; empty.textContent = t('Choose a score source'); choices.append(empty);
    form.append(field('Score source',choices),choose,cancel); choose.disabled = true;
    let selections: SourceSelection[] = [];
    const populate = () => {
      for (const [i,source] of (owner.sources ?? []).entries()) {
        if (selectionRequest && !selections.some(value => value.sourceId === source.id)) continue;
        const option = document.createElement('option'); option.value = source.id; option.textContent = (i+1) + ' · ' + (source.title || t('Untitled score')); choices.append(option);
      }
      if (choices.options.length === 2) choices.selectedIndex = 1;
      choose.disabled = !choices.value;
    };
    if (selectionRequest) void selectionRequest.then(values => { if (current()) { selections = values; populate(); } }).catch(reason => { if (current()) showError(reason); });
    else populate();
    choices.addEventListener('change', () => { choose.disabled = !choices.value; });
    choose.addEventListener('click', () => {
      if (!current() || !choices.value) return;
      const id = choices.value, native = selections.find(value => value.sourceId === id);
      setEditingView(owner,id,FULL_SCORE_LAYOUT_ID);
      const generation = viewGeneration, intent = contextIntent;
      void Promise.resolve(update(owner)).then(async () => {
        const before = selection;
        await work;
        if (before !== selection || disposed || readOnly || busy || generation !== viewGeneration || intent !== contextIntent || state.sourceId !== id || state.document.revision !== revision) return;
        if (native) {
          const note = indexed.notes.get(native.anchorNoteId)?.view;
          if (!note) return;
          selection = {kind:'notes',ids:expandSelection(native.noteIds),writtenIds:[...native.noteIds],anchor:note.id};
          cursor = notePosition(indexed,note); positionDirty = false;
          canvas.revealPosition?.(cursor);
        }
        render();
        resume();
      }).catch(showError);
    });
    render(); if (takeFocus) choices.focus();
  }

  function openPassage(mode: 'save' | 'insert', itemToInsert?: string) {
    const api = options.actions.passages, revision = state.document.revision, anchor = selectedAnchor();
    if (!api || disposed || busy || readOnly || historyPending || mode === 'save' && !anchor) return;
    const ticket = { revision, noteIds: [...selectedIds()], anchorNoteId: anchor ?? '', ...layoutScope() };
    if (fullProject() && (mode === 'save' || itemToInsert)) {
      chooseClipboardSource(revision, () => {
        if (itemToInsert) showClipboardForm(api, itemToInsert, revision, insertionFields());
        else openPassage(mode);
      }, mode === 'save' ? api.sources(ticket) : undefined);
      return;
    }
    closeContextDrafts();
    const form = document.createElement('div'); form.className = 'score-property-group score-passage-properties'; clipboardForm = form;
    properties.append(form);
    const current = () => !disposed && !readOnly && !busy && !historyPending && clipboardForm === form && revision === state.document.revision;
    const cancel = button('Cancel'); cancel.addEventListener('click', dismissClipboard);
    if (mode === 'save') {
      const name = document.createElement('input'); name.name = 'passage-name'; name.required = true; name.maxLength = 120;
      const save = button('Save passage'); form.append(field('Passage name',name),save,cancel);
      let pending = false;
      const submit = async () => {
        if (!current() || pending || !name.reportValidity() || !name.value.trim()) return;
        pending = true; save.disabled = true;
        try {
          await api.save(ticket,name.value.trim());
          if (current()) { closeClipboard(); clipboardFeedback = 'Saved to Library'; clearTimeout(clipboardFeedbackTimer); clipboardFeedbackTimer = setTimeout(() => { clipboardFeedback = ''; if (!disposed) refreshControls(); },1800); render(); canvas.element.focus(); }
        } catch (reason) { if (current()) showError(reason); }
        finally { pending = false; save.disabled = false; }
      };
      save.addEventListener('click', () => void submit());
      name.addEventListener('keydown',event => { if (event.key === 'Enter' && !isImeKeyboardEvent(event)) { event.preventDefault(); void submit(); } });
      render(); name.focus(); return;
    }
    const search = document.createElement('input'); search.type = 'search'; search.name = 'passage-query'; search.maxLength = 200;
    const results = document.createElement('select'); results.name = 'passage-results'; results.size = 4;
    const previous = button('Previous page'), next = button('Next page'), insert = button('Insert passage'), cueButton = button('Paste as cue'), retry = button('Retry');
    retry.hidden = true;
    const preview = document.createElement('div'); preview.className = 'score-passage-preview-slot';
    previous.hidden = next.hidden = true;
    const status = document.createElement('output'); status.setAttribute('role','status');
    const resultField = field('Passages',results); resultField.className = 'score-passage-results';
    const picker = document.createElement('div');
    picker.className = 'score-property-group score-passage-picker';
    picker.append(field('Search passages',search),resultField,previous,next,status,retry,insert,cueButton,cancel);
    form.append(picker, preview);
    let intent = { query: '', offset: 0, previous: [] as number[] };
    let catalog: { intent: typeof intent; page: Awaited<ReturnType<typeof api.list>> } | undefined;
    const clearPreview = () => { passagePreview?.dispose(); passagePreview=undefined; preview.replaceChildren(); };
    const clearSelection = () => { clearPreview(); results.replaceChildren(); cueButton.disabled=insert.disabled=true; };
    const list = async () => {
      const request = intent = { ...intent }, selectedId = results.value;
      retry.hidden = true; status.textContent = t('Loading passages…');
      cueButton.disabled = insert.disabled = previous.disabled = next.disabled = true;
      try {
        const page = await api.list(request.query,request.offset,revision,selectedId || undefined);
        if (!current() || request !== intent) return;
        if (!page.entries.length && request.offset > 0 && request.previous.length) {
          intent = { ...request, offset: request.previous.at(-1)!, previous: request.previous.slice(0,-1) };
          await list(); return;
        }
        const selected = page.entries.find(entry => entry.id === selectedId) ?? (page.selected?.id === selectedId ? page.selected : undefined);
        const entries = selected && !page.entries.some(entry => entry.id === selected.id) ? [...page.entries,selected] : page.entries;
        const date = new Intl.DateTimeFormat(document.documentElement.lang || undefined, { dateStyle: 'short', timeStyle: 'medium' });
        const labels = disambiguateScoreLabels(entries.map(entry => {
          const sharedName = entries.some(other => other.id !== entry.id && other.label === entry.label && other.sourceName === entry.sourceName);
          const caption = sharedName ? entry.sourceLabel : entry.sourceName;
          const text = [...caption];
          const source = text.length > 24 ? text.slice(0, 24).join('') + '…' : caption;
          return entry.label + ' · ' + source;
        }));
        const options = new Map([...results.options].map(option => [option.value,option]));
        results.replaceChildren(...entries.map((entry, i) => {
          const option = options.get(entry.id) ?? document.createElement('option'); option.value = entry.id; option.textContent = labels[i]!;
          const events = t(entry.eventCount === 1 ? '1 event' : '{count} events', { count: String(entry.eventCount) });
          const voices = t(entry.laneCount === 1 ? '1 voice' : '{count} voices', { count: String(entry.laneCount) });
          option.title = [entry.sourceLabel, date.format(new Date(entry.savedAt)), events, voices].join(' · ');
          return option;
        }));
        if (selected) results.value = selected.id;
        else { results.selectedIndex = -1; clearPreview(); }
        catalog = { intent: request, page };
        status.textContent = selected ? results.selectedOptions[0]?.title ?? '' : page.total ? '' : t('No passages found');
        const nextOffset = page.offset + page.entries.length;
        previous.hidden = next.hidden = !request.previous.length && nextOffset >= page.total;
        previous.disabled = !request.previous.length; next.disabled = nextOffset >= page.total; cueButton.disabled = insert.disabled = !results.value;
      } catch { if (current() && request === intent) { status.textContent = t('Passages are unavailable. Try again.'); retry.hidden=false; } }
    };
    results.addEventListener('change', () => {
      clearPreview();
      if (current() && results.value) {
        const id = results.value;
        passagePreview=createPassagePreview({id:`score-passage-${id}`,read:async (_signal,mode) => api.preview(id,revision,mode)});
        preview.append(passagePreview.element);
      }
      cueButton.disabled = insert.disabled = !results.value || catalog?.intent !== intent;
      status.textContent = results.selectedOptions[0]?.title ?? '';
      if (current() && catalog?.intent !== intent) void list();
    });
    let composing = false;
    const changeQuery = () => {
      const scheduled = intent = { query: search.value, offset: 0, previous: [] };
      clearSelection(); status.textContent = ''; retry.hidden=true; previous.disabled = next.disabled = true;
      if (!composing) setTimeout(() => { if (current() && scheduled === intent) void list(); },180);
    };
    search.addEventListener('compositionstart',() => { composing=true; changeQuery(); });
    search.addEventListener('compositionend',() => { composing=false; changeQuery(); });
    search.addEventListener('input',changeQuery);
    retry.addEventListener('click',() => void list());
    refreshPassages = () => { if (current() && !composing) void list(); };
    translateClipboard = () => passagePreview?.refresh();
    previous.addEventListener('click', () => {
      intent = { ...intent, offset: intent.previous.at(-1) ?? 0, previous: intent.previous.slice(0,-1) };
      clearSelection(); void list();
    });
    next.addEventListener('click', () => {
      if (!catalog || catalog.intent !== intent) return;
      intent = { ...intent, offset: catalog.page.offset + catalog.page.entries.length, previous: [...intent.previous,catalog.page.offset] };
      clearSelection(); void list();
    });
    insert.addEventListener('click', () => {
      if (!current() || !results.value) return;
      if (fullProject()) openPassage('insert', results.value);
      else acceptPaste(Promise.resolve(results.value), api, undefined, form);
    });
    cueButton.addEventListener('click', () => { if (current() && results.value) acceptPaste(Promise.resolve(results.value), api, {}, form); });
    render(); search.focus(); void list();
  }
  function pasteViewScope(cue?: ScorePasteCue) {
    const scope = layoutScope();
    return cue || scope.layoutId ? { ...scope, ...(cue ? { cue } : {}) } : undefined;
  }
  function offerCueSource(clipboard: ScorePasteActions, text: string, revision: number, cue: ScorePasteCue, source: {sourceId: string; position: ScorePosition}, takeFocus: boolean) {
    closeContextDrafts();
    const form = document.createElement('div'); form.className = 'score-property-group'; clipboardForm = form;
    const title = document.createElement('output'), open = button('Open source'), cancel = button('Cancel');
    const ordinal = owner.sources?.findIndex(item => item.id === source.sourceId) ?? -1;
    if (ordinal < 0) throw new Error('Choose a score source to edit.');
    translateClipboard = () => { title.textContent = t('Source {number} · bar in source order {measure} · staff {staff} · {source}', { number: String(ordinal + 1),
      measure: String(source.position.measureIndex + 1), staff: String(source.position.staff), source: owner.sources![ordinal]!.title || t('Untitled score') }); };
    translateClipboard();
    form.append(title, open, cancel); properties.append(form); render(); if (takeFocus) open.focus();
    cancel.addEventListener('click', dismissClipboard);
    open.addEventListener('click', () => {
      if (clipboardForm !== form || readOnly || busy || owner.document.revision !== revision) return;
      const focus = pasteFocus(form); focus.releaseForm();
      setEditingView(owner, source.sourceId, FULL_SCORE_LAYOUT_ID);
      const generation = viewGeneration, intent = contextIntent;
      const current = () => !disposed && !readOnly && !busy && generation === viewGeneration && intent === contextIntent &&
        selectedSource === source.sourceId && state.sourceId === source.sourceId && state.document.revision === revision && owner.document.revision === revision;
      void (async () => {
        await update(owner); await work; if (!current()) return;
        await canvas.unfoldPosition?.(source.position); await work; if (!current()) return;
        cursor = source.position; positionDirty = false; canvas.revealPosition?.(cursor);
        const summary = await clipboard.inspect(text, cursor, revision, undefined, pasteViewScope(cue));
        if (current()) showClipboardForm(clipboard, text, revision, {}, source.position, summary, cue, focus.held(), true);
      })().catch(reason => { if (current()) showError(reason); }).finally(focus.dispose);
    });
  }
  function acceptPaste(read: Promise<string | undefined>, passage?: ScorePasteActions, cue?: ScorePasteCue, origin?: HTMLElement) {
    const clipboard = passage ?? options.actions.clipboard;
    if (!clipboard || busy || readOnly || disposed || historyPending || fullProject() && !cue) return;
    const focus = pasteFocus(origin);
    focus.releaseForm();
    closeContextDrafts();
    const insertion = cue ? {} : insertionFields();
    const intent = ++clipboardIntent, revision = state.document.revision, destination = cursor ? { ...cursor, ...insertion } : undefined;
    let finish!: () => void;
    const done = new Promise<void>(resolve => { finish = resolve; });
    const release = () => {
      if (readingPaste !== ticket) return;
      readingPaste = undefined; busy = false; finish();
    };
    const ticket = {done, retire() { release(); focus.dispose(); }};
    readingPaste = ticket; busy = true; refreshControls();
    void (async () => {
      let submitted = false;
      try {
        const text = await read;
        if (!text || !passage && !isScoreClipboard(text) || disposed || readOnly || readingPaste !== ticket) return;
        if (!destination) {
          release();
          if (cue && fullProject() && layoutId === FULL_SCORE_LAYOUT_ID) {
            chooseClipboardSource(revision, () => showClipboardForm(clipboard, text, revision, {}, undefined, undefined, cue), undefined, focus.held());
          } else showClipboardForm(clipboard, text, revision, insertion, undefined, undefined, cue, focus.held());
          return;
        }
        const summary = await clipboard.inspect(text, destination, revision, undefined, pasteViewScope(cue));
        if (disposed || readOnly || readingPaste !== ticket) return;
        release();
        if (cue && summary.cue?.source) { offerCueSource(clipboard, text, revision, cue, summary.cue.source, focus.held()); return; }
        if ((!cue || summary.cue?.label) && summary.lanes.length === 1 && summary.lanes[0]!.instrumentRequired === false) {
          submitted = true;
          await commitPaste(() => clipboard.paste(text, destination, revision, undefined, pasteViewScope(cue)), focus);
        } else showClipboardForm(clipboard, text, revision, insertion, destination, summary, cue, focus.held());
      } catch (reason) { if (!disposed && intent === clipboardIntent) showError(reason); }
      finally {
        if (!submitted) focus.dispose();
        if (readingPaste === ticket) { release(); if (!disposed) render(); }
      }
    })();
  }
  function showClipboardForm(clipboard: ScorePasteActions, text: string, revision: number, insertion: { insertion?: ScoreInsertion }, initial?: ScorePosition, inspection?: ScoreClipboardInspection, cue?: ScorePasteCue, takeFocus = true, fixedPosition = false) {
    closeContextDrafts(); const intent = clipboardIntent;
    const form = document.createElement('div'); clipboardForm = form; form.className = 'score-transform-properties';
    const group = document.createElement('div'); group.className = 'score-property-group'; form.append(group);
    const fieldInput = <T extends HTMLInputElement | HTMLSelectElement>(label: string, node: T, container = group) => { const labelNode = field(label, node); container.append(labelNode); return node; };
    const targetPart = document.createElement('select'); targetPart.required = true; targetPart.name = 'paste-part';
    const blank = document.createElement('option'); blank.value = ''; blank.textContent = t('Choose a part'); targetPart.append(blank);
    for (const value of index.parts) { const option = document.createElement('option'); option.value = value.id; option.textContent = scorePartLabel(index.parts, value.id); targetPart.append(option); }
    targetPart.value = initial?.partId ?? ''; fieldInput('Part', targetPart);
    const number = (name: string, value: string, label: string, type = 'text') => { const node = document.createElement('input'); node.name = name; node.type = type; node.required = true; node.value = value; return fieldInput(label, node); };
    const measureInput = fieldInput('Measure', document.createElement('select')); measureInput.name = 'paste-measure';
    const choices = scoreMeasureChoices(measureInput, { allowEnd: true });
    const syncMeasure = (value?: string) => choices(index.parts.find(item => item.id === targetPart.value), value);
    syncMeasure(initial ? String(initial.measureIndex + 1) : '');
    targetPart.addEventListener('change', () => syncMeasure());
    targetPart.addEventListener('input', () => syncMeasure());
    const beatInput = number('paste-beat', initial ? new Fraction(initial.offset).mul(positionBeatType(indexed, initial) ?? 4).div(4).add(1).toFraction() : '', 'Beat');
    const voiceInput = number('paste-voice', initial?.voice ?? '', 'Voice');
    const staffInput = number('paste-staff', initial ? String(initial.staff) : '', 'Staff', 'number'); staffInput.min = '1'; staffInput.step = '1';
    const rows = document.createElement('div'); form.append(rows);
    function laneInstruments(partId: string, laneId: string) {
      const ids = summary?.lanes.find(item => item.id === laneId)?.instrumentIds;
      return declaredScoreInstruments(indexed, partId).filter(item => !ids || ids.includes(item.id));
    }
    translateClipboard = () => {
      syncMeasure();
      for (const row of rows.querySelectorAll<HTMLElement>('[data-lane]')) {
        const instrument = row.querySelector<HTMLSelectElement>('[name=lane-instrument]');
        const partId = row.querySelector<HTMLSelectElement>('[name=lane-part]')?.value ?? targetPart.value;
        if (instrument) setInstrumentChoices(instrument, laneInstruments(partId, row.dataset.lane!), 'Choose an instrument');
      }
    };
    function resetDestinations() {
      for (const instrument of rows.querySelectorAll<HTMLSelectElement>('[name=lane-instrument]')) {
        instrument.value = '';
        instrument.closest('label')!.hidden = true;
      }
    }
    for (const control of [targetPart, measureInput, beatInput]) control.addEventListener('change', resetDestinations);
    const submit = button(cue ? 'Paste as cue' : 'Apply'), cancel = button('Cancel'); group.append(submit, cancel); properties.append(form);
    let summary = inspection, draftVersion = 0;
    function target() { const base = { partId: targetPart.value, measureIndex: Number(measureInput.value) - 1, offset: '0', voice: voiceInput.value.trim(), staff: Number(staffInput.value) }; return { ...base, ...insertion, offset: new Fraction(beatInput.value).sub(1).mul(4).div(positionBeatType(indexed, base) ?? 4).toFraction() }; }
    function addInstrumentChoice(row: HTMLElement, partId: string, required: boolean, selected?: string) {
      const instrument = document.createElement('select'); instrument.name = 'lane-instrument'; instrument.required = true;
      setInstrumentChoices(instrument, laneInstruments(partId, row.dataset.lane!), 'Choose an instrument', selected);
      const instrumentField = field('Instrument', instrument); instrumentField.hidden = !required; row.append(instrumentField);
      return { instrument, instrumentField };
    }
    function renderRows(previous: ClipboardLaneMapping[] = []) {
      const previousLabel = rows.querySelector<HTMLInputElement>('[name=cue-label]')?.value;
      rows.replaceChildren();
      if (cue && summary?.cue && !summary.lanes[0]?.partName.trim()) {
        const label = document.createElement('input'); label.name = 'cue-label'; label.required = true; label.maxLength = 4096; label.value = previousLabel ?? cue.label ?? '';
        fieldInput('Source part name', label, rows);
      }
      for (const lane of summary?.lanes ?? []) {
        const saved = previous.find(item => item.lane === lane.id)?.to;
        const row = document.createElement('div'); row.className = 'score-property-group'; row.dataset.lane = lane.id; rows.append(row);
        const label = document.createElement('output'); label.textContent = `${lane.partName} · ${t('Voice')} ${lane.voice} · ${t('Staff')} ${lane.staff}`; row.append(label);
        if (cue) {
          if (lane.instrumentRequired) addInstrumentChoice(row, targetPart.value, true, cue.instrumentId);
          continue;
        }
        const partSelect = document.createElement('select'); partSelect.name = 'lane-part'; partSelect.required = true; partSelect.append(blank.cloneNode(true));
        for (const item of index.parts) { const option = document.createElement('option'); option.value = item.id; option.textContent = scorePartLabel(index.parts, item.id); partSelect.append(option); }
        partSelect.value = saved?.partId ?? (lane.id === summary?.anchorLane ? targetPart.value : ''); fieldInput('Part', partSelect, row);
        const voice = document.createElement('input'); voice.name = 'lane-voice'; voice.required = true; voice.value = saved?.voice ?? (lane.id === summary?.anchorLane ? voiceInput.value : ''); fieldInput('Voice', voice, row);
        const staff = document.createElement('input'); staff.name = 'lane-staff'; staff.type = 'number'; staff.min = '1'; staff.required = true; staff.value = saved ? String(saved.staff) : lane.id === summary?.anchorLane ? staffInput.value : ''; fieldInput('Staff', staff, row);
        if (lane.id === summary?.anchorLane) { partSelect.disabled = true; voice.disabled = true; staff.disabled = true; }
        const { instrument, instrumentField } = addInstrumentChoice(row, partSelect.value, !!lane.instrumentRequired || !!saved?.instrumentId, saved?.instrumentId);
        partSelect.addEventListener('change', () => { instrument.value = ''; instrumentField.hidden = true; });
      }
    }
    function lanes(): ClipboardLaneMapping[] { return [...rows.querySelectorAll<HTMLElement>('[data-lane]')].map(row => { const get = (name: string) => row.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)!; const instrument = get('lane-instrument'); return { lane: row.dataset.lane!, to: { partId: get('lane-part').value, voice: get('lane-voice').value.trim(), staff: Number(get('lane-staff').value), ...(!instrument.closest('label')!.hidden && instrument.value ? { instrumentId: instrument.value } : {}) } }; }); }
    renderRows();
    for (const control of [targetPart, voiceInput, staffInput]) control.addEventListener('input', () => {
      if (cue) return;
      const row = [...rows.querySelectorAll<HTMLElement>('[data-lane]')].find(value => value.dataset.lane === summary?.anchorLane);
      if (!row) return;
      const name = control === targetPart ? 'lane-part' : control === voiceInput ? 'lane-voice' : 'lane-staff';
      row.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)!.value = control.value;
      if (control === targetPart) { const instrument = row.querySelector<HTMLSelectElement>('[name="lane-instrument"]')!; instrument.value = ''; instrument.closest('label')!.hidden = true; }
    });
    form.addEventListener('input', () => { draftVersion++; }); form.addEventListener('change', () => { draftVersion++; });
    cancel.addEventListener('click', dismissClipboard);
    submit.addEventListener('click', () => { void (async () => {
      const focus = pasteFocus(form); let submitted = false;
      try {
        if (![targetPart, measureInput, beatInput, voiceInput, staffInput].every(node => node.reportValidity())) return;
        for (const control of rows.querySelectorAll<HTMLSelectElement>('[name=lane-instrument]'))
          if (!control.closest('label')!.hidden && !control.reportValidity()) return;
        const where = target(), draft = cue ? [] : lanes().filter(lane => lane.to.partId && lane.to.voice && lane.to.staff > 0), version = draftVersion;
        const label = rows.querySelector<HTMLInputElement>('[name=cue-label]');
        if (label && (!label.reportValidity() || !label.value.trim())) return;
        const instrumentId = rows.querySelector<HTMLSelectElement>('[name=lane-instrument]')?.value;
        const scope = pasteViewScope(cue && { ...cue, ...(label ? { label: label.value.trim() } : {}), ...(instrumentId ? { instrumentId } : {}) });
        const mappings = cue ? undefined : draft.length ? draft : undefined;
        const next = await clipboard.inspect(text, where, revision, mappings, scope);
        if (disposed || intent !== clipboardIntent || revision !== state.document.revision || version !== draftVersion) return;
        if (scope?.cue && next.cue?.source) { offerCueSource(clipboard, text, revision, scope.cue, next.cue.source, focus.held()); return; }
        const needsInput = scope?.cue ? !next.cue?.label || next.lanes.some(lane => lane.instrumentRequired)
          : !summary || draft.length !== next.lanes.length || next.lanes.some(lane => lane.instrumentRequired && !draft.find(value => value.lane === lane.id)?.to.instrumentId);
        if (needsInput) {
          summary = next; renderRows(draft); return;
        }
        focus.releaseForm(); closeClipboard(); submitted = true; await commitPaste(() => clipboard.paste(text, where, revision, mappings, scope), focus);
      } catch (reason) { if (!disposed && intent === clipboardIntent) showError(reason); }
      finally { if (!submitted) focus.dispose(); }
    })(); });
    if (fixedPosition) for (const input of [targetPart, measureInput, beatInput, voiceInput, staffInput]) input.disabled = true;
    render(); if (takeFocus) (fixedPosition ? submit : targetPart).focus();
  }
  for (const type of ['copy', 'cut', 'paste'] as const) element.addEventListener(type, event => {
    if (fullProject() || !event.isTrusted || event.defaultPrevented || !(event.target instanceof Element) || !canvas.element.contains(event.target) || scoreTextControl(event.target)) return;
    if (type === 'paste') { const text = event.clipboardData?.getData('text/plain') ?? ''; if (!isScoreClipboard(text)) return; event.preventDefault(); acceptPaste(Promise.resolve(text)); }
    else { event.preventDefault(); void copyOrCut(type === 'cut'); }
  });
  insertMeasuresButton.addEventListener('click', openInsert);
  function openSelectionForm(create: (submit: (edit: ScoreEdit | ScoreEdit[]) => void, cancel: () => void) => NonNullable<typeof selectionForm>) {
    closeContextDrafts(); stopEntry(); clearError();
    const form = create(edits => {
      const focus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
      void submitSelectionForm(form, edits, focus);
    }, () => { closeSelectionForm(); render(); canvas.element.focus({ preventScroll: true }); });
    selectionForm = form; propertyRow.append(form.element); render(); form.focus();
  }
  function openInstrumentChange(position: ScoreStaffRolePosition | undefined) {
    if (!position || readOnly || disposed || instrumentChangeRestriction()) return;
    openSelectionForm((submit, cancel) => createInstrumentChangeProperties(indexed, position, t, submit, cancel));
  }
  function distributionButton(type: ScoreDistribution['type'], label: string, path: string) {
    const item = menuIconButton(label, path);
    const acrossStaves = type === 'split-staves' || type === 'merge-staves';
    if (acrossStaves) item.dataset.commandLabel = label + ' staff staves';
    item.addEventListener('click', () => {
      if (item.disabled || selection.kind !== 'notes') return;
      const ids = [...selection.ids].filter(id => indexed.notes.get(id)!.view.kind !== 'rest');
      if (acrossStaves) {
        const staves = currentStaffSelection()!;
        openSelectionForm((submit, cancel) => createStaffDistributionProperties(type, ids, staves, t, submit, cancel));
      } else {
        const voices = currentVoiceSelection()!;
        openSelectionForm((submit, cancel) => createVoiceDistributionProperties(type, ids, voices, t, submit, cancel));
      }
    });
    return item;
  }
  async function submitSelectionForm(form: NonNullable<typeof tupletDraft | typeof selectionForm>, edits: ScoreEdit | ScoreEdit[], focusedControl: HTMLElement | undefined) {
    const current = () => form === tupletDraft || form === selectionForm;
    if (!current() || busy || readOnly || historyPending || disposed) return;
    const revision = state.document.revision, view = viewGeneration, intent = contextIntent;
    const ownsFocus = form.element.contains(document.activeElement);
    if (ownsFocus) form.element.focus({ preventScroll: true });
    const focus = ownsFocus ? watchScoreFocus() : undefined;
    let operation: typeof activeOperation;
    try {
      const accepted = await run(() => {
        operation = activeOperation;
        return submitEdits(Array.isArray(edits) ? edits : [edits], revision);
      });
      if (disposed || readOnly || view !== viewGeneration || intent !== contextIntent ||
          operation?.invalidated || !canvas.element.isConnected || !focus?.isHeld()) return;
      if (accepted && state.document.revision === revision + 1 && !current() && document.activeElement === document.body) {
        canvas.element.focus({ preventScroll: true });
      } else if (current() && document.activeElement === form.element) {
        if (focusedControl) focusedControl.focus({ preventScroll: true });
        else form.focus();
      }
    } finally {
      focus?.dispose();
    }
  }
  function velocitySelection() {
    const ids = selection.kind === 'notes' ? selection.writtenIds ?? (selection.anchor ? [selection.anchor] : [...selection.ids]) : [];
    return ids.map(id => {
      const note = indexed.notes.get(id);
      const read = (values: ScoreDocumentView['noteVelocities']) => !note || note.alternate || note.view.cue || note.view.kind === 'rest'
        ? 'unavailable' as const : values && Object.hasOwn(values,id) ? values[id]! : null;
      return {id, attack:read(state.document.noteVelocities), release:read(state.document.noteReleaseVelocities)};
    });
  }
  velocityButton.addEventListener('click', () => {
    if (velocityButton.disabled || velocityButton.hidden) return;
    const selected = velocitySelection();
    if (!selected.length) return;
    const common = (field: 'attack' | 'release') => {
      const first = selected[0]![field];
      if (selected.some(note => note[field] === 'unavailable')) return 'unavailable';
      return selected.every(note => note[field] === first) ? first : 'mixed';
    };
    openSelectionForm((submit, cancel) => createVelocityProperties(common('attack'), common('release'), (attack, release) => {
      const edits: ScoreEdit[] = [];
      if (attack !== undefined) for (const note of selected) {
        if (attack !== note.attack) edits.push({type:'set-note-velocity',noteId:note.id,velocity:attack});
      }
      if (release !== undefined) for (const note of selected) {
        if (release !== note.release) edits.push({type:'set-note-release-velocity',noteId:note.id,releaseVelocity:release});
      }
      submit(edits);
    }, cancel));
  });
  beaming.addEventListener('click', () => {
    const events = currentBeamSelection();
    if (beaming.disabled || !events || selection.kind !== 'notes') return;
    const noteIds = [...selection.ids];
    const boundaries = events.notes.slice(1).map(n => n.view);
    const labels = scoreBarChoiceLabels(boundaries.map(note => scorePositionLabel(indexed, notePosition(indexed, note))),
      i => boundaries[i]!.measureIndex + 1);
    const choices = boundaries.map(({ id }, i) => ({ id, label: labels[i]!, secondary: events.secondaryBreaks.has(id) }));
    openSelectionForm((submit, cancel) => createBeamProperties(choices, change => submit({ type: 'set-beaming', noteIds, change }), cancel));
  });
  function openTuplet(group?: ScoreTupletGroup, choices:ScoreTupletGroup[]=group?[group]:[]) {
    const target=inputPosition(); if ((!target && !group) || busy || readOnly) return;
    const unit=group?.unit ?? (entering ? chosenDuration() : undefined) ?? {value:'eighth',dots:0} as const;
    closeContextDrafts(); stopEntry();
    if (group) selection={kind:'tuplet',id:group.id};
    const initial={actual:group?.actual??3,normal:group?.normal??2,unit};
    let focusedControl: HTMLElement | undefined;
    const changeTuplet = (change:ScoreTupletEdit['change']) => {
      if (group) void submitSelectionForm(form, {type:'edit-tuplet',tupletId:group.id,change}, focusedControl);
    };
    const form=createTupletProperties(initial,{t,field,button}, async value => {
      if (group) { changeTuplet({kind:'ratio',actual:value.actual,normal:value.normal}); return; }
      if (await run(async () => await submitEdits([{type:'create-tuplet',position:target!,...value}],state.document.revision))) {
        noteValue.value=value.unit.value; dots.value=String(value.unit.dots); toggleEntry(true); canvas.element.focus({preventScroll:true});
      }
    },() => { closeTuplet(); render(); canvas.element.focus({preventScroll:true}); },
    group && {bracket:group.bracket,canReshape:group.canReshape,edit:changeTuplet,choices:choices.map(g=>({id:g.id,
      label:t('Level {level} · {ratio}',{level:String(g.depth+1),ratio:`${g.actual}:${g.normal}`})})),selected:group.id,
      choose:id=>openTuplet(tuplets.get(id)?.view,choices)});
    if (group) {
      // Button activation can focus the form, which also stays focusable while its controls are disabled.
      form.element.tabIndex = -1;
      form.element.addEventListener('focusin', ({ target }) => {
        if (target instanceof HTMLElement && target !== form.element) focusedControl = target;
      });
    }
    tupletDraft = form;
    propertyRow.append(form.element); render(); form.focus();
  }
  createTuplet.addEventListener('click', () => openTuplet());
  editTuplet.addEventListener('click', () => { const groups=selectedTuplets(); if (groups.length) openTuplet(groups[0],groups); });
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
    closeContextDrafts(); stopEntry(); occurrence.replaceChildren();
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
    arrangement.hidden = true; refreshControls(); scoreMenu.button.focus();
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
      ...(sameWindow && item.playLength ? { playLength: item.playLength } : {}), ...(sameWindow && item.repeatFrom ? { repeatFrom: item.repeatFrom } : {}),
      ...(item && !separate.checked ? { laneId: item.laneId ?? item.id } : {}) }]);
  });
  removeOccurrence.addEventListener('click', () => { const item = selectedOccurrence(); if (item) edit([{ type: 'remove-occurrence', occurrenceId: item.id }]); });
  partsButton.addEventListener('click', () => openParts());
  addPartButton.addEventListener('click', openAddPart);
  deletePartButton.addEventListener('click', openDeletePart);
  addStaffButton.addEventListener('click', () => openStaffStructure('add-staff'));
  deleteStaffButton.addEventListener('click', () => openStaffStructure('delete-staff'));
  retrograde.addEventListener('click', () => openTransform('retrograde'));
  scaleRhythm.addEventListener('click', () => openTransform('scale'));
  move.addEventListener('click', () => openTransform('move')); copy.addEventListener('click', () => openTransform('copy'));
  addAnnotation.addEventListener('click', () => { openSymbol(); symbolForm?.focus(); });
  chooseAnnotation.addEventListener('click', () => chooseSymbols());
  noteList.addEventListener('change', () => { if (noteList.value) select({ noteId: noteList.value, additive: false, range: false }); });
  noteInstrument.addEventListener('change', () => {
    if (!instrumentChoice || instrumentField.hidden) return;
    instrumentChoice = {scope: instrumentChoice.scope, id: noteInstrument.value};
    clearError();
    if (entering && noteInstrument.value) canvas.element.focus({preventScroll: true});
    else refreshControls();
  });
  const pitchControls: EventTarget[] = [pitch, accidental, octave, string, fret, ...drums.controls];
  for (const name of ['input', 'change']) properties.addEventListener(name, event => {
    if (pitchControls.includes(event.target!)) { if (!entering) drums.mark(event.target); inputDirty = true; inputDraftGeneration++; refreshControls(); }
    if (event.target === noteValue || event.target === dots) { durationDirty = true; durationDraftGeneration++; refreshControls(); }
    if ([part, measure, beat, voice, staff].includes(event.target as HTMLInputElement)) {
      positionDirty = true;
      if (event.target === part) { cursorMeasures(index.parts.find(item => item.id === part.value), '1'); beat.value = '1'; }
      const position = readPosition(); if (position) {cursor = position; if (name==='change') canvas.revealPosition?.(position);} refreshControls();
    }
  });
  properties.addEventListener('change', event => {
    if (entering || hasContextDraft()) return;
    if (pitchControls.includes(event.target!)) submitInput(sourceDraft ? 'pitch' : 'properties');
    else if (event.target === noteValue || event.target === dots) submitInput(sourceDraft ? 'duration' : 'properties');
  });
  function history(direction: 'undo' | 'redo') {
    if (historyPending || hostReadOnly || disposed) return;
    const focused = workspaceFocus(), prior = transformDraft?.prior;
    closeContextDrafts();
    if (prior) { restorePosition(prior, false); canvas.focusNote?.(prior.selection.kind === 'notes' ? prior.selection.anchor : undefined); }
    inputs.length = 0;
    historyPending = (async () => {
      await draining; await mutation; await pendingView?.task;
      if (disposed || hostReadOnly || !(direction === 'undo' ? state.canUndo : state.canRedo)) return;
      await run(() => options.actions.history(direction, state.document.revision), {historyDirection:direction});
    })().finally(() => { historyPending = undefined; if (!disposed) refreshControls(); });
    refreshControls(focused);
  }
  inputMode.addEventListener('change', () => {
    preferredMode = inputMode.value as ScoreNoteInput['kind'];
    if (sourceDraft && !entering) discardPitchDraft();
    refreshControls();
  });
  function submitInput(group: 'pitch' | 'duration' | 'properties' = 'properties') {
    if (staffProperties) { submitStaffProperties(); return; }
    if (insertForm) { submitInsert(); return; }
    if (deletePartForm) { submitDeletePart(); return; }
    if (staffStructureDraft) { void submitStaffStructure(); return; }
    if (addPartForm) { submitAddPart(); return; }
    if (partForm) { submitParts(); return; }
    if (transformDraft) { submitTransform(); return; }
    if (symbolForm) { submitSymbol(); return; }
    if (apply.disabled || disposed) return;
    if (entering) { enqueue(); return; }
    const notes = selectedNotes(), edits: ScoreEdit[] = [];
    if (group !== 'duration' && pitchChanged(notes)) {
      if (!validInput()) return;
      const input = chosenInput();
      let target: ReturnType<typeof restInstrumentTarget> | undefined;
      try { if (input.kind !== 'unpitched') target = restInstrumentTarget(indexed, notes); }
      catch (reason) { showError(reason); return; }
      const choice = instrumentChoice?.scope === propertyTargets(notes) && instrumentChoice.id;
      if (target?.unresolved.size && !choice) {
        showError(new ScoreError('invalid-edit', target.multipleParts ? 'Choose rests in one part to assign an instrument.'
          : target.choices?.length ? 'Choose an instrument for this note.' : 'No pitched instrument is available here.'));
        if (!instrumentField.hidden) noteInstrument.focus({ preventScroll: true });
        return;
      }
      edits.push(...notes.map((note): ScoreEdit => {
        const value = inputAt(input, notePosition(indexed, note));
        if (value.kind === 'unpitched') return {type:'set-unpitched',noteId:note.id,input:note.kind === 'rest' ? value : drums.change(value)};
        const assignment = choice && target?.unresolved.has(note) ? { instrumentId: choice } : {};
        return value.kind === 'tab' ? { type: 'set-tab', noteId: note.id, string: value.string, fret: value.fret, ...assignment }
          : { type: 'set-pitch', noteId: note.id, pitch: value.pitch, ...assignment };
      }));
    }
    if (group !== 'pitch' && durationChanged(notes)) {
      const duration = chosenDuration(); if (!duration) return;
      edits.push(durationCommand(notes, duration));
    }
    edit(edits, group);
    return edits.length > 0;
  }
  apply.addEventListener('click', () => submitInput());
  properties.addEventListener('submit', event => { event.preventDefault(); submitInput(); });
  properties.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.defaultPrevented || isImeKeyboardEvent(event) || event.ctrlKey || event.metaKey || event.altKey ||
        !(event.target instanceof HTMLInputElement) || !pitchControls.includes(event.target)) return;
    event.preventDefault();
    if (submitInput() && document.activeElement === event.target && document.hasFocus()) canvas.element.focus({preventScroll:true});
  });
  entryToggle.addEventListener('click', () => toggleEntry());
  restInput.addEventListener('click', () => { if (!entering) toggleEntry(true); enteringRest = !enteringRest; if (enteringRest) enteringChord = false; refreshControls(); });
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
  addChord.addEventListener('click', () => toggleChordInput(!entering || !enteringChord));
  remove.addEventListener('click', deleteSelection);
  undo.addEventListener('click', () => history('undo'));
  redo.addEventListener('click', () => history('redo'));
  element.addEventListener('keydown', event => {
    if (shortcutDialog.open || midiControls?.element.open || event.target instanceof Node && commandSearch.element.contains(event.target)) return;
    if (!symbolPicker.hidden && event.key === 'Escape' && !event.defaultPrevented && !isImeKeyboardEvent(event) && event.target instanceof Node && symbolPicker.contains(event.target)) {
      event.preventDefault(); event.stopPropagation(); dismissSymbol(); return;
    }
    const findPanel = noteFind ?? symbolFind;
    if (findPanel && event.key === 'Escape' && !event.defaultPrevented && !isImeKeyboardEvent(event)
      && event.target instanceof Node && (findPanel.element.contains(event.target)
        || canvas.element.contains(event.target) && !entering && !pendingSymbol && !hasContextDraft())) {
      event.preventDefault(); event.stopPropagation(); closeFind(true); return;
    }
    if (pendingSymbol && event.key === 'Escape' && !isImeKeyboardEvent(event)) { event.preventDefault(); event.stopPropagation(); closeContextDrafts(); render(); canvas.element.focus({ preventScroll: true }); return; }
    if (event.key === 'Escape' && !isImeKeyboardEvent(event)
      && (selectionForm || clefDraft || tupletDraft || partForm || addPartForm || deletePartForm || staffStructureDraft || insertForm || dragTicket || transformDraft || clipboardForm)) {
      event.preventDefault();
      event.stopPropagation();
      if (selectionForm || clefDraft || tupletDraft) {
        if (selectionForm) closeSelectionForm();
        else if (clefDraft) closeClef();
        else closeTuplet();
        canvas.element.focus({ preventScroll: true });
      } else if (partForm || addPartForm || deletePartForm || staffStructureDraft || insertForm) {
        if (insertForm || deletePartForm || staffStructureDraft) closeContextDrafts();
        else if (partForm) closeParts();
        else closeAddPart();
        canvas.element.focus({ preventScroll: true });
      } else if (dragTicket) {
        cancelInteractions();
      } else if (clipboardForm) {
        dismissClipboard(); return;
      } else {
        closeTransform(true);
      }
      render();
      return;
    }
    if (staffProperties && event.key === 'Escape' && !event.defaultPrevented && !isImeKeyboardEvent(event) && event.target instanceof Node
      && (staffProperties.form.element.contains(event.target) || canvas.element.contains(event.target))) {
      event.preventDefault(); event.stopPropagation(); cancelStaffProperties(); return;
    }
    if (!entering || isImeKeyboardEvent(event) || event.defaultPrevented) return;
    if (event.key === 'Escape' && event.target instanceof Node && !screenInput.element.hidden && screenInput.element.contains(event.target)) {
      event.preventDefault(); event.stopPropagation(); closeScreenInput(); return;
    }
    if (!(event.target instanceof Element) || !canvas.element.contains(event.target) || scoreTextControl(event.target)) return;
    const command = keyboardCommand(event);
    const onEntryTarget = !event.target.closest('[data-clef-part-id],[data-declaration-ids],[data-rest-range]');
    if (onEntryTarget && !event.ctrlKey && !event.metaKey && !event.altKey && isScoreEntryNavigationKey(event.key)) {
      event.preventDefault(); event.stopPropagation();
      try { navigateEntry(event.key, event.shiftKey); } catch (reason) { showError(reason); }
      return;
    }
    if (command === 'endInput') { event.preventDefault(); event.stopPropagation(); toggleEntry(false); return; }
    if (onEntryTarget && command === 'enterNote') { event.preventDefault(); event.stopPropagation(); submitInput(); }
  }, true);
  function scoreTextControl(target: Element) {
    return target.closest('input, select, textarea, [contenteditable]:not([contenteditable="false"])');
  }
  element.addEventListener('keydown', event => {
    if (shortcutDialog.open || midiControls?.element.open || event.defaultPrevented || isImeKeyboardEvent(event) || !(event.target instanceof Element)
      || scoreTextControl(event.target) || event.target.closest('[role=menu]')) return;
    const command = keyboardCommand(event);
    const onCanvas = canvas.element.contains(event.target);
    if ((command === 'undo' || command === 'redo') && (onCanvas || !Object.hasOwn(shortcutConfig().overrides, command))) {
      event.preventDefault(); history(command); return;
    }
    if (!onCanvas) return;
    // Cancel the browser edit for a rebound clipboard chord before it emits a native clipboard event.
    if (shortcutPreferences?.config && options.actions.clipboard && !fullProject()) {
      const native = scoreShortcutCommand(event, DEFAULT_SCORE_SHORTCUTS);
      if ((native === 'cut' || native === 'copy' || native === 'paste') && native !== command) event.preventDefault();
    }
    const focused = document.activeElement;
    if (command === 'findCommands' && !event.repeat && isScoreFocusTarget(focused) && canvas.element.contains(focused)) {
      event.preventDefault(); event.stopPropagation(); commandSearch.open(focused); return;
    }
    if (command === 'findNotes' && canFindNotes()) {
      event.preventDefault(); openNoteFind(); return;
    }
    if ((command === 'cut' || command === 'copy' || command === 'paste') && !fullProject() && event.isTrusted && options.actions.clipboard) {
      event.preventDefault();
      if (busy || readOnly || disposed || historyPending) return;
      if (command === 'paste') acceptPaste(options.actions.clipboard.read());
      else void copyOrCut(command === 'cut');
      return;
    }
    if (command === 'swapVoices' && !event.repeat && !swapVoices.disabled && canvas.element.contains(focused)) { event.preventDefault(); openVoiceExchange(); return; }
    if (command === 'noteInput') { event.preventDefault(); toggleEntry(); return; }
    if (command === 'insertMode') {
      if (!insertToggle.disabled && !event.repeat && canvas.element.contains(focused)) {
        event.preventDefault(); toggleInsertion();
      }
      return;
    }
    if (entering && !event.metaKey && !event.ctrlKey && !event.altKey && /^[a-g]$/iu.test(event.key) && inputMode.value === 'pitched') {
      event.preventDefault(); pitch.value = event.key.toUpperCase(); inputDirty = true; inputDraftGeneration++; enqueue(); return;
    }
    if (busy || readOnly || disposed) return;
    if (command === 'selectAll') {
      event.preventDefault(); selectAllNotes();
    } else if (transformDraft) return;
    else if (command === 'delete') { event.preventDefault(); deleteSelection(); }
    else if (!entering && event.key === 'Escape' && (!command || command === 'endInput')) {
      if (symbolForm || !symbolPicker.hidden) closeSymbol(true);
      else selection = { kind: 'notes', ids: new Set() };
      render();
    } else {
      const transpose = transposeCommands.find(([id]) => id === command);
      if (transpose) { event.preventDefault(); transposeSelection(transpose[1]); }
    }
  });
  refreshView();
  return {
    get pitchPreferences(): ScoreWorkspacePitchPreferences {
      return {layouts: new Map(layoutPitches), sources: new Map(sourcePitches)};
    },
    excerptTarget() {
      if (disposed || pendingView || busy || historyPending) return;
      const xml=state.document.xml, revision=state.document.revision, generation=viewGeneration;
      return {xml,revision,downloadSignal:()=>(excerptLifetime??=new window.AbortController()).signal,scope:{...(selectedSource ? {sourceId:selectedSource} : {layoutId:displayedLayout}),pitchView:activeMode()},
        writtenIds:selection.kind==='notes' ? selection.writtenIds??[...selection.ids] : [],
        current:()=>!disposed && !pendingView && generation===viewGeneration && revision===state.document.revision && xml===state.document.xml};
    },
    get pitchView() { return activeMode(); },
    pitchViewForLayout,
    get layoutId() { return layoutId; },
    get sourceId() { return selectedSource; },
    visibleParts: () => index.parts.map(part => ({ id: part.id, name: part.name })),
    element, update, captureEditReceipt, showError, clearError,
    async editSourceMeter(id?: string) {
      await whenIdle();
      if (disposed || readOnly || busy || historyPending || id && !owner.sources?.some(source => source.id === id) || !id && owner.sources?.length) return;
      if (selectedSource !== id) {
        setEditingView(owner, id); update(owner); await whenIdle();
      }
      if (disposed || readOnly || selectedSource !== id) return;
      const part = index.parts[0], first = part && firstWritablePosition(indexed, part.id); if (!first) return;
      cursor = first; positionDirty = false; selection = { kind: 'notes', ids: new Set() };
      openSymbol('time-signature'); symbolForm?.focus();
    },
    invalidatePassages() { refreshPassages?.(); },
    cancelDraft() { const transformPrior = transformDraft?.prior, prior = transformPrior ?? symbolPrior; retireInputGestures(); closeContextDrafts(); if (prior) restorePosition(prior, false); if (transformPrior) canvas.focusNote?.(transformPrior.selection.kind === 'notes' ? transformPrior.selection.anchor : undefined); render(); },
    setReadOnly(value: boolean) { hostReadOnly = value; readOnly = value || !!pendingView; if (value) { retireInputGestures(); closeFind(); closeContextDrafts(); render(); } else refreshControls(); },
    whenIdle,
    updateShortcutPreferences(next: ScoreShortcutPreferences) {
      if (shortcutPreferences?.revision === next.revision) return;
      shortcutPreferences = next;
      for (const [control, id] of commandControls) updateScoreCommandShortcut(control, present(id));
      shortcutSettings.update();
      commandSearch.translate();
      refreshControls();
    },
    selection: () => [...selectedIds()],
    translate() {
      for (const node of element.querySelectorAll<HTMLElement>('[data-label]')) node.textContent = t(node.dataset.label!);
      syncSourcePicker(); sourcePicker.setAttribute('aria-label', t('Score source'));
      for (const menu of [editMenu, inputMenu, scoreMenu, helpMenu]) menu.translate();
      commandSearch.translate();
      noteTools.translate(); drums.translate(); screenInput.translate();
      sidebar.translate();
      noteFind?.translate(); symbolFind?.translate();
      shortcutSettings.translate(); midiControls?.translate();
      documentInfoForm?.translate(); layoutForm?.translate();
      clefDraft?.translate(); transformDraft?.form.translate(); symbolForm?.translate(); partForm?.translate(); addPartForm?.translate(); deletePartForm?.translate(); staffStructureDraft?.form.translate(); insertForm?.translate(); staffProperties?.form.translate(); translatePicker?.(); translateClipboard?.();
      for (const node of element.querySelectorAll<HTMLElement>('[data-icon-label]')) { node.setAttribute('aria-label', t(node.dataset.iconLabel!)); node.dataset.tooltip = t(node.dataset.iconLabel!); }
      for (const node of element.querySelectorAll<HTMLElement>('[data-title]')) node.title = t(node.dataset.title!);
      render();
      inlineHelp.refresh();
    },
    dispose() { disposed = true; invalidateExcerpt(); finishViewRequest(); clearTimeout(clipboardFeedbackTimer); closeFind(); closeContextDrafts(); commandSearch.dispose(); for (const menu of [editMenu, inputMenu, scoreMenu, helpMenu]) menu.dispose(); noteTools.dispose(); sidebar.dispose(); shortcutDialog.remove(); retireInputGestures(); canvas.dispose(); element.remove(); },
  };
}
