import assert from 'node:assert/strict';
import test from 'node:test';
import { importClipScore } from '../../src/score/clip-source.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { inspectScoreDocument, importScoreDocument } from '../../src/score/document.js';
import { parseMusicXml } from '../../src/score/xml.js';

const source = (parts = ['P']) =>
  importScoreDocument(
    `<score-partwise xmlns:v="urn:v"><part-list>${parts.map((id) => `<score-part id="${id}"><part-name>${id}</part-name></score-part>`).join('')}</part-list>${parts.map((id) => `<part id="${id}"><measure number="1"><attributes><time id="${id}-time"><beats>4</beats><beat-type>4</beat-type><v:custom/></time></attributes><note id="${id}-n"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration></note></measure><measure number="2"><note id="${id}-m"><pitch><step>D</step><octave>4</octave></pitch><duration>4</duration></note></measure></part>`).join('')}</score-partwise>`
  );
const edit = {
  type: 'set-time-signature' as const,
  partId: 'P',
  scope: 'part' as const,
  measureIndex: 0,
  offset: '0',
  groups: [{ beats: 3, beatType: 4 }],
};
test('rebar retains source attacks, ties, time identity and the exact score ending', async () => {
  const editor = await createScoreEditor(source());
  const changed = await editor.apply([edit], 0),
    view = inspectScoreDocument(changed.document);
  assert.deepEqual(
    view.parts[0]!.measures.map((m) => m.duration),
    ['3', '3', '2']
  );
  assert.deepEqual(
    view.notes.map((n) => [n.at, n.duration, n.midiPitch]),
    [
      ['0', '3', 60],
      ['3', '1', 60],
      ['4', '2', 62],
      ['6', '2', 62],
    ]
  );
  assert.equal(changed.declarationSelection, 'P-time');
  const xml = parseMusicXml(changed.document.xml);
  assert.equal(xml.getElementsByTagNameNS('urn:v', 'custom').length, 1);
  assert.equal(xml.getElementsByTagName('tie').length, 4);
  assert.equal((await editor.undo(1)).xml, source().xml);
  assert.equal((await editor.redo(2)).xml, changed.document.xml);
});
test('Clip capture projects supplied meter, tempo and negative-origin bar phase', async () => {
  const capture = await importClipScore([], {
    title: 'Clip',
    sourceStartBeat: -0.5,
    sourceEndBeat: 3,
    meter: { beats: 6, beatType: 8 },
    tempo: 87.5,
  });
  assert.equal(capture.clipSource.sourceOrigin, '-3');
  assert.deepEqual(
    inspectScoreDocument(capture.document).parts[0]!.measures.map((m) => m.duration),
    ['3', '3']
  );
  assert.equal(parseMusicXml(capture.document.xml).getElementsByTagName('sound')[0]?.getAttribute('tempo'), '87.5');
});

import { parseMidi, writeMidi } from 'midi-file';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { importMidiScore } from '../../src/score/midi.js';
import { clipBacking, midiBacking } from './support/performance.js';
import { measureTimeline } from '../../src/score/measure-timeline.js';
import { indexMusicXml } from '../../src/score/index.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { appendScoreSource } from '../../src/score/project.js';
import type { ScoreDocument } from '../../src/score/types.js';

