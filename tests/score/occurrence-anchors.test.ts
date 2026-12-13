import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument } from '../../src/score/document.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { projectNotation } from '../../src/score/project-notation.js';
import { exportScoreOwnerXml, importPortableScore, projectFromLeaf, publishedScoreView, scoreLayoutReads, type ScoreProjectV3 } from '../../src/score/project.js';

function source(durations: number[], repeat = false) {
  const measures = durations.map((duration, i) =>
    '<measure number="' + (i + 1) + '">' + (i ? '' : '<attributes><divisions>1</divisions><time><senza-misura/></time></attributes>') +
    (repeat && i === 0 ? '<barline location="left"><repeat direction="forward"/></barline>' : '') +
    (duration ? '<note id="n' + i + '"><pitch><step>C</step><octave>4</octave></pitch><duration>' + duration + '</duration><voice>1</voice></note>' : '') +
    (repeat && i === 1 ? '<barline location="right"><repeat direction="backward"/></barline>' : '') + '</measure>').join('');
  return importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P">' +
    measures + '</part></score-partwise>');
}

function settings(partId: string, bars: number[]) {
  const refs = bars.map(measureIndex => ({ partId, measureIndex }));
  return { type: 'set-layout' as const, layout: {
    id: 'part', name: 'Part', partIds: [partId],
    breaks: refs.map(ref => ({ ...ref, kind: 'page' as const })),
    measureSpacing: refs.map((ref, i) => ({ ...ref, percent: 120 + i * 5 })),
    multiMeasureRests: { splitBefore: refs },
  } };
}

function assertPositions(project: ScoreProjectV3, measures: (number | undefined)[]) {
  const { positions } = scoreLayoutReads(project)[0]!;
  for (const collection of [positions.breaks, positions.measureSpacing!, positions.splitBefore]) {
    assert.deepEqual(collection.map(row => row.measureIndex), measures);
  }
}

test('splitting at coincident barlines preserves each physical bar and both sides of a review range', async () => {
  const owner = projectFromLeaf(source([4, 0, 0, 4, 4]), { currentSourceId: 'score' });
  const firstId = owner.occurrences[0]!.id, projection = projectNotation(owner), partId = projection.displayId(firstId, 'P')!;
  const editor = await createScoreOwnerEditor(owner);
  const point = (measureIndex: number, offset: string) => ({ partId, measureIndex, offset, staff: 1 });
  await editor.apply([settings(partId, [0, 1, 2, 3, 4])], 0);
  const before = (await editor.apply([
    { type: 'add-review-comment', text: 'Articulation', target: [{ kind: 'note', noteId: projection.displayId(firstId, 'n3')! }] },
    { type: 'add-review-comment', text: 'Count in', target: [{ kind: 'point', position: point(4, '1/2') }] },
    { type: 'add-review-comment', text: 'Pedal', target: [{ kind: 'range', start: point(0, '3'), end: point(3, '2') }] },
  ], 1)).document;
  const split = (await editor.apply([{ type: 'split-occurrence', occurrenceId: firstId, at: '4' }], 2)).document;
  assert.equal(split.version, 3);
  const secondId = split.occurrences[1]!.id;
  assertPositions(split, [0, 1, 2, 3, 4]);
  assert.deepEqual(split.layouts![0]!.measureSpacing!.slice(1, 3).map(row => row.target.zero), [{ ordinal: 0, count: 2 }, { ordinal: 1, count: 2 }]);
  assert.deepEqual(split.reviewComments!.map(c => c.anchors.map(a => a.occurrenceId)), [[secondId], [secondId], [firstId, secondId]]);
  const comments = publishedScoreView(split).reviewCommentViews!;
  assert.deepEqual(comments.find(c => c.text === 'Articulation')!.markers.map(m => m.position), [point(3, '0')]);
  assert.deepEqual(comments.find(c => c.text === 'Count in')!.markers.map(m => m.position), [point(4, '1/2')]);
  assert.deepEqual(comments.find(c => c.text === 'Pedal')!.markers.map(m => [m.position, m.end]),
    [[point(0, '3'), point(2, '0')], [point(1, '0'), point(3, '2')]]);
  const reopened = importPortableScore(importScoreDocument(exportScoreOwnerXml(split)));
  assert.deepEqual(reopened.reviewComments, split.reviewComments);
  assert.deepEqual(reopened.layouts, split.layouts);
  const joined = (await editor.apply([{ type: 'join-occurrences', firstId, secondId }], 3)).document;
  assert.deepEqual(joined.reviewComments, before.reviewComments);
  assert.deepEqual(joined.layouts, before.layouts);
});

