import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { indexMusicXml } from '../../src/score/index.js';
import { parseMusicXml } from '../../src/score/xml.js';
import type { ScoreDocument } from '../../src/score/types.js';

const note = (id: string, step: string, length = 1, extra = '', staff = 1) =>
  `<note id="${id}">${extra}<pitch><step>${step}</step><octave>4</octave></pitch><duration>${length}</duration><voice>1</voice><staff>${staff}</staff></note>`;
const fixture = (first: string, second?: string) => {
  const parts = [first, ...(second ? [second] : [])];
  return importScoreDocument(
    `<score-partwise version="4.0"><part-list>${parts.map((_, i) => `<score-part id="P${i + 1}"><part-name>P</part-name></score-part>`).join('')}</part-list>${parts.map((body, i) => `<part id="P${i + 1}"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>${body}</measure></part>`).join('')}</score-partwise>`
  );
};
const pos = (offset: string) => ({ partId: 'P1', measureIndex: 0, offset, staff: 1, voice: '1' });
const notes = (doc: ScoreDocument) =>
  [...indexMusicXml(parseMusicXml(doc.xml)).notes.values()].map((n) => n.view).filter((n) => n.kind === 'pitched');
const pitchAt = (doc: ScoreDocument) =>
  notes(doc)
    .filter((n) => n.partId === 'P1' && n.staff === 1)
    .map((n) => [n.pitch?.step, n.at])
    .sort((a, b) => Number(a[1]) - Number(b[1]));
for (const scope of ['voice', 'part', 'score'] as const)
  test(`insert event moves exactly the ${scope} timeline`, async () => {
    const body =
      note('c', 'C') + note('d', 'D') + '<backup><duration>1</duration></backup>' + note('f', 'F', 1, '', 2);
    const editor = await createScoreEditor(fixture(body, note('g', 'G') + note('a', 'A')));
    const result = await editor.apply(
      [
        {
          type: 'insert-event',
          position: pos('1'),
          duration: { value: 'quarter', dots: 0 },
          content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'E', octave: 4 } }] },
          insertion: { scope },
        },
      ],
      0
    );
    assert.deepEqual(pitchAt(result.document), [
      ['C', '0'],
      ['E', '1'],
      ['D', '2'],
    ]);
    assert.equal(notes(result.document).find((n) => n.id === 'f')!.at, scope === 'voice' ? '1' : '2');
    assert.equal(notes(result.document).find((n) => n.id === 'a')!.at, scope === 'score' ? '2' : '1');
  });
test('lengthening a chord shifts the next attack; closing a whole chord consumes its interval only once', async () => {
  const editor = await createScoreEditor(fixture(note('c', 'C') + note('e', 'E', 1, '<chord/>') + note('d', 'D')));
  const insertion = { scope: 'voice' } as const;
  const longer = await editor.apply(
    [{ type: 'set-duration', noteIds: ['c'], duration: { value: 'half', dots: 0 }, insertion }],
    0
  );
  assert.deepEqual(
    notes(longer.document).map((n) => [n.id, n.at, n.duration]),
    [
      ['c', '0', '2'],
      ['e', '0', '2'],
      ['d', '2', '1'],
    ]
  );
  const partial = await editor.apply([{ type: 'delete-events', noteIds: ['e'], insertion }], 1);
  assert.equal(notes(partial.document).find((n) => n.id === 'd')!.at, '2');
  await editor.undo(2);
  const closed = await editor.apply([{ type: 'delete-events', noteIds: ['c', 'e'], insertion }], 3);
  assert.deepEqual(pitchAt(closed.document), [['D', '0']]);
});
test('clipboard insertion opens the entire fragment once; undo and failed paste publish no intermediate edit', async () => {
  const editor = await createScoreEditor(fixture(note('c', 'C') + note('d', 'D') + note('f', 'F')));
  const { text } = editor.prepareClipboard(['c', 'd'], 'd', 0);
  const insertion = { scope: 'voice' } as const;
  const before = editor.snapshot();
  await assert.rejects(
    editor.pasteClipboard(text, { ...pos('2'), insertion }, [{ lane: 'missing', to: pos('1') }], 0)
  );
  assert.deepEqual(editor.snapshot(), before);
  const pasted = await editor.pasteClipboard(text, { ...pos('2'), insertion }, undefined, 0);
  assert.deepEqual(pitchAt(pasted.document), [
    ['C', '0'],
    ['C', '1'],
    ['D', '2'],
    ['D', '3'],
    ['F', '4'],
  ]);
  assert.equal(pasted.document.revision, 1);
  assert.equal((await editor.undo(1)).xml, before.xml);
  const cut = await editor.cutClipboard(['c', 'd'], 'c', 2, {}, insertion);
  assert.deepEqual(pitchAt(cut.document), [['F', '0']]);
});

import { importClipScore } from '../../src/score/clip-source.js';
import { importMidiScore } from '../../src/score/midi.js';
import { performanceNotes } from '../../src/score/midi-performance.js';
import { writeMidi } from 'midi-file';
import { midiBacking, clipBacking } from './support/performance.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { appendScoreSource } from '../../src/score/project.js';

