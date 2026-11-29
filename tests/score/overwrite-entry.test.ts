import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMidi, writeMidi } from 'midi-file';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { child, childElements, parseMusicXml, serializeMusicXml } from '../../src/score/xml.js';
import { indexMusicXml } from '../../src/score/index.js';
import { createSourceScoreTransaction } from '../../src/score/source-sync.js';
import { overwriteIntervals } from '../../src/score/overwrite-entry.js';
import { inspectOverwriteIntervals } from '../../src/score/overwrite-intervals.js';
import { continuation } from '../../src/score/rhythm-edit.js';
import Fraction from 'fraction.js';
import { importMidiScore } from '../../src/score/midi.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { performanceNotes } from '../../src/score/midi-performance.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { appendScoreSource } from '../../src/score/project.js';
import type { ScoreEdit, ScorePosition } from '../../src/score/types.js';
import { midiGroup, clipGroup } from './support/performance.js';

const position = { partId: 'P', voice: 'upper', staff: 1, measureIndex: 0, offset: '1' };
type Entry = Extract<ScoreEdit, { type: 'insert-event' }>;
const insert = (
  pos: ScorePosition = position,
  content: Entry['content'] = { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'G', octave: 4 } }] }
): Entry => ({
  type: 'insert-event',
  placement: 'overwrite',
  position: pos,
  duration: { value: 'quarter', dots: 0 },
  content,
});
const score = (...bars: string[]) =>
  importScoreDocument(
    '<score-partwise xmlns:x="urn:test"><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P">' +
      bars
        .map(
          (bar, i) =>
            '<measure number="' +
            (i + 1) +
            '">' +
            (i
              ? ''
              : '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>') +
            bar +
            '</measure>'
        )
        .join('') +
      '</part></score-partwise>'
  );
const held = (id: string, pitch = 'C', marks = '', chord = false) =>
  '<note id="' +
  id +
  '">' +
  (chord ? '<chord/>' : '') +
  '<pitch><step>' +
  pitch +
  '</step><octave>4</octave></pitch><duration>4</duration><voice>upper</voice><type>whole</type>' +
  marks +
  '</note>';

test('overwriting a middle beam slot with a chord keeps the beam on its rhythmic carrier', async () => {
  const eighth = (pitch: string, beam: string, staff: number) =>
    `<note id="${pitch}"><pitch><step>${pitch}</step><octave>4</octave></pitch><duration>1</duration><voice>upper</voice><type>eighth</type><staff>${staff}</staff><beam number="1" color="#665544">${beam}</beam></note>`;
  const original = score(
    '<attributes><divisions>2</divisions><staves>2</staves></attributes>' +
      eighth('C', 'begin', 1) +
      eighth('D', 'continue', 1) +
      eighth('E', 'end', 1) +
      '<backup><duration>3</duration></backup>' +
      eighth('G', 'begin', 2) +
      eighth('A', 'continue', 2) +
      eighth('B', 'end', 2)
  );
  const editor = await createScoreEditor(original);
  const entry = insert(
    { ...position, offset: '1/2' },
    {
      kind: 'chord',
      notes: [
        { kind: 'pitched', pitch: { step: 'F', octave: 4 } },
        { kind: 'pitched', pitch: { step: 'A', octave: 4 } },
      ],
    }
  );
  const { document } = await editor.apply([{ ...entry, duration: { value: 'eighth', dots: 0 } }], 0);
  const xml = parseMusicXml(document.xml);
  assert.deepEqual(
    inspectScoreDocument(document)
      .notes.filter((n) => n.pitch && n.staff === 1)
      .map((n) => [
        n.pitch!.step,
        n.at,
        n.chord,
        xml.getElementById(n.id)!.getElementsByTagName('beam')[0]?.textContent,
      ]),
    [
      ['C', '0', false, 'begin'],
      ['F', '1/2', false, 'continue'],
      ['A', '1/2', true, undefined],
      ['E', '1', false, 'end'],
    ]
  );
  assert.deepEqual(
    ['C', 'E'].map((id) => xml.getElementById(id)!.getElementsByTagName('beam')[0]!.getAttribute('color')),
    ['#665544', '#665544']
  );
  const lower = inspectScoreDocument(document).notes.filter(n => n.pitch && n.staff === 2);
  assert.deepEqual(new Map(lower.map(n => {
    const beam = child(xml.getElementById(n.id)!, 'beam')!;
    return [n.id, [n.at, beam.textContent, beam.getAttribute('color')]];
  })), new Map([
    ['G', ['0', 'begin', '#665544']],
    ['A', ['1/2', 'continue', '#665544']],
    ['B', ['1', 'end', '#665544']],
  ]));
});

test('entry overwrites one named voice, retaining held chord members, attack metadata and other voices in one undo step', async () => {
  const original = score(
    held('c', 'C', '<lyric><text>stay</text></lyric><x:detail>private</x:detail>') +
      held('e', 'E', '', true) +
      '<backup><duration>4</duration></backup>' +
      held('bass', 'A').replace('upper', 'lower')
  );
  const editor = await createScoreEditor(original);
  const entry = insert(),
    { placement: _placement, ...legacy } = entry;
  for (const e of [legacy, { ...entry, placement: 'empty' as const }])
    await assert.rejects(editor.apply([e], 0), /overlaps/);
  const result = await editor.apply([entry], 0);
  const view = inspectScoreDocument(result.document),
    compact = view.notes.map((n) => [n.voice, n.at, n.duration, n.midiPitch, n.chord]).sort();
  assert.deepEqual(
    compact,
    [
      ['upper', '0', '1', 60, false],
      ['upper', '0', '1', 64, true],
      ['upper', '1', '1', 67, false],
      ['upper', '2', '2', 60, false],
      ['upper', '2', '2', 64, true],
      ['lower', '0', '4', 69, false],
    ].sort()
  );
  assert.deepEqual(result.selection, [view.notes.find((n) => n.midiPitch === 67)!.id]);
  assert.deepEqual(result.cursor, { ...position, offset: '2' });
  assert.equal(
    parseMusicXml(result.document.xml).getElementById('c')!.getElementsByTagNameNS('urn:test', 'detail')[0]!
      .textContent,
    'private'
  );
  assert.deepEqual(await editor.undo(1), { ...original, revision: 2 });
  assert.deepEqual(await editor.redo(2), { ...result.document, revision: 3 });
});