test('a linked range copy rebases outer visits and keeps layout rows only for the selected half-open interval', async () => {
  const owner = projectFromLeaf(source([2, 2]), { currentSourceId: 'music', placement: { at: 0, shift: 1 },
    playback: { current: { sourceStart: '0', sourceEnd: '4', playLength: '12', repeatFrom: '0' } } });
  const firstId = owner.occurrences[0]!.id, projection = projectNotation(owner), partId = projection.displayId(firstId, 'P')!;
  const editor = await createScoreOwnerEditor(owner);
  await editor.apply([settings(partId, [0, 1, 3, 4, 5, 6])], 0);
  const original = (await editor.apply([{ type: 'add-review-comment', text: 'Finger', target: [
    { kind: 'note', noteId: projection.displayId(firstId, 'n0')! },
  ] }], 1)).document;
  const copy = (await editor.apply([{ type: 'copy-project-range', start: '7', end: '11', at: '13' }], 2)).document;
  assert.equal(copy.version, 3);
  assert.deepEqual(copy.reviewComments, original.reviewComments);
  assert.equal(publishedScoreView(copy).reviewCommentViews![0]!.markers.length, 3);
  const copyId = copy.occurrences[1]!.id;
  const selected = copy.layouts![0]!.measureSpacing!.filter(({ target }) => 'occurrenceId' in target && target.occurrenceId === copyId);
  assert.deepEqual(selected.map(({ target, percent }) => [target.at, 'visit' in target ? target.visit : undefined, percent]),
    [['2', undefined, 135], ['0', 1, 140]]);
  assertPositions(copy, [0, 1, 3, 4, 5, 6, 7, 8]);
});

test('written repeat passes keep their own page and spacing across a split, even with an interior hidden line', async () => {
  const owner = projectFromLeaf(source([2, 2, 2], true), { currentSourceId: 'music',
    playback: { current: { sourceStart: '0', sourceEnd: '10' } } });
  const firstId = owner.occurrences[0]!.id, partId = projectNotation(owner).displayId(firstId, 'P')!;
  const editor = await createScoreOwnerEditor(owner);
  await editor.apply([settings(partId, [0, 2, 3, 4])], 0);
  const metered = (await editor.apply([{ type: 'set-project-meter', at: '0', groups: [{ beats: 4, beatType: 4 }] }], 1)).document;
  assert.equal(metered.version, 3);
  assertPositions(metered, [0, 1, undefined, 2]);
  const split = (await editor.apply([{ type: 'split-occurrence', occurrenceId: firstId, at: '4' }], 2)).document;
  assert.equal(split.version, 3);
  assertPositions(split, [0, 1, undefined, 2]);
  const restored = (await editor.apply([{ type: 'remove-project-timing', eventId: metered.timing!.meter![0]!.id }], 3)).document;
  assert.equal(restored.version, 3);
  assertPositions(restored, [0, 2, 3, 4]);
  assert.deepEqual(restored.layouts![0]!.measureSpacing!.map(({ target }) => 'writtenPass' in target ? target.writtenPass : 0), [0, 1, 1, 0]);
});

