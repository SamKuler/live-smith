import assert from 'node:assert/strict';
import test from 'node:test';
import { indexScoreView, importScoreDocument } from '../../../src/score/document.js';
import { indexScoreNoteFind, matchScoreNotes, type ScoreNoteFindCriteria } from '../../../src/ui/client/score/note-find.js';

const pitch = (step: string, octave = 4, alter?: number) =>
  `<pitch><step>${step}</step>${alter === undefined ? '' : `<alter>${alter}</alter>`}<octave>${octave}</octave></pitch>`;

function indexed() {
  const note = (id: string, content: string, duration: number, voice: string, staff: number, marks = '') =>
    `<note id="${id}">${content}${duration ? `<duration>${duration}</duration>` : ''}<voice>${voice}</voice>${marks}<staff>${staff}</staff></note>`;
  return indexScoreView(importScoreDocument(`<score-partwise><part-list>
    <score-part id="P1"><part-name>First</part-name></score-part><score-part id="P2"><part-name>Second</part-name></score-part>
    </part-list><part id="P1"><measure number="7">
    <attributes><divisions>6</divisions><staves>2</staves><transpose><chromatic>-2</chromatic></transpose></attributes>
    <direction><direction-type><octave-shift type="down" size="8"/></direction-type><staff>1</staff></direction>
    <forward><duration>6</duration></forward>
    ${note('late', pitch('F', 5, 1), 9, 'upper', 1, '<type>quarter</type><dot/>')}
    <backup><duration>15</duration></backup>
    ${note('first', pitch('G', 5, -1), 2, 'other', 1, '<type>eighth</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>')}
    ${note('grace', '<grace/>'+pitch('D', 5), 0, 'other', 1, '<type>eighth</type>')}
    ${note('unpitched', '<unpitched><display-step>C</display-step><display-octave>4</display-octave></unpitched>', 4, 'other', 1)}
    ${note('head', pitch('C', 5), 12, 'other', 1, '<type>half</type><notations><tied type="start"/></notations>')}
    <backup><duration>18</duration></backup>
    ${note('bar', '<rest measure="yes"/>', 18, 'lower', 2)}
    </measure><measure number="7">
    ${note('tail', pitch('C', 5), 3, 'other', 1, '<type>eighth</type><notations><tied type="stop"/></notations>')}
    <direction><direction-type><octave-shift type="stop" size="8"/></direction-type><staff>1</staff></direction>
    </measure></part><part id="P2"><measure number="1">
    ${note('rest', '<rest/>', 1, '1', 1, '<type>quarter</type>')}
    </measure></part></score-partwise>`));
}

test('note find traverses whole staves using exact onset and stable order', () => {
  const entries = indexScoreNoteFind(indexed());
  assert.deepEqual(entries.map(entry => entry.note.id), ['first','grace','unpitched','late','head','tail','bar','rest']);
  assert.deepEqual(entries.map(entry => entry.position.offset), ['0','1/3','1/3','1','1','0','0','0']);
});

test('note find compares engraving pitch and duration of individual written fragments', () => {
  const entries = indexScoreNoteFind(indexed());
  const ids = (criteria: ScoreNoteFindCriteria) => matchScoreNotes(entries, criteria).map(entry => entry.note.id);
  assert.deepEqual(ids({ pitch: JSON.stringify(['F',1,4]), dots: 1, value: 'quarter' }), ['late']);
  assert.deepEqual(ids({ pitch: JSON.stringify(['G',-1,4]), value: 'eighth', dots: 0 }), ['first']);
  assert.deepEqual(ids({ pitch: JSON.stringify(['F',1,5]) }), []);
  assert.deepEqual(ids({ value: 'half' }), ['head']);
  assert.deepEqual(ids({ value: 'eighth' }), ['first','grace','tail']);
  assert.deepEqual(ids({ kind: 'rest', partId: 'P1', staff: 2, voice: 'lower', value: 'bar-rest' }), ['bar']);
  assert.deepEqual(ids({ kind: 'rest', value: 'quarter', dots: 0 }), ['rest']);
  assert.deepEqual(ids({ kind: 'note', partId: 'P1', voice: 'other' }), ['first','grace','unpitched','head','tail']);
  assert.deepEqual(ids({ kind: 'rest', pitch: JSON.stringify(['F',1,4]) }), []);
});
