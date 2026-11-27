import { unversionedProjectEnvelope } from './support/portable-project.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMidi, writeMidi } from 'midi-file';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import {
  appendScoreSource,
  projectFromLeaf,
  exportScoreOwnerXml,
  scoreOwnerView,
  type ScoreOwnerDocument,
  importPortableScore,
} from '../../src/score/project.js';
import { exportProjectMidi } from '../../src/score/midi-export-mixed.js';

import Fraction from 'fraction.js';
import { importMidiScore } from '../../src/score/midi.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { scorePerformanceView } from '../../src/score/performance-groups.js';
import { scoreWorkspaceState } from '../../src/score/workspace-state.js';
import { parseMusicXml, scoreProjectFields, serializeMusicXml } from '../../src/score/xml.js';

const leaf = importScoreDocument(
  '<score-partwise><part-list><score-part id="P"><part-name>P</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note id="a"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration></note></measure><measure number="2"><note id="b"><pitch><step>D</step><octave>4</octave></pitch><duration>4</duration></note></measure></part></score-partwise>'
);
test('a cropped, looped source keeps its original notation while project bars and ramp own its exports', async () => {
  const project = projectFromLeaf(leaf, {
    playback: { current: { sourceStart: '1', sourceEnd: '5', playLength: '8', repeatFrom: '1' } },
  });
  const editor = await createScoreOwnerEditor(project);
  await editor.apply(
    [
      { type: 'set-project-meter', at: '0', groups: [{ beats: 3, beatType: 4 }] },
      { type: 'set-project-tempo', at: '0', bpm: 60, ramp: { endAt: '4', endBpm: 120 } },
    ],
    0
  );
  const result = editor.snapshot();
  assert.ok(result.version === 3);
  assert.deepEqual(result.sources, project.sources);
  assert.deepEqual(
    inspectScoreDocument(editor.documentView()).parts[0]!.measures.map((m) => m.duration),
    ['3', '3', '2']
  );
  const xml = exportScoreOwnerXml(result),
    read = importPortableScore(importScoreDocument(xml));
  assert.equal(read.version, 3);
  const notes = (bytes: Uint8Array) =>
    timedMidi(bytes).flatMap(({ at, event }) =>
      event.type === 'noteOn' || event.type === 'noteOff' ? [[at.toFraction(), event.type, event.noteNumber]] : []
    );
  const bytes = await exportProjectMidi(result, {});
  assert.deepEqual(notes(bytes), notes(await exportProjectMidi(project, {})));
  assert.deepEqual(notes(await exportScoreMidi(importScoreDocument(editor.documentView().xml))), notes(bytes));
  const midi = parseMidi(bytes);
  const tempos = midi.tracks.flat().filter((e) => e.type === 'setTempo');
  assert.ok(tempos.length > 2);
  assert.equal(tempos[0]!.microsecondsPerBeat, 1000000);
  assert.equal(tempos.at(-1)!.microsecondsPerBeat, 500000);
  assert.equal(midi.tracks.flat().filter((e) => e.type === 'timeSignature').length, 1);
});

