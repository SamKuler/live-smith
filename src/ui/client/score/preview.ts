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
  type Choice = typeof notationExportFormats[number] | OriginalChoice;
  const menu = createScoreExportMenu<Choice>([...notationExportFormats, ...originalChoices(files, !!readOriginal)], format => { void exportFile(format); }, format => originalChoiceLabel(files, format)); menu.element.hidden = false;
  heading.append(label, menu.element); element.append(heading, status, canvas.element);
  function error(reason: unknown) { status.hidden = false; status.textContent = reason instanceof Error ? reason.message : t('The score could not be updated. Try again.'); }
  async function exportFile(format: Choice) {
    if (disposed || exporting) return;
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
    finally { if (exporting === controller) exporting = undefined; if (!disposed) menu.update(false); }
  }
  function update(value: ScoreDocumentView, title: string) {
    const changed = current.xml !== value.xml || current.revision !== value.revision;
    if (changed) { exporting?.abort(); status.hidden = true; }
    current = value; name = title; label.textContent = t('Score preview'); menu.update(Boolean(exporting));
    const ticket = ++generation;
    void canvas.update(value, []).catch(reason => { if (!disposed && ticket === generation) error(reason); });
  }
  update(document, title);
  return { element, update, refresh() { if (!disposed) update(current, name); },
    suspend() { exporting?.abort(); menu.close(); },
    dispose() { disposed = true; ++generation; exporting?.abort(); menu.dispose(); canvas.dispose(); element.remove(); } };
}
