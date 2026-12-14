import { installScrollFeedback } from './scroll-feedback.js';
import { ScoreTrackRetryError } from '../score-state.js';
import { ScoreError } from '../../score/types.js';
import { createActionPreview } from './action-preview.js';
import type { NewScoreOptions, ScoreMidiControlsReply, ScoreMovementSourcesReply, ScorePassagePreviewReply, ScoreDocumentConfiguration, ScorePublicationInput, ScorePublishSlotChoice, ScoreTrackFormMethod, ScoreTrackFormReply, ScoreLaneFormReply, ScoreMappedDestination, ScoreMappedTrackReply, ScoreWindowCommandResult, ScoreWindowSnapshot } from '../score-state.js';
import type { UiMessage } from '../../i18n/ui-message.js';
import type { UiLocale } from '../../i18n/languages.js';
import { createNewScoreForm } from './score/new-score-form.js';
import { createMovementForm } from './score/movement-form.js';
import { createScoreTemplateBrowser, showScoreTemplateParts } from './score/score-template-browser.js';
import { isScorePassagePreview, isPassageNotationPreview } from './wire-contracts/passage-preview.js';
import { createScoreWorkspace } from './score/workspace.js';
import { createScoreCanvas } from './score/canvas.js';
import { createScoreActionMenu } from './score/action-menu.js';
import { closeScoreIcon, createScoreIconButton } from './score/icon-button.js';
import { createPublicationTrackPicker } from './score/publication-tracks.js';
import { createPublicationLanePicker } from './score/publication-lanes.js';
import { createPublicationMappingPicker, type PublicationMappingMemory } from './score/publication-mapping.js';
import { disambiguateScoreLabels } from './score/labels.js';
import { createScoreLiveContext, liveClipStatus, liveClipLocation, liveClipAddress, liveTargetSummary } from './score/live-context.js';
import { actionDiffGroups } from '../action-diff.js';
import { readScoreClipboard, writeScoreClipboard } from './score/clipboard-adapter.js';
import type { ScoreClipboardInspection } from '../../score/clipboard-inspect.js';
import type { MeasureExcerpt } from '../../score/measure-excerpt.js';
import { createEditorScoreFile } from './notation/export.js';
import type { ScoreFile, ScorePrintView } from '../../score/export-contracts.js';
import { readOriginalScoreFile } from './score/read-original.js';
import { createScoreExportMenu, editorExportChoices, editorExportLabel, editorExportTarget, type EditorExportChoice, originalChoices, isOriginalChoice, originalChoiceId, originalChoiceLabel, type OriginalChoice } from './notation/export-menu.js';
import { saveScoreFile } from './notation/save-file.js';
import { waitForPromiseWithSignal } from '../../runtime/cancellation.js';
import { autoUpdate, computePosition, offset, shift, size } from '@floating-ui/dom';