function timedMidi(bytes: Uint8Array) {
  const midi = parseMidi(bytes),
    division = midi.header.ticksPerBeat!;
  return midi.tracks.flatMap((track) => {
    let tick = 0;
    return track.map((event) => ({ at: new Fraction((tick += event.deltaTime), division), event }));
  });
}
test('project speed adopts the source map, owns both ramp endpoints, and preserves raw MIDI streams', async () => {
  const bytes = Uint8Array.from(
    writeMidi({
      header: { format: 0, ticksPerBeat: 120, numTracks: 1 },
      tracks: [
        [
          { type: 'setTempo', microsecondsPerBeat: 750000, deltaTime: 0 },
          { type: 'noteOn', channel: 0, noteNumber: 60, velocity: 100, deltaTime: 0 },
          { type: 'controller', channel: 0, controllerType: 1, value: 73, deltaTime: 120 },
          { type: 'setTempo', microsecondsPerBeat: 600000, deltaTime: 600 },
          { type: 'noteOff', channel: 0, noteNumber: 60, velocity: 17, deltaTime: 240 },
          { type: 'endOfTrack', deltaTime: 0 },
        ],
      ],
    })
  );
  const source = (await importMidiScore(bytes, { title: 'Raw' })).document,
    project = projectFromLeaf(source),
    editor = await createScoreOwnerEditor(project);
  const changed = await editor.apply(
    [{ type: 'set-project-tempo', at: '1', bpm: 60, ramp: { endAt: '5', endBpm: 120 } }],
    0
  );
  assert.ok(changed.document.version === 3);
  const id = changed.projectTimingSelection!;
  assert.ok(id);
  assert.deepEqual(
    changed.document.timing?.tempo?.map((e) => [e.at, e.bpm]),
    [
      ['0', 80],
      ['1', 60],
      ['6', 100],
    ]
  );
  assert.deepEqual(changed.document.sources[0]!.document, project.sources[0]!.document);
  const state = scoreWorkspaceState(editor),
    index = inspectScoreDocument(state.document);
  assert.equal(state.timingGlyphs![index.annotations.find((a) => a.kind === 'words' && a.text === 'accel.')!.id], id);
  for (const at of ['1', '5'])
    assert.equal(state.timingGlyphs![index.annotations.find((a) => a.kind === 'tempo' && a.at === at)!.id], id);
  const exported = timedMidi(await exportProjectMidi(changed.document, {}));
  assert.deepEqual(
    exported
      .filter((p) => p.event.type === 'controller' && p.event.controllerType === 1)
      .map((p) => [p.at.toFraction(), p.event.type === 'controller' && p.event.value]),
    [['1', 73]]
  );
  const standard = timedMidi(await exportScoreMidi(importScoreDocument(state.document.xml)));
  const tempos = (data: typeof exported) =>
    data.flatMap(({ at, event }) =>
      event.type === 'setTempo' ? [[at.toFraction(), event.microsecondsPerBeat] as const] : []
    );
  assert.deepEqual([...new Map(tempos(standard))], tempos(exported));
  const ramp = tempos(exported).filter(([at]) => new Fraction(at).compare(1) >= 0 && new Fraction(at).compare(5) <= 0);
  assert.equal(ramp.at(-1)![0], '5');
  const seconds = ramp
    .slice(1)
    .reduce((sum, [at], i) => sum + (new Fraction(at).sub(ramp[i]![0]).valueOf() * ramp[i]![1]) / 1e6, 0);
  assert.ok(Math.abs(seconds - 4 * Math.log(2)) < 0.01);
  const moved = await editor.apply(
    [{ type: 'set-project-tempo', eventId: id, at: '3/2', bpm: 132, ramp: { endAt: '11/2', endBpm: 88 } }],
    1
  );
  assert.equal(moved.projectTimingSelection, id);
  assert.ok(
    inspectScoreDocument(editor.documentView()).annotations.some(
      (a) => a.kind === 'words' && a.text === 'rit.' && a.at === '3/2'
    )
  );
  const reopened = importPortableScore(importScoreDocument(exportScoreOwnerXml(moved.document)));
  assert.ok(reopened.version === 3 && moved.document.version === 3);
  assert.deepEqual(reopened.timing, moved.document.timing);
  await assert.rejects(
    editor.apply([{ type: 'set-project-tempo', eventId: id, at: '2', bpm: 60, ramp: { endAt: '7', endBpm: 100 } }], 2),
    /non-overlapping/
  );
  await editor.apply([{ type: 'remove-project-timing', eventId: id }], 2);
  assert.ok(!editor.timing!.tempo!.some((e) => e.id === id));
  await editor.undo(3);
  assert.equal(editor.timing!.tempo!.find((e) => e.id === id)?.ramp?.endAt, '11/2');
  await editor.redo(4);
  const remaining = editor.timing!.tempo!;
  await editor.apply(
    remaining.map((e) => ({ type: 'remove-project-timing', eventId: e.id })),
    5
  );
  assert.equal(editor.timing, undefined);
});
test('project meter adopts later native changes, routes edits through global bars and retains the meter in each source', async () => {
  const native = importScoreDocument(
    leaf.xml.replace(
      '<measure number="2">',
      '<measure number="2"><attributes><time><beats>2</beats><beat-type>2</beat-type></time></attributes>'
    )
  );
  const project = appendScoreSource(native, leaf, {
    playback: { current: { sourceStart: '1', sourceEnd: '5', playLength: '8', repeatFrom: '1' } },
  });
  const editor = await createScoreOwnerEditor(project);
  const result = await editor.apply([{ type: 'set-project-meter', at: '0', groups: [{ beats: 3, beatType: 4 }] }], 0);
  assert.ok(result.document.version === 3);
  assert.deepEqual(
    result.document.timing!.meter!.map((e) => [e.at, e.groups]),
    [
      ['0', [{ beats: 3, beatType: 4 }]],
      ['4', [{ beats: 2, beatType: 2 }]],
    ]
  );
  const initial = scoreWorkspaceState(editor),
    view = inspectScoreDocument(initial.document);
  for (const p of view.parts)
    assert.deepEqual(
      p.measures.map((m) => m.duration),
      ['3', '1', '4']
    );
  assert.deepEqual(result.document.sources, project.sources);
  for (const dec of view.declarations.filter((d) => d.kind === 'time-signature'))
    assert.ok(initial.timingGlyphs![dec.id]);
  const part = view.parts[1]!.id,
    split = view.notes.find((n) => n.partId === part && n.at === '3')!;
  const changed = await editor.apply(
    [
      { type: 'set-pitch', noteId: split.id, pitch: { step: 'F', octave: 4 } },
      {
        type: 'insert-annotation',
        annotation: {
          kind: 'words',
          placement: 'above',
          text: 'pulse',
          position: { partId: view.parts[0]!.id, measureIndex: 2, offset: '1/2', voice: null, staff: null },
        },
      },
    ],
    1
  );
  assert.ok(changed.document.version === 3);
  const local = inspectScoreDocument(editor.documentView(project.sources[0]!.id));
  assert.ok(local.annotations.some((a) => a.kind === 'words' && a.text === 'pulse' && a.at === '3/2'));
  assert.equal(inspectScoreDocument(editor.documentView(project.sources[1]!.id)).notes[0]!.midiPitch, 65);
  assert.deepEqual(
    local.parts[0]!.measures.map((m) => m.duration),
    ['4', '4']
  );
  assert.equal(scoreWorkspaceState(editor, project.sources[0]!.id).timing, undefined);
  await assert.rejects(
    editor.apply(
      [{ type: 'delete-declaration', declarationId: view.declarations.find((d) => d.kind === 'time-signature')!.id }],
      2
    ),
    /current full score/
  );
  await editor.undo(2);
  await editor.undo(3);
  assert.equal(editor.timing, undefined);
  const restore = await editor.redo(4);
  assert.ok(restore.version === 3);
  assert.deepEqual(restore.timing, result.document.timing);
  assert.equal(importPortableScore(importScoreDocument(exportScoreOwnerXml(project))).version, 3);
});