for (const scope of ['voice', 'score'] as const)
  test(`${scope} ripple preserves MIDI endpoints and applies controller ownership`, async () => {
    const original = (
      await importMidiScore(
        Uint8Array.from(
          writeMidi({
            header: { format: 0, numTracks: 1, ticksPerBeat: 480 },
            tracks: [
              [
                { type: 'noteOn', deltaTime: 3, channel: 0, noteNumber: 60, velocity: 81 },
                { type: 'noteOff', deltaTime: 480, channel: 0, noteNumber: 60, velocity: 37 },
                { type: 'controller', deltaTime: 477, channel: 0, controllerType: 64, value: 127 },
                { type: 'noteOn', deltaTime: 3, channel: 0, noteNumber: 62, velocity: 92 },
                { type: 'noteOff', deltaTime: 480, channel: 0, noteNumber: 62, velocity: 44 },
                { type: 'endOfTrack', deltaTime: 1437 },
              ],
            ],
          })
        ),
        { title: 'MIDI', grid: '1/16' }
      )
    ).document;
    const originalMidi = midiBacking(original),
      editor = await createScoreEditor(original);
    const root = notes(original)[0]!,
      position = { ...pos('1'), partId: root.partId, staff: root.staff, voice: root.voice };
    const changed = await editor.apply([{ type: 'insert-time', position, scope, durationBeats: '1' }], 0),
      after = midiBacking(changed.document);
    assert.deepEqual(
      performanceNotes(after.performance).map((n) => [n.startTick, n.endTick, n.velocity, n.releaseVelocity]),
      [
        [3, 483, 81, 37],
        [1443, 1923, 92, 44],
      ]
    );
    assert.deepEqual(after.endpointResiduals, originalMidi.endpointResiduals);
    const cc = originalMidi.performance.tracks[0]!.events.find(
      (e) => e.kind === 'channel' && e.status >> 4 === 11
    )!;
    assert.deepEqual(
      after.performance.tracks[0]!.events.find((e) => e.id === cc.id),
      { ...cc, tick: scope === 'score' ? 1440 : 960 }
    );
    assert.deepEqual(
      midiBacking((await editor.apply([{ type: 'remove-time', position, scope, durationBeats: '1' }], 1)).document)
        .performance.tracks[0]!.events,
      originalMidi.performance.tracks[0]!.events
    );
  });
test('Clip sustain crosses the insertion at a tied barline, retains expression, source identity and exact residuals', async () => {
  const note = {
    pitch: 60,
    startTime: 3.01,
    duration: 2.03,
    velocity: 91,
    releaseVelocity: 42,
    probability: 0.7,
    velocityDeviation: 2,
    muted: true,
  };
  const original = (await importClipScore([note], { title: 'Clip', sourceEndBeat: 8, grid: '1/16' })).document,
    before = clipBacking(original);
  const editor = await createScoreEditor(original),
    root = notes(original)[0]!;
  const result = await editor.apply(
    [
      {
        type: 'insert-time',
        position: { ...pos('0'), partId: root.partId, voice: root.voice, measureIndex: 1 },
        scope: 'voice',
        durationBeats: '1',
      },
    ],
    0
  );
  const resultBacking = clipBacking(result.document);
  assert.deepEqual(resultBacking.sources, [{ ...before.sources[0], duration: 3.03 }]);
  assert.deepEqual(resultBacking.endpointResiduals, before.endpointResiduals);
  for (const binding of before.bindings.filter((b) => b.sourceIds.includes(before.sources[0]!.id)))
    assert.ok(
      resultBacking.bindings.some((b) => b.noteId === binding.noteId && b.sourceIds.includes(before.sources[0]!.id))
    );
  assert.deepEqual(clipBacking(await editor.undo(1)), before);
});
test('explicit source edits update repeated occurrences and preserve arrangement origins and other sources', async () => {
  const original = appendScoreSource(fixture(note('c', 'C') + note('d', 'D')), fixture(note('f', 'F')));
  const editor = await createScoreOwnerEditor(original),
    first = original.sources[0]!;
  const repeat = await editor.apply([{ type: 'place-occurrence', sourceId: first.id, at: '8' }], 0);
  if (repeat.document.version !== 3) assert.fail();
  const change = { type: 'insert-time', position: pos('1'), scope: 'score', durationBeats: '1' } as const;
  await assert.rejects(editor.apply([change], 1));
  const result = await editor.apply([change], 1, { sourceId: first.id });
  if (result.document.version !== 3) assert.fail();
  assert.deepEqual(result.document.occurrences, repeat.document.occurrences);
  assert.equal(result.document.sources[1]!.document.xml, original.sources[1]!.document.xml);
  assert.deepEqual(pitchAt(result.document.sources[0]!.document), [
    ['C', '0'],
    ['D', '2'],
  ]);
});

