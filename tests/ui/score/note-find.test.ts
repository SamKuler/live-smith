import assert from 'node:assert/strict';
import test from 'node:test';
import Fraction from 'fraction.js';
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

test('real pitch range uses timed staff transposition and pitch values independent of octave lines and drum keys', () => {
  const note = (id: string, content: string, staff = 1, beforePitch = '') =>
    `<note id="${id}">${beforePitch}${content}<duration>1</duration><type>quarter</type><staff>${staff}</staff></note>`;
  const document = importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Mixed</part-name>
    <score-instrument id="DRUM"><instrument-name>Drum</instrument-name></score-instrument>
    <midi-instrument id="DRUM"><midi-channel>10</midi-channel><midi-unpitched>61</midi-unpitched></midi-instrument>
    </score-part></part-list><part id="P"><measure number="1">
    <attributes><divisions>1</divisions><staves>2</staves><transpose><chromatic>-2</chromatic></transpose>
    <transpose number="2"><chromatic>0</chromatic><octave-change>-1</octave-change></transpose></attributes>
    <direction><direction-type><octave-shift type="down" size="8"/></direction-type><staff>1</staff></direction>
    ${note('earlier', pitch('D'))}
    <attributes><transpose number="1"><chromatic>0</chromatic></transpose></attributes>
    ${note('later', pitch('D'))}
    ${note('microtone', pitch('C', 4, 0.5), 1, '<cue/>')}
    ${note('beyond', pitch('C', 4, 0.500000001))}
    <direction><direction-type><octave-shift type="stop" size="8"/></direction-type><staff>1</staff></direction>
    <backup><duration>4</duration></backup>
    ${note('lower-staff', pitch('C', 5), 2)}
    ${note('drum', '<unpitched><display-step>C</display-step><display-octave>4</display-octave></unpitched><instrument id="DRUM"/>', 2)}
    ${note('rest', '<rest/>', 2)}
    </measure></part></score-partwise>`);
  const index = indexScoreView(document);
  const entries = indexScoreNoteFind(index);
  const ids = (criteria: ScoreNoteFindCriteria) => matchScoreNotes(entries, criteria).map(entry => entry.note.id);
  assert.equal(index.notes.get('drum')!.view.percussion?.instrumentId, 'DRUM');
  assert.deepEqual(ids({ soundingRange: { minimum: new Fraction(60), maximum: new Fraction('60.5') } }), ['earlier', 'microtone', 'lower-staff']);
  assert.deepEqual(ids({ soundingRange: { minimum: new Fraction(62) } }), ['later']);
  assert.deepEqual(ids({ soundingRange: { maximum: new Fraction(60) }, staff: 2 }), ['lower-staff']);
  assert.deepEqual(ids({ kind: 'note', staff: 2 }), ['lower-staff', 'drum']);
  assert.deepEqual(ids({ kind: 'rest', staff: 2 }), ['rest']);
});