test('rest entry across a bar separates the retained outer portions of a tied note', async () => {
  const original = score(
    held('a')
      .replace('id="a"', 'id="a" color="#113355" attack="0.25"')
      .replace('<voice>', '<tie type="start"/><voice>')
      .replace('</note>', '<notations><tied type="start"/></notations></note>'),
    held('b')
      .replace('id="b"', 'id="b" color="#446688" print-object="no" release="-0.25"')
      .replace('<voice>', '<tie type="stop"/><voice>')
      .replace('</note>', '<notations><tied type="stop"/></notations></note>')
  );
  const editor = await createScoreEditor(original);
  const result = await editor.apply([{ ...insert({ ...position, offset: '3' }, { kind: 'rest' }), duration: { value: 'half', dots: 0 } }], 0);
  const view = inspectScoreDocument(result.document);
  assert.deepEqual(
    view.notes.map((n) => [n.at, n.duration, n.kind]),
    [
      ['0', '3', 'pitched'],
      ['3', '1', 'rest'],
      ['4', '1', 'rest'],
      ['5', '1', 'pitched'],
      ['6', '2', 'pitched'],
    ]
  );
  assert.deepEqual(result.cursor, { ...position, measureIndex: 1, offset: '1' });
  assert.equal(result.selection.length, 2);
  assert.equal(view.annotations.filter((a) => a.kind === 'tie').length, 1);
  const survivors = [...indexMusicXml(parseMusicXml(result.document.xml)).notes.values()].filter(n => n.view.pitch);
  assert.deepEqual(survivors.map(({element, divisions}) => [
    element.getAttribute('color'), element.getAttribute('print-object'),
    ...['attack', 'release'].map(name => element.hasAttribute(name) ? new Fraction(element.getAttribute(name)!).div(divisions).toFraction() : null),
  ]), [
    ['#113355', null, '1/4', null], ['#446688', 'no', null, null], ['#446688', 'no', null, '-1/4'],
  ]);
  assert.deepEqual(await editor.undo(1), { ...original, revision: 2 });
  assert.deepEqual(await editor.redo(2), { ...result.document, revision: 3 });
});

test('overwriting an attack removes its lyric and complete attached span and rejects loss of foreign payload atomically', async () => {
  const editor = await createScoreEditor(
    score(
      held('a', 'C', '<notations><slur type="start"/></notations><lyric><text>old</text></lyric>'),
      held('b', 'D', '<notations><slur type="stop"/></notations><x:hold/>')
    )
  );
  const result = await editor.apply([insert({ ...position, offset: '0' })], 0);
  const view = inspectScoreDocument(result.document);
  assert.equal(
    view.annotations.some((a) => a.kind === 'slur' || a.kind === 'lyric' || a.kind === 'endpoint'),
    false
  );
  await assert.rejects(
    editor.apply([insert({ ...position, measureIndex: 1, offset: '0' })], 1),
    /annotations.*destination/
  );
  assert.deepEqual(editor.snapshot(), result.document);
});

test('inside a tuplet, overwrite uses its written ratio and keeps the original group selectable', async () => {
  const editor = await createScoreEditor(score('<note><rest/><duration>4</duration><voice>upper</voice></note>'));
  const tuplet = await editor.apply(
    [
      {
        type: 'create-tuplet',
        position: { ...position, offset: '0' },
        unit: { value: 'eighth', dots: 0 },
        actual: 3,
        normal: 2,
      },
    ],
    0
  );
  const entry = { ...insert({ ...position, offset: '0' }), duration: { value: 'eighth' as const, dots: 0 } };
  const original = await editor.apply([entry], 1);
  const result = await editor.apply([{ ...entry, content: { kind: 'rest' } }], 2);
  const view = inspectScoreDocument(result.document);
  assert.equal(result.cursor!.offset, '1/3');
  const bracket = await editor.apply(
    [{ type: 'edit-tuplet', tupletId: tuplet.tupletSelection!, change: { kind: 'bracket', visible: false } }],
    3
  );
  assert.equal(bracket.tupletSelection, tuplet.tupletSelection);
  assert.equal(view.notes.find((n) => n.id === result.selection[0])!.kind, 'rest');
  assert.equal(
    view.notes.some((n) => n.id === original.selection[0]),
    false
  );
});

test('split source MIDI retains raw outer ticks, port, channel, event identity, and release through export', async () => {
  const bytes = Uint8Array.from(
    writeMidi({
      header: { format: 0, numTracks: 1, ticksPerBeat: 100 },
      tracks: [
        [
          { type: 'portPrefix', deltaTime: 0, port: 3 },
          { type: 'noteOn', deltaTime: 3, channel: 5, noteNumber: 60, velocity: 92 },
          { type: 'portPrefix', deltaTime: 97, port: 7 },
          { type: 'portPrefix', deltaTime: 293, port: 3 },
          { type: 'noteOff', deltaTime: 12, channel: 5, noteNumber: 60, velocity: 29 },
          { type: 'endOfTrack', deltaTime: 0 },
        ],
      ],
    })
  );
  const { document } = await importMidiScore(bytes, { title: 'Ports', grid: '1/16' });
  const n = inspectScoreDocument(document).notes.find((n) => n.kind === 'pitched')!;
  const result = await (
    await createScoreEditor(document)
  ).apply([insert({ ...position, partId: n.partId, voice: n.voice }, { kind: 'rest' })], 0);
  const before = performanceNotes(midiGroup(document).performance),
    after = performanceNotes(midiGroup(result.document).performance);
  assert.equal(after[0]!.id, before[0]!.id);
  assert.deepEqual(
    after.map((n) => [n.startTick, n.endTick, n.port, n.channel, n.velocity, n.releaseVelocity]),
    [
      [3, 100, 3, 6, 92, 29],
      [200, 405, 3, 6, 92, 29],
    ]
  );
  const raw = parseMidi(await exportScoreMidi(result.document)).tracks.flatMap((track) => {
    let port = 0,
      tick = 0;
    return track.flatMap((e) => {
      tick += e.deltaTime;
      if (e.type === 'portPrefix') port = e.port;
      return e.type === 'noteOff' || e.type === 'noteOn' ? [[e.type, tick, port, e.channel, e.velocity]] : [];
    });
  });
  assert.deepEqual(raw, [
    ['noteOn', 3, 3, 5, 92],
    ['noteOff', 100, 3, 5, 29],
    ['noteOn', 200, 3, 5, 92],
    ['noteOff', 405, 3, 5, 29],
  ]);
});