const browser = window as typeof window & {
  __LIVE_SMITH_SCORE__: ScoreDocumentConfiguration;
  LiveSmithUI?: { requestClose(): Promise<void> };
  LiveSmithHostAdapter?: { refreshLocale(): void; updateDocumentTitle(name: string): void; closeWithResult(result: unknown): void };
};
installScrollFeedback();
const configuration = browser.__LIVE_SMITH_SCORE__;
const localization = window.LiveSmithI18n as NonNullable<typeof window.LiveSmithI18n> & { configure(value: string): boolean; readonly locale: UiLocale };
const t = (source: string) => localization.t(source);
const scoreTitle = (title: string) => title || t('Untitled score');
const root = document.getElementById('scoreWindow')!;
const socket = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/channel?token=${encodeURIComponent(configuration.token)}`);
let snapshot: ScoreWindowSnapshot | undefined, workspace: ReturnType<typeof createScoreWorkspace> | undefined;
let connected = false, serial = 0, fileBusy = false, fileMutation = false, closing = false, mutations = 0;
let closeTask: Promise<void> | undefined, exportController: AbortController | undefined;
let fileIdle: Promise<void> = Promise.resolve(), importController: AbortController | undefined;
let stopPanelPositioning: (() => void) | undefined, panelGeneration = 0;
let favorite: { draftId: string; revision: number } | undefined;
type WindowReply = ScoreWindowCommandResult | ScoreTrackFormReply | ScoreLaneFormReply | ScoreMappedTrackReply | ScorePassagePreviewReply | ScoreMidiControlsReply | ScoreMovementSourcesReply;
const pending = new Map<string, { method: string; resolve(value: WindowReply): void; reject(reason: Error): void }>();

const controls = document.createElement('div'); controls.className = 'score-file-controls';
const fileControl = document.createElement('div'); fileControl.className = 'score-file-control';
const fileMenu = createScoreActionMenu('File', [], undefined, closeFileSurfaces), fileButton = fileMenu.button; fileButton.dataset.text = 'File';
const panel = document.createElement('div'); panel.id = 'scoreFilePanel'; panel.className = 'floating-surface score-file-panel'; panel.hidden = true; panel.setAttribute('role', 'dialog');
const panelHeader = document.createElement('header'); panelHeader.className = 'score-file-panel-header';
const panelTitle = document.createElement('h2'), closeFilePanel = createScoreIconButton(t('Close'), closeScoreIcon);
closeFilePanel.dataset.iconLabel = 'Close';
panelHeader.append(panelTitle, closeFilePanel); panel.append(panelHeader);
const newButton = button('New score'), openSaved = button('Open saved score…'), importButton = button('Import score'), appendButton = button('Add to project…');
const extractMovement = button('Extract movement…'), joinMovements = button('Join movements…');
let movementForm: ReturnType<typeof createMovementForm> | undefined;
let appendTarget: { draftId: string; expectedRevision: number } | undefined;
const saveTemplateButton = button('Save as score template…'), manageTemplatesButton = button('Score templates…');
const publishButton = button('Save version'), favoriteButton = button('Save to Library');
const drafts = document.createElement('select'); drafts.name = 'score-draft';
const draftField = field('Saved scores', drafts);
const reload = button('Reload saved score');
const upload = document.createElement('input'); upload.type = 'file'; upload.accept = '.mid,.midi,.xml,.musicxml,.mxl'; upload.hidden = true;
const notationPresets:import('./score/notation-preset-browser.js').NotationPresetActions = {
  async list(query,offset) { return (await request('instrument_library',{action:'list',query,offset,locale:localization.locale})).instrumentPage!; },
  async read(choice) { return (await request('instrument_library',{action:'read',choice})).instrumentDefinition!; },
  async save(id,expectedRevision,definition) { return (await request('instrument_library',{action:'save',id,expectedRevision,definition})).instrumentReference!; },
  async remove(choice) { await request('instrument_library',{action:'delete',id:choice.instrumentId,expectedRevision:choice.instrumentRevision}); },
};
const newScore = createNewScoreForm({ presets:notationPresets, button, field, numberInput, locale: () => localization.locale,
  onChooseTemplate: () => openPanel('choose-template'),
  onCancel: () => closePanel(true), onSubmit: createScore });
const templateBrowser = createScoreTemplateBrowser({
  button, field,
  async list(query,offset) { return (await request('score_templates',{action:'list',query,offset})).templatePage!; },
  async read(reference) { return (await request('score_templates',{action:'read',reference})).templateDetails!; },
  async rename(reference,name) { await request('score_templates',{action:'rename',reference,name}); },
  async remove(reference) { await request('score_templates',{action:'delete',reference}); },
  use(entry) { openPanel('new'); newScore.useTemplate(entry); },
  back() { returnFromTemplates(); },
});
const saveTemplateForm = document.createElement('form'); saveTemplateForm.className = 'score-new-form'; saveTemplateForm.hidden = true;
const templateName = document.createElement('input'); templateName.name = 'score-template-name'; templateName.maxLength = 120; templateName.required = true;
const templateScope = document.createElement('p'); templateScope.dataset.text = 'Full score ensemble and page layouts'; templateScope.textContent = t(templateScope.dataset.text);
const templateParts = document.createElement('ol');
const templateSave = button('Save template'); templateSave.type = 'submit'; templateSave.className = 'primary';
saveTemplateForm.append(field('Template name',templateName),templateScope,templateParts,formActions(templateSave));
let templateTarget: {id:string; draftId:string; expectedRevision:number; parts?:string[]} | undefined;
panel.append(draftField, newScore.element, templateBrowser.element, saveTemplateForm); fileControl.append(fileMenu.element, panel, upload);
const chooseLive = button('Read Live Clip'), rereadLive = button('Read Clip again'); const importLocators = button('Import Live locators');
const captureNew = button('Capture as new score'), setTempo = button('Set Live tempo…'), syncLocators = button('Sync sections to Live');
const sendLive = button('Send to Live…');
const reviewLive = button('Review changes');
const liveChoices = document.createElement('select'); liveChoices.name = 'live-clip';
const liveChoiceField = field('Live Clip', liveChoices); liveChoiceField.hidden = true;
const readLive = button('Open Clip'), appendLive = button('Add Clip to score');
const projectBeat = numberInput('project-beat', '0', 0, Number.MAX_SAFE_INTEGER); projectBeat.step = 'any';
const beatField = field('Project beat', projectBeat); beatField.hidden = true;
const showBeat = () => {
  beatField.hidden = liveChoiceField.hidden;
  const session = liveChoices.selectedOptions[0]?.dataset.location === 'session';
  projectBeat.value = session ? '0' : ''; projectBeat.placeholder = session ? '0' : t('Automatic');
};
liveChoices.addEventListener('change', showBeat);
const clipActions = formActions(appendLive, readLive); clipActions.hidden = true; readLive.className = 'primary';
let clipChoiceDraft: { draftId: string; expectedRevision: number } | undefined;
const liveReview = document.createElement('div'); liveReview.className = 'score-live-review'; liveReview.hidden = true;
const actionPreview = createActionPreview(), previewContent = document.createElement('div');
previewContent.tabIndex = -1; previewContent.className = 'score-review-content';
const syncLive = button('Sync current changes'), keepOffline = button('Continue offline');
syncLive.className = 'primary';
liveReview.append(previewContent, formActions(keepOffline, syncLive)); panel.append(liveChoiceField, beatField, clipActions, liveReview);
const tempoForm = document.createElement('form'); tempoForm.className = 'score-new-form'; tempoForm.hidden = true;
const liveTempo = numberInput('live-tempo', '', 20, 999); liveTempo.step = 'any';
const applyTempo = button('Apply to Live'); applyTempo.type = 'submit'; applyTempo.className = 'primary';
tempoForm.append(field('Tempo (BPM)', liveTempo), formActions(applyTempo));
const sourceForm = document.createElement('form'); sourceForm.className = 'score-new-form'; sourceForm.hidden = true;
const sourceChoice = document.createElement('select'); sourceChoice.name = 'live-source';
const readSource = button('Read Clip again'); readSource.type = 'submit'; readSource.className = 'primary';
sourceForm.append(field('Live Clip', sourceChoice), formActions(readSource));
const publishForm = document.createElement('form'); publishForm.className = 'score-new-form score-live-publish'; publishForm.hidden = true;
const publishDestination = document.createElement('select'); publishDestination.name = 'publish-destination';
for (const [view, destinations] of [
  ['Arrangement View', [['new-tracks', 'New MIDI tracks'], ['arrangement-tracks', 'Map parts to existing tracks'], ['arrangement-track', 'Existing Arrangement track'], ['take-lane', 'Existing Take Lane']]],
  ['Session View', [['session', 'Empty Session slot'], ['new-scene', 'New Scene']]],
] as const) {
  const group = document.createElement('optgroup'); group.dataset.view = view; group.label = t(view);
  for (const [value, label] of destinations) {
    const choice = option(value, t(label)); choice.dataset.text = label; group.append(choice);
  }
  publishDestination.append(group);
}
const publishParts = document.createElement('fieldset'), publishLegend = document.createElement('legend'); publishLegend.dataset.text = 'Visible parts'; publishParts.append(publishLegend);
const publishSessionPart = document.createElement('select'); publishSessionPart.name = 'publish-session-part'; publishSessionPart.required = true;
const publishSessionPartField = field('Part', publishSessionPart);
const publishSlot = document.createElement('select'); publishSlot.name = 'publish-slot'; publishSlot.required = true;
const publishSlotField = field('Session Slot', publishSlot);
const publishStart = numberInput('publish-start-beat', '0', 0, Number.MAX_SAFE_INTEGER); publishStart.step = 'any';
const publishStartField = field('Start offset (beats)', publishStart);
const publishError = document.createElement('small'); publishError.hidden = true; publishError.setAttribute('role', 'alert');
function clearPublicationError() { publishError.hidden = true; publishError.textContent = ''; }
publishForm.addEventListener('input', clearPublicationError);
publishForm.addEventListener('change', clearPublicationError);
const publishTempo = document.createElement('input'); publishTempo.type = 'checkbox'; publishTempo.name = 'publish-tempo';
const publishTempoField = field('Sync starting tempo', publishTempo);
const createPublication = button('Create MIDI tracks'); createPublication.type = 'submit'; createPublication.className = 'primary';
const trackPicker = createPublicationTrackPicker({ t, format: message => localization.format(message), field, request,
  changed: publicationTrackChanged, report: showError });
const lanePicker = createPublicationLanePicker({t, format: message => localization.format(message), field, request, trackToken: trackPicker.selection,
  changed: updatePublishControls, report: showError});
const mappingPicker = createPublicationMappingPicker({ t, format: message => localization.format(message), field, request,
  changed: updatePublishControls, report: showError });
const publicationRestriction = 'Switch to the full score to send this part to Live.';
const publishHint = document.createElement('p'); publishHint.setAttribute('role', 'status');
publishHint.dataset.text = publicationRestriction; publishHint.className = 'score-layout-target-hint';
const publishFields = document.createElement('div'); publishFields.className = 'score-publish-fields';
const publishTiming = document.createElement('div'); publishTiming.className = 'score-publish-timing';
publishTiming.append(publishStartField, publishTempoField);
publishFields.append(field('Destination', publishDestination), publishParts, publishSessionPartField, publishSlotField,
  trackPicker.element, lanePicker.element, mappingPicker.element, publishTiming, publishHint, publishError);
publishForm.append(publishFields, formActions(createPublication));
panel.append(tempoForm, sourceForm, publishForm);
type PublishTarget = {
  input: Pick<ScorePublicationInput, 'draftId' | 'expectedRevision' | 'sourceId'>;
  layoutId: string; restrictedParts: ReadonlySet<string>; memory: PublicationMappingMemory;
  destination: string; reviewToken?: string;
};
let publishMemory: PublicationMappingMemory & { scope: string } | undefined;
let publishTarget: PublishTarget | undefined;
let publishSlots: ScorePublishSlotChoice[] | Promise<ScoreWindowCommandResult> | undefined;
let sourceRead: { method: 'live_reload' | 'live_capture_new'; draftId: string; expectedRevision: number } | undefined;
const liveContext = createScoreLiveContext(sourceId => {
  const target = snapshot?.workspace.sources?.some(source => source.id === sourceId) ? sourceId : undefined;
  void workspace?.editSourceMeter(target).catch(showError);
});
const linkLive = button('Linked editing'); linkLive.setAttribute('aria-pressed', 'false');
const liveState = document.createElement('span'); liveState.className = 'score-live-state'; liveState.setAttribute('role', 'status');
const checkLive = button('Check Live result');
let previewToken: string | undefined;
const saveState = document.createElement('span'); saveState.className = 'score-save-state';
const retry = button('Retry save'); retry.hidden = true;
const exportMenu = createScoreExportMenu<EditorExportChoice | OriginalChoice>(editorExportChoices(), choice => { void exportScore(choice); },
  choice => isOriginalChoice(choice) ? originalChoiceLabel(snapshot?.draft.originals, choice) : editorExportLabel(choice, workspace), fileButton, ()=>{
    const target=workspace?.excerptTarget(); if (!target || !snapshot) return;
    return {...target,save:(format,range)=>{void exportScore(format,{range,target});}};
  });
const exportButton = button('Export score');
exportButton.setAttribute('aria-haspopup', 'menu');
exportButton.addEventListener('click', () => { closePanel(); exportMenu.open(); });
const cancelExport = button('Cancel export'); cancelExport.hidden = true;
const published = document.createElement('span'); published.className = 'score-publication-state'; published.setAttribute('role', 'status'); published.hidden = true;
fileMenu.setItems([newButton, openSaved, importButton, appendButton, 'separator', extractMovement, joinMovements, 'separator', saveTemplateButton, manageTemplatesButton, 'separator', publishButton, favoriteButton, exportButton, 'separator', reload, retry]);
fileControl.append(exportMenu.element);
const liveMenu = createScoreActionMenu('Live', [sendLive, chooseLive, rereadLive, captureNew, 'separator', importLocators, syncLocators, setTempo, 'separator', linkLive, reviewLive, checkLive], undefined, closeFileSurfaces);
liveMenu.button.dataset.text = 'Live';
controls.append(cancelExport, saveState, published, liveState);
type FilePanelMode = 'new' | 'saved' | 'extract' | 'join' | 'templates' | 'choose-template' | 'save-template' | 'clips' | 'review' | 'tempo' | 'source' | 'publish';
let panelMode: FilePanelMode | undefined;
function usesFileMenu(mode:FilePanelMode | undefined) {
  return mode === 'new' || mode === 'saved' || mode === 'extract' || mode === 'join' || mode === 'templates' || mode === 'choose-template' || mode === 'save-template';
}

function button(label: string): HTMLButtonElement {
  const element = document.createElement('button'); element.type = 'button'; element.className = 'secondary'; element.dataset.text = label; element.textContent = t(label); return element;
}
function formActions(...buttons: HTMLButtonElement[]) {
  const element = document.createElement('div'); element.className = 'score-form-actions'; element.append(...buttons); return element;
}
function field(label: string, input: HTMLElement): HTMLLabelElement {
  const element = document.createElement('label'), caption = document.createElement('span'); caption.dataset.text = label; caption.textContent = t(label); element.append(caption, input); return element;
}
function option(value: string, label: string): HTMLOptionElement {
  const element = document.createElement('option'); element.value = value; element.textContent = label; return element;
}
function numberInput(name: string, value: string, min: number, max: number): HTMLInputElement {
  const element = document.createElement('input'); element.type = 'number'; element.name = name; element.value = value; element.min = String(min); element.max = String(max); element.step = '1'; element.required = true; return element;
}
function showError(reason: unknown) {
  const message = reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : t('The score could not be updated. Try again.');
  if (panelMode === 'publish' && !publishForm.hidden) {
    publishError.textContent = message; publishError.hidden = false;
    publishError.scrollIntoView?.({block:'nearest'});
  } else if (workspace) workspace.showError(new Error(message));
  else { const status = document.getElementById('scoreStartup'); if (status) { status.textContent = t(message); status.setAttribute('role', 'alert'); } }
}
function updateControls() {
  fileButton.disabled = !snapshot || fileBusy || closing;
  newScore.setBusy(fileBusy || closing || !connected);
  fileMenu.setBusy(fileBusy || closing); liveMenu.setBusy(fileBusy || closing); liveMenu.button.disabled = fileButton.disabled || !connected;
  templateName.disabled = fileBusy || closing || !connected;
  templateSave.disabled = templateName.disabled || !templateTarget?.parts?.length;
  for (const action of [newButton, openSaved, importButton, appendButton, extractMovement, saveTemplateButton, manageTemplatesButton, publishButton, favoriteButton, reload]) action.disabled = fileButton.disabled || !connected;
  joinMovements.disabled = extractMovement.disabled || ((snapshot?.workspace.sources?.length ?? 0) < 2 && !snapshot?.drafts.some(item => item.id !== snapshot?.draft.id));
  if (movementForm && snapshot && !movementForm.update(snapshot, extractMovement.disabled)) closePanel();
  retry.hidden = snapshot?.saveState !== 'unsaved'; retry.disabled = !connected || fileBusy || closing;
  // Preserve the toolbar row while save state changes.
  saveState.hidden = retry.hidden; saveState.textContent = t('Unsaved changes');
  exportMenu.update(Boolean(exportController), [...editorExportChoices(workspace), ...originalChoices(snapshot?.draft.originals, !!snapshot?.draft.original)]);
  exportButton.disabled = !snapshot || fileBusy || closing || !!exportController;
  exportButton.setAttribute('aria-busy', String(!!exportController));
  cancelExport.hidden = !exportController;
  const version = snapshot?.draft.published;
  published.hidden = !version || version.documentRevision !== snapshot?.workspace.document.revision;
  published.textContent = published.hidden ? '' : `v${version!.version.number}${favorite?.draftId === snapshot?.draft.id && favorite?.revision === snapshot?.workspace.document.revision ? ` · ${t('Saved to Library')}` : ''}`;
  const live = snapshot?.live;
  liveMenu.element.hidden = !live?.canChoose && !live?.canReadSource && !live?.sources?.length && !live?.canSetTempo && !live?.canPublish;
  importLocators.hidden = !live?.canImportLocators;
  chooseLive.hidden = !live?.canChoose; rereadLive.hidden = !live?.canReadSource; captureNew.hidden = !live?.canCaptureSource;
  sendLive.hidden = !live?.canPublish;
  if (panelMode === 'publish' && (!ownsPublishTarget(publishTarget) ||
      !fileBusy && publishTarget?.reviewToken && publishTarget.reviewToken !== live?.preview?.token)) closePanel();
  updatePublishControls();
  setTempo.hidden = !live?.canSetTempo; syncLocators.hidden = !live?.canSyncLocators;
  reviewLive.hidden = !live?.preview;
  linkLive.hidden = !live?.source && !live?.sources?.length; linkLive.disabled = !connected || !(live?.linked || live?.preview || live?.canLink) || closing || fileBusy;
  linkLive.setAttribute('aria-pressed', String(Boolean(live?.linked)));
  const labels = { offline: 'Offline', review: 'Review changes', pending: 'Sync pending', synced: 'Synced to Live', conflict: 'Live changed', unconfirmed: 'Live result unconfirmed' };
  const incompletePublication = live?.status === 'offline' && live.lastResult?.status === 'partial' && !live.lastResult.targets.length;
  liveState.hidden = !incompletePublication && !live?.source && !live?.sources?.length && (!live?.status || live.status === 'offline');
  const outcomeLabels = { candidate: 'Matches score change', baseline: 'Matches previous Clip', external: 'Changed externally', unavailable: 'Unavailable' };
  if (live?.sources?.length) {
    const checked = live.lastResult, available = live.sources.filter(source => source.available).length;
    const offline = live.sources.length - available;
    const summary = [liveTargetSummary(live.sources)];
    if (available) summary.push(localization.format({ source: live.status === 'synced' ? '{count} synced' : '{count} available', values: { count: available } }));
    if (offline) summary.push(localization.format({ source: '{count} offline', values: { count: offline } }));
    if (live.status === 'offline' && checked?.status === 'partial' && !incompletePublication) summary.push(t('Partially synced'));
    if (live.status !== 'offline' && live.status !== 'synced') summary.push(t(labels[live.status]));
    liveState.textContent = summary.join(' · ');
    const targets = live.sources.map(source => {
      const result = checked?.targets.find(target => target.targetId === source.targetId)?.outcome;
      return [liveClipAddress(source), source.trackName, source.clipName, t(liveClipStatus(source.available, live.status)), result && t(outcomeLabels[result])].filter(Boolean).join(' · ');
    });
    if (live.error) targets.push(localization.format(live.error));
    liveState.title = targets.join('\n');
  } else {
    if (live?.source) {
      const status = live.status === 'offline' && live.canReadSource ? 'Available' : labels[live.status];
      liveState.textContent = [liveClipLocation(live.source.location), live.source.clipName, t(status)].filter(Boolean).join(' · ');
    } else liveState.textContent = live && live.status !== 'offline' ? t(labels[live.status]) : '';
    liveState.title = live?.error ? localization.format(live.error) : live?.source ? `${liveClipAddress(live.source)} · ${live.source.trackName} · ${live.source.clipName}` : '';
  }
  const result = live?.lastResult, scene = result?.scene;
  if (scene && (result.status === 'applied' || result.status === 'partial') && (live?.status === 'offline' || live?.status === 'synced')) {
    const message = localization.format({
      source: result.status === 'applied' ? 'Scene {number} · {count}/{total} Clips confirmed · {name}'
        : 'Scene {number} incomplete · {count}/{total} Clips confirmed · {name}',
      values: { number: scene.index + 1, name: scene.name, count: result.targets.length, total: scene.partCount },
    });
    const confirmed = new Set(result.targets.map(target => target.targetId));
    const current = live.sources ?? [];
    const coversAll = current.length === confirmed.size && current.every(source => source.available && confirmed.has(source.targetId));
    if (live.status === 'offline' && !live.linked && coversAll) {
      liveState.hidden = false; liveState.textContent = message;
    } else if (incompletePublication) {
      liveState.textContent = [liveState.textContent, message].filter(Boolean).join(' · ');
    }
    liveState.title = [message, liveState.title].filter(Boolean).join('\n');
  } else if (incompletePublication) {
    const message = t('Live Clip publication is incomplete. Check the Clip in Live.');
    liveState.textContent = live?.sources?.length ? liveState.textContent + ' · ' + message : message;
    liveState.title = [message, liveState.title].filter(Boolean).join('\n');
  }
  checkLive.hidden = live?.status !== 'unconfirmed'; checkLive.disabled = !connected || !(live?.canRecheck ?? live?.canReadSource) || closing;
  const projectReview = !!live?.preview && live.preview.purpose !== 'notes';
  const existing = live?.preview?.overwrites ?? [];
  const count = existing.filter(entry => !entry.unchanged).length;
  const creates = (live?.preview?.actions?.length ?? 0) - existing.length;
  syncLive.dataset.text = count
    ? creates ? 'Overwrite {count} · Create {creates}' : count === 1 ? 'Overwrite 1 Clip' : 'Overwrite {count} Clips'
    : projectReview ? 'Apply to Live' : 'Sync current changes';
  syncLive.classList.toggle('stop', count > 0);
  syncLive.textContent = localization.format({ source: syncLive.dataset.text, values: { count, creates } });
  keepOffline.dataset.text = projectReview ? 'Cancel' : 'Continue offline';
  keepOffline.textContent = t(keepOffline.dataset.text);
  if (workspace) workspace.element.inert = fileBusy || closing;
  if (live?.preview && live.preview.token !== previewToken && !fileBusy && !closing) {
    previewToken = live.preview.token; previewContent.replaceChildren(...actionPreview.renderAll(live.preview.previews));
    renderSetPreview();
    showReview();
  }
  if (!live?.preview) { previewToken = undefined; previewContent.replaceChildren(); if (panelMode === 'review') closePanel(); }
  updateReviewControls();
  workspace?.setReadOnly(!connected);
  liveContext.update(live, fileBusy || closing || !connected);
}
function showReview() {
  if (publishTarget?.reviewToken === previewToken) updateReviewControls();
  else openPanel('review');
  previewContent.scrollTop = 0;
  if (snapshot?.live?.preview?.overwrites?.some(entry => !entry.unchanged)) previewContent.focus();
  else syncLive.focus();
}
function updateReviewControls() {
  const preview = snapshot?.live?.preview;
  const inlineToken = publishTarget?.reviewToken;
  publishForm.hidden = panelMode !== 'publish' || !!inlineToken;
  liveReview.hidden = !preview || preview.token !== previewToken || (panelMode !== 'review' && inlineToken !== preview.token);
  syncLive.disabled = keepOffline.disabled = liveReview.hidden || fileBusy || closing || !connected;
}
function renderSetPreview() {
  previewContent.querySelector('.score-set-preview')?.remove();
  const preview = snapshot?.live?.preview, actions = preview?.actions;
  if (!actions?.length) return;
  const list = document.createElement('ul'); list.className = 'score-set-preview';
  const [action, firstClip] = actions, destination = preview?.sessionDestination, lane = preview?.takeLaneDestination;
  const single = preview?.arrangementDestination ?? lane;
  const arrangement = preview?.arrangementDestinations ?? (single ? [single] : undefined);
  const overwrites = new Map(preview?.overwrites?.map(entry => [entry.partIndex, entry]));
  if (action?.type === 'create_midi_clip' && arrangement) {
    appendText(beatRange(action.startBeat, action.durationBeats));
    appendMappings(arrangement, 0);
    if (lane && !overwrites.size) appendText(t('Uses this track’s instrument and routing.'));
  } else if (action?.type === 'create_scene' && firstClip?.type === 'create_session_midi_clip' && preview?.sceneDestination) {
    const { sceneIndex, sceneName, tracks } = preview.sceneDestination;
    appendText(localization.format({
      source: firstClip.durationBeats === 1 ? 'Create Scene {number} “{name}” ({duration} beat)' : 'Create Scene {number} “{name}” ({duration} beats)',
      values: { number: sceneIndex + 1, name: sceneName, duration: firstClip.durationBeats },
    }));
    appendMappings(tracks, 1);
  } else if (action?.type === 'create_session_midi_clip' && destination) {
    const scene = localization.format({ source: 'Scene {number} {name}', values: { number: action.slotIndex + 1, name: destination.sceneName } }).trim();
    appendClip(action.name, [trackLabel(destination), scene].join(' · '), action.notes.length, t('Create Clip in empty Session slot'), action.durationBeats);
  } else if (action?.type === 'create_midi_track' && firstClip?.type === 'create_midi_clip') {
    appendText(beatRange(firstClip.startBeat, firstClip.durationBeats));
    for (const [index, track] of actions.entries()) {
      const clip = actions[index + 1];
      if (track.type === 'create_midi_track' && clip?.type === 'create_midi_clip') {
        const name = localization.format({ source: 'New MIDI track “{name}”', values: { name: track.name ?? '' } });
        appendClip(clip.name, name, clip.notes.length, t('Create Clip'));
      } else if (track.type === 'set_tempo') appendText(localization.format({ source: '~ Tempo = {tempo} BPM', values: { tempo: track.tempo } }));
    }
  } else for (const group of actionDiffGroups(actions, {}, 'summary')) for (const row of group.rows) appendText(localization.format(row));
  previewContent.prepend(list);

  function appendText(text: string) {
    const item = document.createElement('li'); item.textContent = text; list.append(item);
  }
  function beatRange(start: number, duration: number) {
    return localization.format({ source: 'Arrangement · offset {start}–{end} beats', values: { start, end: start + duration } });
  }
  function trackLabel({ trackIndex, trackName }: ScoreMappedDestination) {
    return localization.format({ source: 'Track {number} {name}', values: { number: trackIndex + 1, name: trackName } }).trim();
  }
  function appendMappings(tracks: ScoreMappedDestination[], offset: number) {
    tracks.forEach((track, index) => {
      const clip = actions![index + offset];
      if (clip?.type !== 'create_session_midi_clip' && clip?.type !== 'create_midi_clip') return;
      const destination = lane ? trackLabel(track) + ' · ' + localization.format({ source: 'Take Lane {number} {name}',
        values: { number: lane.takeLaneIndex + 1, name: lane.laneName } }).trim() : trackLabel(track);
      const overwrite = overwrites.get(index);
      const change = overwrite ? localization.format({
        source: overwrite.unchanged ? 'Keep “{clip}” unchanged' : 'Overwrite notes in “{clip}”',
        values: { clip: overwrite.clipName || t('Unnamed Clip') },
      }) : t('Create Clip');
      appendClip(track.partLabel ?? clip.name, destination, clip.notes.length, change, lane && clip.durationBeats,
        overwrite?.unchanged ? undefined : overwrite?.noteCount);
    });
  }
  function appendClip(part: string | undefined, destination: string, count: number, change: string, duration?: number, before?: number) {
    const item = document.createElement('li'), route = document.createElement('strong');
    route.textContent = [part || t('Unnamed Clip'), destination].join(' → ');
    const summary = document.createElement('div'); summary.className = 'score-clip-change';
    const description = document.createElement('span'); description.textContent = change;
    if (before !== undefined) description.className = 'score-clip-overwrite';
    summary.append(description);
    if (duration !== undefined) summary.append(metric({ source: duration === 1 ? '{duration} beat' : '{duration} beats', values: { duration } }));
    summary.append(metric(before === undefined
      ? { source: count === 1 ? '{count} note' : '{count} notes', values: { count } }
      : { source: 'Notes {before} → {after}', values: { before, after: count } }));
    item.append(route, summary); list.append(item);
  }
  function metric(message: UiMessage) {
    const node = document.createElement('span'); node.textContent = localization.format(message); return node;
  }
}
function translate() {
  for (const parent of [controls, fileControl, liveMenu.element]) for (const node of parent.querySelectorAll<HTMLElement>('[data-text]')) node.textContent = t(node.dataset.text!);
  for (const group of publishDestination.querySelectorAll('optgroup')) group.label = t(group.dataset.view!);
  fileMenu.translate(); liveMenu.translate(); newScore.translate(); templateBrowser.translate();
  showScoreTemplateParts(templateParts,templateTarget?.parts ?? []);
  if (panelMode) panel.setAttribute('aria-label', panelTitle.textContent ?? '');
  actionPreview.refreshLocale(previewContent); renderSetPreview(); liveContext.translate(); workspace?.translate(); exportMenu.update(Boolean(exportController));
}
function savedScoreLabels(items: ScoreWindowSnapshot['drafts']) {
  const names = items.map(item => scoreTitle(item.title));
  const seen = new Set<string>(), repeated = new Set<string>();
  for (const name of names) { if (seen.has(name)) repeated.add(name); seen.add(name); }
  if (!repeated.size) return names;
  const date = new Intl.DateTimeFormat(localization.locale, { dateStyle: 'short', timeStyle: 'medium' });
  return disambiguateScoreLabels(names.map((name, i) => {
    if (!repeated.has(name)) return name;
    const item = items[i]!;
    return [name, item.original?.name, date.format(new Date(item.updatedAt))].filter(Boolean).join(' · ');
  }));
}
function apply(next: ScoreWindowSnapshot) {
  if (snapshot && next.sequence <= snapshot.sequence) return;
  const sameDraft = next.draft.id === snapshot?.draft.id;
  const rebuild = !workspace || !sameDraft || next.workspace.document.revision < (snapshot?.workspace.document.revision ?? 0);
  snapshot = next;
  if (localization.configure(next.uiLanguage)) {
    movementForm?.translate();
    if (panelMode === 'publish') { renderPublishSlots(); trackPicker.render(); lanePicker.render(); mappingPicker.render(); }
  }
  browser.LiveSmithHostAdapter?.refreshLocale();
  const title = scoreTitle(next.draft.title);
  document.title = `${title} — Live Smith`; browser.LiveSmithHostAdapter?.updateDocumentTitle(title);
  if (rebuild) {
    exportController?.abort(); exportMenu.close(); closePanel();
    const pitchPreferences = sameDraft ? workspace?.pitchPreferences : undefined;
    workspace?.dispose();
    workspace = createScoreWorkspace({ initial: next.workspace, shortcutPreferences: next.shortcutPreferences,
      async saveShortcuts(config, expectedRevision) { await request('save_shortcuts', { config, expectedRevision }); }, ...(pitchPreferences ? { pitchPreferences } : {}), onLayoutChange: updateControls, toolbar: controls, fileMenu: { element: fileControl, actions: fileMenu, refresh: exportMenu.refreshOpenExcerpt }, liveMenu, projectContext: liveContext.element, liveLinked: () => snapshot?.live?.linked === true, canvas: createScoreCanvas,
      actions: {
        notationPresets,
        async sourceView(sourceId, expectedRevision, pitchView, layoutId) {
          const result = await request('source_view', { sourceId, expectedRevision, pitchView, layoutId, draftId: next.draft.id });
          return result.workspace;
        },
        async inspectMidiControls(query, expectedRevision, scope) {
          const result = await request('midi_controls', { ...scope, draftId: next.draft.id, expectedRevision, query });
          return result.midiControls;
        },
        async inspectStaffRole(position, expectedRevision, scope) {
          const result = await request('staff_role', { ...scope, draftId: next.draft.id, expectedRevision, position });
          return result.staffRole!;
        },
        async inspectStaffTuning(position, expectedRevision, scope) {
          const result = await request('staff_tuning', { ...scope, draftId: next.draft.id, expectedRevision, position });
          return result.staffTuning!;
        },
        async edit(edits, expectedRevision, pitchView,layoutId) { return mutate('edit', { draftId: next.draft.id, expectedRevision, edits, pitchView,...(layoutId?{layoutId}:{}) }); },
        async history(direction, expectedRevision) { return mutate('history', { draftId: snapshot!.draft.id, expectedRevision, direction }); },
        passages: {
          async preview(id,expectedRevision,view) {
            const result = await request('passage_preview',{draftId:next.draft.id,expectedRevision,id,view});
            if (Object.keys(result).length!==4 || result.id !== id || result.draftId !== next.draft.id || result.expectedRevision !== expectedRevision || !(view==='notation' ? isPassageNotationPreview(result.passagePreview) : isScorePassagePreview(result.passagePreview))) throw new Error(t('Passage preview is unavailable. Try again.'));
            return result.passagePreview;
          },
          async save({revision:expectedRevision,...selection}, label) {
            await request('passage_save',{draftId:next.draft.id,expectedRevision,...selection,label});
          },
          async sources({revision:expectedRevision,...selection}) {
            return (await request('passage_sources',{draftId:next.draft.id,expectedRevision,...selection})).passageSources!;
          },
          async list(query,offset,expectedRevision,selectedId) {
            return (await request('passage_list',{draftId:next.draft.id,expectedRevision,query,offset,selectedId})).passagePage!;
          },
          async inspect(id,target,expectedRevision,lanes,scope) {
            return (await request('passage_inspect',{draftId:next.draft.id,expectedRevision,id,target,lanes,...scope})).clipboard as ScoreClipboardInspection;
          },
          paste(id,target,expectedRevision,lanes,scope) { return mutate('passage_paste',{draftId:next.draft.id,expectedRevision,id,target,lanes,...scope}); },
        },
        clipboard: {
          async write(ticket) {
            const draftId = next.draft.id;
            const params = { draftId, expectedRevision: ticket.revision, noteIds: ticket.noteIds, anchorNoteId: ticket.anchorNoteId, ...(ticket.layoutId ? { layoutId: ticket.layoutId } : {}) };
            await writeScoreClipboard(async () => (await request('clipboard_prepare', params) as unknown as { text: string }).text);
          },
          async cut(ticket) {
            const draftId = next.draft.id, { revision: expectedRevision, ...selection } = ticket;
            if (!connected || closing || snapshot?.draft.id !== draftId) throw new Error('Copied, but the score was not cut.');
            if (snapshot.workspace.document.revision !== expectedRevision) throw new Error('Copied, but the score changed before it could be cut.');
            try { return await mutate('clipboard_cut', { ...selection, draftId, expectedRevision }); }
            catch { throw new Error('Copied, but the cut result could not be confirmed. Check the score before trying again.'); }
          },
          read: readScoreClipboard,
          async inspect(text, target, expectedRevision, lanes, scope) { return await request('clipboard_inspect', { draftId: next.draft.id, expectedRevision, text, target, ...scope, ...(lanes ? { lanes } : {}) }) as unknown as ScoreClipboardInspection; },
          paste(text, target, expectedRevision, lanes, scope) { return mutate('clipboard_paste', { draftId: next.draft.id, expectedRevision, text, target, ...scope, ...(lanes ? { lanes } : {}) }); },
        },
      },
    });
    root.replaceChildren(workspace.element);
  } else {
    workspace!.update(next.workspace);
    workspace!.updateShortcutPreferences(next.shortcutPreferences);
  }
  const names = savedScoreLabels(next.drafts);
  drafts.replaceChildren(...next.drafts.map((draft, index) => option(draft.id, names[index]!)));
  drafts.value = next.draft.id;
  translate(); updateControls();
}
function request(method: 'midi_controls', params: unknown): Promise<ScoreMidiControlsReply>;
function request(method: 'movement_sources', params: unknown): Promise<ScoreMovementSourcesReply>;
function request(method: 'passage_preview', params: unknown): Promise<ScorePassagePreviewReply>;
function request(method: ScoreTrackFormMethod, params: unknown): Promise<ScoreTrackFormReply>;
function request(method: 'live_publish_lanes', params: unknown): Promise<ScoreLaneFormReply>;
function request(method: 'live_publish_mapped_tracks', params: unknown): Promise<ScoreMappedTrackReply>;
function request(method: string, params?: unknown): Promise<ScoreWindowCommandResult>;
function request(method: string, params: unknown = {}): Promise<WindowReply> {
  if (workspace?.sourceId && (method === 'edit' || method === 'history' || (method.startsWith('clipboard_') || method.startsWith('passage_')))) params = { ...params as object, sourceId: workspace.sourceId };
  if (!connected || socket.readyState !== 1) return Promise.reject(new Error(t('This score window has disconnected. Reopen the score editor.')));
  const id = String(++serial);
  return new Promise((resolve, reject) => {
    const wire = JSON.stringify({ id, instanceId: configuration.instanceId, method, params });
    if (method === 'edit' && new TextEncoder().encode(wire).byteLength > 1024 * 1024) { reject(new Error(t('The score edit exceeds the 1 MiB request limit.'))); return; }
    if ((method.startsWith('clipboard_') || method.startsWith('passage_')) && new TextEncoder().encode(wire).byteLength > 1024 * 1024) { reject(new Error(t('The score clipboard fragment exceeds the 1 MiB request limit.'))); return; }
    pending.set(id, { method, resolve, reject });
    try { socket.send(wire); }
    catch (reason) { pending.delete(id); reject(reason); }
  });
}
async function mutate(method: string, params: unknown) {
  ++mutations;
  try {
    const result = await request(method, params), current = snapshot!;
    const receipt = result.workspace, latest = current.workspace;
    if (result.draft.id !== current.draft.id || receipt.document.revision !== latest.document.revision ||
        receipt.sourceId !== workspace?.sourceId || !receipt.sourceId && receipt.document.xml !== latest.document.xml) return {...latest, superseded:true as const};
    return { ...(receipt.sourceId ? receipt : latest), ...(result.edit ? {edit:result.edit} : {}) };
  }
  finally { --mutations; }
}
function returnFromTemplates() {
  if (panelMode === 'choose-template') { openPanel('new'); newScore.focusTemplate(); }
  else closePanel(true);
}
function closeFileSurfaces() {
  if (!panel.hidden) closePanel();
  exportMenu.close();
}
function closePanel(focus = false) {
  movementForm?.element.remove(); movementForm = undefined;
  newScore.setVisible(false); templateBrowser.close(); templateTarget = undefined;
  ++panelGeneration; stopPanelPositioning?.(); stopPanelPositioning = undefined;
  const anchor = usesFileMenu(panelMode) ? fileButton : liveMenu.button;
  panelMode = undefined; panel.hidden = draftField.hidden = saveTemplateForm.hidden = true; liveChoiceField.hidden = beatField.hidden = clipActions.hidden = true; clipChoiceDraft = undefined;
  tempoForm.hidden = sourceForm.hidden = true; sourceRead = undefined;
  publishTarget = undefined; resetPublishChoices(); updateReviewControls();
  if (focus) anchor.focus();
}
function openPanel(mode: FilePanelMode, conflict?:{templateId:string; message:string}) {
  if (!connected || !snapshot || fileBusy || closing) return;
  movementForm?.element.remove(); movementForm = undefined;
  if (mode === 'extract' || mode === 'join') {
    const view = workspace?.excerptTarget();
    if (!view) return;
    movementForm = createMovementForm({ mode, snapshot, view, field, button, request, submit(input) {
      void fileOperation(async () => {
        if (movementForm && view.current()) await request('movement', input);
      }, true);
    } });
    panel.append(movementForm.element);
  }
  exportMenu.close();
  stopPanelPositioning?.();
  const generation = ++panelGeneration;
  const enteringNew = mode === 'new' && panelMode !== 'new' && panelMode !== 'choose-template';
  saveTemplateForm.hidden = mode !== 'save-template';
  templateTarget = undefined;
  if (mode !== 'publish') { publishTarget = undefined; resetPublishChoices(); }
  panelMode = mode; panel.hidden = false; panel.scrollTop = 0; draftField.hidden = mode !== 'saved';
  newScore.setVisible(mode === 'new');
  liveChoiceField.hidden = beatField.hidden = clipActions.hidden = mode !== 'clips';
  updateReviewControls();
  tempoForm.hidden = mode !== 'tempo'; sourceForm.hidden = mode !== 'source';
  panelTitle.dataset.text = {
    new: 'New score', saved: 'Saved scores', extract: extractMovement.dataset.text!, join: joinMovements.dataset.text!,
    templates: 'Score templates', 'choose-template': 'Score templates', 'save-template': 'Save as score template…',
    clips: 'Read Live Clip', tempo: 'Set Live tempo…', source: readSource.dataset.text!, publish: 'Send to Live…', review: 'Review changes',
  }[mode];
  panelTitle.textContent = t(panelTitle.dataset.text); panel.setAttribute('aria-label', panelTitle.textContent);
  if (mode === 'templates' || mode === 'choose-template') templateBrowser.open(mode === 'templates',conflict);
  else templateBrowser.close();
  if (enteringNew) newScore.open();
  movementForm?.open();
  if (mode === 'save-template') {
    templateName.value = '';
    showScoreTemplateParts(templateParts,[]);
    const target = {id:'score-template_'+window.crypto.randomUUID(),draftId:snapshot.draft.id,expectedRevision:snapshot.workspace.document.revision};
    templateTarget = target;
    updateControls();
    templateName.focus();
    void loadTemplateParts(target);
  }
  const anchor = usesFileMenu(mode) ? fileButton : liveMenu.button;
  stopPanelPositioning = autoUpdate(anchor, panel, () => {
    void computePosition(anchor, panel, {
      strategy: 'fixed', placement: 'bottom-start',
      middleware: [offset(4), shift({ padding: 8 }), size({ padding: 8,
        apply({ availableHeight, availableWidth }) {
          if (generation !== panelGeneration) return;
          panel.style.maxHeight = `${Math.max(0, availableHeight)}px`;
          panel.style.maxWidth = `${Math.max(0, availableWidth)}px`;
        },
      })],
    }).then(({ x, y }) => {
      if (generation === panelGeneration) Object.assign(panel.style, { left: `${x}px`, top: `${y}px` });
    }).catch(reason => { if (generation === panelGeneration) showError(reason); });
  });
}
async function loadTemplateParts(target: NonNullable<typeof templateTarget>) {
  try {
    const {templateParts:parts} = await request('score_templates',{action:'capture-parts',draftId:target.draftId,expectedRevision:target.expectedRevision});
    if (templateTarget !== target) return;
    if (!parts?.length) throw new Error(t('Choose a score with parts.'));
    target.parts = parts;
    showScoreTemplateParts(templateParts,parts);
    updateControls();
  } catch (reason) {
    if (templateTarget === target) showError(reason);
  }
}
function createScore(value:NewScoreOptions) {
  const generation = panelGeneration, template = value.template;
  let conflict: Error | undefined;
  void fileOperation(() => request('create',value).catch(reason => {
    if (template && reason instanceof ScoreError && reason.code === 'revision-conflict') conflict = reason;
    throw reason;
  }),true).then(() => {
    if (!template || !conflict || panelGeneration !== generation) return;
    newScore.expireTemplate();
    openPanel('choose-template',{templateId:template.templateId,message:conflict.message});
  });
}
function fileOperation<T>(operation: () => Promise<T>, writesDocument = false, onSuccess: (result: T) => void = () => closePanel()): Promise<void> {
  if (fileBusy || closing || !connected || !workspace) return fileIdle;
  fileBusy = true; fileMutation = writesDocument; updateControls(); workspace.clearError(); clearPublicationError();
  fileIdle = (async () => {
    try { await workspace!.whenIdle(); onSuccess(await operation()); }
    catch (reason) { if (movementForm) movementForm.error(reason); else showError(reason); }
    finally { fileBusy = false; fileMutation = false; updateControls(); if (snapshot) drafts.value = snapshot.draft.id; }
  })();
  return fileIdle;
}
async function exportScore(choice: EditorExportChoice | OriginalChoice, selected?:{
  range:MeasureExcerpt;target:NonNullable<ReturnType<ReturnType<typeof createScoreWorkspace>['excerptTarget']>>
}) {
  if (!snapshot || !workspace || exportController || fileBusy || closing) return;
  const clicked = snapshot, editor = workspace;
  const target = isOriginalChoice(choice) ? undefined : selected
    ? {...editorExportTarget(choice,editor), layoutId:undefined, ...selected.target.scope, excerpt:selected.range} : editorExportTarget(choice, editor);
  const controller = new window.AbortController(), { signal } = controller;
  const scope = selected?.target.downloadSignal();
  const cancel = () => controller.abort();
  scope?.addEventListener('abort', cancel, { once: true });
  exportController = controller; updateControls(); editor.clearError();
  try {
    const file = await waitForPromiseWithSignal(prepare(), signal).catch(reason => {
      if (!signal.aborted && (!selected || selected.target.current())) showError(reason);
    });
    if (!file || signal.aborted || selected && !selected.target.current()) return;
    scope?.removeEventListener('abort', cancel);
    await saveScoreFile(file).catch(reason => {
      if (snapshot?.draft.id === clicked.draft.id && workspace?.element.isConnected) showError(reason);
    });
  } finally {
    scope?.removeEventListener('abort', cancel);
    if (exportController === controller) { exportController = undefined; updateControls(); }
  }

  async function prepare(): Promise<ScoreFile | undefined> {
    await editor.whenIdle();
    if (signal.aborted || selected && !selected.target.current()) return;
    const current = target ? clicked : snapshot!;
    if (!target) {
      const fileId = originalChoiceId(choice);
      return readOriginalScoreFile(`/original/${encodeURIComponent(current.draft.id)}${fileId ? '/' + encodeURIComponent(fileId) : ''}?token=${encodeURIComponent(configuration.token)}`, signal);
    }
    const { format, ...notation } = target;
    const engraved = format === 'svg' || format === 'pdf' || !!selected;
    const response = await window.fetch(`/export/${engraved ? 'view' : format}?token=${encodeURIComponent(configuration.token)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ draftId: current.draft.id, expectedRevision: current.workspace.document.revision, ...notation }), signal,
    });
    if (!response.ok) {
      const result = await response.json() as { error: UiMessage; state?: ScoreWindowSnapshot };
      if (!signal.aborted && result.state) apply(result.state);
      throw new Error(localization.format(result.error));
    }
    const file = engraved && format !== 'midi'
      ? { format, view: await response.json() as ScorePrintView }
      : { format, bytes: new Uint8Array(await response.arrayBuffer()) };
    return createEditorScoreFile(scoreTitle(current.draft.title), current.workspace, target, file, signal);
  }
}
async function save() {
  if (!snapshot) return;
  const { draft, workspace: state } = snapshot;
  await request('save', { draftId: draft.id, expectedRevision: state.document.revision });
  if (snapshot.saveState !== 'saved') throw new Error(t('The score could not be saved. Try again.'));
}
function requestClose(): Promise<void> {
  if (closeTask) return closeTask;
  closeTask = (async () => {
    closing = true; exportController?.abort(); closePanel(); updateControls();
    try {
      await workspace?.whenIdle();
      // An open/import may own the next document; wait for its complete response.
      await fileIdle;
      if (snapshot && (connected || snapshot.saveState === 'unsaved')) await save();
      if (configuration.native) browser.LiveSmithHostAdapter?.closeWithResult({});
      else { socket.close(); window.close(); }
    } catch (reason) { closing = false; updateControls(); showError(reason); }
    finally { closeTask = undefined; }
  })();
  return closeTask;
}