test('entry in a triplet opens one third of a beat and keeps both tuplet boundaries selectable', async () => {
  const editor = await createScoreEditor(fixture(note('c', 'C', 4)));
  await editor.apply([{ type: 'delete-note', noteId: 'c' }], 0);
  const tuple = await editor.apply(
    [{ type: 'create-tuplet', position: pos('0'), actual: 3, normal: 2, unit: { value: 'eighth', dots: 0 } }],
    1
  );
  const result = await editor.apply(
    [
      {
        type: 'insert-event',
        position: pos('1/3'),
        duration: { value: 'eighth', dots: 0 },
        content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'D', octave: 4 } }] },
        insertion: { scope: 'voice' },
      },
    ],
    2
  );
  assert.deepEqual(
    notes(result.document).map((n) => [n.at, n.duration]),
    [['1/3', '1/3']]
  );
  assert.ok(tuple.tupletSelection && parseMusicXml(result.document.xml).getElementById(tuple.tupletSelection));
});
test('insertion inside a lyric-bearing sustain keeps the original attack and gives the release its remaining duration', async () => {
  const held = note('held', 'C', 3).replace('</note>', '<lyric id="lyric"><text>stay</text></lyric></note>');
  const editor = await createScoreEditor(fixture(held));
  const r = await editor.apply(
    [
      {
        type: 'insert-event',
        position: pos('1'),
        duration: { value: 'quarter', dots: 0 },
        content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'D', octave: 4 } }] },
        insertion: { scope: 'voice' },
      },
    ],
    0
  );
  const events = notes(r.document).sort((a, b) => Number(a.at) - Number(b.at));
  assert.deepEqual(
    events.slice(0, 2).map((n) => [n.pitch?.step, n.at, n.duration]),
    [
      ['C', '0', '1'],
      ['D', '1', '1'],
    ]
  );
  const tail = events.slice(2);
  assert.equal(tail[0]!.at, '2');
  assert.ok(tail.every((n) => n.pitch?.step === 'C'));
  assert.equal(
    tail.reduce((sum, n) => sum + Number(n.duration), 0),
    2
  );
  assert.ok(parseMusicXml(r.document.xml).getElementById('held')!.getElementsByTagName('lyric').length);
});
test('a scoped direction crossing the bar retains its ID and new measure; public tempo remains at its beat', async () => {
  const data =
    note('c', 'C', 3) +
    '<direction><direction-type><words id="mark">swing</words></direction-type><voice>1</voice><staff>1</staff></direction><sound tempo="80"/>' +
    note('d', 'D');
  const editor = await createScoreEditor(fixture(data));
  const r = await editor.apply(
    [{ type: 'insert-time', scope: 'voice', position: pos('1'), durationBeats: '2' }],
    0
  );
  const index = indexMusicXml(parseMusicXml(r.document.xml));
  const mark = index.annotations.annotations.find((a) => a.element.getAttribute('id') === 'mark')!.view;
  assert.equal(mark.position.measureIndex, 1);
  assert.equal(mark.position.offset, '1');
  const bar = index.measures[0]!,
    tempo = bar.entries.find((e) => e.node.localName === 'sound')!;
  assert.equal(tempo.before.toFraction(), '3');
});
test('an explicit time insertion re-spells a styled sustain across the bar with its original playback dynamics', async () => {
  const long = note('c', 'C', 4).replace('id="c"', 'id="c" print-object="no" print-spacing="no" color="#287068" dynamics="90"');
  const editor = await createScoreEditor(fixture(long));
  const { document } = await editor.apply([{ type: 'insert-time', scope: 'voice', position: pos('1'), durationBeats: '1' }], 0);
  const pieces = [...indexMusicXml(parseMusicXml(document.xml)).notes.values()].filter(n => n.view.pitch);
  assert.deepEqual(pieces.map(n => [n.view.at, n.view.duration]), [['0', '4'], ['4', '1']]);
  for (const { element } of pieces)
    assert.deepEqual(['print-object', 'print-spacing', 'color', 'dynamics'].map(a => element.getAttribute(a)), ['no', 'no', '#287068', '90']);
});
test('a failed contraction identifies its opaque measure and rolls back the whole batch', async () => {
  const data = note('c', 'C') + note('d', 'D').replace('</note>', '<x:extra xmlns:x="urn:vendor"/></note>');
  const editor = await createScoreEditor(fixture(data)),
    before = editor.snapshot();
  await assert.rejects(
    editor.apply(
      [
        { type: 'set-pitch', noteId: 'c', pitch: { step: 'A', octave: 4 } },
        { type: 'remove-time', scope: 'voice', position: pos('1'), durationBeats: '1' },
      ],
      0
    ),
    /P1.*measure 1/i
  );
  assert.deepEqual(editor.snapshot(), before);
  assert.equal(editor.canUndo, false);
});
test('unequal meters map the same shared beat across parts and retain both later attacks', async () => {
  const source = fixture(note('c', 'C', 3), note('f', 'F', 4));
  const xml = source.xml
    .replace('<beats>4</beats>', '<beats>3</beats>')
    .replace('</measure></part>', '</measure><measure number="2">' + note('d', 'D') + '</measure></part>');
  const start = xml.lastIndexOf('</measure></part>');
  const editor = await createScoreEditor(
    importScoreDocument(xml.slice(0, start) + '</measure><measure number="2">' + note('a', 'A') + xml.slice(start))
  );
  const result = await editor.apply(
    [{ type: 'insert-time', position: { ...pos('0'), measureIndex: 1 }, durationBeats: '1', scope: 'score' }],
    0
  );
  const index = indexMusicXml(parseMusicXml(result.document.xml));
  assert.equal(index.notes.get('d')!.view.at, '5');
  assert.equal(index.notes.get('a')!.view.at, '5');
});