test('Clip reattack keeps expressive source properties and exact exposed endpoints through export', async () => {
  const record = {
    pitch: 60,
    startTime: 0.03,
    duration: 4.02,
    velocity: 92,
    probability: 0.75,
    velocityDeviation: 3,
    releaseVelocity: 29,
  };
  const { document } = await importClipScore([record], { title: 'Clip', grid: '1/16' });
  const n = inspectScoreDocument(document).notes.find((n) => n.kind === 'pitched')!;
  const result = await (
    await createScoreEditor(document)
  ).apply([insert({ ...position, partId: n.partId, voice: n.voice }, { kind: 'rest' })], 0);
  const sources = clipGroup(result.document).sources;
  assert.deepEqual(
    sources.map(({ id, ...source }) => source),
    [
      { ...record, duration: 0.97 },
      { ...record, startTime: 2, duration: 2.05 },
    ]
  );
  assert.equal(sources[0]!.id, clipGroup(document).sources[0]!.id);
  assert.notEqual(sources[1]!.id, sources[0]!.id);
  assert.equal(
    parseMidi(await exportScoreMidi(result.document))
      .tracks.flat()
      .filter((e) => e.type === 'noteOn').length,
    2
  );
});

test('equivalent occurrence writes share one source edit while conflicting ranges and hidden crop tails reject atomically', async () => {
  const leaf = score(held('a'), held('b'));
  const project = appendScoreSource(leaf, leaf),
    first = project.occurrences[0]!;
  project.occurrences = [
    { ...first, id: 'full' },
    { ...first, id: 'crop', sourceStart: '1', sourceEnd: '5' },
  ];
  const editor = await createScoreOwnerEditor(project),
    parts = inspectScoreDocument(editor.documentView()).parts;
  const full = insert({ ...position, partId: parts[0]!.id, offset: '4/2' }),
    crop = insert({ ...position, partId: parts[1]!.id, offset: '1' });
  await assert.rejects(
    editor.apply([full, { ...crop, position: { ...crop.position, offset: '3/2' } }], 0),
    /same source item/
  );
  await assert.rejects(
    editor.apply([{ ...crop, position: { ...crop.position, measureIndex: 1, offset: '1/2' } }], 0),
    /occurrence|visible/
  );
  assert.deepEqual(editor.snapshot(), project);
  const result = await editor.apply([full, crop], 0);
  assert.equal(result.selection.length, 2);
  assert.equal(result.document.version, 3);
  if (result.document.version === 3)
    assert.equal(
      inspectScoreDocument(result.document.sources[0]!.document).notes.filter((n) => n.midiPitch === 67).length,
      1
    );
});

test('overwrite in a shared bar gap preserves the later tremolo and keeps occurrence claims on shared beats', async () => {
  const first = held('first', 'F').replace('<duration>4','<duration>2').replace('whole','half');
  const quarter = (id: string, step: string) => held(id,step).replace('<duration>4','<duration>1').replace('whole','quarter');
  const leaf = score(first, quarter('later','D') + quarter('end','E'));
  leaf.xml = leaf.xml.replace('<beats>4','<beats>2')
    .replace('</part-list>', '<score-part id="Q"><part-name>Q</part-name></score-part></part-list>')
    .replace('</score-partwise>', '<part id="Q"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>' +
      held('q1','B') + '</measure><measure number="2">' + held('q2','B') + '</measure></part></score-partwise>');
  const editor = await createScoreEditor(leaf);
  const marked = await editor.apply([{ type: 'insert-annotation', annotation: {
    kind: 'paired-tremolo', startNoteId: 'later', endNoteId: 'end', strokes: 3,
  } }], 0);
  const entry = { ...insert(position, { kind: 'rest' }), duration: { value: 'half' as const, dots: 0 } };
  const result = await editor.apply([entry], 1);
  for (const id of ['later','end']) assert.equal(parseMusicXml(result.document.xml).getElementById(id)!.toString(),
    parseMusicXml(marked.document.xml).getElementById(id)!.toString());
  assert.equal(inspectScoreDocument(result.document).annotations.find(mark => mark.kind === 'paired-tremolo')!.id, marked.annotationSelection);
  const project = appendScoreSource(leaf,leaf);
  project.occurrences[1]!.sourceId = project.occurrences[0]!.sourceId;
  const owner = await createScoreOwnerEditor(project), before = owner.snapshot(), notes = inspectScoreDocument(owner.documentView()).notes;
  const firstPart = notes.find(n => n.midiPitch === 65)!.partId, later = notes.filter(n => n.midiPitch === 62).at(-1)!;
  const pitch: ScoreEdit = { type:'set-pitch', noteId:later.id, pitch:{step:'A',octave:4} };
  const write = (offset: string) => ({ ...entry, position: { ...position, partId:firstPart, offset } });
  const next = await owner.apply([write('1'),pitch],0);
  assert.ok(next.document.version === 3);
  assert.equal(inspectScoreDocument(next.document.sources[0]!.document).notes.find(n => n.id === 'later')!.midiPitch, 69);
  assert.deepEqual(await owner.undo(1), { ...before, revision:2 });
  const overlapping = { ...entry, position: { ...position, partId:firstPart, measureIndex:1, offset:'0' } };
  await assert.rejects(owner.apply([overlapping,pitch],2), /same source item/);
  assert.equal(owner.canUndo,false);
});

