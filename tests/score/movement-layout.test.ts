import assert from 'node:assert/strict';
import test from 'node:test';
import Fraction from 'fraction.js';
import { importScoreDocument } from '../../src/score/document.js';
import { DEFAULT_SCORE_PAGE, printScoreLayout } from '../../src/score/layouts.js';
import { measureExcerptView } from '../../src/score/measure-excerpt.js';
import { joinMovementXml } from '../../src/score/movement-join.js';
import { extractMovementLayout, joinMovementLayout } from '../../src/score/movement-layout.js';
import { printedLayoutBreaks } from '../../src/score/layout-xml.js';
import { exportScoreOwnerXml, importPortableScore, scoreLayoutReads, scoreLayoutResolver, scoreLayoutView } from '../../src/score/project.js';
import { reviewProjection } from '../../src/score/review-comments.js';
import { snapshotScoreDocument } from '../../src/score/snapshot.js';
import type { ScoreDocument } from '../../src/score/types.js';
import { parseMusicXml } from '../../src/score/xml.js';

function music(partId = 'P', order = [1, 2]) {
  const measure = (i: number) => `<direction><direction-type><words id="w${i}">Solo</words></direction-type></direction>
    <note id="n${i}"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration></note>`;
  const score = importScoreDocument(`<score-partwise><part-list><score-part id="${partId}"><part-name>Keys</part-name></score-part></part-list>
    <part id="${partId}"><measure number="1"><attributes><divisions>3</divisions><time><senza-misura/></time></attributes>${measure(order[0]!)}</measure>
    <measure number="2"/><measure number="3"/><measure number="4">${measure(order[1]!)}</measure></part></score-partwise>`);
  const resolver = scoreLayoutResolver(score);
  const rows = [0, 1, 2, 3].map(measureIndex => ({ target: resolver.capture({ partId, measureIndex }) }));
  score.layouts = [
    { id: 'full-score', name: 'Score', page: DEFAULT_SCORE_PAGE, frontMatter: { cover: true },
      breaks: rows.map(row => ({ ...row, kind: 'page' })), multiMeasureRests: { splitBefore: rows },
      measureSpacing: rows.map((row, i) => ({ ...row, percent: 105 + 5 * i })) },
    { id: 'player', name: 'Player', partIds: [partId], partSelections: [{ partId, staves: [{ staff: 1 }] }],
      hiddenWords: [{ annotationId: 'w1' }, { annotationId: 'w2' }] },
  ];
  const { capture } = reviewProjection(score, score.xml);
  const point = (measureIndex: number, offset: string) => ({ partId, staff: 1, measureIndex, offset });
  score.reviewComments = [
    { id: 'notes', text: 'Timing', resolution: 'resolved', anchors: capture(order.map(i => ({ kind: 'note', noteId: 'n' + i }))) },
    { id: 'range', text: 'Legato', anchors: capture([{ kind: 'range', start: point(0, '1'), end: point(3, '1/3') }]) },
    { id: 'mark', text: 'Entry', anchors: capture([{ kind: 'point', position: point(2, '0') }]) },
  ];
  return snapshotScoreDocument(score);
}

function extract(score: ScoreDocument, first: number, last: number, partId = 'P') {
  const { xml } = measureExcerptView(score.xml, { first, last, partIds: [partId] });
  return snapshotScoreDocument({ ...importScoreDocument(xml), ...extractMovementLayout(score, xml, first, last) });
}

test('splitting through simultaneous bars crops each review range and keeps individual print anchors', () => {
  const score = music(), first = extract(score, 0, 1), second = extract(score, 2, 3);
  for (const [i, piece] of [first, second].entries()) {
    const layout = printScoreLayout(scoreLayoutReads(piece)[0]!);
    assert.deepEqual(layout.measureSpacing?.map(r => [r.measureIndex, r.percent]), [[0, 105 + 10 * i], [1, 110 + 10 * i]]);
    assert.deepEqual(layout.multiMeasureRests?.splitBefore.map(r => r.measureIndex), [0, 1]);
    assert.deepEqual(layout.breaks?.map(r => r.measureIndex), [0, 1]);
    assert.deepEqual(piece.layouts![1]!.hiddenWords, [{ annotationId: 'w' + (1 + i) }]);
    const reviews = reviewProjection(piece, piece.xml).list();
    const note = reviews.find(r => r.id === 'notes')!;
    assert.equal(note.resolution, 'resolved');
    assert.deepEqual(note.markers.map(m => m.noteId), ['n' + (1 + i)]);
    assert.equal(note.last.measureIndex, i);
    const range = reviews.find(r => r.id === 'range')!.markers[0]!;
    assert.deepEqual([range.position.offset, range.end?.offset], i ? ['0', '1/3'] : ['1', '0']);
    assert.equal(reviews.some(r => r.id === 'mark'), !!i);
    const reopened = importPortableScore(importScoreDocument(exportScoreOwnerXml(piece)));
    assert.deepEqual(reopened.layouts, piece.layouts);
    assert.deepEqual(reopened.reviewComments, piece.reviewComments);
  }
});

