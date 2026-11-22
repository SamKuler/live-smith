import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMidi, writeMidi } from 'midi-file';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../../src/score/editor.js';
import { importMidiScore } from '../../../src/score/midi.js';
import { performanceNotes } from '../../../src/score/midi-performance.js';
import { exportScoreMidi } from '../../../src/score/midi-export.js';
import { scorePerformanceView } from '../../../src/score/performance-groups.js';
import type { ScoreProjectV3 } from '../../../src/score/project.js';
import { parseMusicXml } from '../../../src/score/xml.js';

const pitch = '<pitch><step>C</step><octave>4</octave></pitch>';
const note = (id: string, notations = '', instrument = '') =>
  `<note id="${id}">${pitch}<duration>1</duration>${instrument}<voice>1</voice><type>quarter</type>${notations}</note>`;
const score = (notes: string, instruments = '') =>
  importScoreDocument(
    `<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name>${instruments}</score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>${notes}</measure></part></score-partwise>`
  );
test('a split MIDI tie keeps the inherited port across intervening prefix changes and both exported attacks', async () => {
  const bytes = Uint8Array.from(
    writeMidi({
      header: { format: 0, numTracks: 1, ticksPerBeat: 100 },
      tracks: [
        [
          { type: 'portPrefix', port: 3, deltaTime: 0 },
          { type: 'noteOn', channel: 0, noteNumber: 60, velocity: 90, deltaTime: 0 },
          { type: 'portPrefix', port: 7, deltaTime: 100 },
          { type: 'portPrefix', port: 3, deltaTime: 380 },
          { type: 'noteOff', channel: 0, noteNumber: 60, velocity: 22, deltaTime: 20 },
          { type: 'endOfTrack', deltaTime: 0 },
        ],
      ],
    })
  );
  const doc = (await importMidiScore(bytes, { title: 'Ports', grid: '1/16' })).document,
    editor = await createScoreEditor(doc);
  const tie = inspectScoreDocument(doc).annotations.find((a) => a.kind === 'tie')!;
  const result = await editor.apply([{ type: 'delete-annotation', annotationId: tie.id }], 0);
  const group = scorePerformanceView(result.document).groups[0]!;
  assert.ok(group.kind === 'midi');
  assert.deepEqual(
    performanceNotes(group.performance).map((n) => [n.port, n.startTick, n.endTick]),
    [
      [3, 0, 400],
      [3, 400, 500],
    ]
  );
  const route = parseMidi(await exportScoreMidi(result.document)).tracks.flatMap((track) => {
    let port = 0;
    return track.flatMap((e) => {
      if (e.type === 'portPrefix') port = e.port;
      return e.type === 'noteOn' || e.type === 'noteOff' ? [port] : [];
    });
  });
  assert.deepEqual(route, [3, 3, 3, 3]);
});
test('ties compare the effective channels of declared instruments and timed instrument changes', async () => {
  const defs = (channel: number) =>
    `<score-instrument id="I1"><instrument-name>A</instrument-name></score-instrument><score-instrument id="I2"><instrument-name>B</instrument-name></score-instrument><midi-instrument id="I1"><midi-channel>1</midi-channel></midi-instrument><midi-instrument id="I2"><midi-channel>${channel}</midi-channel></midi-instrument>`;
  const tie = { type: 'insert-annotation' as const, annotation: { kind: 'tie' as const, startNoteId: 'a', endNoteId: 'b' } };
  const named = (id: string, instrument: string) => note(id, '', `<instrument id="${instrument}"/>`);
  const patch = '<sound><midi-instrument id="I1"><midi-channel>2</midi-channel></midi-instrument></sound>';
  for (const doc of [
    score(named('a', 'I1') + named('b', 'I2'), defs(2)),
    score(named('a', 'I1') + patch + named('b', 'I1'), defs(1)),
  ]) {
    const editor = await createScoreEditor(doc);
    await assert.rejects(editor.apply([tie], 0), /one MIDI port, channel and pitch/);
    assert.deepEqual(editor.snapshot(), doc);
    assert.equal(editor.canUndo, false);
  }
  const doc = score(named('a', 'I1') + named('b', 'I2'), defs(1)),
    editor = await createScoreEditor(doc);
  const result = await editor.apply([tie], 0);
  assert.equal(
    parseMidi(await exportScoreMidi(result.document))
      .tracks.flat()
      .filter((e) => e.type === 'noteOn').length,
    1
  );
});
test('changing navigation placement or target preserves the beat of independently attached tempo', async () => {
  const doc = score(
    '<direction><direction-type><segno/></direction-type><offset sound="no">1</offset><sound segno="A" tempo="88"/></direction>' +
      note('a') +
      note('b')
  );
  const editor = await createScoreEditor(doc),
    view = inspectScoreDocument(doc),
    id = view.annotations.find((a) => a.kind === 'navigation')!.id;
  const result = await editor.apply(
    [{ type: 'update-annotation', annotationId: id, change: { kind: 'navigation', placement: 'below', target: 'B' } }],
    0
  );
  assert.deepEqual(inspectScoreDocument(result.document).directions[0]!.sound, view.directions[0]!.sound);
  const tempos = (bytes: Uint8Array) =>
    parseMidi(bytes).tracks.flatMap((track) => {
      let tick = 0;
      return track.flatMap((e) => {
        tick += e.deltaTime;
        return e.type === 'setTempo' ? [[tick, e.microsecondsPerBeat]] : [];
      });
    });
  assert.deepEqual(tempos(await exportScoreMidi(result.document)), tempos(await exportScoreMidi(doc)));
});
test('grace deletion removes the entire slur and moving past the partner rejects without touching the source', async () => {
  const doc = score(
    '<note id="g"><grace/>' +
      pitch +
      '<voice>1</voice><type>eighth</type><notations><slur type="start"/></notations></note>' +
      note('a', '<notations><slur type="stop"/></notations>') +
      note('b')
  );
  const editor = await createScoreEditor(doc),
    id = inspectScoreDocument(doc).annotations.find((a) => a.kind === 'grace')!.id;
  await assert.rejects(
    editor.apply([{ type: 'update-annotation', annotationId: id, change: { kind: 'grace', noteId: 'b' } }], 0)
  );
  assert.deepEqual(editor.snapshot(), doc);
  const removed = await editor.apply([{ type: 'delete-annotation', annotationId: id }], 0);
  assert.deepEqual(inspectScoreDocument(removed.document).annotations, []);
  assert.equal((await editor.undo(removed.document.revision)).xml, doc.xml);
});
function crop(sourceStart = '1', sourceEnd = '3') {
  const doc = score(note('a') + note('b') + note('c') + note('d'));
  const project: ScoreProjectV3 = {
    format: 'score-project',
    version: 3,
    title: 'Crop',
    revision: 0,
    sources: [{ id: 'take', document: scorePerformanceView(doc), originalId: 'file' }],
    occurrences: [{ id: 'visit', sourceId: 'take', sourceStart, sourceEnd }],
  };
  return createScoreOwnerEditor(project);
}
test('span positions stay within the selected crop and every invalid endpoint is atomic', async () => {
  const editor = await crop(),
    before = editor.snapshot(),
    part = inspectScoreDocument(editor.documentView()).parts[0]!.id;
  const pos = (offset: string) => ({ partId: part, measureIndex: 0, offset, staff: 1, voice: '1' });
  for (const [start, end] of [
    ['-1', '1'],
    ['0', '2'],
    ['0', '3'],
  ]) {
    await assert.rejects(
      editor.apply(
        [
          {
            type: 'insert-annotation',
            annotation: {
              kind: 'octave-shift',
              start: pos(start!),
              end: pos(end!),
              shift: 'up',
              size: 8,
              placement: 'above',
            },
          },
        ],
        0
      ),
      /visible source measure/
    );
    assert.deepEqual(editor.snapshot(), before);
  }
});
test('cropped navigation remains selectable, editable and deletable without a second playback instruction', async () => {
  const editor = await crop(),
    part = inspectScoreDocument(editor.documentView()).parts[0]!.id;
  const pos = (offset: string) => ({ partId: part, measureIndex: 0, offset, staff: 1, voice: '1' });
  const added = await editor.apply(
    [
      {
        type: 'insert-annotation',
        annotation: { kind: 'navigation', position: pos('1'), placement: 'above', symbol: 'segno', target: 'A' },
      },
    ],
    0
  );
  const id = added.annotationSelection!;
  const active = () => inspectScoreDocument(editor.documentView()).annotations.find((a) => a.id === id);
  assert.equal(active()?.kind, 'navigation');
  const changed = await editor.apply(
    [{ type: 'update-annotation', annotationId: id, change: { kind: 'navigation', target: 'B?', position: pos('1/2') } }],
    added.document.revision
  );
  const mark = active();
  assert.ok(mark?.kind === 'navigation');
  assert.deepEqual([mark.target, mark.at], ['B?', '1/2']);
  assert.equal(
    Array.from(parseMusicXml(editor.documentView().xml).getElementsByTagName('sound')).some((s) => s.hasAttribute('segno')),
    false
  );
  assert.ok(changed.document.version === 3);
  assert.equal(
    Array.from(parseMusicXml(changed.document.sources[0]!.document.xml).getElementsByTagName('sound'))
      .find((s) => s.hasAttribute('segno'))
      ?.getAttribute('segno'),
    'B?'
  );
  await editor.apply([{ type: 'delete-annotation', annotationId: id }], changed.document.revision);
  assert.equal(active(), undefined);
  await editor.undo(editor.snapshot().revision);
  assert.equal(active()?.kind, 'navigation');
});