test('different staves accept simultaneous source edits through repeated occurrences', async () => {
  const leaf = score(held('lower', 'C', '<staff>2</staff>'));
  leaf.xml = leaf.xml.replace('</time>', '</time><staves>2</staves>');
  const project = appendScoreSource(leaf, leaf);
  project.occurrences[1]!.sourceId = project.occurrences[0]!.sourceId;
  const editor = await createScoreOwnerEditor(project);
  const [first, repeat] = inspectScoreDocument(editor.documentView()).notes;
  const upper = insert({ ...position, partId: first!.partId });
  const pitch: ScoreEdit = { type: 'set-pitch', noteId: repeat!.id, pitch: { step: 'D', octave: 4 } };
  const lower = insert({ ...position, partId: repeat!.partId, staff: 2 }, { kind: 'rest' });
  for (const [revision, other] of [pitch, lower].entries()) {
    const result = await editor.apply([upper, other], revision * 2);
    assert.ok(result.document.version === 3);
    const notes = inspectScoreDocument(result.document.sources[0]!.document).notes;
    assert.deepEqual(notes.filter(n => n.staff === 1 && n.pitch).map(n => [n.at, n.duration, n.midiPitch]), [['1', '1', 67]]);
    assert.deepEqual(notes.filter(n => n.staff === 2 && n.pitch).map(n => [n.at, n.duration, n.midiPitch]), other === pitch
      ? [['0', '4', 62]] : [['0', '1', 60], ['2', '2', 60]]);
    assert.deepEqual(await editor.undo(result.document.revision), { ...project, revision: revision * 2 + 2 });
  }
});

test('a surviving technical stop follows the release fragment; an overwritten grace, lyric and articulation leave with their attack', async () => {
  const original = score(
    held('a', 'C', '<notations><technical><hammer-on type="start">H</hammer-on></technical></notations>'),
    held(
      'b',
      'D',
      '<notations><technical><hammer-on type="stop"/></technical><articulations><accent/></articulations></notations><lyric><text>away</text></lyric>'
    )
  );
  const editor = await createScoreEditor(original);
  const grace = await editor.apply(
    [
      {
        type: 'insert-annotation',
        annotation: { kind: 'grace', noteId: 'b', pitch: { step: 'E', octave: 4 }, style: 'acciaccatura' },
      },
    ],
    0
  );
  const before = inspectScoreDocument(grace.document).annotations.find((a) => a.kind === 'hammer-on')!;
  assert.ok(before.kind === 'hammer-on');
  const result = await editor.apply([insert({ ...position, measureIndex: 1, offset: '0' }, { kind: 'rest' })], 1);
  const view = inspectScoreDocument(result.document),
    span = view.annotations.find((a) => a.id === before.id);
  assert.ok(span?.kind === 'hammer-on');
  assert.equal(span.endEndpointId, before.endEndpointId);
  const last = view.notes.find((n) => n.id === span.endpoints.at(-1)!.noteId)!;
  assert.equal(last.at, '6');
  assert.equal(last.midiPitch, 62);
  assert.ok(!view.annotations.some((a) => a.kind === 'grace' || a.kind === 'lyric'));
  assert.ok(!view.notes.some((n) => n.articulations.length));
});

test('a surviving MusicXML link blocks removal of the target ID while preserving history', async () => {
  const editor = await createScoreEditor(
    score(held('a') + '<link xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="#a"/>')
  );
  const original = editor.snapshot();
  await assert.rejects(editor.apply([insert({ ...position, offset: '0' })], 0), /reference/);
  assert.deepEqual(editor.snapshot(), original);
  assert.equal(editor.canUndo, false);
});

test('the uncovered gaps, rests and occupied attacks in the interval become one selected chord', async () => {
  const editor = await createScoreEditor(
    score(
      '<forward><duration>1</duration></forward>' +
        held('b', 'B').replace('duration>4', 'duration>1') +
        '<note><rest/><duration>2</duration><voice>upper</voice></note>'
    )
  );
  const result = await editor.apply(
    [
      {
        ...insert(
          { ...position, offset: '0' },
          {
            kind: 'chord',
            notes: [
              { kind: 'pitched', pitch: { step: 'D', octave: 4 } },
              { kind: 'pitched', pitch: { step: 'F', octave: 4 } },
            ],
          }
        ),
        duration: { value: 'half', dots: 1 },
      },
    ],
    0
  );
  const notes = inspectScoreDocument(result.document).notes;
  assert.deepEqual(
    notes.map((n) => [n.at, n.duration, n.midiPitch]),
    [
      ['0', '3', 62],
      ['0', '3', 65],
      ['3', '1', undefined],
    ]
  );
  assert.deepEqual(
    result.selection,
    notes.slice(0, 2).map((n) => n.id)
  );
});

test('two source groups sharing a part keep their own Clip expressions and residuals when a default-group chord is entered', async () => {
  const captured = await importClipScore([{ pitch: 60, startTime: 0.03, duration: 4.02, velocity: 92 }], {
    title: 'Clip',
    grid: '1/16',
  });
  const leaf = appendScoreSource(captured.document, captured.document).sources[0]!.document;
  const originalGroup = leaf.groups[0]!;
  assert.ok(originalGroup.kind === 'clip');
  leaf.groups.push({ ...originalGroup, id: 'entry-default', sources: [], endpointResiduals: [] });
  leaf.defaults = leaf.defaults.map((d) => ({ ...d, groupId: 'entry-default' }));
  const part = inspectScoreDocument(leaf).notes.find((n) => n.kind === 'pitched')!;
  const result = await (
    await createScoreEditor(leaf)
  ).apply([insert({ ...position, partId: part.partId, voice: part.voice })], 0);
  assert.ok(result.document.version === 2);
  const [source, entered] = result.document.groups;
  assert.ok(source?.kind === 'clip' && entered?.kind === 'clip');
  assert.deepEqual(
    source.sources.map((n) => [n.pitch, n.startTime, n.duration, n.velocity]),
    [
      [60, 0.03, 0.97, 92],
      [60, 2, 2.05, 92],
    ]
  );
  assert.deepEqual(
    entered.sources.map((n) => [n.pitch, n.startTime, n.duration]),
    [[67, 1, 1]]
  );
  assert.equal(result.document.bindings.find((b) => b.noteId === result.selection[0])!.source.groupId, entered.id);
});

