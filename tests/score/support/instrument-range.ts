import { importScoreDocument } from '../../../src/score/document.js';
import type { InstrumentRange } from '../../../src/score/instrument-range.js';

export const boundaryRange: InstrumentRange = {playable:{low:{step:'B',octave:3,alter:-1},high:{step:'D',octave:4}}};

/** Concert spelling rounds the low chord tone onto B-flat; its native attack lies just below it. */
export function rangeBoundaryScore() {
  return importScoreDocument('<score-partwise version="4.0"><part-list><score-part id="P"><part-name>Wind</part-name></score-part></part-list>' +
    '<part id="P"><measure number="1"><attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time>' +
    '<clef><sign>G</sign><line>2</line></clef><transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes>' +
    '<note id="edge"><pitch><step>C</step><alter>-0.00000000000000001</alter><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>half</type></note>' +
    '<note id="peer"><chord/><pitch><step>E</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>half</type></note>' +
    '<backup><duration>1</duration></backup><attributes><transpose><diatonic>-4</diatonic><chromatic>-7</chromatic></transpose></attributes>' +
    '</measure></part></score-partwise>');
}
