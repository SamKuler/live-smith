import type { IndexedScoreMeasure } from './index.js';
import { child, childElements, childText } from './xml.js';
import { uiMessage, type UiMessageDescriptor } from '../i18n/ui-message.js';

export function playbackLocation(measure: IndexedScoreMeasure) {
  const declaration = childElements(child(measure.element.ownerDocument!.documentElement!, 'part-list')!, 'score-part').find(part => part.getAttribute('id') === measure.partId);
  const name = declaration && childText(declaration, 'part-name');
  return { part: name ? `${name} (${measure.partId})` : measure.partId, measure: measure.element.getAttribute('number') ?? String(measure.measureIndex + 1) };
}
export function unsupportedPlayback(measure: IndexedScoreMeasure, instruction: UiMessageDescriptor) {
  return uiMessage('Part {part}, measure {measure}: MIDI export cannot render {instruction}. Export MusicXML to preserve the score.', { ...playbackLocation(measure), instruction });
}
export function soundInstruction(attribute: string): UiMessageDescriptor {
  const label: Record<string, string> = { dacapo: 'Da capo (D.C.)', dalsegno: 'Dal segno (D.S.)', tocoda: 'Coda', fine: 'Fine', segno: 'Segno', coda: 'Coda' };
  return label[attribute] ? uiMessage(label[attribute]!) : uiMessage('playback attribute {attribute}', { attribute });
}