test('clipboard insertion splits a held destination and keeps its outside sound; an unrepresentable pasted pitch rolls the gap back', async () => {
  const from = await createScoreEditor(fixture(note('copy', 'D')));
  const text = from.prepareClipboard(['copy'], 'copy', 0).text;
  const editor = await createScoreEditor(fixture(note('held', 'C', 3)));
  const target = { ...pos('1'), insertion: { scope: 'voice' as const } };
  const r = await editor.pasteClipboard(text, target, undefined, 0);
  const events = notes(r.document);
  assert.ok(events.some((n) => n.id === 'held' && n.at === '0' && n.duration === '1'));
  assert.ok(events.some((n) => n.pitch?.step === 'D' && n.at === '1'));
  assert.ok(events.some((n) => n.pitch?.step === 'C' && n.at === '2'));
  const low = await createScoreEditor(
    importScoreDocument(fixture(note('low', 'C')).xml.replace('<octave>4</octave>', '<octave>0</octave>'))
  );
  const transposing = await createScoreEditor(
    importScoreDocument(
      fixture(note('held', 'C', 3)).xml.replace(
        '</attributes>',
        '<transpose><chromatic>36</chromatic></transpose></attributes>'
      )
    )
  );
  const original = transposing.snapshot();
  await assert.rejects(
    transposing.pasteClipboard(low.prepareClipboard(['low'], 'low', 0).text, target, undefined, 0)
  );
  assert.deepEqual(transposing.snapshot(), original);
  assert.equal(transposing.canUndo, false);
});

test('voice insertion paste admits concurrent lower-staff music and keeps its marked rest', async () => {
  const source = await createScoreEditor(fixture(note('copy', 'E', 2)));
  const text = source.prepareClipboard(['copy'], 'copy', 0).text;
  const lowerRest =
    '<note id="lower-rest"><rest/><duration>1</duration><voice>1</voice><staff>2</staff><lyric><text>count</text></lyric></note>';
  const score = fixture(
    note('upper', 'C', 2) + '<backup><duration>1</duration></backup>' + note('lower', 'F', 1, '', 2) + lowerRest
  );
  const editor = await createScoreEditor(score);
  const changed = await editor.pasteClipboard(text, { ...pos('1'), insertion: { scope: 'voice' } }, undefined, 0);
  const after = indexMusicXml(parseMusicXml(changed.document.xml));
  const pasted = [...after.notes.values()].map((n) => n.view).filter((n) => n.pitch?.step === 'E');
  assert.ok(pasted.every((n) => n.staff === 1));
  assert.equal(pasted[0]!.at, '1');
  assert.equal(
    pasted.reduce((sum, n) => sum + Number(n.duration), 0),
    2
  );
  assert.deepEqual(
    ['lower', 'lower-rest'].map((id) => [after.notes.get(id)?.view.staff, after.notes.get(id)?.view.at]),
    [
      [2, '1'],
      [2, '2'],
    ]
  );
  assert.equal(after.notes.get('lower-rest')!.element.getElementsByTagName('lyric')[0]!.textContent, 'count');
});

test('time rewrites preserve foreign XML, comments and processing instructions on lane fields', async () => {
  const payload = '<v:anchor xmlns:v="urn:vendor">engraving</v:anchor><!-- lane --><?engrave offset?>';
  const body =
    note('a', 'C') +
    note('b', 'D')
      .replace('<voice>1', '<voice>1' + payload)
      .replace('<staff>1', '<staff>1' + payload);
  const editor = await createScoreEditor(fixture(body));
  const result = await editor.apply(
    [{ type: 'insert-time', scope: 'voice', position: pos('1'), durationBeats: '1' }],
    0
  );
  const n = indexMusicXml(parseMusicXml(result.document.xml)).notes.get('b')!;
  assert.equal(n.view.at, '2');
  const transform = await editor.apply(
    [
      {
        type: 'transform-events',
        mode: 'move',
        noteIds: ['b'],
        anchorNoteId: 'b',
        target: { partId: 'P1', sharedAt: '2' },
        lanes: [{ from: { partId: 'P1', staff: 1, voice: '1' }, to: { partId: 'P1', staff: 2, voice: '2' } }],
      },
    ],
    1
  );
  const moved = indexMusicXml(parseMusicXml(transform.document.xml)).notes.get('b')!;
  for (const [entry, value] of [
    [n, '1'],
    [moved, '2'],
  ] as const)
    for (const field of ['voice', 'staff']) {
      assert.equal(String(field === 'voice' ? entry.view.voice : entry.view.staff), value);
      const laneField = entry.element.getElementsByTagName(field)[0]!;
      assert.equal(laneField.getElementsByTagNameNS('urn:vendor', 'anchor')[0]!.textContent, 'engraving');
      const nodes = Array.from(laneField.childNodes);
      assert.deepEqual(
        nodes.map((child) => [child.nodeType, child.nodeName, child.nodeValue]),
        [
          [3, '#text', value],
          [1, 'v:anchor', null],
          [8, '#comment', ' lane '],
          [7, 'engrave', 'offset'],
        ]
      );
    }
});

