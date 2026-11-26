import { Buffer } from 'node:buffer';
import { importScoreDocument } from '../../../../src/score/document.js';
import { writeScoreField } from '../../../../src/score/layout-xml.js';
import { appendScoreSource, scoreOwnerStructure, type ScoreProjectV3 } from '../../../../src/score/project.js';
import { projectNotation } from '../../../../src/score/project-notation.js';
import type { ScorePitchView } from '../../../../src/score/types.js';
import { parseMusicXml, SCORE_PROJECT_FIELD, serializeMusicXml } from '../../../../src/score/xml.js';

export const clarinetScore = `<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>B-flat Clarinet</part-name></score-part></part-list>
  <part id="P1"><measure number="1">
    <attributes><divisions>1</divisions><key><fifths>2</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time>
    <clef><sign>G</sign><line>2</line></clef><transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes>
    <note id="clarinet"><pitch><step>D</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type></note>
  </measure></part>
</score-partwise>`;

function boundaryScore(pitchView: ScorePitchView) {
  const concert = pitchView === 'concert';
  const transpose = concert
    ? '<for-part><part-transpose><diatonic>1</diatonic><chromatic>2</chromatic></part-transpose></for-part>'
    : '<transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose>';
  return importScoreDocument(`<score-partwise version="4.0">
    <work><work-title>Wind duet</work-title></work>${concert ? '<defaults><concert-score/></defaults>' : ''}
    <part-list><score-part id="Wind"><part-name>Wind</part-name></score-part></part-list>
    <part id="Wind"><measure number="1"><attributes><divisions>1</divisions>${transpose}</attributes>
    <note id="${pitchView}-limit"><pitch><step>C</step><octave>0</octave></pitch><duration>1</duration><type>quarter</type></note>
    </measure></part></score-partwise>`);
}

export function mixedPitchBoundaryProject() {
  return appendScoreSource(boundaryScore('written'), boundaryScore('concert'));
}

export function clarinetLayoutProject(): ScoreProjectV3 {
  const owner = appendScoreSource(importScoreDocument(clarinetScore), boundaryScore('concert'));
  const clarinet = scoreOwnerStructure(owner).parts[0]!;
  return { ...owner, layouts: [{ id: 'solo', name: 'Clarinet', partIds: [clarinet.id] }] };
}

export function historicalProjectFile(owner: ScoreProjectV3) {
  const historical = projectNotation(owner, 'stable', 'historical-pitch');
  const document = parseMusicXml(historical.view.xml, true);
  writeScoreField(document.documentElement!, SCORE_PROJECT_FIELD, JSON.stringify(owner));
  return Buffer.from(serializeMusicXml(document));
}