test('an alias cannot change the pitch of a sustain overwritten in the same revision', async () => {
  const leaf = score(held('a')),
    project = appendScoreSource(leaf, leaf);
  project.occurrences[1]!.sourceId = project.occurrences[0]!.sourceId;
  const editor = await createScoreOwnerEditor(project),
    view = inspectScoreDocument(editor.documentView());
  const [a, b] = view.notes;
  const entry = insert({ ...position, partId: a!.partId });
  const pitch = { type: 'set-pitch' as const, noteId: b!.id, pitch: { step: 'F' as const, octave: 4 } };
  for (const edits of [
    [pitch, entry],
    [entry, pitch],
  ])
    await assert.rejects(editor.apply(edits, 0), /same source item/);
  assert.deepEqual(editor.snapshot(), project);
});

test('two aliases cannot overwrite the same cross-staff sustain through overlapping windows', async () => {
  const segment = (id: string, staff: number, type: string) => held(id)
    .replace('<voice>', '<tie type="' + type + '"/><voice>').replace('</note>', '<staff>' + staff + '</staff></note>');
  const leaf = score(segment('first', 1, 'start'), segment('last', 2, 'stop'));
  leaf.xml = leaf.xml.replace('</time>', '</time><staves>2</staves>');
  const project = appendScoreSource(leaf, leaf);
  project.occurrences[1]!.sourceId = project.occurrences[0]!.sourceId;
  const editor = await createScoreOwnerEditor(project);
  const parts = inspectScoreDocument(editor.documentView()).parts;
  const writes = parts.map((part, i) => ({
    ...insert({ ...position, partId: part.id, offset: '3', staff: i + 1 }), duration: { value: 'half' as const, dots: 0 },
  }));
  assert.equal(writes.length, 2);
  await assert.rejects(editor.apply(writes, 0), /same source item/);
  assert.deepEqual(editor.snapshot(), project);
  assert.equal(editor.canUndo, false);
});

test('overwriting one double-note tremolo endpoint restores its partner to its independent written duration', async () => {
  const leaf = score(
    held('a').replace('<duration>4', '<duration>1').replace('whole', 'quarter') +
      held('b', 'D').replace('<duration>4', '<duration>1').replace('whole', 'quarter') +
      '<forward><duration>2</duration></forward>'
  );
  leaf.xml = leaf.xml.replace('</time>', '</time><staves>2</staves>');
  const editor = await createScoreEditor(leaf);
  const marked = await editor.apply(
    [
      {
        type: 'insert-annotation',
        annotation: { kind: 'paired-tremolo', startNoteId: 'a', endNoteId: 'b', strokes: 3 },
      },
    ],
    0
  );
  const lower = await editor.apply([insert({ ...position, offset: '0', staff: 2 })], 1);
  const before = parseMusicXml(marked.document.xml), after = parseMusicXml(lower.document.xml);
  for (const id of ['a', 'b']) assert.equal(after.getElementById(id)!.toString(), before.getElementById(id)!.toString());
  assert.equal(inspectScoreDocument(lower.document).annotations.find(a => a.kind === 'paired-tremolo')!.id, marked.annotationSelection);
  const result = await editor.apply([insert({ ...position, offset: '0' })], 2),
    xml = parseMusicXml(result.document.xml);
  assert.equal(xml.getElementsByTagName('tremolo').length, 0);
  assert.equal(xml.getElementById('b')!.getElementsByTagName('type')[0]!.textContent, 'quarter');
  assert.equal(result.cursor!.offset, '1');
});

test('TAB entry can reuse its overwritten string and still respects an overlapping string in another voice', async () => {
  const original = createScoreDocument({
    title: 'Guitar',
    parts: [{ id: 'P', name: 'Guitar', presetId: 'guitar-tab' }],
    measures: 1,
    meter: { beats: 4, beatType: 4 },
  });
  const editor = await createScoreEditor(original),
    first = inspectScoreDocument(original).notes[0]!;
  const voice = first.voice,
    tab = (string: number, fret: number): Entry['content'] => ({
      kind: 'chord',
      notes: [{ kind: 'tab', string, fret }],
    });
  await editor.apply(
    [
      { type: 'set-tab', noteId: first.id, string: 2, fret: 3 },
      insert({ ...position, offset: '1', voice: 'other' }, tab(1, 4)),
    ],
    0
  );
  const result = await editor.apply([insert({ ...position, voice }, tab(2, 7))], 1);
  const view = inspectScoreDocument(result.document);
  assert.deepEqual(
    view.notes.filter((n) => n.voice === voice).map((n) => [n.at, n.tab]),
    [
      ['0', { string: 2, fret: 3 }],
      ['1', { string: 2, fret: 7 }],
      ['2', { string: 2, fret: 3 }],
    ]
  );
  await assert.rejects(editor.apply([insert({ ...position, voice }, tab(1, 2))], 2), /strings/);
  assert.deepEqual(editor.snapshot(), result.document);
});

test('a single voice crossing staves keeps its surviving staff identities while entry uses the selected staff', async () => {
  const original = score(
    held('a')
      .replace('<voice>', '<tie type="start"/><voice>')
      .replace('</note>', '<staff>1</staff><notations><tied type="start"/></notations></note>'),
    held('b')
      .replace('<voice>', '<tie type="stop"/><voice>')
      .replace('</note>', '<staff>2</staff><notations><tied type="stop"/></notations></note>')
  );
  original.xml = original.xml.replace('</time>', '</time><staves>2</staves>');
  const editor = await createScoreEditor(original),
    r = await editor.apply([insert({ ...position, offset: '3', staff: 2 })], 0);
  const view = inspectScoreDocument(r.document);
  assert.deepEqual(new Map(view.notes.filter(n => n.pitch).map(n => [n.id, [n.midiPitch, n.at, n.duration, n.staff]])), new Map([
    ['a', [60, '0', '4', 1]],
    [r.selection[0]!, [67, '3', '1', 2]],
    ['b', [60, '4', '4', 2]],
  ]));
  const tie = view.annotations.find(a => a.kind === 'tie');
  assert.ok(tie?.kind === 'tie');
  assert.deepEqual(tie.endpoints.map(endpoint => endpoint.noteId), ['a', 'b']);
});