test('removing the tied attack at the barline moves its lyric and slur onto the surviving head', async () => {
  const head = note('attack', 'C').replace(
    '</note>',
    '<tie type="start"/><notations><tied type="start"/><slur id="phrase" number="1" type="start"/><articulations><accent id="accent"/></articulations></notations><lyric number="1" id="verse"><text>hold</text><v:style xmlns:v="urn:vendor" weight="3"/></lyric></note>'
  );
  const tail = note('tail', 'C', 2).replace(
    '</note>',
    '<tie type="stop"/><notations><tied type="stop"/></notations></note>'
  );
  const last = note('end', 'D').replace('</note>', '<notations><slur type="stop" number="1"/></notations></note>');
  const xml = fixture(note('lead', 'G', 3) + head).xml.replace(
    '</measure></part>',
    '</measure><measure number="2">' + tail + last + '</measure></part>'
  );
  const editor = await createScoreEditor(importScoreDocument(xml));
  const result = await editor.apply(
    [{ type: 'remove-time', position: pos('3'), durationBeats: '1', scope: 'voice' }],
    0
  );
  const doc = parseMusicXml(result.document.xml),
    first = indexMusicXml(doc).notes.get('tail')!;
  assert.equal(first.view.at, '3');
  for (const id of ['verse', 'accent', 'phrase']) assert.ok(first.element.contains(doc.getElementById(id)), id);
  assert.equal(doc.getElementById('verse')!.textContent, 'hold');
  assert.equal(
    doc.getElementById('verse')!.getElementsByTagNameNS('urn:vendor', 'style')[0]!.getAttribute('weight'),
    '3'
  );
  assert.equal(doc.getElementsByTagName('slur').length, 2);
  const conflicting = await createScoreEditor(
    importScoreDocument(
      xml.replace(
        '<tied type="stop"/></notations>',
        '<tied type="stop"/></notations><lyric number="1"><text>another</text></lyric>'
      )
    )
  );
  const before = conflicting.snapshot();
  await assert.rejects(
    conflicting.apply([{ type: 'remove-time', position: pos('3'), durationBeats: '1', scope: 'voice' }], 0),
    /P1.*measure 1/i
  );
  assert.deepEqual(conflicting.snapshot(), before);
  assert.equal(conflicting.canUndo, false);
});

import { markedTuplets } from '../../src/score/rhythm-tuplets.js';
import { inspectScoreClipboard } from '../../src/score/clipboard-inspect.js';
async function crossStaffSource() {
  const tied = (id: string, staff: number, type: string) =>
    note(id, 'C', 1, '', staff).replace(
      '</note>',
      '<tie type="' + type + '"/><notations><tied type="' + type + '"/></notations></note>'
    );
  return createScoreEditor(
    threeStaves(
      tied('head', 1, 'start') +
        tied('tail', 2, 'stop') +
        '<backup><duration>1</duration></backup>' +
        note('independent', 'D', 1, '', 3) +
        '<forward><duration>4</duration></forward>'
    )
  );
}
function threeStaves(body: string) {
  return importScoreDocument(fixture(body).xml.replace('<staves>2</staves>', '<staves>3</staves>'));
}
for (const ripple of [false, true])
  test(`a cross-staff ${ripple ? 'insertion' : 'ordinary'} paste checks each tied segment and consumes rests only on its written staff`, async () => {
    const source = await crossStaffSource();
    const { text } = source.prepareClipboard(['head', 'independent'], 'head', 0);
    const rest = (id: string, staff: number, duration: number) =>
      '<note id="' +
      id +
      '"><rest/><duration>' +
      duration +
      '</duration><voice>1</voice><staff>' +
      staff +
      '</staff></note>';
    const dst = threeStaves(
      rest('upper', 1, 4) +
        '<backup><duration>4</duration></backup>' +
        rest('lower', 2, 4) +
        '<backup><duration>4</duration></backup>' +
        note('unrelated', 'F', 1, '', 3) +
        rest('silent', 3, 3)
    );
    const editor = await createScoreEditor(dst),
      target = { ...pos('1'), ...(ripple ? { insertion: { scope: 'voice' as const } } : {}) };
    const lanes = inspectScoreClipboard(dst, text, target).lanes;
    const mapping = (third: number) =>
      lanes.map((l) => ({ lane: l.id, to: { partId: 'P1', voice: '1', staff: l.staff === 3 ? third : l.staff } }));
    await assert.rejects(editor.pasteClipboard(text, target, mapping(2), 0), /overlap/);
    assert.equal(editor.snapshot().xml, dst.xml);
    assert.equal(editor.canUndo, false);
    const result = await editor.pasteClipboard(text, target, mapping(1), 0),
      index = indexMusicXml(parseMusicXml(result.document.xml));
    const music = [...index.notes.values()].map((n) => n.view);
    assert.deepEqual(
      music
        .filter((n) => n.kind === 'pitched' && n.id !== 'unrelated')
        .map((n) => [n.pitch!.step, n.staff, n.at])
        .sort(),
      [
        ['C', 1, '1'],
        ['C', 2, '2'],
        ['D', 1, '2'],
      ]
    );
    const silentAt = (staff: number, beat: number) =>
      music.some(
        (n) =>
          n.staff === staff && n.kind === 'rest' && Number(n.at) <= beat && beat < Number(n.at) + Number(n.duration)
      );
    assert.equal(silentAt(2, 1), true);
    assert.equal(silentAt(2, 2), false);
    assert.equal(silentAt(1, 1), false);
    assert.equal(silentAt(1, 2), false);
    assert.deepEqual(
      ['unrelated', 'silent'].map((id) => {
        const n = index.notes.get(id)!.view;
        return [n.staff, n.at, n.duration];
      }),
      [
        [3, '0', '1'],
        [3, '1', '3'],
      ]
    );
  });