chooseLive.addEventListener('click', () => {
  chooseLive.disabled = true;
  void request('live_list').then(result => {
    clipChoiceDraft = { draftId: result.draft.id, expectedRevision: result.draft.revision };
    liveChoices.replaceChildren(...(result.liveClips ?? []).map(choice => {
      const option = document.createElement('option'); option.value = choice.token;
      const place = liveClipAddress(choice);
      option.dataset.location = choice.location.kind;
      option.textContent = [place, choice.trackName === undefined ? '' : String((choice.trackIndex ?? 0) + 1) + ' · ' + choice.trackName, choice.name].filter(Boolean).join(' · '); return option;
    }));
    openPanel('clips'); showBeat(); readLive.disabled = appendLive.disabled = !liveChoices.options.length; liveChoices.focus();
  }).catch(showError).finally(() => { chooseLive.disabled = false; });
});
readLive.addEventListener('click', () => { if (liveChoices.value) void fileOperation(() => request('live_import', { token: liveChoices.value }), true); });
appendLive.addEventListener('click', () => {
  if (!clipChoiceDraft || !liveChoices.value) return;
  const params = { ...clipChoiceDraft, token: liveChoices.value, ...(projectBeat.value === '' ? {} : { projectBeat: projectBeat.valueAsNumber }) };
  void fileOperation(() => request('live_append', params), true);
});
importLocators.addEventListener('click', () => {
  if (snapshot) void fileOperation(() => request('live_import_locators',{draftId:snapshot!.draft.id,expectedRevision:snapshot!.workspace.document.revision}),true);
});
async function readBoundSource(method: 'live_reload' | 'live_capture_new') {
  await workspace?.whenIdle();
  if (!snapshot || !connected || fileBusy || closing) return;
  const input = { draftId: snapshot.draft.id, expectedRevision: snapshot.workspace.document.revision };
  const choices = snapshot.live?.sources?.filter(source => source.available) ?? [];
  const matches = choices.filter(source => source.sourceId !== undefined && source.sourceId === workspace?.sourceId);
  const selected = matches.length === 1 ? matches[0] : choices.length === 1 ? choices[0] : undefined;
  if (selected || !choices.length) {
    await fileOperation(() => request(method, { ...input, ...(selected ? { targetId: selected.targetId } : {}) }), true); return;
  }
  sourceRead = { method, ...input };
  sourceChoice.replaceChildren(...choices.map(source => {
    const option = document.createElement('option'); option.value = source.targetId;
    option.textContent = [source.trackName, source.clipName, source.partId,
      source.laneIndex ? localization.format({source:'Output lane {number}',values:{number:source.laneIndex+1}}) : undefined,
      source.location?.kind === 'take-lane' ? source.location.laneName : undefined].filter(Boolean).join(' · ');
    return option;
  }));
  readSource.dataset.text = method === 'live_reload' ? 'Read Clip again' : 'Capture as new score'; readSource.textContent = t(readSource.dataset.text);
  openPanel('source'); sourceChoice.focus();
}
rereadLive.addEventListener('click', () => { void readBoundSource('live_reload').catch(showError); });
captureNew.addEventListener('click', () => { void readBoundSource('live_capture_new').catch(showError); });
sourceForm.addEventListener('submit', event => {
  event.preventDefault(); if (!sourceRead || !sourceChoice.value) return;
  const { method, ...input } = sourceRead;
  const targetId = sourceChoice.value;
  void fileOperation(() => request(method, { ...input, targetId }), true);
});
function ownsPublishTarget(target: PublishTarget | undefined): boolean {
  return !!target && target === publishTarget && panelMode === 'publish' && connected && !closing &&
    !!snapshot?.live?.canPublish && target.input.draftId === snapshot.draft.id &&
    target.input.expectedRevision === snapshot.workspace.document.revision &&
    target.input.sourceId === workspace?.sourceId && target.layoutId === workspace?.layoutId;
}
function resetPublishChoices() {
  clearPublicationError();
  publishSlots = undefined; trackPicker.reset(); lanePicker.reset(); mappingPicker.reset();
}
function selectedPublishParts() {
  return publishDestination.value === 'new-tracks'
    ? [...publishParts.querySelectorAll<HTMLInputElement>('input:checked')].map(input => input.value)
    : publishSessionPart.value ? [publishSessionPart.value] : [];
}
function publishRestricted(target: PublishTarget | undefined, parts = selectedPublishParts()) {
  return parts.some(id => target?.restrictedParts.has(id));
}
function mappedDestination(destination: string) {
  return destination === 'new-scene' || destination === 'arrangement-tracks';
}
function updatePublishControls() {
  const session = publishDestination.value === 'session', arrangement = publishDestination.value === 'arrangement-track';
  const takeLane = publishDestination.value === 'take-lane', existingTrack = arrangement || takeLane;
  const scene = publishDestination.value === 'new-scene', mapped = mappedDestination(publishDestination.value);
  const single = session || existingTrack;
  const inactive = panelMode !== 'publish' || !!publishTarget?.reviewToken || fileBusy || closing || !connected;
  publishDestination.disabled = inactive;
  publishParts.hidden = publishTempoField.hidden = single || mapped;
  publishParts.disabled = publishTempo.disabled = single || mapped || inactive;
  publishTiming.hidden = session || scene; publishStart.disabled = session || scene || inactive;
  publishSessionPartField.hidden = !single; publishSlotField.hidden = !session;
  publishSessionPart.disabled = !single || inactive;
  publishSlot.disabled = !session || inactive || !Array.isArray(publishSlots) || !publishSlots.length;
  const restricted = mapped ? !mappingPicker.hasParts : publishRestricted(publishTarget);
  publishHint.hidden = !restricted;
  publishHint.textContent = t(publicationRestriction);
  const hasTrack = trackPicker.update(existingTrack, inactive || restricted), hasLane = lanePicker.update(takeLane, !hasTrack);
  const mappingReady = mappingPicker.update(mapped, inactive, scene);
  createPublication.dataset.text = scene ? 'Create Scene' : mapped ? 'Create Arrangement Clips' : session ? 'Create Session Clip'
    : takeLane ? 'Create Take Lane Clip' : arrangement ? 'Create Arrangement Clip' : 'Create MIDI tracks';
  createPublication.textContent = t(createPublication.dataset.text);
  const ready = mapped ? mappingReady : session ? !publishSlot.disabled && !!publishSlot.value
    : existingTrack ? hasTrack && (!takeLane || hasLane) : !!publishParts.querySelector('input:checked');
  createPublication.disabled = inactive || restricted || single && !publishSessionPart.value || !ready;
}
function renderPublishSlots() {
  const selected = publishSlot.value;
  const choices = Array.isArray(publishSlots) ? publishSlots : [];
  const placeholder = option('', t(publishSlots && !Array.isArray(publishSlots) ? 'Loading empty Session slots…'
    : Array.isArray(publishSlots) && !choices.length ? 'No empty Session slots' : 'Choose a current empty Session slot.'));
  placeholder.disabled = true;
  publishSlot.replaceChildren(placeholder, ...choices.map(choice => {
    const track = localization.format({ source: 'Track {number} {name}', values: { number: choice.trackIndex + 1, name: choice.trackName } }).trim();
    const scene = localization.format({ source: 'Scene {number} {name}', values: { number: choice.slotIndex + 1, name: choice.sceneName } }).trim();
    return option(choice.token, [track, scene].join(' · '));
  }));
  publishSlot.value = choices.some(choice => choice.token === selected) ? selected : '';
}
function loadPublishSlots(target: PublishTarget, reportError = true) {
  const { draftId, expectedRevision } = target.input;
  const requestSlots = request('live_publish_slots', { draftId, expectedRevision });
  publishSlots = requestSlots;
  renderPublishSlots(); updatePublishControls();
  const ownsReply = () => ownsPublishTarget(target) && publishDestination.value === 'session' && publishSlots === requestSlots;
  void requestSlots.then(result => {
    if (!ownsReply()) return;
    if (result.draft.id !== draftId || result.workspace.document.revision !== expectedRevision) { closePanel(); return; }
    publishSlots = result.publicationSlots ?? [];
    renderPublishSlots(); updatePublishControls();
  }, reason => {
    if (!ownsReply()) return;
    publishSlots = undefined;
    renderPublishSlots(); updatePublishControls();
    if (reportError) showError(reason);
  });
}
function trackView(target: PublishTarget) {
  return { ...target.input, ...(target.input.sourceId ? {} : { layoutId: target.layoutId }) };
}
function loadPublishTracks(target: PublishTarget) {
  const partId = publishSessionPart.value;
  trackPicker.reset(); lanePicker.reset();
  const destination = publishDestination.value;
  if (partId && !publishRestricted(target, [partId])) trackPicker.load({ ...trackView(target), partId }, target.memory.trackKeys, () => ownsPublishTarget(target) &&
    publishDestination.value === destination && publishSessionPart.value === partId);
  updatePublishControls();
}
function publicationTrackChanged(keepLanes = false) {
  const target = publishTarget, token = trackPicker.selection(), partId = publishSessionPart.value;
  if (!keepLanes && !fileBusy && target && ownsPublishTarget(target) && !publishRestricted(target, [partId]) && publishDestination.value === 'take-lane') {
    lanePicker.reset();
    if (token) lanePicker.load({...trackView(target), partId}, () => ownsPublishTarget(target) &&
      publishDestination.value === 'take-lane' && publishSessionPart.value === partId);
  }
  updatePublishControls();
}
sendLive.addEventListener('click', () => { void (async () => {
  await workspace?.whenIdle();
  if (!snapshot?.live?.canPublish || !workspace || fileBusy || closing || !connected) return;
  const { sourceId, layoutId } = workspace;
  const layout = !sourceId ? snapshot.workspace.layouts?.find(item => item.layout.id === layoutId)?.layout : undefined;
  const restrictedParts = new Set(layout?.partSelections?.map(part => part.partId));
  const input = { draftId: snapshot.draft.id, expectedRevision: snapshot.workspace.document.revision, ...(sourceId ? { sourceId } : {}) };
  const { lastPublication, lastResult } = snapshot.live;
  // A new send can change the tracks while keeping the same parts, destination and beat.
  const scope = JSON.stringify([input, layoutId, lastPublication, lastResult?.targets.map(target => target.targetId)]);
  if (publishMemory?.scope !== scope) {
    const parts = workspace.visibleParts(), selected = new Set(lastPublication?.partIds);
    const sameView = lastPublication?.sourceId === sourceId && (sourceId !== undefined || (lastPublication?.layoutId ?? 'full-score') === layoutId);
    const last = sameView && parts.some(part => selected.has(part.id) && !restrictedParts.has(part.id)) ? lastPublication : undefined;
    publishMemory = { scope, trackKeys: new Map() };
    if (last && mappedDestination(last.kind)) publishMemory.checked = selected;
    const labels = disambiguateScoreLabels(parts.map(part => part.name.trim() || part.id));
    publishParts.replaceChildren(publishLegend, ...parts.map((part, index) => {
      const check = document.createElement('input'); check.type = 'checkbox'; check.name = 'publish-part'; check.value = part.id;
      check.checked = last?.kind !== 'new-tracks' || selected.has(part.id);
      const label = document.createElement('label'); label.append(check, labels[index]!); return label;
    }));
    publishSessionPart.replaceChildren(...parts.map((part, index) => option(part.id, labels[index]!)));
    if (last?.partIds.length === 1) publishSessionPart.value = last.partIds[0]!;
    publishStart.value = String(last?.startBeat ?? 0);
    publishDestination.value = last?.kind ?? 'new-tracks';
  }
  publishLegend.textContent = t('Visible parts'); publishTempo.checked = false;
  publishTarget = { input, layoutId, restrictedParts, memory: publishMemory, destination: publishDestination.value };
  openPanel('publish'); loadPublishDestination(publishTarget); updateControls(); publishDestination.focus();
})().catch(showError); });
function loadPublishDestination(target: PublishTarget) {
  resetPublishChoices();
  const destination = publishDestination.value;
  if (mappedDestination(destination)) {
    const eligible = workspace!.visibleParts().filter(part => !target.restrictedParts.has(part.id));
    mappingPicker.load(trackView(target), eligible, target.memory, () => ownsPublishTarget(target) && mappedDestination(publishDestination.value),
      scoreTitle(snapshot!.draft.title.trim()));
    updatePublishControls();
  } else if (destination === 'arrangement-track' || destination === 'take-lane') loadPublishTracks(target);
  else if (destination === 'session' && !publishRestricted(target)) loadPublishSlots(target);
  else { renderPublishSlots(); updatePublishControls(); }
}
publishDestination.addEventListener('change', () => {
  const target = publishTarget;
  if (!target || !ownsPublishTarget(target) || publishDestination.disabled || target.destination === publishDestination.value) return;
  const keepMapping = mappedDestination(target.destination) && mappedDestination(publishDestination.value);
  target.destination = publishDestination.value;
  if (keepMapping) updatePublishControls();
  else loadPublishDestination(target);
});
publishSessionPart.addEventListener('change', () => {
  const target = publishTarget;
  if (target && ownsPublishTarget(target)) {
    if (publishDestination.value === 'arrangement-track' || publishDestination.value === 'take-lane') { loadPublishTracks(target); return; }
    if (publishDestination.value === 'session' && !publishSlots && !publishRestricted(target)) { loadPublishSlots(target); return; }
  }
  updatePublishControls();
});
for (const control of [publishParts, publishSlot]) control.addEventListener('change', updatePublishControls);
publishForm.addEventListener('submit', event => {
  event.preventDefault();
  const target = publishTarget;
  const mapped = mappedDestination(publishDestination.value);
  const mapping = mapped ? mappingPicker.selection() : undefined;
  if (mapped && !mapping) return;
  const partIds = mapping?.partIds ?? selectedPublishParts();
  if (!target || !ownsPublishTarget(target) || publishRestricted(target, partIds) || createPublication.disabled || !publishForm.reportValidity()) return;
  const prepared = (result?: ScoreWindowCommandResult) => {
    const preview = result?.live?.preview;
    if (ownsPublishTarget(target) && preview?.purpose === 'publish' && preview.token === snapshot?.live?.preview?.token)
      target.reviewToken = preview.token;
    else closePanel();
  };
  if (publishDestination.value === 'arrangement-track' || publishDestination.value === 'take-lane') {
    const partId = publishSessionPart.value, startBeat = publishStart.valueAsNumber;
    const kind = publishDestination.value, laneToken = lanePicker.selection();
    void fileOperation(async () => {
      const token = trackPicker.selection();
      if (!token || !ownsPublishTarget(target)) return;
      try { return await request('live_publish_prepare', { ...trackView(target), partIds: [partId], startBeat, destination: { kind, token: kind === 'take-lane' ? laneToken : token } }); }
      catch (reason) {
        if (ownsPublishTarget(target)) {
          const retry = reason instanceof ScoreTrackRetryError && 'tracks' in reason.retry ? reason.retry : undefined;
          if (retry?.lane) lanePicker.retry(retry);
          else lanePicker.reset();
          trackPicker.afterFailedPreparation(token, retry);
        }
        throw reason;
      }
    }, false, prepared);
    return;
  }
  const session = publishDestination.value === 'session';
  const params: ScorePublicationInput = mapping ? mapping.destination.kind === 'new-scene'
    ? { ...trackView(target), partIds, destination: mapping.destination }
    : { ...trackView(target), partIds, destination: mapping.destination, startBeat: publishStart.valueAsNumber }
    : session
    ? { ...trackView(target), partIds: [publishSessionPart.value], destination: { kind: 'session', token: publishSlot.value } }
    : { ...trackView(target), partIds,
      startBeat: publishStart.valueAsNumber, syncTempo: publishTempo.checked };
  if (session) { publishSlots = undefined; renderPublishSlots(); }
  void fileOperation(async () => {
    if (!ownsPublishTarget(target)) return;
    try { return await request('live_publish_prepare', params); }
    catch (reason) {
      if (session && ownsPublishTarget(target)) loadPublishSlots(target, false);
      if (mapped && ownsPublishTarget(target)) {
        if (reason instanceof ScoreTrackRetryError && 'replacements' in reason.retry) mappingPicker.retry(reason.retry);
        else void mappingPicker.refresh();
      }
      throw reason;
    }
  }, false, prepared);
});
setTempo.addEventListener('click', () => {
  if (!snapshot?.live?.canSetTempo) return;
  liveTempo.value = snapshot.live.setTempo === undefined ? '' : String(snapshot.live.setTempo);
  openPanel('tempo'); liveTempo.focus(); liveTempo.select();
});
tempoForm.addEventListener('submit', event => {
  event.preventDefault(); if (!snapshot || !tempoForm.reportValidity()) return;
  const bpm = liveTempo.valueAsNumber;
  void fileOperation(() => request('live_set_tempo', { draftId: snapshot!.draft.id, expectedRevision: snapshot!.workspace.document.revision, bpm }));
});
syncLocators.addEventListener('click', () => {
  if (snapshot) void fileOperation(() => request('live_sync_locators', { draftId: snapshot!.draft.id, expectedRevision: snapshot!.workspace.document.revision }));
});
reviewLive.addEventListener('click', () => { if (snapshot?.live?.preview) showReview(); });
linkLive.addEventListener('click', () => {
  if (!snapshot) return;
  if (snapshot.live?.linked || snapshot.live?.preview?.purpose === 'notes') { void request('live_off', { draftId: snapshot.draft.id }).catch(showError); return; }
  void workspace?.whenIdle().then(() => request('live_enable', { draftId: snapshot!.draft.id, expectedRevision: snapshot!.workspace.document.revision })).catch(showError);
});
syncLive.addEventListener('click', () => {
  if (syncLive.disabled || !snapshot?.live?.preview) return;
  const { token, revision, purpose } = snapshot.live.preview, draftId = snapshot.draft.id;
  void fileOperation(() => request(purpose === 'notes' ? 'live_confirm' : 'live_confirm_project', { draftId, expectedRevision: revision, token }));
});
keepOffline.addEventListener('click', () => {
  if (keepOffline.disabled || !snapshot?.live?.preview) return;
  const { token, revision, purpose } = snapshot.live.preview, draftId = snapshot.draft.id;
  const target = publishTarget;
  const cancel = () => purpose === 'notes' ? request('live_off', { draftId }) : request('live_cancel_project', { draftId, expectedRevision: revision, token });
  if (target?.reviewToken !== token) { void fileOperation(cancel); return; }
  void fileOperation(cancel, false, () => { delete target.reviewToken; }).then(() => {
    if (!target.reviewToken && ownsPublishTarget(target)) {
      loadPublishDestination(target);
      publishDestination.focus();
    }
  });
});
checkLive.addEventListener('click', () => { if (snapshot) void request('live_recheck', { draftId: snapshot.draft.id }).catch(showError); });