test('changing a cross-staff tuplet chord carrier leaves its mixed editorial layer on the surviving attack', async () => {
  const slot = (id: string, pitch: string, staff: number, marks = '', chord = false) =>
    `<note id="${id}">${chord ? '<chord/>' : ''}<pitch><step>${pitch}</step><octave>4</octave></pitch><duration>4</duration><voice>upper</voice><type>half</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification><staff>${staff}</staff>${marks}</note>`;
  const mixed = '<notations id="editorial" print-object="no" x:edition="one"><footnote xml:lang="fr">texte</footnote><level reference="yes">A</level>' +
    '<tuplet type="start" id="bracket" bracket="yes"/><articulations><accent id="accent"/></articulations><x:engraving/></notations>';
  const original = score('<attributes><divisions>3</divisions><staves>2</staves></attributes>' +
    slot('upper','C',1,mixed) + slot('lower','E',2,'',true) + slot('middle','F',1) +
    slot('end','G',1,'<notations><tuplet type="stop"/></notations>'));
  const editor = await createScoreEditor(original);
  const result = await editor.apply([insert({ ...position, offset: '2/3' }, { kind: 'rest' })], 0);
  const index = indexMusicXml(parseMusicXml(result.document.xml));
  const upper = index.notes.get('upper')!, lower = index.notes.get('lower')!;
  assert.deepEqual([upper.view.duration, upper.view.chord, upper.view.articulations, lower.view.duration, lower.view.chord],
    ['2/3', true, ['accent'], '4/3', false]);
  const sourceLayer = child(upper.element, 'notations')!, targetLayer = child(lower.element, 'notations')!;
  assert.equal(sourceLayer.getAttribute('id'), 'editorial');
  assert.equal(sourceLayer.getAttributeNS('urn:test','edition'), 'one');
  assert.equal(sourceLayer.getAttribute('print-object'), 'no');
  assert.equal(child(sourceLayer,'footnote')!.textContent, 'texte');
  assert.equal(child(sourceLayer,'level')!.getAttribute('reference'), 'yes');
  assert.equal(sourceLayer.getElementsByTagNameNS('urn:test','engraving').length, 1);
  assert.equal(sourceLayer.getElementsByTagName('accent')[0]!.getAttribute('id'), 'accent');
  assert.equal(targetLayer.getAttribute('print-object'), 'no');
  assert.equal(child(targetLayer,'tuplet')!.getAttribute('id'), 'bracket');
  const edited = await editor.apply([{ type:'edit-tuplet', tupletId:'bracket', change:{kind:'bracket',visible:false} }], 1);
  assert.equal(parseMusicXml(edited.document.xml).getElementById('bracket')!.getAttribute('bracket'), 'no');
  assert.deepEqual(await editor.undo(2), { ...result.document, revision:3 });
});

test('insertion window cleanup clips the targeted segment once while its cross-staff tail keeps its original onset', () => {
  const original = score(
    held('upper').replace('<voice>', '<tie type="start"/><voice>').replace('</note>', '<staff>1</staff></note>'),
    held('lower').replace('<voice>', '<tie type="stop"/><voice>').replace('</note>', '<staff>2</staff></note>')
  );
  const xml = parseMusicXml(original.xml.replace('</time>', '</time><staves>2</staves>'));
  createSourceScoreTransaction([], new Map()).apply(xml, {
    ...insert({ ...position, offset: '3' }, { kind: 'rest' }),
    duration: { value: 'half', dots: 0 }, insertion: { scope: 'voice' },
  });
  const pitched = [...indexMusicXml(xml).notes.values()].filter(n => n.view.pitch);
  assert.deepEqual(new Map(pitched.map(({ view }) => [view.id, [view.staff, view.at, view.duration]])), new Map([
    ['upper', [1, '0', '3']], ['lower', [2, '4', '4']],
  ]));
  for (const note of pitched) assert.deepEqual(childElements(note.element, 'tie'), []);
});

test('newly written unison ties remain independently editable alongside a sound-only tie on the other staff', async () => {
  const segment = (id: string, type: string) => held(id)
    .replace('<voice>', '<tie type="' + type + '"/><voice>').replace('</note>', '<staff>2</staff></note>');
  const original = score(segment('a', 'start'), segment('b', 'stop'));
  original.xml = original.xml.replace('</time>', '</time><staves>2</staves>');
  const editor = await createScoreEditor(original);
  const chord: Entry['content'] = { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'C', octave: 4 } }] };
  const result = await editor.apply([{
    ...insert({ ...position, offset: '3' }, chord), duration: { value: 'half', dots: 0 },
  }], 0);
  const written = parseMusicXml(result.document.xml);
  for (const id of ['a', 'b']) assert.equal(written.getElementById(id)!.getElementsByTagName('tied').length, 0);
  assert.equal(result.selection.length, 2);
  const changed = await editor.apply([{ type: 'set-pitch', noteId: result.selection[1]!, pitch: { step: 'D', octave: 4 } }], 1);
  assert.deepEqual(new Map(inspectScoreDocument(changed.document).notes.filter(n => n.pitch).map(n => [n.id, n.midiPitch])),
    new Map([['a', 60], ['b', 60], ...result.selection.map(id => [id, 62] as const)]));
  assert.deepEqual(await editor.undo(2), { ...result.document, revision: 3 });
});

test('overwritten unison chord members have separately editable tied tails on the same staff', async () => {
  const editor = await createScoreEditor(score(held('first') + held('second', 'C', '', true)));
  const entry = insert({ ...position, offset: '0' }, { kind: 'rest' });
  const result = await editor.apply([entry], 0);
  const notes = inspectScoreDocument(result.document).notes.filter(n => n.pitch);
  const target = notes.find(n => n.at === '2' && n.chord)!;
  const changed = await editor.apply([{ type: 'set-pitch', noteId: target.id, pitch: { step: 'D', octave: 4 } }], 1);
  const pitches = inspectScoreDocument(changed.document).notes.filter(n => n.pitch);
  assert.deepEqual(pitches.map(n => [n.at, n.duration, n.midiPitch]).sort(), [
    ['1', '1', 60], ['1', '1', 62], ['2', '2', 60], ['2', '2', 62],
  ]);
  assert.deepEqual(await editor.undo(2), { ...result.document, revision: 3 });
});