for (const mode of ['move', 'copy'] as const)
  test(`a direct ${mode} validates the lanes of a sustain across staves`, async () => {
    const editor = await crossStaffSource(),
      original = editor.snapshot();
    const command = (third: number) => ({
      type: 'transform-events' as const,
      mode,
      noteIds: ['head', 'independent'],
      anchorNoteId: 'head',
      target: { partId: 'P1', sharedAt: '3' },
      lanes: [1, 2, 3].map((staff) => ({
        from: { partId: 'P1', voice: '1', staff },
        to: { partId: 'P1', voice: '1', staff: staff === 3 ? third : staff },
      })),
    });
    await assert.rejects(editor.apply([command(2)], 0), /overlap/);
    assert.deepEqual(editor.snapshot(), original);
    const changed = await editor.apply([command(1)], 0);
    const result = notes(changed.document)
      .filter((n) => Number(n.at) >= 3)
      .map((n) => [n.pitch!.step, n.staff, n.at])
      .sort();
    assert.deepEqual(result, [
      ['C', 1, '3'],
      ['C', 2, '4'],
      ['D', 1, '4'],
    ]);
  });

for (const insertion of [undefined, { scope: 'voice' as const }])
  for (const kind of ['triplet', 'beam'] as const)
    for (const crosses of [false, true])
      test(`${insertion ? 'insertion' : 'ordinary'} paste keeps ${crosses ? 'cross-staff' : 'single-staff'} ${kind} members beside an independent quarter`, async () => {
        const pitches = ['C', 'D', 'E'];
        const members = pitches
          .map((step, i) => {
            const edge = i === 0 ? 'start' : i === pitches.length - 1 ? 'stop' : '';
            const xml =
              kind === 'triplet'
                ? '<type>eighth</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes><normal-type>eighth</normal-type></time-modification>' +
                  (edge
                    ? '<notations><tuplet number="1" type="' +
                      edge +
                      '"' +
                      (edge === 'start' ? ' id="bracket" bracket="yes"' : '') +
                      '/></notations>'
                    : '')
                : '<type>eighth</type><beam number="1" color="#ff8800">' + ['begin', 'continue', 'end'][i] + '</beam>';
            return note(step, step, kind === 'triplet' ? 2 : 3, '', crosses && i === 1 ? 2 : 1).replace(
              '</note>',
              xml + '</note>'
            );
          })
          .join('');
        const xml = fixture(
          note('g', 'G', 6).replace(
            '</note>',
            '<type>quarter</type><lyric id="label"><text>lead</text></lyric></note>'
          ),
          members
        ).xml.replaceAll('<divisions>1</divisions>', '<divisions>6</divisions>');
        const source = await createScoreEditor(importScoreDocument(xml)),
          before = source.snapshot();
        const { text } = source.prepareClipboard(['g', ...pitches], 'g', 0);
        const dst = threeStaves('<note id="silence"><rest/><duration>4</duration><voice>5</voice></note>');
        const editor = await createScoreEditor(dst),
          target = { ...pos('0'), ...(insertion ? { insertion } : {}) };
        const inspection = inspectScoreClipboard(dst, text, target);
        const lanes = inspection.lanes.map((l) => ({
          lane: l.id,
          to: { partId: 'P1', voice: '1', staff: l.id === inspection.anchorLane ? 1 : l.staff + 1 },
        }));
        const result = await editor.pasteClipboard(text, target, lanes, 0),
          doc = parseMusicXml(result.document.xml),
          index = indexMusicXml(doc);
        const read = (step: string) => [...index.notes.values()].find((n) => n.view.pitch?.step === step)!;
        const written = pitches.map((step) => read(step));
        assert.deepEqual(
          written.map((n) => n.view.staff),
          pitches.map((_, i) => (crosses && i === 1 ? 3 : 2))
        );
        const marks = (step: string, tag: string) => Array.from(read(step).element.getElementsByTagName(tag));
        if (kind === 'triplet') {
          assert.deepEqual(
            pitches.map((step) => marks(step, 'tuplet').map((el) => el.getAttribute('type'))),
            [['start'], [], ['stop']]
          );
          assert.equal(marks('G', 'tuplet').length, 0);
          const reselected = markedTuplets(index.notes.values()).get(
            marks('C', 'tuplet')[0]!.getAttribute('id')!
          )?.view;
          assert.deepEqual(
            reselected?.noteIds,
            written.map((n) => n.view.id)
          );
          const again = editor.prepareClipboard(
            written.map((n) => n.view.id),
            written[0]!.view.id,
            1
          );
          const second = await createScoreEditor(dst),
            nextTarget = { ...target, staff: written[0]!.view.staff },
            lanesAgain = inspectScoreClipboard(dst, again.text, nextTarget).lanes.map((l) => ({
              lane: l.id,
              to: { partId: 'P1', voice: '1', staff: l.staff },
            }));
          const roundtrip = await second.pasteClipboard(again.text, nextTarget, lanesAgain, 0);
          assert.deepEqual(
            [...markedTuplets(indexMusicXml(parseMusicXml(roundtrip.document.xml)).notes.values()).values()][0]
              ?.view.noteIds.length,
            3
          );
          assert.deepEqual(
            notes(roundtrip.document).map((n) => n.pitch!.step),
            pitches
          );
        } else {
          assert.deepEqual(
            pitches.map((step) => marks(step, 'beam').map((el) => [el.textContent, el.getAttribute('color')])),
            [[['begin', '#ff8800']], [['continue', '#ff8800']], [['end', '#ff8800']]]
          );
          assert.equal(marks('G', 'beam').length, 0);
        }
        assert.equal(marks('G', 'lyric')[0]!.textContent, 'lead');
        assert.equal(source.snapshot().xml, before.xml);
      });