test('a cropped note keeps just the placement containing its marked offset, then follows the joined member', async () => {
  const owner = projectFromLeaf(source([4, 4]), { currentSourceId: 'music', playback: { current: { sourceStart: '1', sourceEnd: '8' } } });
  const firstId = owner.occurrences[0]!.id, noteId = projectNotation(owner).displayId(firstId, 'n0')!;
  const editor = await createScoreOwnerEditor(owner);
  await editor.apply([{ type: 'add-review-comment', text: 'Slur', target: [{ kind: 'note', noteId }] }], 0);
  const split = (await editor.apply([{ type: 'split-occurrence', occurrenceId: firstId, at: '1/2' }], 1)).document;
  assert.equal(split.version, 3);
  assert.deepEqual(split.reviewComments![0]!.anchors.map(a => [a.occurrenceId, a.kind === 'note' && a.offset]), [[firstId, '1']]);
  assert.equal(publishedScoreView(split).reviewCommentViews![0]!.markers.length, 1);
  const joined = (await editor.apply([{ type: 'join-occurrences', firstId, secondId: split.occurrences[1]!.id }], 2)).document;
  assert.deepEqual(publishedScoreView(joined).reviewCommentViews![0]!.markers.map(m => m.noteId), [noteId]);
});

test('a placement-specific comment cannot silently become a comment on both visits of a new loop', async () => {
  const owner = projectFromLeaf(source([4]), { currentSourceId: 'music', playback: { current: { sourceStart: '0', sourceEnd: '4' } } });
  const firstId = owner.occurrences[0]!.id, secondId = 'again';
  owner.occurrences.push({ id: secondId, sourceId: 'music', laneId: firstId, at: '4', sourceStart: '0', sourceEnd: '4' });
  const editor = await createScoreOwnerEditor(owner), noteId = projectNotation(owner).displayId(secondId, 'n0')!;
  const before = (await editor.apply([{ type: 'add-review-comment', text: 'Second visit', target: [{ kind: 'note', noteId }] }], 0)).document;
  await assert.rejects(editor.apply([{ type: 'join-occurrences', firstId, secondId }], 1), { code: 'invalid-edit' });
  assert.deepEqual(editor.snapshot(), before);
  assert.deepEqual(publishedScoreView(before).reviewCommentViews![0]!.markers.map(m => m.noteId), [noteId]);
});

test('a split loop distributes one review to its matching visits and restores its single anchor on join', async () => {
  const owner = projectFromLeaf(source([2, 2]), { currentSourceId: 'music',
    playback: { current: { sourceStart: '0', sourceEnd: '4', repeatFrom: '0', playLength: '10' } } });
  const firstId = owner.occurrences[0]!.id, projection = projectNotation(owner), partId = projection.displayId(firstId, 'P')!;
  const editor = await createScoreOwnerEditor(owner);
  await editor.apply([settings(partId, [0, 1, 2, 3, 4])], 0);
  const before = (await editor.apply([{ type: 'add-review-comment', text: 'Every attack', target: [
    { kind: 'note', noteId: projection.displayId(firstId, 'n0')! },
  ] }], 1)).document;
  const split = (await editor.apply([{ type: 'split-occurrence', occurrenceId: firstId, at: '6' }], 2)).document;
  assert.equal(split.version, 3);
  const secondId = split.occurrences[1]!.id;
  assertPositions(split, [0, 1, 2, 3, 4]);
  assert.deepEqual(split.reviewComments![0]!.anchors.map(a => a.occurrenceId), [firstId, secondId]);
  assert.deepEqual(publishedScoreView(split).reviewCommentViews![0]!.markers.map(m => m.position.measureIndex), [0, 2, 4]);
  const joined = (await editor.apply([{ type: 'join-occurrences', firstId, secondId }], 3)).document;
  assert.deepEqual(joined.reviewComments, before.reviewComments);
  assert.deepEqual(joined.layouts, before.layouts);
});