async function played(score: ScoreDocument) {
  const output = parseMidi(await exportScoreMidi(score));
  return output.tracks.flatMap((track) => {
    let tick = 0;
    return track.flatMap((e) => {
      tick += e.deltaTime;
      return e.type === 'noteOn' || e.type === 'noteOff'
        ? [[e.type, e.noteNumber, tick / output.header.ticksPerBeat!, e.velocity]]
        : [];
    });
  });
}
test('part and score scopes share absolute attacks through additive meter, pickup and restoration', async () => {
  for (const scope of ['part', 'score'] as const) {
    const editor = await createScoreEditor(source(['P', 'Q']));
    const changed = await editor.apply(
      [
        {
          ...edit,
          scope,
          groups: [
            { beats: 1, beatType: 4 },
            { beats: 3, beatType: 8 },
          ],
          pickup: '1/2',
        },
      ],
      0
    );
    const idx = indexMusicXml(parseMusicXml(changed.document.xml)),
      clock = measureTimeline(idx);
    assert.deepEqual(
      idx.view.parts[0]!.measures.map((m) => m.at),
      ['0', '1/2', '3', '11/2']
    );
    assert.deepEqual(
      idx.view.parts[1]!.measures.map((m) => m.at),
      scope === 'part' ? ['0', '4'] : ['0', '1/2', '3', '11/2']
    );
    assert.equal(clock.scoreEnd.toFraction(), '8');
    assert.deepEqual(idx.view.declarations[0]?.value, {
      pickup: '1/2',
      groups: [
        { beats: 1, beatType: 4 },
        { beats: 3, beatType: 8 },
      ],
    });
    assert.deepEqual(await played(changed.document), await played(source(['P', 'Q'])));
  }
});
test('moving then deleting a mid-bar time declaration restores inherited meter and preserves performed endpoints', async () => {
  const original = source(),
    editor = await createScoreEditor(original);
  const result = await editor.apply([{ ...edit, offset: '1', groups: [{ beats: 6, beatType: 8 }] }], 0),
    id = result.declarationSelection!;
  assert.deepEqual(
    inspectScoreDocument(result.document).parts[0]!.measures.map((m) => m.at),
    ['0', '1', '4', '7']
  );
  const moved = await editor.apply(
    [
      {
        type: 'move-declaration',
        declarationId: id,
        position: { partId: 'P', measureIndex: 1, offset: '1', staff: null },
      },
    ],
    1
  );
  assert.deepEqual(
    inspectScoreDocument(moved.document).parts[0]!.measures.map((m) => m.at),
    ['0', '2', '5']
  );
  const deleted = await editor.apply([{ type: 'delete-declaration', declarationId: id }], 2);
  assert.deepEqual(
    inspectScoreDocument(deleted.document).parts[0]!.measures.map((m) => m.at),
    ['0', '4']
  );
  assert.deepEqual(await played(deleted.document), await played(original));
});

