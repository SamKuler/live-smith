import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMidi, writeMidi } from 'midi-file';
import { importClipScore } from '../../../src/score/clip-source.js';
import { importMidiScore } from '../../../src/score/midi.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../../src/score/editor.js';
import { inspectScoreDocument, importScoreDocument } from '../../../src/score/document.js';
import { exportScoreMidi } from '../../../src/score/midi-export.js';
import { scorePerformanceView } from '../../../src/score/performance-groups.js';
import { performanceNotes } from '../../../src/score/midi-performance.js';
import { appendScoreSource, exportScoreOwnerXml, importPortableScore } from '../../../src/score/project.js';
import { parseMusicXml, child } from '../../../src/score/xml.js';

async function fixtures() {
  const clip = await importClipScore(
    [
      { pitch: 60, startTime: 0.02, duration: 0.95, velocity: 87, releaseVelocity: 28, probability: 0.8 },
      { pitch: 60, startTime: 1.02, duration: 0.96, velocity: 73, releaseVelocity: 36 },
      { pitch: 65, startTime: 2, duration: 1, velocity: 68 },
    ],
    { title: 'Clip', grid: '1/16', sourceEndBeat: 4 }
  );
  const midi = await importMidiScore(
    Uint8Array.from(
      writeMidi({
        header: { format: 0, numTracks: 1, ticksPerBeat: 100 },
        tracks: [
          [
            { type: 'noteOn', deltaTime: 2, channel: 0, noteNumber: 60, velocity: 87 },
            { type: 'noteOff', deltaTime: 95, channel: 0, noteNumber: 60, velocity: 28 },
            { type: 'noteOn', deltaTime: 5, channel: 0, noteNumber: 60, velocity: 73 },
            { type: 'noteOff', deltaTime: 96, channel: 0, noteNumber: 60, velocity: 36 },
            { type: 'noteOn', deltaTime: 2, channel: 0, noteNumber: 65, velocity: 68 },
            { type: 'noteOff', deltaTime: 100, channel: 0, noteNumber: 65, velocity: 12 },
            { type: 'endOfTrack', deltaTime: 100 },
          ],
        ],
      })
    ),
    { title: 'MIDI', grid: '1/16' }
  );
  return [clip.document, midi.document];
}
test('ties join exact source endpoints, splitting creates an inherited attack while other sources and originals survive', async () => {
  for (const initial of await fixtures()) {
    const editor = await createScoreEditor(initial),
      original = scorePerformanceView(initial);
    const [a, b] = inspectScoreDocument(initial).notes.filter((n) => n.midiPitch === 60);
    const joined = await editor.apply(
      [{ type: 'insert-annotation', annotation: { kind: 'tie', startNoteId: a!.id, endNoteId: b!.id } }],
      0
    );
    const merged = scorePerformanceView(joined.document),
      group = merged.groups[0]!;
    const raw = original.groups[0]!;
    const firstId = original.bindings.find((binding) => binding.noteId === a!.id)!.source.sourceId;
    assert.deepEqual(
      merged.bindings.filter((binding) => [a!.id, b!.id].includes(binding.noteId)).map((b) => b.source.sourceId),
      [firstId, firstId]
    );
    if (group.kind === 'clip' && raw.kind === 'clip') {
      assert.equal(group.sources.length, 2);
      assert.deepEqual(group.sources[0], { ...raw.sources[0], duration: 1.96, releaseVelocity: 36 });
      assert.deepEqual(group.sources[1], raw.sources[2]);
    } else if (group.kind === 'midi' && raw.kind === 'midi') {
      const notes = performanceNotes(group.performance),
        old = performanceNotes(raw.performance);
      assert.equal(notes.length, 2);
      assert.deepEqual(
        [notes[0]!.id, notes[0]!.startTick, notes[0]!.endTick, notes[0]!.releaseVelocity],
        [old[0]!.id, 2, 198, 36]
      );
      assert.deepEqual(notes[1], old[2]);
    } else assert.fail();
    const split = await editor.apply(
      [{ type: 'delete-annotation', annotationId: joined.annotationSelection! }],
      joined.document.revision
    );
    const separated = scorePerformanceView(split.document);
    assert.equal(new Set(separated.bindings.map((b) => b.source.sourceId)).size, 3);
    const events = parseMidi(await exportScoreMidi(split.document))
      .tracks.flat()
      .filter((e) => e.type === 'noteOn' && e.noteNumber === 60);
    assert.equal(events.length, 2);
    assert.deepEqual((await editor.undo(split.document.revision)).xml, joined.document.xml);
    assert.deepEqual(scorePerformanceView(await editor.undo(editor.snapshot().revision)).groups, original.groups);
  }
});
test('graphic marks retain off-grid source records and exact MIDI output', async () => {
  for (const doc of await fixtures()) {
    const editor = await createScoreEditor(doc),
      [a, b] = inspectScoreDocument(doc).notes.filter((n) => n.midiPitch === 60);
    const result = await editor.apply(
      [
        {
          type: 'insert-annotation',
          annotation: { kind: 'note-mark', noteId: a!.id, mark: { type: 'bend', semitones: 1 } },
        },
        { type: 'insert-annotation', annotation: { kind: 'slide', startNoteId: a!.id, endNoteId: b!.id } },
      ],
      0
    );
    assert.deepEqual(scorePerformanceView(result.document).groups, scorePerformanceView(doc).groups);
    assert.deepEqual(await exportScoreMidi(result.document), await exportScoreMidi(doc));
  }
});
test('project aliases resolve marks and spans to one source and reject mismatched endpoint occurrences', async () => {
  const [doc] = await fixtures(),
    project = appendScoreSource(doc!, doc!);
  const first = project.occurrences[0]!;
  project.occurrences = [first, { ...first, id: 'other' }];
  const editor = await createScoreOwnerEditor(project),
    index = inspectScoreDocument(editor.documentView());
  const pairs = index.parts.map((p) => index.notes.filter((n) => n.partId === p.id && n.midiPitch === 60));
  const marks = await editor.apply(
    pairs.map(([a]) => ({
      type: 'insert-annotation',
      annotation: { kind: 'note-mark', noteId: a!.id, mark: { type: 'fingering', text: '1' } },
    })),
    0
  );
  const views = inspectScoreDocument(editor.documentView()).annotations.filter((v) => v.kind === 'note-mark');
  assert.equal(views.length, 2);
  await assert.rejects(
    editor.apply(
      views.map((v, i) => ({
        type: 'update-annotation',
        annotationId: v.id,
        change: { kind: 'note-mark', mark: { type: 'fingering', text: String(i + 2) } },
      })),
      marks.document.revision
    ),
    /same source item/
  );
  await assert.rejects(
    editor.apply(
      [
        {
          type: 'insert-annotation',
          annotation: { kind: 'slide', startNoteId: pairs[0]![0]!.id, endNoteId: pairs[1]![1]!.id },
        },
      ],
      marks.document.revision
    ),
    /same score occurrence/
  );
  assert.deepEqual(editor.snapshot(), marks.document);
  const span = await editor.apply(
    pairs.map(([a, b]) => ({
      type: 'insert-annotation',
      annotation: { kind: 'slide', startNoteId: a!.id, endNoteId: b!.id },
    })),
    marks.document.revision
  );
  assert.equal(inspectScoreDocument(editor.documentView()).annotations.filter((a) => a.kind === 'slide').length, 2);
  assert.deepEqual(importPortableScore(importScoreDocument(exportScoreOwnerXml(span.document))), {
    ...span.document,
    revision: 0,
  });
});
test('imported metadata survives same-type edits, unsupported values remain inspectable and mismatched staff direction endpoints reject atomically', async () => {
  const xml =
    '<score-partwise xmlns:v="urn:vendor"><part-list><score-part id="P"><part-name>Part</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><staves>2</staves></attributes><note id="a"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><notations><fermata v:x="y">foo</fermata><technical><fingering v:style="x">2<v:g/></fingering><v:payload/></technical></notations></note><note id="b"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><staff>2</staff></note></measure></part></score-partwise>';
  const editor = await createScoreEditor(importScoreDocument(xml)),
    marks = inspectScoreDocument(editor.snapshot()).annotations.filter((v) => v.kind === 'note-mark');
  assert.equal(marks[0]!.mark, null);
  assert.deepEqual(marks[0]!.editableFields, []);
  const update = await editor.apply(
    [
      {
        type: 'update-annotation',
        annotationId: marks[1]!.id,
        change: { kind: 'note-mark', noteId: 'b', mark: { type: 'fingering', text: '4' } },
      },
    ],
    0
  );
  const dom = parseMusicXml(update.document.xml),
    moved = dom.getElementById(marks[1]!.id)!;
  assert.equal(moved.getAttributeNS('urn:vendor', 'style'), 'x');
  assert.equal(moved.getElementsByTagNameNS('urn:vendor', 'g').length, 1);
  assert.equal(dom.getElementById('a')!.getElementsByTagNameNS('urn:vendor', 'payload').length, 1);
  const tie = await editor.apply(
    [{ type: 'insert-annotation', annotation: { kind: 'tie', startNoteId: 'a', endNoteId: 'b' } }],
    update.document.revision
  );
  assert.ok(child(parseMusicXml(tie.document.xml).getElementById('a')!, 'tie'));
  const start = { partId: 'P', measureIndex: 0, offset: '0', staff: 1, voice: '1' };
  await assert.rejects(
    editor.apply(
      [
        {
          type: 'insert-annotation',
          annotation: { kind: 'pedal', start, end: { ...start, offset: '1', staff: 2 }, placement: 'below', line: false },
        },
      ],
      tie.document.revision
    )
  );
  assert.deepEqual(editor.snapshot(), tie.document);
});
test('a grace note plays alongside the bound principal without changing the captured source', async () => {
  for (const initial of await fixtures()) {
    const editor = await createScoreEditor(initial),
      principal = inspectScoreDocument(initial).notes.find((n) => n.midiPitch === 60)!;
    const result = await editor.apply(
      [
        {
          type: 'insert-annotation',
          annotation: { kind: 'grace', noteId: principal.id, pitch: { step: 'D', octave: 4 }, style: 'acciaccatura' },
        },
      ],
      0
    );
    assert.deepEqual(scorePerformanceView(result.document).groups, scorePerformanceView(initial).groups);
    const midi = parseMidi(await exportScoreMidi(result.document));
    const played = midi.tracks.flatMap((track) => {
      let at = 0;
      return track.flatMap((e) => {
        at += e.deltaTime;
        return e.type === 'noteOn' ? [{ pitch: e.noteNumber, at: at / midi.header.ticksPerBeat! }] : [];
      });
    });
    assert.ok(played.find((n) => n.pitch === 62)!.at < played.find((n) => n.pitch === 60)!.at);
  }
});