test('harmonic subfields move with the note-owned annotation and preserve imported XML payload and played pitch', async () => {
  const native = importScoreDocument(
    leaf.xml
      .replace('<note id="a">', '<note id="a" xmlns:v="urn:v">')
      .replace(
        '</duration></note>',
        '</duration><notations><technical><harmonic v:appearance="keep"><natural v:style="x"/><touching-pitch/><v:fingering/></harmonic></technical></notations></note>'
      )
  );
  const editor = await createScoreOwnerEditor(native),
    mark = inspectScoreDocument(native).annotations.find((a) => a.kind === 'note-mark')!;
  assert.ok(mark.kind === 'note-mark');
  assert.deepEqual(mark.mark, { type: 'harmonic', harmonic: 'natural', pitch: 'touching-pitch' });
  const updated = await editor.apply(
    [
      {
        type: 'update-annotation',
        annotationId: mark.id,
        change: {
          kind: 'note-mark',
          noteId: 'b',
          mark: { type: 'harmonic', harmonic: 'artificial', pitch: 'sounding-pitch' },
        },
      },
    ],
    0
  );
  assert.ok(updated.document.version !== 3);
  const body = parseMusicXml(updated.document.xml),
    harmonic = body.getElementById(mark.id)!;
  assert.equal(harmonic.getAttributeNS('urn:v', 'appearance'), 'keep');
  assert.equal(harmonic.getElementsByTagName('artificial')[0]!.getAttributeNS('urn:v', 'style'), 'x');
  assert.equal(harmonic.getElementsByTagNameNS('urn:v', 'fingering').length, 1);
  assert.equal(body.getElementById('b')!.getElementsByTagName('harmonic').length, 1);
  assert.deepEqual(await exportScoreMidi(updated.document), await exportScoreMidi(native));
  await editor.apply([{ type: 'delete-annotation', annotationId: mark.id }], 1);
  assert.ok(!inspectScoreDocument(editor.documentView()).annotations.some((a) => a.id === mark.id));
  await editor.undo(2);
  assert.deepEqual(editor.documentView().xml, updated.document.xml);
});

test('project meter promotion retains the recorded click map and exact pickup before a later change', async () => {
  const bytes = Uint8Array.from(
    writeMidi({
      header: { format: 0, ticksPerBeat: 120, numTracks: 1 },
      tracks: [
        [
          { type: 'timeSignature', numerator: 6, denominator: 8, metronome: 36, thirtyseconds: 12, deltaTime: 0 },
          { type: 'noteOn', channel: 0, noteNumber: 64, velocity: 96, deltaTime: 0 },
          { type: 'noteOff', channel: 0, noteNumber: 64, velocity: 0, deltaTime: 1080 },
          { type: 'endOfTrack', deltaTime: 0 },
        ],
      ],
    })
  );
  const source = (await importMidiScore(bytes, { title: 'Meter' })).document,
    editor = await createScoreOwnerEditor(source);
  const promotion = await editor.apply(
    [{ type: 'set-project-meter', at: '3', groups: [{ beats: 2, beatType: 2 }], symbol: 'cut' }],
    0
  );
  assert.ok(promotion.document.version === 3);
  const map = timedMidi(await exportProjectMidi(promotion.document, {})).flatMap(({ at, event }) =>
    event.type === 'timeSignature'
      ? [[at.toFraction(), event.numerator, event.denominator, event.metronome, event.thirtyseconds]]
      : []
  );
  assert.deepEqual(map, [
    ['0', 6, 8, 36, 12],
    ['3', 2, 2, 24, 8],
  ]);
  const initial = editor.timing!.meter![0]!;
  await editor.apply(
    [{ type: 'set-project-meter', eventId: initial.id, at: '0', groups: [{ beats: 6, beatType: 8 }], pickup: '1/2' }],
    1
  );
  assert.deepEqual(
    inspectScoreDocument(editor.documentView())
      .parts[0]!.measures.slice(0, 2)
      .map((m) => m.duration),
    ['1/2', '5/2']
  );
  await assert.rejects(
    editor.apply([{ type: 'set-project-meter', at: '0', groups: [{ beats: 3, beatType: 4 }] }], 2, {
      sourceId: promotion.document.sources[0]!.id,
    }),
    /full-score/
  );
  await editor.apply(
    [
      {
        type: 'set-project-meter',
        eventId: initial.id,
        at: '0',
        groups: [{ beats: 2, beatType: 2 }],
        pickup: null,
        symbol: 'cut',
      },
    ],
    2
  );
  const latest = editor.snapshot();
  assert.ok(latest.version === 3);
  const restored = importPortableScore(importScoreDocument(exportScoreOwnerXml(latest)));
  assert.ok(restored.version === 3);
  assert.deepEqual(restored.timing, latest.timing);
  assert.equal(inspectScoreDocument(editor.documentView()).parts[0]!.measures[0]!.duration, '3');
});