test('source-backed rebar retains Clip doubles and touches only meter in exported MIDI performance', async () => {
  const file = Uint8Array.from(
    writeMidi({
      header: { format: 0, numTracks: 1, ticksPerBeat: 480 },
      tracks: [
        [
          { type: 'timeSignature', deltaTime: 0, numerator: 4, denominator: 4, metronome: 36, thirtyseconds: 10 },
          { type: 'noteOn', deltaTime: 17, channel: 0, noteNumber: 60, velocity: 83 },
          { type: 'noteOff', deltaTime: 2391, channel: 0, noteNumber: 60, velocity: 31 },
          { type: 'endOfTrack', deltaTime: 75 },
        ],
      ],
    })
  );
  const clip = (
    await importClipScore([{ pitch: 62, startTime: 0.037, duration: 5.023, releaseVelocity: 21 }], {
      title: 'Clip',
      grid: '1/16',
    })
  ).document;
  const midi = (await importMidiScore(file, { title: 'MIDI', grid: '1/16' })).document;
  for (const input of [clip, midi]) {
    const editor = await createScoreEditor(input);
    const changed = (await editor.apply([{ ...edit, partId: 'P1' }], 0)).document;
    if (input === clip) assert.deepEqual(clipBacking(changed).sources, clipBacking(input).sources);
    else assert.deepEqual(midiBacking(changed).performance, midiBacking(input).performance);
    assert.deepEqual(await played(changed), await played(input));
    const exported = parseMidi(await exportScoreMidi(changed));
    assert.deepEqual(
      exported.tracks
        .flat()
        .filter((e) => e.type === 'timeSignature')
        .map((e) => [e.numerator, e.denominator]),
      [[3, 4]]
    );
    if (input === midi)
      assert.deepEqual(
        exported.tracks
          .flat()
          .filter((e) => e.type === 'timeSignature')
          .map((e) => [e.metronome, e.thirtyseconds]),
        [[36, 10]]
      );
    const tail = (m: typeof exported) =>
      Math.max(...m.tracks.map((t) => t.reduce((n, e) => n + e.deltaTime, 0))) / m.header.ticksPerBeat!;
    assert.equal(tail(exported), tail(parseMidi(await exportScoreMidi(input))));
  }
});
test('project aliases reject contradictory meter edits and full-score scope; cropped positions target exact source beats', async () => {
  const input = source(),
    project = appendScoreSource(input, input);
  project.occurrences.push({
    ...project.occurrences[0]!,
    id: 'again',
    sourceStart: '1',
    sourceEnd: '5',
    playLength: '8',
    repeatFrom: '1',
  });
  const editor = await createScoreOwnerEditor(project),
    idx = inspectScoreDocument(editor.documentView());
  const a = { ...edit, partId: idx.parts[0]!.id, offset: '2' },
    b = { ...edit, partId: idx.parts.at(-1)!.id, offset: '1' };
  await assert.rejects(editor.apply([{ ...a, scope: 'score' }], 0), /source/i);
  await assert.rejects(editor.apply([a, { ...b, groups: [{ beats: 2, beatType: 4 }] }], 0), /same source item/);
  assert.deepEqual(editor.snapshot(), project);
  const result = await editor.apply([a, b], 0);
  assert.equal(result.document.version, 3);
  assert.deepEqual(
    inspectScoreDocument(result.document.sources[0]!.document).parts[0]!.measures.map((m) => m.at),
    ['0', '2', '5']
  );
});

test('project placement retains the imported Clip tail after rebar and with an observed meter', async () => {
  const { placedSourceNotation } = await import('../../src/score/project-source-tail.js');
  const { scorePerformanceView } = await import('../../src/score/performance-groups.js');
  for (const meter of [undefined, { beats: 6, beatType: 8 }]) {
    const document = (
      await importClipScore([{ pitch: 64, startTime: 0, duration: 1 }], {
        title: 'Tail',
        sourceEndBeat: 5,
        ...(meter ? { meter } : {}),
      })
    ).document;
    const end = (score: ScoreDocument) =>
      measureTimeline(
        indexMusicXml(parseMusicXml(placedSourceNotation(scorePerformanceView(score)).xml))
      ).scoreEnd.toFraction();
    assert.equal(end(document), '5');
    const editor = await createScoreEditor(document),
      changed = await editor.apply([{ ...edit, partId: 'P1', groups: [{ beats: 2, beatType: 4 }] }], 0);
    assert.equal(end(changed.document), '5');
  }
});

test('rebar preserves annotated voices, directions, foreign cursor metadata and repeat navigation', async () => {
  const original =
    importScoreDocument(`<score-partwise xmlns:v="urn:v"><part-list><score-part id="P"><part-name>A</part-name></score-part></part-list><part id="P">
    <measure number="1"><barline location="left"><repeat direction="forward"/></barline><attributes><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
    <note id="held"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><lyric id="verse"><text>Once</text></lyric></note>
    <backup v:id="cursor"><duration>4</duration><v:label>Retain</v:label></backup><v:forward><v:duration>7</v:duration></v:forward>
    <direction id="dir"><direction-type><words>Lift</words></direction-type><offset sound="yes">3</offset><sound tempo="92"/></direction>
    <note><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><voice>2</voice></note><barline location="right"><repeat direction="backward"/></barline></measure>
    <measure number="2"><note><pitch><step>D</step><octave>4</octave></pitch><duration>4</duration></note></measure></part></score-partwise>`);
  const result = (await (await createScoreEditor(original)).apply([edit], 0)).document,
    idx = inspectScoreDocument(result),
    xml = parseMusicXml(result.xml);
  assert.deepEqual(await played(result), await played(original));
  assert.equal(idx.directions.find((d) => d.id === 'dir')?.sound?.at, '3');
  assert.equal(idx.annotations.find((a) => a.id === 'verse')?.at, '0');
  assert.equal(xml.getElementsByTagNameNS('urn:v', 'label').item(0)?.textContent, 'Retain');
  assert.equal(xml.getElementsByTagNameNS('urn:v', 'duration').item(0)?.textContent, '7');
});

