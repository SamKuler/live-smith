import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { indexMusicXml } from '../../src/score/index.js';
import type { ScoreDocument } from '../../src/score/types.js';
import { bookmarkTarget } from '../../src/score/xml-bookmarks.js';
import { child, childText, parseMusicXml } from '../../src/score/xml.js';

const score = (body: string) => importScoreDocument(`<score-partwise version="4.0" xmlns:x="urn:test"><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>12</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>${body}</measure></part></score-partwise>`);
const pitch = (id: string, step: string, octave: number, duration = 12, staff = 1, extra = '') =>
  `<note id="${id}"><pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>${duration}</duration><voice>1</voice><staff>${staff}</staff>${extra}</note>`;
const chord = (xml: string) => xml.replace('<pitch>', '<chord/><pitch>');
const rest = (id: string, staff: number, voice: string, duration: number, marks = '') =>
  `<note id="${id}"><rest${duration === 48 ? ' measure="yes"' : ''}/><duration>${duration}</duration><voice>${voice}</voice><staff>${staff}</staff>${marks}</note>`;
const backup = (duration: number) => `<backup><duration>${duration}</duration></backup>`;
const forward = (duration: number, lane = '') => `<forward><duration>${duration}</duration>${lane}</forward>`;
const split = { type: 'split-staves' as const, upperStaff: 1, lowerStaff: 2, splitPitch: 60 };
const lane = (doc: ScoreDocument, staff: number) => inspectScoreDocument(doc).notes.filter(n => n.staff === staff && !n.grace)
  .map(n => [n.voice, n.at, n.duration, n.kind === 'rest' ? 'rest' : n.id, n.chord]).sort();

test('one chord becomes two independent chords with the same voice, consuming only the covered part of a blank staff', async () => {
  const original = score(rest('before', 1, '1', 12) + pitch('bass', 'G', 2) + chord(pitch('tenor', 'B', 3, 6)) +
    chord(pitch('alto', 'C', 4)) + chord(pitch('top', 'F', 4, 6)) + rest('after', 1, '1', 24) +
    backup(48) + rest('blank', 2, '2', 48));
  const editor = await createScoreEditor(original);
  const result = await editor.apply([{ ...split, noteIds: ['alto'] }], 0);
  const xml = parseMusicXml(result.document.xml), index = indexMusicXml(xml);
  assert.deepEqual(lane(result.document, 1), [['1', '0', '1', 'rest', false], ['1', '1', '1', 'alto', false],
    ['1', '1', '1/2', 'top', true], ['1', '2', '2', 'rest', false]].sort());
  assert.deepEqual(lane(result.document, 2), [['1', '0', '1', 'rest', false], ['1', '1', '1', 'bass', false],
    ['1', '1', '1/2', 'tenor', true], ['1', '2', '2', 'rest', false]].sort());
  assert.equal(index.notes.get('top')!.chordLeaderId, 'alto');
  assert.equal(index.notes.get('tenor')!.chordLeaderId, 'bass');
  assert.equal(index.notes.get('blank')!.view.duration, '1');
  assert.equal(child(xml.getElementById('blank')!, 'rest')!.hasAttribute('measure'), false);
  for (const id of ['before', 'after']) assert.equal(index.notes.get(id)!.view.staff, 1);

  const merged = await editor.apply([{ type: 'merge-staves', noteIds: ['bass', 'top'], staff: 1 }], 1);
  const restored = indexMusicXml(parseMusicXml(merged.document.xml));
  assert.deepEqual(lane(merged.document, 2), [['1', '0', '4', 'rest', false]]);
  assert.equal(child(restored.notes.get('blank')!.element, 'rest')!.getAttribute('measure'), 'yes');
  assert.equal(restored.measures[0]!.span.toFraction(), '4');
  const leaders = new Set(['bass', 'tenor', 'alto', 'top'].map(id => restored.notes.get(id)!.chordLeaderId));
  assert.equal(leaders.size, 1);
});

test('a silent staff reuses individual rests outside the new attack and retires the covered rest', async () => {
  const original = score(forward(12) + pitch('bass', 'G', 2) + chord(pitch('top', 'F', 4)) + forward(24) + backup(48) +
    rest('first', 2, '2', 12) + rest('covered', 2, '2', 12) + rest('last', 2, '2', 24));
  const editor = await createScoreEditor(original);
  const result = await editor.apply([{ ...split, noteIds: ['bass'] }], 0);
  const lower = inspectScoreDocument(result.document).notes.filter(n => n.staff === 2);
  assert.deepEqual(lower.map(n => [n.at, n.duration, n.id, n.voice]).sort(),
    [['0', '1', 'first', '1'], ['1', '1', 'bass', '1'], ['2', '2', 'last', '1']]);
});

