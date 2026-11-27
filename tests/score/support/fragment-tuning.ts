import { importScoreDocument } from '../../../src/score/document.js';
import { projectFromLeaf } from '../../../src/score/project.js';
import { projectNotation } from '../../../src/score/project-notation.js';

/** A held D4 is cropped after the player raises the capo five frets. */
export function fragmentTuningProject() {
  const sourceId = 'guitar', localNoteId = 'held';
  const document = importScoreDocument(`<score-partwise xmlns:v="urn:vendor">
    <part-list><score-part id="P"><part-name>Guitar</part-name></score-part></part-list>
    <part id="P"><measure number="1"><attributes><divisions>1</divisions>
      <clef><sign>TAB</sign><line>5</line></clef><staff-details><staff-lines>6</staff-lines>
      <staff-tuning line="5"><tuning-step>B</tuning-step><tuning-octave>3</tuning-octave></staff-tuning>
      <staff-tuning line="4"><tuning-step>G</tuning-step><tuning-octave>3</tuning-octave></staff-tuning>
      </staff-details></attributes>
      <note id="held"><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice>
      <type>half</type><notations><technical><string>2</string><fret>3</fret></technical></notations></note>
      <backup><duration>1</duration></backup><attributes><staff-details><capo>5</capo></staff-details></attributes>
    </measure></part></score-partwise>`);
  const owner = projectFromLeaf(document, { currentSourceId: sourceId });
  const excerpt = owner.occurrences[0]!;
  Object.assign(excerpt, { sourceStart: '1', sourceEnd: '2' });
  const displayId = projectNotation(owner).displayId(excerpt.id, localNoteId)!;
  return { owner, sourceId, localNoteId, displayId };
}