test('reselecting a written bracket skips independent same-voice notes that follow its start in the XML', async () => {
  const trip = (id: string, step: string, type?: string) =>
    note(id, step, 1, '', 2).replace(
      '</note>',
      '<type>eighth</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes><normal-type>eighth</normal-type></time-modification>' +
        (type ? '<notations><tuplet type="' + type + '" number="1"/></notations>' : '') +
        '</note>'
    );
  const xml = fixture(
    trip('a', 'C', 'start') +
      '<backup><duration>1</duration></backup>' +
      note('solo', 'G', 3) +
      '<backup><duration>2</duration></backup>' +
      trip('b', 'D') +
      trip('c', 'E', 'stop')
  ).xml.replace('<divisions>1</divisions>', '<divisions>3</divisions>');
  const original = importScoreDocument(xml),
    index = indexMusicXml(parseMusicXml(original.xml)),
    group = [...markedTuplets(index.notes.values()).values()][0]!;
  assert.deepEqual(group.view.noteIds, ['a', 'b', 'c']);
  const editor = await createScoreEditor(original),
    copied = editor.prepareClipboard(['a', 'b', 'c'], 'a', 0);
  const next = await createScoreEditor(fixture('<forward><duration>4</duration></forward>'));
  const result = await next.pasteClipboard(copied.text, pos('0'), undefined, 0);
  const doc = parseMusicXml(result.document.xml);
  assert.deepEqual(
    [...doc.getElementsByTagName('tuplet')].map((m) => m.getAttribute('type')),
    ['start', 'stop']
  );
});

test('pasting a complete tuplet alongside an unrelated destination bracket preserves each group identity', async () => {
  const group = (n: number, normal: number, pitch: string) =>
    Array.from({ length: n }, (_, i) =>
      note(pitch + i, pitch, 1).replace(
        '</note>',
        '<type>' +
          (n === 5 ? '16th' : 'eighth') +
          '</type><time-modification><actual-notes>' +
          n +
          '</actual-notes><normal-notes>' +
          normal +
          '</normal-notes><normal-type>eighth</normal-type></time-modification>' +
          (i === 0
            ? '<notations><tuplet id="group' + pitch + '" type="start"/></notations>'
            : i === n - 1
              ? '<notations><tuplet type="stop"/></notations>'
              : '') +
          '</note>'
      )
    ).join('');
  const original = importScoreDocument(fixture(group(3, 2, 'C')).xml.replace('<divisions>1', '<divisions>3')),
    source = await createScoreEditor(original);
  const data = source.prepareClipboard(['C0', 'C1', 'C2'], 'C0', 0).text;
  const destination = await createScoreEditor(
    importScoreDocument(fixture(group(5, 4, 'G')).xml.replace('<divisions>1', '<divisions>5'))
  );
  const result = await destination.pasteClipboard(data, { ...pos('0'), staff: 2 }, undefined, 0),
    idx = indexMusicXml(parseMusicXml(result.document.xml)),
    groups = markedTuplets(idx.notes.values());
  assert.deepEqual(groups.get('groupG')?.view.noteIds, ['G0', 'G1', 'G2', 'G3', 'G4']);
  const second = [...groups.values()].find((g) => g.view.id !== 'groupG')!;
  assert.deepEqual(
    second.notes.map((n) => [n.view.staff, n.view.pitch?.step]),
    [
      [2, 'C'],
      [2, 'C'],
      [2, 'C'],
    ]
  );
});