test('explicit speed supersedes conflicting occurrence tempos while source metronomes remain editable', async () => {
  const metronome = (bpm: number) =>
    importScoreDocument(
      leaf.xml.replace(
        '<note id="a">',
        '<direction><direction-type><metronome id="speed"><beat-unit>quarter</beat-unit><per-minute>' +
          bpm +
          '</per-minute></metronome></direction-type></direction><note id="a">'
      )
    );
  const project = appendScoreSource(metronome(90), metronome(80)),
    editor = await createScoreOwnerEditor(project);
  await assert.rejects(exportProjectMidi(project, {}), /tempo differs/);
  await editor.apply([{ type: 'set-project-tempo', at: '2', bpm: 96 }], 0);
  assert.deepEqual(
    editor.timing!.tempo!.map((e) => [e.at, e.bpm]),
    [
      ['0', 90],
      ['2', 96],
    ]
  );
  await editor.apply(
    [{ type: 'update-annotation', annotationId: 'speed', change: { kind: 'tempo', perMinute: '88' } }],
    1,
    { sourceId: project.sources[0]!.id }
  );
  const own = inspectScoreDocument(editor.documentView(project.sources[0]!.id)).annotations.find(
    (a) => a.kind === 'tempo'
  );
  assert.ok(own?.kind === 'tempo' && own.value?.perMinute === '88');
  const changed = editor.snapshot();
  assert.ok(changed.version === 3);
  assert.deepEqual(
    timedMidi(await exportProjectMidi(changed, {})).flatMap(({ at, event }) =>
      event.type === 'setTempo' ? [[at.toFraction(), event.microsecondsPerBeat]] : []
    ),
    [
      ['0', 666667],
      ['2', 625000],
    ]
  );
});

test('conflicting edits to two displayed fragments of one source note reject the full revision', async () => {
  const editor = await createScoreOwnerEditor(projectFromLeaf(leaf));
  await editor.apply([{ type: 'set-project-meter', at: '0', groups: [{ beats: 3, beatType: 4 }] }], 0);
  const view = inspectScoreDocument(editor.documentView()),
    aliases = view.notes.filter((n) => n.midiPitch === 60);
  assert.equal(aliases.length, 2);
  await assert.rejects(
    editor.apply(
      aliases.map((n, i) => ({ type: 'set-pitch', noteId: n.id, pitch: { step: i ? 'F' : 'G', octave: 4 } })),
      1
    ),
    /different edits/
  );
  assert.equal(editor.snapshot().revision, 1);
  const before = editor.documentView().xml;
  await editor.apply([{ type: 'split-event', noteId: aliases[1]!.id, offset: '1/2' }], 1);
  const local = inspectScoreDocument(editor.documentView(editor.projectSources![0]!.id));
  assert.ok(local.notes.some((n) => n.at === '7/2' && n.duration === '1/2' && n.midiPitch === 60));
  await editor.undo(2);
  assert.equal(editor.documentView().xml, before);
});

test('a ramp endpoint and a following tempo can share one beat with separate notation IDs and one SMF event', async () => {
  const editor = await createScoreOwnerEditor(leaf);
  const first = await editor.apply(
    [{ type: 'set-project-tempo', at: '0', bpm: 120, ramp: { endAt: '7/3', endBpm: 88 } }],
    0
  );
  const second = await editor.apply([{ type: 'set-project-tempo', at: '7/3', bpm: 96 }], 1);
  assert.ok(second.document.version === 3);
  const state = scoreWorkspaceState(editor),
    marks = inspectScoreDocument(state.document).annotations.filter((e) => e.kind === 'tempo' && e.at === '7/3');
  assert.deepEqual(
    marks.map((mark) => state.timingGlyphs![mark.id]),
    [first.projectTimingSelection, second.projectTimingSelection]
  );
  assert.deepEqual(
    timedMidi(await exportProjectMidi(second.document, {})).flatMap(({ at, event }) =>
      at.equals('7/3') && event.type === 'setTempo' ? [event.microsecondsPerBeat] : []
    ),
    [625000]
  );
});

test('legacy portable harmonics without editor IDs reopen as source-owned marks', () => {
  const native = importScoreDocument(
    leaf.xml.replace(
      '</duration></note>',
      '</duration><notations><technical><harmonic><natural/></harmonic></technical></notations></note>'
    )
  );
  const owner = projectFromLeaf(native);
  const source = parseMusicXml(owner.sources[0]!.document.xml, true);
  source.getElementsByTagName('harmonic')[0]!.removeAttribute('id');
  owner.sources[0]!.document.xml = serializeMusicXml(source);
  const body = parseMusicXml(unversionedProjectEnvelope(exportScoreOwnerXml(owner)), true);
  body.getElementsByTagName('harmonic')[0]!.removeAttribute('id');
  const restored = importPortableScore(importScoreDocument(serializeMusicXml(body)));
  assert.ok(restored.version === 3);
  const mark = inspectScoreDocument(restored.sources[0]!.document).annotations.find((a) => a.kind === 'note-mark');
  assert.ok(mark?.kind === 'note-mark' && mark.id && mark.noteId === 'a');
  assert.deepEqual(mark.mark, { type: 'harmonic', harmonic: 'natural' });
});

