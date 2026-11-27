import type { ScoreArtifactDiffLocation } from '../../../app/score/artifact-diff.js';
import type { ScoreDocumentView } from '../../../score/types.js';
import { createScoreCanvas } from './canvas.js';
import { createMusicXmlScoreFile } from '../notation/export.js';
import { createScoreExportMenu, notationExportFormats, originalChoices, isOriginalChoice, originalChoiceId, originalChoiceLabel, type OriginalChoice } from '../notation/export-menu.js';
import { saveScoreFile } from '../notation/save-file.js';
import { scoreFileName, type ScoreFile } from '../../../score/export-contracts.js';
import { compressMusicXml } from '../../../score/mxl-export.js';

/** Saved versions use the editor's engraving surface with portable document exports. */
export function createSavedScorePreview(document: ScoreDocumentView, title: string, readOriginal?: (signal: AbortSignal, fileId?: string) => Promise<ScoreFile>, files?: import('../../../storage/score-drafts.js').ScoreOriginalFile[], portable?: (signal: AbortSignal) => Promise<ScoreFile>) {
  const t = (source: string) => window.LiveSmithI18n?.t(source) ?? source;
  const element = window.document.createElement('section'); element.className = 'artifact-score-preview';
  const heading = window.document.createElement('div'); heading.className = 'artifact-score-preview-heading';
  const label = window.document.createElement('h3'); label.className = 'artifact-preview-heading';
  const status = window.document.createElement('p'); status.className = 'field-hint'; status.hidden = true; status.setAttribute('role', 'alert');
  const canvas = createScoreCanvas();
  let current = document, name = title, disposed = false, generation = 0, exporting: AbortController | undefined;
  const back = window.document.createElement('button'); back.type = 'button'; back.className = 'secondary action-tooltip'; back.hidden = true;
  const locationStatus = window.document.createElement('p'); locationStatus.className = 'field-hint'; locationStatus.setAttribute('role', 'status'); locationStatus.hidden = true;
  let visit: { label: () => string; onReturn: () => void; measureOnly: boolean } | undefined;
  let savedScroll: { top: number; left: number } | undefined;
  back.addEventListener('click', () => visit?.onReturn());
  type Choice = typeof notationExportFormats[number] | OriginalChoice;
  const menu = createScoreExportMenu<Choice>([...notationExportFormats, ...originalChoices(files, !!readOriginal)], format => { void exportFile(format); }, format => originalChoiceLabel(files, format)); menu.element.hidden = false;
  heading.append(label, menu.element, back); element.append(heading, locationStatus, status, canvas.element);
  function error(reason: unknown) { status.hidden = false; status.textContent = reason instanceof Error ? reason.message : t('The score could not be updated. Try again.'); }
  async function exportFile(format: Choice) {
    if (disposed || visit || exporting) return;
    const controller = new window.AbortController(); exporting = controller; menu.update(true); status.hidden = true;
    try {
      let file: ScoreFile;
      if (isOriginalChoice(format)) file = await readOriginal!(controller.signal, originalChoiceId(format));
      else if ((format === 'musicxml' || format === 'mxl') && portable) {
        file = await portable(controller.signal);
        if (format === 'mxl') file = { name: scoreFileName(name, format), format, bytes: compressMusicXml(file.bytes) };
      } else file = await createMusicXmlScoreFile(current.xml, format, name, controller.signal);
      if (!disposed && !controller.signal.aborted) await saveScoreFile(file);
    } catch (reason) { if (!disposed && !controller.signal.aborted) error(reason); }
    finally { if (exporting === controller) exporting = undefined; if (!disposed) menu.update(Boolean(exporting)); }
  }
  function refreshLabels() {
    label.textContent = visit ? visit.label() : t('Score preview');
    back.hidden = !visit;
    if (visit) {
      back.textContent = t('Return to score preview'); back.dataset.tooltip = back.textContent;
    }
    locationStatus.hidden = !visit?.measureOnly;
    locationStatus.textContent = visit?.measureOnly ? t('Showing the measure. The notehead could not be identified.') : '';
    menu.update(Boolean(exporting)); menu.element.hidden = Boolean(visit);
  }
  function paintCurrent() {
    const ticket = ++generation;
    void canvas.update(current, []).then(() => {
      if (disposed || ticket !== generation) return;
      canvas.element.style.visibility = '';
      if (savedScroll) {
        canvas.element.scrollTop = savedScroll.top; canvas.element.scrollLeft = savedScroll.left; savedScroll = undefined;
      }
    }).catch(reason => { if (!disposed && ticket === generation) error(reason); });
  }
  function restoreCurrent() {
    if (!visit || disposed) return false;
    visit = undefined; status.hidden = true; canvas.element.style.visibility = 'hidden';
    refreshLabels(); paintCurrent(); return true;
  }
  function update(value: ScoreDocumentView, title: string) {
    const changed = current.xml !== value.xml || current.revision !== value.revision;
    if (changed) { exporting?.abort(); status.hidden = true; visit = undefined; savedScroll = undefined; }
    current = value; name = title; refreshLabels();
    if (visit) canvas.refreshAccessibleNames(); else paintCurrent();
  }
  async function showComparisonLocation(location: ScoreArtifactDiffLocation, label: () => string, onReturn: () => void) {
    if (disposed) return;
    savedScroll ??= { top: canvas.element.scrollTop, left: canvas.element.scrollLeft };
    visit = { label, onReturn, measureOnly: false }; canvas.element.style.visibility = 'hidden';
    exporting?.abort(); menu.close(); status.hidden = true; refreshLabels();
    const ticket = ++generation, note = location.note;
    const artifactId = location.side === 'before' ? location.baseArtifactRef : location.artifactRef;
    try {
      await canvas.update(location.document, [note.noteId], { viewId: JSON.stringify([artifactId, note.sourceId]) });
      if (disposed || ticket !== generation) return;
      await canvas.unfoldPosition!(note);
      if (disposed || ticket !== generation) return;
      visit.measureOnly = canvas.unresolvedNotes().some(unresolved => unresolved.id === note.noteId);
      refreshLabels(); canvas.element.style.visibility = ''; canvas.revealPosition!(note);
    } catch (reason) { if (!disposed && ticket === generation) error(reason); }
  }
  update(document, title);
  return { element, update, showComparisonLocation, restoreCurrent, refresh() { if (!disposed) update(current, name); },
    suspend() { exporting?.abort(); menu.close(); restoreCurrent(); },
    dispose() { disposed = true; ++generation; exporting?.abort(); menu.dispose(); canvas.dispose(); element.remove(); } };
}