test('voice time edits preserve a cross-staff sustain or reject the collapsed boundary atomically', async () => {
  const tied = (id: string, duration: number, staff: number, type: string) =>
    note(id, 'C', duration, '', staff).replace('<voice>', '<tie type="'+type+'"/><voice>');
  const original = fixture('<forward><duration>1</duration></forward>' + tied('attack', 2, 1, 'start') + tied('release', 1, 2, 'stop'));
  const editor = await createScoreEditor(original);
  const { exportScoreMidi } = await import('../../src/score/midi-export.js');
  const { parseMidiPerformance } = await import('../../src/score/midi-performance.js');
  async function beats(document: ScoreDocument) {
    const midi = parseMidiPerformance(await exportScoreMidi(importScoreDocument(document.xml)));
    return performanceNotes(midi).map(n => [n.startTick / midi.ticksPerQuarterNote, n.endTick / midi.ticksPerQuarterNote]);
  }
  const command = { type: 'insert-time', position: pos('1'), scope: 'voice', durationBeats: '1' } as const;
  assert.deepEqual(await beats(original), [[1, 4]]);
  const changed = (await editor.apply([command], 0)).document;
  assert.deepEqual(await beats(changed), [[2, 4]]);
  assert.deepEqual(notes(changed).map(n => [n.id, n.at, n.duration]), [['attack','2','1'], ['release','3','1']]);
  await assert.rejects(editor.apply([command], 1), /P1.*measure 1.*tie/iu);
  assert.deepEqual(editor.snapshot(), changed);
  assert.deepEqual((await editor.undo(1)).xml, original.xml);
  assert.equal(editor.canUndo, false);
  assert.equal(editor.canRedo, true);
  const lower = (await editor.apply([{...command, position: {...pos('1'), staff: 2}}], 2)).document;
  assert.deepEqual(await beats(lower), [[1, 5]]);
  assert.equal(notes(lower).find(n => n.id === 'attack')!.duration, '2');
});

test('a voice shift rejects a new unison tie ambiguity with a stationary staff',async()=>{
  const pair=(staff:number)=>['start','stop'].map(type=>note('n'+staff+type,'C',1,'',staff).replace('<voice>','<tie type="'+type+'"/><voice>')).join('');
  const original=fixture(pair(1)+pair(2)), editor=await createScoreEditor(original);
  const { exportScoreMidi }=await import('../../src/score/midi-export.js');
  const { parseMidiPerformance }=await import('../../src/score/midi-performance.js');
  assert.equal(performanceNotes(parseMidiPerformance(await exportScoreMidi(original))).length,2);
  await assert.rejects(editor.apply([{type:'insert-time',scope:'voice',position:pos('0'),durationBeats:'2'}],0),/P1.*measure 1.*tie/iu);
  assert.deepEqual(editor.snapshot(),original);
  assert.equal(editor.canUndo,false);
});

test('voice shifts preserve the owner when a routed cross-staff unison has ambiguous written tie endpoints',async()=>{
  const segment=(id:string,instrument:string,staff:number,type:string)=>note(id,'C',1,'',staff)
    .replace('<voice>','<tie type="'+type+'"/><instrument id="'+instrument+'"/><voice>');
  const body=segment('a','I1',1,'start')+segment('b','I1',2,'stop')+'<backup><duration>2</duration></backup>'+
    segment('c','I2',2,'start')+segment('d','I2',1,'stop');
  const voices=[1,2].map(i=>'<score-instrument id="I'+i+'"><instrument-name>Voice</instrument-name></score-instrument>').join('')+
    [1,2].map(i=>'<midi-instrument id="I'+i+'"><midi-channel>'+i+'</midi-channel></midi-instrument>').join('');
  const original=importScoreDocument(fixture(body).xml.replace('</score-part>',voices+'</score-part>')),editor=await createScoreEditor(original);
  const {exportScoreMidi}=await import('../../src/score/midi-export.js');
  const {parseMidiPerformance}=await import('../../src/score/midi-performance.js');
  assert.equal(performanceNotes(parseMidiPerformance(await exportScoreMidi(original))).length,2);
  await assert.rejects(editor.apply([{type:'insert-time',scope:'voice',position:pos('1'),durationBeats:'1'}],0),/P1.*measure 1.*tie/iu);
  assert.deepEqual(editor.snapshot(),original);
  assert.equal(editor.canUndo,false);
});