for (const rawCC of [false, true])
  test('tempo samples preserve an exact 960-PPQ ramp endpoint' + (rawCC ? ' and recorded CC' : ''), async () => {
    const source = rawCC
      ? (
          await importMidiScore(
            Uint8Array.from(
              writeMidi({
                header: { format: 0, numTracks: 1, ticksPerBeat: 960 },
                tracks: [
                  [
                    { type: 'noteOn', channel: 0, noteNumber: 60, velocity: 100, deltaTime: 0 },
                    { type: 'controller', channel: 0, controllerType: 1, value: 70, deltaTime: 1 },
                    { type: 'noteOff', channel: 0, noteNumber: 60, velocity: 0, deltaTime: 7679 },
                    { type: 'endOfTrack', deltaTime: 0 },
                  ],
                ],
              })
            ),
            { title: 'Timing' }
          )
        ).document
      : leaf;
    const editor = await createScoreOwnerEditor(source),
      end = new Fraction(3841, 960);
    const result = await editor.apply(
      [{ type: 'set-project-tempo', at: '0', bpm: 60, ramp: { endAt: end.toFraction(), endBpm: 120 } }],
      0
    );
    assert.ok(result.document.version === 3);
    const events = timedMidi(await exportProjectMidi(result.document, {}));
    const changes = events.flatMap(({ at, event }) =>
      event.type === 'setTempo' ? [{ at, period: event.microsecondsPerBeat }] : []
    );
    assert.equal(changes.at(-1)!.at.toFraction(), end.toFraction());
    assert.equal(changes.at(-1)!.period, 500000);
    const seconds = changes
      .slice(1)
      .reduce((s, v, i) => s + (v.at.sub(changes[i]!.at).valueOf() * changes[i]!.period) / 1e6, 0);
    assert.ok(Math.abs(seconds - end.valueOf() * Math.log(2)) < 0.01);
    const {reopened,standard} = reopenedTempoProject(result.document);
    const expected = await tempoState(result.document);
    for (const material of [reopened,standard]) assert.deepEqual(await tempoState(material),expected);
    if (rawCC)
      assert.deepEqual(
        events.flatMap(({ at, event }) =>
          event.type === 'controller' && event.controllerType === 1 ? [at.toFraction()] : []
        ),
        ['1/960']
      );
  });

test('prepending a source preserves the old pickup boundary on every part and through portable import', async () => {
  const editor = await createScoreOwnerEditor(leaf);
  const change = await editor.apply(
    [{ type: 'set-project-meter', at: '0', groups: [{ beats: 3, beatType: 4 }], pickup: '1' }],
    0
  );
  await editor.append(leaf, 1, async () => {}, {}, { placement: { at: 0, shift: 4 } });
  const owner = editor.snapshot();
  assert.ok(owner.version === 3);
  assert.deepEqual(
    owner.timing!.meter!.map((e) => [e.id, e.at, e.pickup]),
    [[change.projectTimingSelection, '4', undefined]]
  );
  for (const part of inspectScoreDocument(editor.documentView()).parts) {
    assert.deepEqual(
      part.measures.map((m) => m.at),
      ['0', '4', '5', '8', '11']
    );
  }
  const restored = importPortableScore(importScoreDocument(exportScoreOwnerXml(owner)));
  assert.ok(restored.version === 3);
  const { firstBarLength, ...shifted } = owner.timing!.meter![0]!;
  const legacy = await createScoreOwnerEditor({
    ...owner,
    timing: { meter: [{ ...shifted, pickup: firstBarLength! }] },
  });
  assert.deepEqual(legacy.timing, owner.timing);
  const reopened = await createScoreOwnerEditor(restored);
  assert.equal(reopened.documentView().xml, editor.documentView().xml);
  const id = change.projectTimingSelection!,
    meter = { type: 'set-project-meter' as const, eventId: id, groups: [{ beats: 3, beatType: 4 }] };
  assert.equal(reopened.timing!.meter![0]!.firstBarLength, '1');
  await reopened.append(leaf, 0, async () => {}, {}, { placement: { at: 0, shift: 2 } });
  assert.equal(reopened.timing!.meter![0]!.at, '6');
  assert.equal(reopened.timing!.meter![0]!.firstBarLength, '1');
  const starts = () => inspectScoreDocument(reopened.documentView()).parts.map((p) => p.measures.map((m) => m.at));
  for (const bars of starts()) assert.ok(bars.includes('7'));
  await reopened.apply([{ ...meter, at: '6', firstBarLength: '3/2' }], 1);
  for (const bars of starts()) assert.ok(bars.includes('15/2'));
  await reopened.apply([{ ...meter, at: '0' }], 2);
  assert.equal(reopened.timing!.meter![0]!.pickup, '3/2');
  assert.equal(reopened.timing!.meter![0]!.firstBarLength, undefined);
  await reopened.apply([{ ...meter, at: '6' }], 3);
  assert.equal(reopened.timing!.meter![0]!.firstBarLength, '3/2');
  await reopened.apply([{ ...meter, at: '6', firstBarLength: null }], 4);
  assert.equal(reopened.timing!.meter![0]!.firstBarLength, undefined);
  for (const bars of starts()) assert.ok(!bars.includes('15/2'));
  await assert.rejects(reopened.apply([{ ...meter, at: '6', firstBarLength: '1', pickup: '1' }], 5));
  const final = reopened.snapshot();
  assert.ok(final.version === 3);
  assert.ok(
    timedMidi(await exportProjectMidi(final, {}))
      .filter(({ event }) => event.type === 'timeSignature')
      .every(({ at }) => at.equals(0) || at.equals(6))
  );
});

test('a surviving rebar continuation stays selected and the next split uses its offset', async () => {
  const editor = await createScoreOwnerEditor(leaf);
  await editor.apply([{ type: 'set-project-meter', at: '0', groups: [{ beats: 3, beatType: 4 }] }], 0);
  const id = inspectScoreDocument(editor.documentView()).notes.find((n) => n.at === '3')!.id;
  const result = await editor.apply([{ type: 'set-pitch', noteId: id, pitch: { step: 'F', octave: 4 } }], 1);
  assert.deepEqual(result.selection, [id]);
  await editor.apply([{ type: 'split-event', noteId: result.selection![0]!, offset: '1/2' }], 2);
  assert.ok(
    inspectScoreDocument(editor.documentView(editor.projectSources![0]!.id)).notes.some(
      (n) => n.at === '7/2' && n.midiPitch === 65
    )
  );
});