test('overlapping dormant and active layout rows cannot discard a distinct spacing on join', async () => {
  const owner = projectFromLeaf(source([4, 4]), { currentSourceId: 'music' });
  const firstId = owner.occurrences[0]!.id, secondId = 'right', partId = projectNotation(owner).displayId(firstId, 'P')!;
  const editor = await createScoreOwnerEditor(owner);
  await editor.apply([settings(partId, [1])], 0);
  await editor.apply([{ type: 'set-occurrence-window', occurrenceId: firstId, sourceStart: '0', sourceEnd: '4' }], 1);
  const dormant = editor.snapshot();
  assert.equal(dormant.version, 3);
  assertPositions(dormant, [undefined]);
  dormant.occurrences.push({ id: secondId, sourceId: 'music', laneId: firstId, at: '4', sourceStart: '4', sourceEnd: '8' });
  const target = dormant.layouts![0]!.measureSpacing![0]!.target;
  assert.equal(target.kind, 'occurrence');
  dormant.layouts![0]!.measureSpacing!.push({ target: { ...target, occurrenceId: secondId }, percent: 160 });
  const reopened = await createScoreOwnerEditor(dormant);
  await assert.rejects(reopened.apply([{ type: 'join-occurrences', firstId, secondId }], 2), { code: 'invalid-edit' });
  assert.deepEqual(reopened.snapshot().layouts, dormant.layouts);
});

