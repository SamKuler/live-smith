import Fraction from 'fraction.js';
import { uiMessage } from '../i18n/ui-message.js';
import type { IndexedScoreNote } from './index.js';
import { appendSoundTie, appendVisualTie, isEmptyScoreMark, isPlainSoundTie, TIE_EDGES, visualTies, type SoundTiePair } from './note-ties.js';
import { appendOrderedNoteChild } from './score-xml-structure.js';
import { assertCompleteSourceTies } from './ties.js';
import { ScoreError } from './types.js';
import { childElements } from './xml.js';

export function checkCueChange(peers: readonly IndexedScoreNote[], enabled: boolean) {
  const ordered = [...peers].sort((a, b) => new Fraction(a.view.at).compare(b.view.at));
  const failTie = ({ view }: IndexedScoreNote): never => {
    throw new ScoreError('invalid-edit', uiMessage('Part {part}, measure {measure}, note {note}: the imported tie cannot be mapped to cue playback.', {
      part: view.partId, measure: view.measureIndex + 1, note: view.id,
    }));
  };
  try { assertCompleteSourceTies(ordered); }
  catch (error) {
    if (!(error instanceof ScoreError)) throw error;
    failTie(ordered[0]!);
  }
  const mixed = peers.some(note => note.view.cue);
  for (const note of ordered) {
    const element = note.element, cues = childElements(element, 'cue');
    if (!enabled) for (const cue of cues) {
      if (cue.attributes.length || !isEmptyScoreMark(cue)) {
        throw new ScoreError('invalid-edit', uiMessage('Cue note {note} carries additional notation that must be edited in the original score.', { note: note.view.id }));
      }
    }
    const sound = childElements(element, 'tie'), visual = visualTies(element);
    if (sound.some(tie => !isPlainSoundTie(tie) || !TIE_EDGES.some(edge => edge === tie.getAttribute('type')))) failTie(note);
    for (const edge of TIE_EDGES) {
      const sounding = sound.filter(mark => mark.getAttribute('type') === edge);
      const written = visual.filter(mark => mark.getAttribute('type') === edge);
      if (sounding.length > 1 || written.length > 1 || enabled && !mixed && written.length && !sounding.length) failTie(note);
    }
  }
  return ordered;
}

/** Update the complete logical note, preserving notation and reversible sound boundaries. */
export function setCue(peers: readonly IndexedScoreNote[], enabled: boolean): SoundTiePair[] {
  if (peers.every(note => note.view.cue === enabled && (!enabled || !childElements(note.element, 'tie').length))) return [];
  const ordered = checkCueChange(peers, enabled);
  const changedSound = new Set<string>();
  for (const { element, view } of ordered) {
    if (enabled) {
      const written = visualTies(element);
      for (const tie of childElements(element, 'tie')) {
        const edge = tie.getAttribute('type') === 'start' ? 'start' : 'stop';
        if (!written.some(mark => mark.getAttribute('type') === edge)) appendVisualTie(element, edge);
        element.removeChild(tie);
      }
      if (!view.cue) appendOrderedNoteChild(element, 'cue');
    } else {
      if (view.cue) changedSound.add(view.id);
      for (const cue of childElements(element, 'cue')) element.removeChild(cue);
      const written = visualTies(element), sound = childElements(element, 'tie');
      for (const edge of TIE_EDGES) {
        if (written.some(mark => mark.getAttribute('type') === edge) && !sound.some(tie => tie.getAttribute('type') === edge)) {
          appendSoundTie(element, edge);
          changedSound.add(view.id);
        }
      }
    }
  }
  return ordered.slice(1).flatMap((stop, index): SoundTiePair[] => {
    const start = ordered[index]!;
    return changedSound.has(start.view.id) || changedSound.has(stop.view.id) ? [[start.view.id, stop.view.id]] : [];
  });
}