test('an extremely short representable ramp retains both authored tempos when an intermediate sample shares their tick', async () => {
  const editor = await createScoreOwnerEditor(leaf);
  const changed = await editor.apply(
    [{ type: 'set-project-tempo', at: '0', bpm: 72, ramp: { endAt: '1/32767', endBpm: 144 } }],
    0
  );
  assert.ok(changed.document.version === 3);
  const tempos = timedMidi(await exportProjectMidi(changed.document, {})).flatMap(({ at, event }) =>
    event.type === 'setTempo' ? [[at.toFraction(), event.microsecondsPerBeat]] : []
  );
  assert.deepEqual(tempos, [
    ['0', Math.round(60000000 / 72)],
    ['1/32767', Math.round(60000000 / 144)],
  ]);
  const {reopened,standard} = reopenedTempoProject(changed.document);
  for (const material of [reopened,standard]) assert.deepEqual(await tempoState(material),{tempos,end:8});
});

const tempoLeaf = (...bars: string[]) => importScoreDocument(
  '<score-partwise><part-list><score-part id="P"><part-name>P</part-name></score-part></part-list><part id="P">' +
  bars.map((bar,i) => '<measure number="' + (i+1) + '">' + bar + '</measure>').join('') + '</part></score-partwise>');
const quarter = '<note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration></note>';
const authority = tempoLeaf('<sound tempo="72"/>' + quarter, '<sound tempo="100"/>' + quarter, quarter, quarter, '<sound tempo="150"/>' + quarter);

function projectWithVisible(visible:Parameters<typeof projectFromLeaf>[0], conductor:Parameters<typeof projectFromLeaf>[0] = authority) {
  const project = projectFromLeaf(conductor);
  project.sources.push({id:'visible',document:scorePerformanceView(visible)});
  project.occurrences = [{id:'take',sourceId:'visible'}];
  return project;
}

function reopenedTempoProject(project:ReturnType<typeof projectFromLeaf>) {
  const full = exportScoreOwnerXml(project), xml = parseMusicXml(full,true);
  for (const field of scoreProjectFields(xml.documentElement!)) field.parentNode!.removeChild(field);
  const reopened = importPortableScore(importScoreDocument(full));
  assert.ok(reopened.version === 3);
  assert.deepEqual(reopened.sources,project.sources);
  assert.deepEqual(reopened.occurrences,project.occurrences);
  return {reopened,standard:importScoreDocument(serializeMusicXml(xml)),xml};
}

async function tempoState(material:ScoreOwnerDocument) {
  const output = timedMidi(await exportScoreMidi(material));
  const periods = new Map<string,number>([['0',500000]]);
  for (const {at,event} of output) if (event.type==='setTempo') periods.set(at.toFraction(),event.microsecondsPerBeat);
  const sorted = [...periods].sort(([a],[b])=>new Fraction(a).compare(b));
  return {
    tempos: sorted.filter(([,period],i) => !i || sorted[i-1]![1]!==period),
    end: Math.max(...output.filter(p=>p.event.type==='endOfTrack').map(p=>p.at.valueOf())),
  };
}

test('an unplaced tempo authority plays through ordinary, cropped and repeated takes with and without engraved marks', async () => {
  const mark = '<direction><direction-type><metronome id="metric"><beat-unit>quarter</beat-unit><beat-unit>eighth</beat-unit></metronome></direction-type><sound tempo="90"><offset>5</offset></sound></direction>';
  for (const glyph of [false,true]) {
    const project = projectWithVisible(tempoLeaf((glyph?mark:'')+quarter,quarter));
    Object.assign(project.occurrences[0]!,{sourceStart:'0',sourceEnd:'2'});
    for (const repeat of [false,true]) {
      if (repeat) Object.assign(project.occurrences[0]!, {sourcePadding:'1/2',sourceEnd:'3/2',repeatFrom:'1/2',playLength:'3'});
      const {reopened,standard,xml} = reopenedTempoProject(project);
      if (glyph) assert.ok(xml.getElementById('take-ls-window.0.metric'));
      for (const document of [project,reopened,standard])
        assert.deepEqual(await tempoState(document), {tempos:[['0',833333],['1',600000]],end:repeat?3:2});
    }
  }
});

test('the global tempo stays at its project beat when the authoritative printed mark moves and repeats on a staff',async()=>{
  const metric = '<direction><direction-type><metronome id="mark"><beat-unit>quarter</beat-unit><per-minute>72</per-minute></metronome></direction-type></direction>';
  const project = projectFromLeaf(tempoLeaf(metric+quarter,'<sound tempo="100"/>'+quarter));
  project.occurrences = [{id:'first',sourceId:project.sources[0]!.id,at:'1',laneId:'lane'},
    {id:'second',sourceId:project.sources[0]!.id,at:'3',laneId:'lane'}];
  const {reopened,standard,xml} = reopenedTempoProject(project);
  for (const id of ['first-mark','second-mark']) assert.equal(xml.getElementById(id)?.getElementsByTagName('per-minute')[0]?.textContent,'72');
  for (const material of [project,reopened,standard])
    assert.deepEqual(await tempoState(material),{tempos:[['0',833333],['1',600000]],end:5});
});