newButton.addEventListener('click', () => openPanel('new'));
for (const [item, mode] of [[extractMovement, 'extract'], [joinMovements, 'join']] as const) item.addEventListener('click', () => {
  const generation = panelGeneration;
  void workspace?.whenIdle().then(() => {
    if (generation === panelGeneration && !item.disabled) openPanel(mode);
  }).catch(showError);
});
openSaved.addEventListener('click', () => { openPanel('saved'); drafts.focus(); });
closeFilePanel.addEventListener('click', () => returnFromTemplates());
manageTemplatesButton.addEventListener('click',() => openPanel('templates'));
saveTemplateButton.addEventListener('click',() => openPanel('save-template'));
saveTemplateForm.addEventListener('submit',event => {
  event.preventDefault();
  const target = templateTarget, name = templateName.value.trim();
  if (!target || templateSave.disabled || !name || !saveTemplateForm.reportValidity()) return;
  const {id,draftId,expectedRevision} = target;
  void fileOperation(() => request('score_templates',{action:'save',id,draftId,expectedRevision,name})).then(() => {
    if (!panelMode) fileButton.focus();
  });
});
for (const [element, method] of [[publishButton, 'publish'], [favoriteButton, 'favorite']] as const) element.addEventListener('click', () => {
  void fileOperation(async () => {
    const current = snapshot!;
    const result = await request(method, { draftId: current.draft.id, expectedRevision: current.workspace.document.revision });
    if (result.favoriteId) favorite = { draftId: result.draft.id, revision: result.workspace.document.revision };
    updateControls();
  });
});
drafts.addEventListener('change', () => { const draftId = drafts.value; if (draftId !== snapshot?.draft.id) void fileOperation(() => request('open', { draftId })); });
reload.addEventListener('click', () => {
  if (snapshot?.saveState === 'unsaved' && !window.confirm(t('Discard unsaved changes and reload the saved score?'))) return;
  workspace?.cancelDraft();
  void fileOperation(() => request('reload', { draftId: snapshot!.draft.id }));
});
importButton.addEventListener('click', () => { appendTarget = undefined; closePanel(); upload.click(); });
appendButton.addEventListener('click', () => { if (snapshot) { appendTarget = { draftId: snapshot.draft.id, expectedRevision: snapshot.workspace.document.revision }; closePanel(); upload.click(); } });
upload.addEventListener('change', () => {
  const target = appendTarget; appendTarget = undefined;
  const file = upload.files?.[0]; upload.value = ''; if (!file) return;
  void fileOperation(async () => {
    if (file.size > 32 * 1024 * 1024) throw new Error(t('The score file exceeds the 32 MiB limit.'));
    const controller = new window.AbortController(); importController = controller;
    try {
      const response = await window.fetch(`/${target ? 'append' : 'import'}?token=${encodeURIComponent(configuration.token)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Score-Filename': encodeURIComponent(file.name), ...(target ? { 'X-Score-Draft': target.draftId, 'X-Score-Revision': String(target.expectedRevision) } : {}) }, body: file, signal: controller.signal,
      });
      const result = await response.json() as ScoreWindowSnapshot | { error: UiMessage; state?: ScoreWindowSnapshot };
      if ('error' in result) { if (result.state) apply(result.state); throw new Error(localization.format(result.error)); }
      if (!response.ok) throw new Error(t('The score could not be imported. Try again.'));
      apply(result);
    } finally { if (importController === controller) importController = undefined; }
  }, true);
});
retry.addEventListener('click', () => { void fileOperation(save); });
cancelExport.addEventListener('click', () => { exportController?.abort(); });
document.addEventListener('pointerdown', event => { if (!fileControl.contains(event.target as Node) && !liveMenu.element.contains(event.target as Node)) closePanel(); });
document.addEventListener('focusin', event => { if (!fileControl.contains(event.target as Node) && !liveMenu.element.contains(event.target as Node)) closePanel(); });
fileControl.addEventListener('keydown', event => {
  if (!panel.hidden && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closePanel(true); }
});
socket.addEventListener('open', () => { connected = true; updateControls(); void request('state').catch(showError); });
socket.addEventListener('message', event => {
  try {
    const reply = JSON.parse(String(event.data)) as { id?: string; result?: WindowReply; state?: ScoreWindowSnapshot; passagesChanged?: boolean; error?: UiMessage; trackRetry?: ScoreTrackRetryError['retry']; errorCode?: ScoreError['code'] };
    const waiter = reply.id ? pending.get(reply.id) : undefined;
    if (reply.passagesChanged === true) workspace?.invalidatePassages();
    if (reply.state) apply(reply.state);
    if (reply.result && typeof reply.result === 'object' && 'workspace' in reply.result && waiter && !reply.result.workspace.sourceId && waiter.method !== 'source_view' && waiter.method !== 'staff_tuning' && waiter.method !== 'staff_role' && waiter.method !== 'live_publish_slots' &&
      waiter.method !== 'clipboard_prepare' && waiter.method !== 'clipboard_inspect') apply(reply.result);
    if (waiter) {
      pending.delete(reply.id!);
      if (reply.error !== undefined) {
        const message = localization.format(reply.error);
        waiter.reject(reply.trackRetry ? new ScoreTrackRetryError(message, reply.trackRetry) : reply.errorCode ? new ScoreError(reply.errorCode,message) : new Error(message));
      }
      else if (reply.result) waiter.resolve(reply.result);
      else waiter.reject(new Error(t('The score could not be updated. Try again.')));
    }
  } catch (reason) { showError(reason); }
});
function disconnected() {
  connected = false; const reason = new Error(t('This score window has disconnected. Reopen the score editor.'));
  importController?.abort();
  for (const waiter of pending.values()) waiter.reject(reason); pending.clear();
  closePanel(); updateControls(); showError(reason);
}
socket.addEventListener('close', disconnected); socket.addEventListener('error', disconnected);
window.addEventListener('beforeunload', event => {
  if (snapshot?.saveState === 'unsaved' || mutations > 0 || fileMutation) { event.preventDefault(); event.returnValue = ''; }
});
window.addEventListener('pagehide', () => { closePanel(); fileMenu.dispose(); liveMenu.dispose(); exportController?.abort(); importController?.abort(); exportMenu.dispose(); workspace?.dispose(); socket.close(); });
browser.LiveSmithUI = { requestClose };
updateControls();