test('joining retains left sheets, remaps incoming part and XML identities and separates colliding reviews', () => {
  const score = music(), first = extract(score, 0, 1), incoming = extract(music('Q', [2, 1]), 2, 3, 'Q');
  incoming.layouts![0]!.page = { ...DEFAULT_SCORE_PAGE, paper: 'letter' };
  const { xml, partIds, ids } = joinMovementXml(first.xml, incoming.xml);
  const merged = snapshotScoreDocument({ ...importScoreDocument(xml), ...joinMovementLayout(first, incoming, xml,
    new Fraction(4, 3), partIds, ids) });
  assert.deepEqual(merged.layouts![0], score.layouts![0]);
  assert.equal(merged.layouts!.length, 2);
  assert.deepEqual(merged.layouts![1]!.partSelections, score.layouts![1]!.partSelections);
  assert.deepEqual(new Set(merged.layouts![1]!.hiddenWords!.map(w => w.annotationId)), new Set(['w1', ids.get('w1')]));
  const player = parseMusicXml(scoreLayoutView(merged, 'player').xml, true);
  assert.deepEqual(Array.from(player.getElementsByTagName('words'), w => w.textContent), ['', '']);
  const reviews = reviewProjection(merged, merged.xml).list();
  assert.equal(new Set(reviews.map(r => r.id)).size, 5);
  const notes = reviews.filter(r => r.resolution === 'resolved');
  assert.deepEqual(notes.map(r => [r.markers[0]!.noteId, r.last.partId, r.last.measureIndex]), [['n1', 'P', 0], [ids.get('n1'), 'P', 3]]);
  const splitAgain = extract(merged, 2, 3);
  const entry = reviewProjection(splitAgain, splitAgain.xml).list().find(r => r.id === 'mark')!;
  assert.deepEqual(entry.markers.map(m => m.position), [{ partId: 'P', staff: 1, measureIndex: 0, offset: '0' }]);
  const ranges = reviews.flatMap(r => r.markers.filter(m => m.end));
  assert.deepEqual(ranges.map(m => [m.position.measureIndex, m.end!.measureIndex, m.end!.offset]), [[0, 2, '0'], [1, 3, '1/3']]);
});

test('an explicit break list on either side keeps the movement opening and inherited breaks on the other side', () => {
  for (const explicitFirst of [true, false]) {
    const first = music(), second = music();
    const inherited = explicitFirst ? second : first;
    delete inherited.layouts![0]!.breaks;
    inherited.xml = inherited.xml.replace('<measure number="4">', '<measure number="4"><print new-system="yes"/>');
    const { xml, ids, partIds } = joinMovementXml(first.xml, second.xml);
    const score = snapshotScoreDocument({ ...importScoreDocument(xml), ...joinMovementLayout(first, second, xml,
      new Fraction(8, 3), partIds, ids) });
    const breaks = printedLayoutBreaks(parseMusicXml(scoreLayoutView(score).xml, true).documentElement!);
    assert.deepEqual(breaks.filter(r => r.kind === 'system').map(r => r.measureIndex), explicitFirst ? [4, 7] : [3]);
    assert.deepEqual(breaks.filter(r => r.kind === 'page').map(r => r.measureIndex), explicitFirst ? [0, 1, 2, 3] : [4, 5, 6, 7]);
  }
});

test('a layout for an occasional staff stays restricted to movements containing that staff', () => {
  const score = importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Keys</part-name></score-part></part-list>
    <part id="P"><measure number="1"><attributes><divisions>1</divisions><staves>2</staves></attributes>
    <note id="bass"><pitch><step>C</step><octave>2</octave></pitch><duration>4</duration><staff>2</staff></note></measure>
    <measure number="2"><attributes><staves>1</staves></attributes><forward><duration>4</duration></forward></measure></part></score-partwise>`);
  score.layouts = [{ id: 'bass', name: 'Bass', partSelections: [{ partId: 'P', staves: [{ staff: 2 }] }] }];
  const source = snapshotScoreDocument(score);
  assert.deepEqual(extract(source, 0, 0).layouts, source.layouts);
  assert.equal(extract(source, 1, 1).layouts, undefined);
});

test('an inside-measure anchor survives both operations and conflicting player scopes remain separate', () => {
  const score = music();
  const target = { kind: 'native' as const, partId: 'P', at: '5/3' };
  score.layouts![1]!.measureSpacing = [{ target, percent: 130 }];
  const first = extract(score, 0, 1), second = extract(score, 2, 3);
  assert.equal(first.layouts![1]!.measureSpacing, undefined);
  assert.equal(second.layouts![1]!.measureSpacing![0]!.target.at, '1/3');
  second.layouts![1]!.partSelections![0]!.staves[0]!.voices = ['1'];
  const { xml, partIds, ids } = joinMovementXml(first.xml, second.xml);
  const joined = snapshotScoreDocument({ ...importScoreDocument(xml), ...joinMovementLayout(first, second, xml,
    new Fraction(4, 3), partIds, ids) });
  assert.equal(joined.layouts!.length, 3);
  assert.deepEqual(joined.layouts![2]!.measureSpacing, score.layouts![1]!.measureSpacing);
  assert.equal(scoreLayoutReads(joined)[2]!.positions.measureSpacing![0]!.measureIndex, undefined);
  assert.deepEqual(joined.layouts![1]!.partSelections, first.layouts![1]!.partSelections);
  assert.deepEqual(joined.layouts![2]!.partSelections, second.layouts![1]!.partSelections);
});
