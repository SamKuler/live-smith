import assert from 'node:assert/strict';
import test from 'node:test';
import { indexMusicXml } from '../../src/score/index.js';
import { parseMusicXml } from '../../src/score/xml.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { deriveTransformAnchorPitch, projectEventTransform } from '../../src/score/event-transform-preview.js';
import type { ScoreEventTransform } from '../../src/score/types.js';

function sample(diatonic: boolean) {
  const transpose = (value: number) => `<attributes><transpose>${diatonic ? `<diatonic>${value}</diatonic>` : ''}<chromatic>${value * 2}</chromatic></transpose></attributes>`;
  return importScoreDocument(`<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Source</part-name></score-part><score-part id="P2"><part-name>Target</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note id="lead"><rest/><duration>3</duration></note><note id="root"><pitch><step>C</step><alter>0.5</alter><octave>4</octave></pitch><duration>1</duration><tie type="start"/><notations><tied type="start"/></notations></note></measure><measure number="2">${transpose(1)}<note id="tail"><pitch><step>B</step><alter>-0.5</alter><octave>3</octave></pitch><duration>2</duration><tie type="stop"/><notations><tied type="stop"/></notations></note><note><rest/><duration>2</duration></note></measure></part><part id="P2"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>${transpose(-1)}<note><rest measure="yes"/><duration>4</duration></note></measure><measure number="2">${transpose(2)}<note><rest measure="yes"/><duration>4</duration></note></measure></part></score-partwise>`);
}

test('browser projection and writer share intermediate-anchor, transpose, microtone and interval semantics without mutating XML', async () => {
  for (const diatonic of [true, false]) for (const pitch of [undefined, { basis: 'sounding' as const, chromatic: 2.5, diatonic: 1 }, { basis: 'written' as const, chromatic: 1, diatonic: 0 }]) {
    const initial = sample(diatonic), xml = parseMusicXml(initial.xml), index = indexMusicXml(xml), before = initial.xml;
    const edit: ScoreEventTransform = { type: 'transform-events', mode: 'move', noteIds: ['tail'], anchorNoteId: 'tail', target: { partId: 'P2', measureIndex: 1, offset: '0' }, lanes: [{ from: { partId: 'P1', voice: '1', staff: 1 }, to: { partId: 'P2', voice: 'alto', staff: 1 } }], ...(pitch ? { pitch } : {}) };
    const projection = projectEventTransform(index, edit);
    const result = await (await createScoreEditor(initial)).apply([edit], 0), view = inspectScoreDocument(result.document);
    assert.equal(projection.anchor.sourceNoteId, 'tail'); assert.ok('measureIndex' in projection.anchor.position); assert.equal(projection.anchor.position.measureIndex, 1); assert.equal(projection.anchor.position.offset, '0');
    for (const projected of projection.notes) {
      const actual = view.notes.find(note => note.id === projected.sourceNoteId)!;
      assert.deepEqual(actual.pitch, projected.pitch); assert.equal(actual.midiPitch, projected.soundingPitch);
      assert.deepEqual([actual.partId, actual.voice, actual.staff], [projected.position.partId, projected.position.voice, projected.position.staff]);
    }
    assert.equal(initial.xml, before); assert.equal(xml.getElementById('tail')!.parentNode, index.measures.find(measure => measure.partId === 'P1' && measure.measureIndex === 1)!.element);
  }
});

for (const alter of [0.5, 0.10000000001]) test(`a requested continuation alteration ${alter} roundtrips through the root to the written result`, async () => {
  const initial = sample(true), index = indexMusicXml(parseMusicXml(initial.xml));
  const edit: ScoreEventTransform = { type: 'transform-events', mode: 'copy', noteIds: ['root', 'tail'], anchorNoteId: 'tail', target: { partId: 'P2', measureIndex: 1, offset: '1' }, lanes: [{ from: { partId: 'P1', voice: '1', staff: 1 }, to: { partId: 'P2', voice: '1', staff: 1 } }] };
  const desired = { step: 'F' as const, octave: 4, alter }, pitch = deriveTransformAnchorPitch(index, edit, desired);
  assert.ok(pitch); assert.deepEqual(projectEventTransform(index, { ...edit, pitch }).anchor.pitch, desired);
  const result = await (await createScoreEditor(initial)).apply([{ ...edit, pitch }], 0);
  assert.deepEqual(inspectScoreDocument(result.document).notes.find(note => note.id === result.selection[0])!.pitch, desired);
  assert.equal(inspectScoreDocument(result.document).notes.find(note => note.id === 'tail')!.pitch!.step, 'B');
});

test('missing diatonic transpose evidence returns no interval when the desired spelling cannot roundtrip', () => {
  const index = indexMusicXml(parseMusicXml(sample(false).xml));
  const edit: ScoreEventTransform = { type: 'transform-events', mode: 'move', noteIds: ['tail'], anchorNoteId: 'tail', target: { partId: 'P2', measureIndex: 1, offset: '0' }, lanes: [{ from: { partId: 'P1', voice: '1', staff: 1 }, to: { partId: 'P2', voice: '1', staff: 1 } }] };
  assert.equal(deriveTransformAnchorPitch(index, edit, { step: 'C', octave: 4, alter: 2.5 }), undefined);
  const preview = projectEventTransform(index, edit); assert.equal(preview.anchor.soundingPitch, index.notes.get('root')!.view.midiPitch);
});

test('projection retains shared positions until the writer creates the appended measures', async () => {
  const initial = importScoreDocument('<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note id="a"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration></note><note id="b"><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration></note><note><rest/><duration>2</duration></note></measure><measure number="2" implicit="yes"><note><rest/><duration>1</duration></note></measure></part></score-partwise>');
  const index = indexMusicXml(parseMusicXml(initial.xml)), edit: ScoreEventTransform = { type: 'transform-events', mode: 'copy', noteIds: ['a', 'b'], anchorNoteId: 'a', target: { partId: 'P1', measureIndex: 2, offset: '0' } };
  const projected = projectEventTransform(index, edit), result = await (await createScoreEditor(initial)).apply([edit], 0), view = inspectScoreDocument(result.document);
  assert.deepEqual(projected.notes.map(note => note.sharedAt), ['5','6']);
  assert.ok(projected.notes.every(note=>'kind' in note.position&&note.position.kind==='shared'));
  assert.deepEqual(view.notes.filter(note => result.selection.includes(note.id)).map(note => [note.measureIndex, Number(note.at) - Number(view.parts[0]!.measures[note.measureIndex]!.at)]), [[2, 0], [2, 1]]);
});