test('terminal zero-time measures finish the selected visit across a split and linked copy', async () => {
  const owner = projectFromLeaf(source([4, 4, 0, 0]), { currentSourceId: 'music' });
  const firstId = owner.occurrences[0]!.id, partId = projectNotation(owner).displayId(firstId, 'P')!;
  const editor = await createScoreOwnerEditor(owner);
  await editor.apply([settings(partId, [0, 1, 2, 3])], 0);
  const split = (await editor.apply([{ type: 'split-occurrence', occurrenceId: firstId, at: '4' }], 1)).document;
  assert.equal(split.version, 3);
  assert.deepEqual(split.layouts![0]!.measureSpacing!.slice(2).map(({ target }) => 'occurrenceId' in target && target.occurrenceId),
    [split.occurrences[1]!.id, split.occurrences[1]!.id]);
  assertPositions(split, [0, 1, 2, 3]);
  const copy = (await editor.apply([{ type: 'copy-project-range', start: '4', end: '8', at: '8' }], 2)).document;
  assert.equal(copy.version, 3);
  assertPositions(copy, [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(copy.layouts![0]!.measureSpacing!.map(r => r.percent), [120, 125, 130, 135, 125, 130, 135]);
});

test('loop visits that enter during a held note keep their markers after a split between attacks', async () => {
  const owner = projectFromLeaf(source([2, 2]), { currentSourceId: 'music',
    playback: { current: { sourceStart: '0', sourceEnd: '4', repeatFrom: '1', playLength: '21/2' } } });
  const firstId = owner.occurrences[0]!.id, noteId = projectNotation(owner).displayId(firstId, 'n0')!;
  const editor = await createScoreOwnerEditor(owner);
  const before = (await editor.apply([{ type: 'add-review-comment', text: 'Accent', target: [{ kind: 'note', noteId }] }], 0)).document;
  assert.equal(publishedScoreView(before).reviewCommentViews![0]!.markers.length, 4);
  await assert.rejects(editor.apply([{ type: 'split-occurrence', occurrenceId: firstId, at: '1' }], 1), { code: 'invalid-edit' });
  assert.deepEqual(editor.snapshot(), before);
  const split = (await editor.apply([{ type: 'split-occurrence', occurrenceId: firstId, at: '5/2' }], 1)).document;
  assert.equal(split.version, 3);
  assert.equal(publishedScoreView(split).reviewCommentViews![0]!.markers.length, 4);
  const joined = (await editor.apply([{ type: 'join-occurrences', firstId, secondId: split.occurrences[1]!.id }], 2)).document;
  assert.deepEqual(joined.reviewComments, before.reviewComments);
});

test('a later edit in the batch can clear a transient overlap involving a reviewed placement', async () => {
  const owner = projectFromLeaf(source([4]), { currentSourceId: 'music' }), firstId = owner.occurrences[0]!.id;
  owner.occurrences.push({ id: 'later', sourceId: 'music', laneId: firstId, at: '8' });
  const editor = await createScoreOwnerEditor(owner), noteId = projectNotation(owner).displayId(firstId, 'n0')!;
  await editor.apply([{ type: 'add-review-comment', text: 'Entrance', target: [{ kind: 'note', noteId }] }], 0);
  const result = (await editor.apply([
    { type: 'move-occurrence', occurrenceId: 'later', at: '0' },
    { type: 'split-occurrence', occurrenceId: firstId, at: '2' },
    { type: 'move-occurrence', occurrenceId: 'later', at: '8' },
  ], 1)).document;
  assert.equal(result.version, 3);
  assert.deepEqual(result.occurrences.map(o => o.at ?? '0'), ['0', '2', '8']);
  assert.deepEqual(publishedScoreView(result).reviewCommentViews![0]!.markers.map(m => m.position.measureIndex), [0]);
});

test('trailing layout marks become silent-window marks after a cut at the end of the music', async () => {
  const owner = projectFromLeaf(source([4]), { currentSourceId: 'music', playback: { current: { sourceStart: '0', sourceEnd: '12' } } });
  const firstId = owner.occurrences[0]!.id, partId = projectNotation(owner).displayId(firstId, 'P')!;
  const editor = await createScoreOwnerEditor(owner);
  await editor.apply([{ type: 'set-project-meter', at: '0', groups: [{ beats: 2, beatType: 4 }] }], 0);
  const before = (await editor.apply([settings(partId, [2, 4])], 1)).document;
  const split = (await editor.apply([{ type: 'split-occurrence', occurrenceId: firstId, at: '4' }], 2)).document;
  assert.equal(split.version, 3);
  assertPositions(split, [2, 4]);
  const secondId = split.occurrences[1]!.id;
  assert.deepEqual(split.layouts![0]!.breaks!.map(row => row.target), ['4', '8'].map(at => ({
    kind: 'visit-space', occurrenceId: secondId, role: 'silent', partId: 'P', at,
  })));
  const joined = (await editor.apply([{ type: 'join-occurrences', firstId, secondId }], 3)).document;
  assert.deepEqual(joined.layouts, before.layouts);
});

test('project meter lines in a short part follow its source wait while another part keeps playing', async () => {
  const document = importScoreDocument(source([2]).xml
    .replace('</part-list>', '<score-part id="Q"><part-name>Strings</part-name></score-part></part-list>')
    .replace('</score-partwise>', '<part id="Q"><measure number="1"><attributes><divisions>1</divisions><time><senza-misura/></time></attributes>' +
      '<forward><duration>4</duration></forward></measure><measure number="2"><forward><duration>4</duration></forward></measure></part></score-partwise>'));
  const owner = projectFromLeaf(document, { currentSourceId: 'music' });
  const firstId = owner.occurrences[0]!.id, partId = projectNotation(owner).displayId(firstId, 'P')!;
  const editor = await createScoreOwnerEditor(owner);
  await editor.apply([{ type: 'set-project-meter', at: '0', groups: [{ beats: 2, beatType: 4 }] }], 0);
  await editor.apply([settings(partId, [1, 2, 3])], 1);
  const split = (await editor.apply([{ type: 'split-occurrence', occurrenceId: firstId, at: '4' }], 2)).document;
  assert.equal(split.version, 3);
  assertPositions(split, [1, 2, 3]);
  assert.deepEqual(split.layouts![0]!.breaks!.map(row => row.target), ['2', '4', '6'].map((at, i) => ({
    kind: 'visit-space', occurrenceId: i ? split.occurrences[1]!.id : firstId, role: 'async', partId: 'P', at,
  })));
});