test('a repeat consumed by the unfolded visit requires editing the source and preserves the project revision', async () => {
  const editor = await crop('0', '4'),
    before = editor.snapshot(),
    partId = inspectScoreDocument(editor.documentView()).parts[0]!.id;
  await assert.rejects(
    editor.apply(
      [
        {
          type: 'insert-annotation',
          annotation: {
            kind: 'repeat',
            position: { partId, measureIndex: 0, location: 'right' },
            direction: 'backward',
            times: 2,
          },
        },
      ],
      0
    ),
    /Open the original score source/
  );
  assert.deepEqual(editor.snapshot(), before);
  assert.equal(editor.canUndo, false);
});

test('resubmitting the position of an imported navigation mark preserves its XML anchor and no-op revision', async () => {
  const doc = score(
    note('a') + '<direction><direction-type><segno/></direction-type><sound tempo="88" segno="A"/></direction>' + note('b')
  );
  const editor = await createScoreEditor(doc),
    mark = inspectScoreDocument(doc).annotations.find((a) => a.kind === 'navigation')!;
  const unchanged = await editor.apply(
    [
      {
        type: 'update-annotation',
        annotationId: mark.id,
        change: { kind: 'navigation', position: { ...mark.position, offset: '2/2' }, target: 'A' },
      },
    ],
    0
  );
  assert.deepEqual(unchanged.document, doc);
  assert.equal(editor.canUndo, false);
  const changed = await editor.apply(
    [
      {
        type: 'update-annotation',
        annotationId: mark.id,
        change: { kind: 'navigation', position: mark.position, target: 'B' },
      },
    ],
    0
  );
  const view = inspectScoreDocument(changed.document);
  assert.equal(view.directions[0]!.sound?.at, '1');
  assert.equal(view.directions[0]!.sound?.tempo, '88');
  assert.equal(parseMusicXml(changed.document.xml).getElementsByTagName('offset').length, 0);
  assert.deepEqual(
    view.annotations.filter((a) => a.kind === 'navigation').map((a) => a.target),
    ['B']
  );
});