test('common and cut time, pickup removal and value updates round-trip through declaration inspection', async () => {
  const editor = await createScoreEditor(source()),
    start = await editor.apply([{ ...edit, groups: [{ beats: 2, beatType: 2 }], symbol: 'cut', pickup: '1' }], 0);
  assert.deepEqual(inspectScoreDocument(start.document).declarations[0]?.value, {
    groups: [{ beats: 2, beatType: 2 }],
    symbol: 'cut',
    pickup: '1',
  });
  const reset = await editor.apply(
    [
      {
        ...edit,
        declarationId: start.declarationSelection!,
        groups: [{ beats: 4, beatType: 4 }],
        symbol: 'common',
        pickup: null,
      },
    ],
    1
  );
  const reopened = inspectScoreDocument(importScoreDocument(reset.document.xml));
  assert.deepEqual(
    reopened.parts[0]!.measures.map((m) => m.at),
    ['0', '4']
  );
  assert.deepEqual(reopened.declarations[0]?.value, { groups: [{ beats: 4, beatType: 4 }], symbol: 'common' });
});

test('placing a signature within an empty inherited bar materializes its original extent exactly once', async () => {
  const original = importScoreDocument(
    '<score-partwise><part-list><score-part id="P"><part-name>P</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><time><beats>4</beats><beat-type>4</beat-type></time></attributes></measure><measure number="2"/></part></score-partwise>'
  );
  const result = await (await createScoreEditor(original)).apply([{ ...edit, offset: '1/3' }], 0);
  assert.deepEqual(
    inspectScoreDocument(result.document).parts[0]!.measures.map((m) => [m.at, m.duration]),
    [
      ['0', '1/3'],
      ['1/3', '3'],
      ['10/3', '3'],
      ['19/3', '5/3'],
    ]
  );
});

test('later positions in one full-score revision stay at the selected beat after an earlier rebar', async () => {
  const project = appendScoreSource(source(), source()),
    editor = await createScoreOwnerEditor(project),
    part = inspectScoreDocument(editor.documentView()).parts[0]!.id;
  const result = await editor.apply(
    [
      { ...edit, partId: part },
      { type: 'set-key-signature', partId: part, measureIndex: 1, offset: '1', staff: null, fifths: 2, mode: 'major' },
    ],
    0
  );
  assert.equal(result.document.version, 3);
  const leaf = inspectScoreDocument(result.document.sources[0]!.document);
  const key = leaf.declarations.find((d) => d.kind === 'key-signature')!;
  assert.deepEqual([key.measureIndex, key.offset], [1, '2']);
});