test('natural note and pedal tails include their terminal tempo while later unplaced events stay outside the arrangement',async()=>{
  const conductor = tempoLeaf('<sound tempo="72"/>'+quarter,quarter,'<sound tempo="100"/>'+quarter,'<sound tempo="150"/>'+quarter);
  for (const [bar,hasTail] of [[quarter,false],['<sound soft-pedal="yes"><offset>2</offset></sound>'+quarter,true],
    [quarter.replace('<note>','<note release="1">'),true]] as const) {
    const project = projectWithVisible(tempoLeaf(bar),conductor), {reopened,standard} = reopenedTempoProject(project);
    for (const material of [project,reopened,standard]) assert.deepEqual(await tempoState(material),
      {tempos:hasTail?[['0',833333],['2',600000]]:[['0',833333]],end:hasTail?2:1});
  }
});

test('a fractional grace crop writes the representable changes and reports only the unreachable playback beat',async()=>{
  const grace = '<note><grace make-time="2"/><pitch><step>D</step><octave>4</octave></pitch></note>';
  const conductor = tempoLeaf('<sound tempo="72"/>'+quarter,'<sound tempo="100"/>'+quarter,'<sound tempo="96"/>'+quarter);
  for (const explicit of [false,true]) {
    const project = projectWithVisible(tempoLeaf(grace+quarter),conductor);
    Object.assign(project.occurrences[0]!,{sourceStart:'1/2',sourceEnd:'3'});
    if (explicit) project.timing = {tempo:[{id:'opening',at:'0',bpm:72},{id:'inner',at:'1',bpm:100},{id:'later',at:'2',bpm:96}]};
    const beats = scoreOwnerView(project).diagnostics?.map(message=>typeof message==='object' && message.values.beat);
    assert.deepEqual(beats,['1']);
    const {reopened,standard} = reopenedTempoProject(project);
    for (const material of [project,reopened])
      assert.deepEqual(await tempoState(material),{tempos:[['0',833333],['1',600000],['2',625000]],end:2.5});
    assert.deepEqual(await tempoState(standard),{tempos:[['0',833333],['2',625000]],end:2.5});
  }
});

test('playback-only errors from an unwindowed source tail leave the project available for notation edits',async()=>{
  const project = projectWithVisible(tempoLeaf('<sound pizzicato="yes"/>'+quarter));
  const {reopened} = reopenedTempoProject(project);
  const editor = await createScoreOwnerEditor(reopened);
  assert.ok(editor.documentView().diagnostics?.length);
  const noteId = inspectScoreDocument(editor.documentView('visible')).notes[0]!.id;
  await editor.apply([{type:'set-lyric',noteId,verse:'1',text:'mi'}],0,{sourceId:'visible'});
  await assert.rejects(exportScoreMidi(editor.snapshot()),/pizzicato/i);
});

test('a textual tempo rate remains visible and editable in placed and retained sources',async()=>{
  const text = tempoLeaf('<direction><direction-type><metronome id="rate"><beat-unit>quarter</beat-unit><per-minute>ca. 84</per-minute></metronome></direction-type></direction>'+quarter);
  for (const placed of [false,true]) {
    const project = placed ? projectFromLeaf(text) : projectWithVisible(tempoLeaf(quarter),text);
    assert.ok(scoreOwnerView(project).diagnostics?.length);
    const {reopened} = reopenedTempoProject(project), id = reopened.sources[0]!.id;
    const editor = await createScoreOwnerEditor(reopened);
    const source = editor.documentView(id);
    assert.equal(parseMusicXml(source.xml,true).getElementById('rate')?.getElementsByTagName('per-minute')[0]?.textContent,'ca. 84');
    if (placed) assert.equal(parseMusicXml(editor.documentView().xml,true).getElementsByTagName('per-minute')[0]?.textContent,'ca. 84');
    await assert.rejects(exportScoreMidi(reopened),/numeric metronome/);
    const noteId = inspectScoreDocument(source).notes[0]!.id;
    const change = await editor.apply([{type:'set-lyric',noteId,verse:'1',text:'mi'}],0,{sourceId:id});
    assert.ok(change.document.version===3);
    const saved = reopenedTempoProject(change.document).reopened;
    assert.equal(parseMusicXml(scoreOwnerView(saved,id).xml,true).getElementsByTagName('text')[0]?.textContent,'mi');
  }
});

test('a full repeat retains the project tempo across its backward jump and a natural control tail',async()=>{
  for (const tail of [false,true]) {
    const start='<barline location="left"><repeat direction="forward"/></barline>';
    const end='<barline location="right"><repeat direction="backward"/></barline>';
    const pedal = '<sound soft-pedal="yes"><offset>1</offset></sound>';
    const project = projectFromLeaf(tempoLeaf(start+quarter,'<sound tempo="90"/>'+quarter+end+(tail?pedal:'')));
    const {standard,reopened} = reopenedTempoProject(project);
    for (const material of [project,reopened,standard]) {
      assert.deepEqual(await tempoState(material),{tempos:[['0',500000],['1',666667]],end:tail?5:4});
      const controls = timedMidi(await exportScoreMidi(material)).flatMap(({at,event})=>
        event.type==='controller' && event.controllerType===67 && event.value>0 ? [[at.toFraction(),event.value]] : []);
      assert.deepEqual(controls,tail?[['5',127]]:[]);
    }
  }
});