test('a divisi unison uses the last available tie number and rolls back an exhausted boundary', async () => {
  for (const count of [15, 16]) {
    const staffNotes = (edge: 'start' | 'stop') => Array.from({ length: count }, (_, i) => {
      const number = i + 1, staff = i + 2;
      return held(edge + staff).replace('<voice>', '<tie type="' + edge + '"/><voice>')
        .replace('</note>', '<staff>' + staff + '</staff><notations><tied type="' + edge + '" number="' + number + '"/></notations></note>');
    }).join('<backup><duration>4</duration></backup>');
    const original = score(staffNotes('start'), staffNotes('stop'));
    original.xml = original.xml.replace('</time>', '</time><staves>' + (count + 1) + '</staves>');
    const editor = await createScoreEditor(original);
    const entry = { ...insert({ ...position, offset: '3' }, {
      kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'C', octave: 4 } }],
    }), duration: { value: 'half' as const, dots: 0 } };
    if (count === 16) {
      await assert.rejects(editor.apply([entry], 0), /All tie numbers are occupied/);
      assert.deepEqual(editor.snapshot(), original);
      assert.equal(editor.canUndo, false);
    } else {
      const result = await editor.apply([entry], 0), xml = parseMusicXml(result.document.xml);
      for (const id of result.selection) assert.equal(xml.getElementById(id)!.getElementsByTagName('tied')[0]!.getAttribute('number'), '16');
      for (let number = 1; number <= count; number++) for (const edge of ['start', 'stop']) {
        const mark = xml.getElementById(edge + (number + 1))!.getElementsByTagName('tied')[0]!;
        assert.equal(mark.getAttribute('number'), String(number));
      }
      assert.deepEqual(await editor.undo(1), { ...original, revision: 2 });
    }
  }
});

test('disjoint and adjoining overwrite intervals split one written segment into independent performances', () => {
  const xml = parseMusicXml(score(held('c'), held('d', 'D')).xml);
  const index = indexMusicXml(xml);
  const cut = (start: string, end: string) => ({ ...position, start: new Fraction(start), end: new Fraction(end) });
  const cuts = [cut('5/2','3'), cut('1','3/2'), cut('2','5/2'), cut('2','9/4')];
  const { effects, plans, rewritten } = overwriteIntervals(index, inspectOverwriteIntervals(index, cuts), undefined, (note, at, end, keepAttack) => [{
    element: keepAttack ? note.element : continuation(note.element), measure: index.measures[0]!,
    at, duration: end.sub(at), group: note.chordLeaderId, staff: note.view.staff, voice: note.view.voice, leader: true,
  }]);
  assert.deepEqual(rewritten.map(n => n.view.id), ['c']);
  assert.deepEqual(effects.map(effect => {
    assert.ok(effect.source.kind === 'fragment');
    const written = plans.find(plan => plan.element.getAttribute('id') === effect.segmentIds[0])!;
    assert.equal(written.at.toFraction(), effect.after.start);
    assert.equal(written.at.add(written.duration).toFraction(), effect.after.end);
    return [effect.after.start, effect.after.end, effect.source.edge, effect.source.retain];
  }), [
    ['0', '1', 'attack', true],
    ['3/2', '2', 'interior', false],
    ['3', '4', 'release', false],
  ]);
});

test('Clip entry on alternating staves rearticulates the untouched middle segment on its written beats', async () => {
  const record = { pitch: 60, startTime: 0.0625, duration: 7.875, velocity: 91, releaseVelocity: 44, probability: 0.75, muted: true };
  const { document } = await importClipScore([record], { title: 'Piano', meter: { beats: 2, beatType: 4 }, grid: '1/16' });
  const oldNotes = inspectScoreDocument(document).notes.filter(n => n.pitch);
  const xml = parseMusicXml(document.xml);
  const staves = xml.createElement('staves');
  staves.textContent = '2';
  child(xml.getElementsByTagName('measure')[0]!, 'attributes')!.appendChild(staves);
  for (const n of oldNotes.filter(n => n.measureIndex % 2 === 1)) {
    const note = xml.getElementById(n.id)!;
    const staff = child(note, 'staff') ?? xml.createElement('staff');
    note.insertBefore(staff, child(note, 'notations') ?? null);
    staff.textContent = '2';
    note.setAttribute('color', '#345678');
  }
  const editor = await createScoreEditor({ ...document, xml: serializeMusicXml(xml) });
  const before = editor.snapshot(), root = oldNotes[0]!;
  const result = await editor.apply([{
    ...insert({ ...position, partId: root.partId, voice: root.voice }, { kind: 'rest' }),
    duration: { value: 'whole', dots: 0 },
  }], 0);
  const backing = clipGroup(result.document), printed = parseMusicXml(result.document.xml);
  const played = [...backing.sources].sort((a,b) => a.startTime - b.startTime);
  assert.deepEqual(played.map(({ id, ...source }) => source), [
    { ...record, duration: 0.9375 }, { ...record, startTime: 2, duration: 2 }, { ...record, startTime: 5, duration: 2.9375 },
  ]);
  assert.equal(played[0]!.id, clipGroup(before).sources[0]!.id);
  assert.equal(new Set(played.map(source => source.id)).size, 3);
  for (const [index, segment] of [[1, oldNotes[1]!], [2, oldNotes[3]!]] as const) {
    const binding = result.document.bindings.find(b => b.noteId === segment.id)!;
    assert.deepEqual(binding.source.sourceId, played[index]!.id);
    assert.equal(printed.getElementById(segment.id)!.getAttribute('color'), '#345678');
  }
  assert.deepEqual(await editor.undo(1), { ...before, revision: 2 });
});