test('a grace, bookmark and lyric follow their head across staves and a marked rest stays at its written beat', async () => {
  const grace = '<note id="gr"><grace slash="yes"/><cue/><pitch><step>E</step><octave>3</octave></pitch><voice>1</voice><type>eighth</type></note>';
  const original = score(forward(12) + grace + '<bookmark id="anchor" element="pitch"/>' +
    pitch('bass', 'F', 3, 12, 1, '<lyric id="word"><text>La</text></lyric>') + chord(pitch('top', 'F', 4)) +
    rest('hold', 1, '1', 24, '<notations><fermata/></notations>') + '<x:mark ref="hold"/>');
  const editor = await createScoreEditor(original);
  const result = await editor.apply([{ ...split, noteIds: ['top'], lowerVoice: 'low' }], 0);
  const xml = parseMusicXml(result.document.xml), index = indexMusicXml(xml);
  assert.deepEqual(index.view.annotations.filter(a => a.kind === 'grace').map(a => [a.graceNoteId, a.noteId]), [['gr', 'bass']]);
  assert.deepEqual(['gr', 'bass'].map(id => {
    const n = index.notes.get(id)!.view;
    return [n.staff, n.voice, n.at];
  }), [[2, 'low', '1'], [2, 'low', '1']]);
  assert.equal(xml.getElementById('word')!.parentElement!.getAttribute('id'), 'bass');
  assert.equal(bookmarkTarget(xml.getElementById('anchor')!), child(index.notes.get('bass')!.element, 'pitch'));
  assert.deepEqual(lane(result.document, 2), [['low', '0', '1', 'rest', false], ['low', '1', '1', 'bass', false], ['low', '2', '2', 'rest', false]]);
  const merged = await editor.apply([{ type: 'merge-staves', staff: 2, voice: 'low', noteIds: ['top', 'bass'] }], 1);
  const empty = indexMusicXml(parseMusicXml(merged.document.xml));
  assert.deepEqual(lane(merged.document, 1), [['1', '0', '2', 'rest', false], ['1', '2', '2', 'rest', false]]);
  assert.equal(empty.notes.get('hold')!.view.at, '2');
  assert.ok(child(child(empty.notes.get('hold')!.element, 'notations')!, 'fermata'));
});

test('voiced forwards on the destination staff keep both uncovered intervals and the next bar remains in time', async () => {
  const original = score(forward(12) + pitch('bass', 'G', 3) + chord(pitch('top', 'E', 4)) + forward(24) + backup(48) +
    forward(48, '<voice>1</voice><staff>2</staff>') + '</measure><measure number="2">' + pitch('next', 'B', 4));
  const editor = await createScoreEditor(original);
  const result = await editor.apply([{ ...split, noteIds: ['top'] }], 0);
  const index = indexMusicXml(parseMusicXml(result.document.xml));
  const gaps = index.measures[0]!.entries.filter(e => e.node.localName === 'forward' && childText(e.node, 'voice') === '1');
  assert.deepEqual(gaps.map(e => [childText(e.node, 'staff'), e.before.toFraction(), e.after.toFraction()]), [['2', '0', '1'], ['2', '2', '4']]);
  assert.deepEqual(lane(result.document, 2), [['1', '1', '1', 'bass', false]]);
  assert.equal(index.notes.get('next')!.view.at, '4');
});

test('destination attacks, decorated rests and referenced rests reject the whole edit across measures', async () => {
  const duo = (id: string) => pitch(id, 'B', 3) + chord(pitch(id + '-top', 'F', 4));
  for (const [conflict, problem] of [[pitch('busy', 'D', 3, 24, 2), /occupying/],
    [rest('r', 2, '1', 24, '<notations><fermata/></notations>'), /attached MusicXML/],
    [rest('r', 2, '1', 24) + '<x:cue ref="r"/>', /attached MusicXML/]] as const) {
    const original = score(duo('first') + '</measure><measure number="2">' + forward(12) + duo('second') + backup(24) + conflict);
    const editor = await createScoreEditor(original);
    await assert.rejects(editor.apply([{ ...split, noteIds: ['first', 'second'] }], 0), problem);
    assert.deepEqual(editor.snapshot(), original);
    assert.equal(editor.canUndo, false);
  }
});