test('an extended Fine keeps a project tempo in the sounding tail of the last written note',async()=>{
  const half = quarter.replace('<duration>1','<duration>2');
  const phrase = tempoLeaf(half+'<sound fine="3"/>',half+'<sound dacapo="yes"/>');
  const conductor = tempoLeaf('<sound tempo="72"/>'+half,half,half,'<sound tempo="144"><offset>.5</offset></sound>'+quarter);
  for (const explicit of [false,true]) {
    const project = projectWithVisible(phrase,conductor);
    if (explicit) project.timing = {tempo:[{id:'first',at:'0',bpm:72},{id:'tail',at:'13/2',bpm:144}]};
    const {standard,reopened} = reopenedTempoProject(project);
    for (const material of [project,reopened,standard]) {
      assert.deepEqual(await tempoState(material),{tempos:[['0',833333],['13/2',416667]],end:7});
      const releases = timedMidi(await exportScoreMidi(material)).flatMap(({at,event})=>event.type==='noteOff'?[at.toFraction()]:[]);
      assert.deepEqual(releases,['2','4','7']);
    }
  }
});

test('recorded tempo changes keep their exact tick fractions when the preferred leaf resolution cannot fit',async()=>{
  for (const ppq of [127,960]) {
    const bytes = Uint8Array.from(writeMidi({header:{format:0,ticksPerBeat:ppq,numTracks:1},tracks:[[
      {type:'setTempo',deltaTime:0,microsecondsPerBeat:810123},{type:'noteOn',deltaTime:0,channel:0,noteNumber:67,velocity:70},
      {type:'setTempo',deltaTime:1,microsecondsPerBeat:620321},{type:'noteOff',deltaTime:ppq-1,channel:0,noteNumber:67,velocity:0},
      {type:'endOfTrack',deltaTime:0},
    ]]}));
    const recorded = (await importMidiScore(bytes,{title:'Recorded tempo'})).document;
    const project = projectWithVisible(tempoLeaf(quarter,quarter),recorded), {reopened,standard} = reopenedTempoProject(project);
    for (const material of [project,reopened,standard])
      assert.deepEqual(await tempoState(material),{tempos:[['0',810123],['1/'+ppq,620321]],end:2});
  }
});

test('unfolding a repeat keeps note offsets inside each transfer and lets the final release sound past the score',async()=>{
  const start = '<barline location="left"><repeat direction="forward"/></barline>';
  const back = '<barline location="right"><repeat direction="backward"/></barline>';
  const two = quarter.replace('<duration>1','<duration>2');
  for (const release of ['0.5','-0.5']) {
    const ending = two.replace('<note>','<note release="'+release+'">').replace('<step>C','<step>D');
    const project = projectFromLeaf(tempoLeaf(start+two,'<sound tempo="90"/>'+ending+back));
    const {standard,reopened} = reopenedTempoProject(project);
    for (const material of [project,reopened,standard]) {
      const endpoints = timedMidi(await exportScoreMidi(material)).flatMap(({at,event})=>
        (event.type==='noteOn'||event.type==='noteOff') && event.noteNumber===62 ? [[event.type,at.toFraction()]] : []);
      assert.deepEqual(endpoints,[['noteOn','2'],['noteOff',release==='0.5'?'4':'7/2'],['noteOn','6'],['noteOff',release==='0.5'?'17/2':'15/2']]);
    }
  }

  const early = quarter.replace('<note>','<note attack="-0.5">').replace('<step>C','<step>D');
  const project = projectFromLeaf(tempoLeaf('<sound tempo="90"/>'+quarter,start+early+back));
  const {standard,reopened} = reopenedTempoProject(project);
  for (const material of [project,reopened,standard]) {
    const attacks = timedMidi(await exportScoreMidi(material)).flatMap(({at,event})=>event.type==='noteOn' && event.noteNumber===62?[at.toFraction()]:[]);
    assert.deepEqual(attacks,['1/2','2']);
  }
});

test('incommensurate notation keeps a feasible MIDI duration and the project end on the quantized grid',async()=>{
  const units = (value:number) => '<attributes><divisions>'+value+'</divisions></attributes>';
  const skip = (duration:number) => '<forward><duration>'+duration+'</duration></forward>';
  const compare = async (source:ReturnType<typeof tempoLeaf>, expectedEnd:number, expectedNotes:number[][]) => {
    const project = projectFromLeaf(source), {reopened,standard} = reopenedTempoProject(project);
    for (const material of [source,project,reopened,standard]) {
      const bytes = await exportScoreMidi(material), ppqn = parseMidi(bytes).header.ticksPerBeat!;
      assert.equal(ppqn,32760);
      const events = timedMidi(bytes);
      const notes = events.flatMap(({at,event})=>event.type==='noteOn'||event.type==='noteOff'?[[event.noteNumber,at.mul(ppqn).valueOf()]]:[]);
      assert.deepEqual(notes,expectedNotes);
      assert.equal(Math.max(...events.filter(({event})=>event.type==='endOfTrack').map(({at})=>at.mul(ppqn).valueOf())),expectedEnd);
    }
  };
  await compare(tempoLeaf(units(241)+'<sound tempo="72"/>'+quarter+skip(240)+units(251)+quarter),32891,[[60,0],[60,136],[60,32760],[60,32891]]);
  for (const tempo of ['', '<sound tempo="72"/>','<sound tempo="72"><offset>3</offset></sound>']) {
    const source = tempoLeaf(units(60000)+tempo+skip(2)+quarter.replace('<duration>1','<duration>2')+skip(59999));
    await compare(source,32762,[[60,1],[60,2]]);
  }
});