test('source barline aliases share a meter destination for conflict checks, update and feedback', async () => {
  const native = source(),
    project = appendScoreSource(native, native);
  project.occurrences.push({ ...project.occurrences[0]!, id: 'again' });
  const editor = await createScoreOwnerEditor(project),
    parts = inspectScoreDocument(editor.documentView()).parts;
  const left = { ...edit, partId: parts[0]!.id, offset: '4' },
    right = { ...edit, partId: parts.at(-1)!.id, measureIndex: 1 };
  await assert.rejects(editor.apply([left, { ...right, groups: [{ beats: 2, beatType: 4 }] }], 0), /same source item/);
  assert.deepEqual(editor.snapshot(), project);
  const made = await editor.apply([left, right], 0);
  assert.equal(made.document.version, 3);
  const times = inspectScoreDocument(made.document.sources[0]!.document).declarations.filter(
    (d) => d.kind === 'time-signature'
  );
  assert.equal(times.length, 2);
  assert.deepEqual([times[1]!.measureIndex, times[1]!.offset], [1, '0']);
  const visible = inspectScoreDocument(editor.documentView()).declarations.find(
    (d) => d.id === made.declarationSelection
  )!;
  assert.equal(visible.partId, right.partId);
  const update = { ...left, groups: [{ beats: 5, beatType: 8 }] };
  const updated = await editor.apply([update, { ...right, groups: update.groups, declarationId: visible.id }], 1);
  assert.equal(updated.document.version, 3);
  assert.deepEqual(
    inspectScoreDocument(updated.document.sources[0]!.document).declarations.find((d) => d.id === times[1]!.id)?.value,
    { groups: update.groups }
  );
});

test('crossing a new barline keeps native type and dot engraving or rejects a loss of opaque payload', async () => {
  const native = importScoreDocument(
    source().xml.replace(
      '<duration>4</duration>',
      '<duration>4</duration><type v:source="cue">whole<v:engraving/></type><dot v:ink="red"/>'
    )
  );
  const editor = await createScoreEditor(native);
  await assert.rejects(editor.apply([{ ...edit, groups: [{ beats: 2, beatType: 4 }] }], 0), /notation|engraving/);
  assert.deepEqual(editor.snapshot(), native);
  const result = await editor.apply([edit], 0),
    xml = parseMusicXml(result.document.xml);
  const note = xml.getElementById('P-n')!,
    type = note.getElementsByTagName('type')[0]!,
    dot = note.getElementsByTagName('dot')[0]!;
  assert.equal(type.textContent, 'half');
  assert.equal(type.getAttributeNS('urn:v', 'source'), 'cue');
  assert.equal(type.getElementsByTagNameNS('urn:v', 'engraving').length, 1);
  assert.equal(dot.getAttributeNS('urn:v', 'ink'), 'red');
  assert.deepEqual(await played(result.document), await played(native));
});

test('pickup must reach its exact duration on every part before a fixed bar boundary', async () => {
  const xml = source(['P', 'Q'])
    .xml.replaceAll('<duration>4</duration>', '<duration>1</duration>')
    .replace(
      /(<part id="Q">[\s\S]*?<\/note>)/,
      '$1<barline location="right"><bar-style>light-light</bar-style></barline>'
    );
  const native = importScoreDocument(xml),
    editor = await createScoreEditor(native);
  await assert.rejects(editor.apply([{ ...edit, scope: 'score', pickup: '3/2' }], 0), /pickup/i);
  assert.deepEqual(editor.snapshot(), native);
  const ok = await editor.apply([{ ...edit, scope: 'score', pickup: '1' }], 0);
  assert.deepEqual(
    inspectScoreDocument(ok.document).parts.map((p) => p.measures[0]!.duration),
    ['1', '1']
  );
});

test('additive meter keeps its group spelling while SMF uses an exact encodable ratio', async () => {
  const native = source(),
    editor = await createScoreEditor(native);
  const tooLarge = [
    { beats: 255, beatType: 1 },
    { beats: 2, beatType: 1 },
  ];
  await assert.rejects(editor.apply([{ ...edit, groups: tooLarge }], 0), /MIDI|meter/);
  assert.deepEqual(editor.snapshot(), native);
  const groups = [
      { beats: 2, beatType: 1 },
      { beats: 2, beatType: 128 },
    ],
    result = await editor.apply([{ ...edit, groups }], 0);
  assert.deepEqual(inspectScoreDocument(result.document).declarations[0]?.value, { groups });
  const smf = parseMidi(await exportScoreMidi(result.document));
  assert.deepEqual(
    smf.tracks
      .flat()
      .filter((e) => e.type === 'timeSignature')
      .map((e) => [e.numerator, e.denominator]),
    [[129, 64]]
  );
});
