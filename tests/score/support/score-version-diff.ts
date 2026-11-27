import { importScoreDocument } from '../../../src/score/document.js';
import { applyLeafScoreEdits } from '../../../src/score/leaf-transaction.js';
import { appendScoreSource } from '../../../src/score/project.js';

export function scoreVersionDiffLeafFixture() {
  const before = importScoreDocument(`<score-partwise version="4.0"><work><work-title>Trio</work-title></work>
    <part-list><score-part id="P1"><part-name>Flute</part-name></score-part></part-list>
    <part id="P1"><measure number="A"><attributes><divisions>3</divisions></attributes>
    <note id="melody"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice></note>
    </measure></part></score-partwise>`);
  const after = applyLeafScoreEdits(before, [{ type: 'set-pitch', noteId: 'melody', pitch: { step: 'D', octave: 4 } }]).document;
  return { before, after };
}

export function scoreVersionDiffProjectFixture() {
  const leaf = scoreVersionDiffLeafFixture();
  const before = appendScoreSource(leaf.before, leaf.before, { originals: { addition: 'duet' } });
  const after = appendScoreSource(before, leaf.after, { originals: { addition: 'trio' } });
  return { before, after };
}