test('retained tails are respelled for their onset transposition and still export the original sounding pitch', async () => {
  const midi = Uint8Array.from(
    writeMidi({
      header: { format: 0, numTracks: 1, ticksPerBeat: 100 },
      tracks: [
        [
          { type: 'noteOn', deltaTime: 0, channel: 3, noteNumber: 60, velocity: 90 },
          { type: 'noteOff', deltaTime: 400, channel: 3, noteNumber: 60, velocity: 30 },
          { type: 'endOfTrack', deltaTime: 0 },
        ],
      ],
    })
  );
  const clip = await importClipScore([{ pitch: 60, startTime: 0, duration: 4, velocity: 90 }], {
    title: 'Clip',
    grid: '1/16',
  });
  for (const doc of [
    score(held('held')),
    (await importMidiScore(midi, { title: 'MIDI', grid: '1/16' })).document,
    clip.document,
  ]) {
    const note = inspectScoreDocument(doc).notes.find((n) => n.kind === 'pitched')!;
    const xml = parseMusicXml(doc.xml),
      units = Number(xml.getElementsByTagName('divisions')[0]!.textContent);
    const transpose =
      '<backup><duration>' +
      3 * units +
      '</duration></backup><attributes><transpose><diatonic>1</diatonic><chromatic>2</chromatic></transpose></attributes><forward><duration>' +
      3 * units +
      '</duration></forward>';
    const original = { ...doc, xml: doc.xml.replace('</measure>', transpose + '</measure>') };
    const editor = await createScoreEditor(original);
    const result = await editor.apply(
      [insert({ ...position, partId: note.partId, voice: note.voice }, { kind: 'rest' })],
      0
    );
    const notes = inspectScoreDocument(result.document).notes.filter((n) => n.kind === 'pitched');
    assert.deepEqual(
      notes.map((n) => [n.at, n.midiPitch, n.pitch]),
      [
        ['0', 60, { step: 'C', octave: 4 }],
        ['2', 60, { step: 'B', alter: -1, octave: 3 }],
      ]
    );
    assert.deepEqual(
      parseMidi(await exportScoreMidi(result.document))
        .tracks.flat()
        .flatMap((e) => (e.type === 'noteOn' ? [e.noteNumber] : [])),
      [60, 60]
    );
    if (doc.groups.some(group=>group.kind==='midi'))
      assert.deepEqual(
        performanceNotes(midiGroup(result.document).performance).map((n) => n.pitch),
        [60, 60]
      );
    if (doc.groups.some(group=>group.kind==='clip'))
      assert.deepEqual(
        clipGroup(result.document).sources.map((n) => n.pitch),
        [60, 60]
      );
  }
});

const slurredPair = () =>
  score(
    held('first', 'C', '<notations><slur id="start" type="start"/></notations>').replace('<duration>4', '<duration>1') +
      held('last', 'D', '<notations><slur id="stop" type="stop"/></notations>').replace('<duration>4', '<duration>3')
  );
test('each occurrence must show both the removed attack and its dependent marking writes', async () => {
  const leaf = slurredPair(),
    project = appendScoreSource(leaf, leaf);
  const source = project.occurrences[0]!;
  project.occurrences = [
    { ...source, id: 'full' },
    { ...source, id: 'crop', sourceStart: '0', sourceEnd: '1' },
  ];
  const editor = await createScoreOwnerEditor(project),
    parts = inspectScoreDocument(editor.documentView()).parts;
  const enter = (partId: string) => insert({ ...position, partId, offset: '0' }, { kind: 'rest' });
  for (const ids of [[parts[1]!.id], [parts[0]!.id, parts[1]!.id], [parts[1]!.id, parts[0]!.id]]) {
    await assert.rejects(editor.apply(ids.map(enter), 0), /marking outside this visible interval/);
    assert.deepEqual(editor.snapshot(), project);
    assert.equal(editor.canUndo, false);
  }
  const result = await editor.apply([enter('P')], 0, { sourceId: source.sourceId });
  assert.ok(result.document.version === 3);
  assert.equal(
    inspectScoreDocument(result.document.sources[0]!.document).annotations.some((a) => a.kind === 'slur'),
    false
  );
  assert.deepEqual(result.document.sources[1], project.sources[1]);
  assert.deepEqual(await editor.undo(1), { ...project, revision: 2 });
});

test('a crop accepts a visible partner and protects a surviving endpoint that would move past its right edge', async () => {
  const leaf = slurredPair(),
    project = appendScoreSource(leaf, leaf),
    source = project.occurrences[0]!;
  project.occurrences = [{ ...source, id: 'crop', sourceStart: '0', sourceEnd: '2' }];
  const editor = await createScoreOwnerEditor(project),
    partId = inspectScoreDocument(editor.documentView()).parts[0]!.id;
  await assert.rejects(
    editor.apply([insert({ ...position, partId, offset: '1' }, { kind: 'rest' })], 0),
    /marking outside this visible interval/
  );
  assert.deepEqual(editor.snapshot(), project);
  const result = await editor.apply([insert({ ...position, partId, offset: '0' }, { kind: 'rest' })], 0);
  assert.ok(result.document.version === 3);
  assert.equal(
    inspectScoreDocument(result.document.sources[0]!.document).annotations.some((a) => a.kind === 'slur'),
    false
  );
});

test('a retained glissando or trill stop migrates with its XML identity and foreign metadata; an unresolved stop rejects', async () => {
  for (const [tag, nested] of [
    ['glissando', false],
    ['wavy-line', true],
  ] as const) {
    const mark = (type: string) =>
      '<notations>' +
      (nested ? '<ornaments>' : '') +
      '<' +
      tag +
      ' id="' +
      type +
      '" type="' +
      type +
      '" number="1" x:detail="editorial"/>' +
      (nested ? '</ornaments>' : '') +
      '</notations>';
    const original = score(
      held('a', 'C', mark('start')).replace('<duration>4', '<duration>1') +
        held('b', 'D', mark('stop')).replace('<duration>4', '<duration>3')
    );
    const editor = await createScoreEditor(original);
    const result = await editor.apply([insert(position, { kind: 'rest' })], 0),
      xml = parseMusicXml(result.document.xml);
    const target = inspectScoreDocument(result.document).notes.find((n) => n.at === '2')!;
    const stop = xml.getElementById(target.id)!.getElementsByTagName(tag)[0]!;
    assert.equal(stop.getAttribute('id'), 'stop');
    assert.equal(stop.getAttributeNS('urn:test', 'detail'), 'editorial');
    assert.equal(xml.getElementById('a')!.getElementsByTagName(tag)[0]!.getAttribute('id'), 'start');
    const broken = await createScoreEditor(
      score(
        held('a').replace('<duration>4', '<duration>1') +
          held('b', 'D', mark('stop')).replace('<duration>4', '<duration>3')
      )
    );
    const before = broken.snapshot();
    await assert.rejects(broken.apply([insert(position, { kind: 'rest' })], 0), /Resolve the note’s marking endpoints/);
    assert.deepEqual(broken.snapshot(), before);
  }
});
