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
  importPortableScore,
} from '../../src/score/project.js';
import { exportProjectMidi } from '../../src/score/midi-export-mixed.js';

import Fraction from 'fraction.js';
import { importMidiScore } from '../../src/score/midi.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { scoreWorkspaceState } from '../../src/score/workspace-state.js';
import { parseMusicXml, serializeMusicXml } from '../../src/score/xml.js';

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
});