test('tie admission follows played visits, sounding dynamics and exact performed endpoint timing', async () => {
  const attr = (id: string, attributes: string) => note(id).replace('<note ', `<note ${attributes} `);
  const tie = { type: 'insert-annotation' as const, annotation: { kind: 'tie' as const, startNoteId: 'a', endNoteId: 'b' } };
  for (const pair of [
    note('a') + attr('b', 'dynamics="0"'),
    note('a') + attr('b', 'time-only="2"'),
    attr('a', 'dynamics="0"') + note('b'),
    note('a') + '<sound dynamics="0"/>' + note('b'),
    attr('a', 'release="-0.1"') + note('b'),
  ]) {
    const doc = score(pair),
      editor = await createScoreEditor(doc);
    await exportScoreMidi(doc);
    await assert.rejects(editor.apply([tie], 0), /same playback visit/);
    assert.deepEqual(editor.snapshot(), doc);
    assert.equal(editor.canUndo, false);
  }
  const repeat = '<barline location="right"><repeat direction="backward" times="2"/></barline>';
  const pairedPass = score(attr('a', 'time-only="2"') + attr('b', 'time-only="2"') + repeat);
  for (const [doc, expected] of [
    [pairedPass, 1],
    [score(attr('a', 'dynamics="0"') + attr('b', 'dynamics="0"')), 0],
    [score(attr('a', 'release="-0.1"') + attr('b', 'attack="-0.1"')), 1],
  ] as const) {
    const editor = await createScoreEditor(doc),
      result = await editor.apply([tie], 0);
    const attacks = parseMidi(await exportScoreMidi(result.document))
      .tracks.flat()
      .filter((e) => e.type === 'noteOn');
    assert.equal(attacks.length, expected);
  }
});
