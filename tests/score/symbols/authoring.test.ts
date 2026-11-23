import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMidi } from 'midi-file';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { createScoreEditor } from '../../../src/score/editor.js';
import { exportScoreMidi } from '../../../src/score/midi-export.js';
import type { NoteMark, SymbolChange, SymbolInsert } from '../../../src/score/symbol-types.js';
import { ORNAMENT_SYMBOLS, TECHNICAL_SYMBOLS } from '../../../src/score/symbol-types.js';
import { parseScoreEdits } from '../../../src/score/commands.js';
import { child, childText, parseMusicXml } from '../../../src/score/xml.js';

const note = (id: string, staff = 1, marks = '') =>
  `<note id="${id}"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type><staff>${staff}</staff>${marks}</note>`;
const score = (notes = note('a') + note('b') + note('c') + note('d')) =>
  importScoreDocument(
    `<score-partwise><part-list><score-part id="P"><part-name>Guitar</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>${notes}</measure><measure number="2">${note('e') + note('f') + note('g') + note('h')}</measure></part></score-partwise>`
  );
const position = (offset: string, staff = 1) => ({ partId: 'P', measureIndex: 0, offset, staff, voice: '1' });
const boundary = (measureIndex: number, location: 'left' | 'right') => ({ partId: 'P', measureIndex, location });
async function lifecycle(annotation: SymbolInsert, change: SymbolChange, expected: Record<string, unknown>) {
  const editor = await createScoreEditor(score());
  const insert = await editor.apply([{ type: 'insert-annotation', annotation }], 0),
    id = insert.annotationSelection!;
  assert.equal(inspectScoreDocument(insert.document).annotations.find((a) => a.id === id)?.kind, annotation.kind);
  const update = await editor.apply([{ type: 'update-annotation', annotationId: id, change }], insert.document.revision);
  const view = inspectScoreDocument(update.document).annotations.find((a) => a.id === id)!;
  for (const [key, value] of Object.entries(expected)) assert.deepEqual(Reflect.get(view, key), value);
  const reopened = inspectScoreDocument(importScoreDocument(update.document.xml));
  assert.deepEqual(
    reopened.annotations.find((a) => a.id === id),
    view
  );
  const remove = await editor.apply([{ type: 'delete-annotation', annotationId: id }], update.document.revision);
  assert.ok(!inspectScoreDocument(remove.document).annotations.some((a) => a.id === id));
  assert.equal((await editor.undo(remove.document.revision)).xml, update.document.xml);
  assert.equal((await editor.redo(editor.snapshot().revision)).xml, remove.document.xml);
  return { insert, update, remove };
}
const marks: NoteMark[] = [
  { type: 'fermata', shape: 'angled' },
  { type: 'breath-mark', shape: 'tick' },
  { type: 'caesura', shape: 'curved' },
  { type: 'fingering', text: '2' },
  { type: 'pluck', text: 'p' },
  { type: 'bend', semitones: 1.5 },
  { type: 'harmonic', harmonic: 'natural', pitch: 'touching-pitch' },
  { type: 'tremolo', strokes: 3 },
  ...ORNAMENT_SYMBOLS.map((symbol) => ({ type: 'ornament' as const, symbol })),
  ...TECHNICAL_SYMBOLS.map((type) => ({ type })),
];
for (const mark of marks)
  test('note mark lifecycle: ' + ('symbol' in mark ? mark.symbol : mark.type), async () => {
    const { insert, remove } = await lifecycle(
      { kind: 'note-mark', noteId: 'a', mark },
      { kind: 'note-mark', noteId: 'c', mark },
      { noteId: 'c', mark }
    );
    assert.deepEqual(await exportScoreMidi(insert.document), await exportScoreMidi(remove.document));
  });
for (const kind of ['hammer-on', 'pull-off', 'slide', 'paired-tremolo', 'tie'] as const)
  test(kind + ' endpoints move and undo together', async () => {
    const { insert, remove } = await lifecycle(
      { kind, startNoteId: 'a', endNoteId: 'b', ...(kind === 'paired-tremolo' ? { strokes: 3 } : {}) } as SymbolInsert,
      { kind, startNoteId: 'c', endNoteId: 'd' },
      { start: { noteId: 'c' }, end: { noteId: 'd' } }
    );
    if (kind === 'tie')
      assert.equal(
        parseMidi(await exportScoreMidi(insert.document))
          .tracks.flat()
          .filter((e) => e.type === 'noteOn').length,
        7
      );
    if (kind === 'paired-tremolo') {
      const xml = parseMusicXml(insert.document.xml),
        a = xml.getElementById('a')!;
      assert.equal(childText(a, 'type'), 'half');
      assert.equal(childText(child(a, 'time-modification')!, 'actual-notes'), '2');
      assert.equal(childText(parseMusicXml(remove.document.xml).getElementById('d')!, 'type'), 'quarter');
    }
  });
test('grace pitch and slash retain the same grace event on relocation', async () => {
  const { insert, update, remove } = await lifecycle(
    { kind: 'grace', noteId: 'b', style: 'acciaccatura', pitch: { step: 'D', octave: 4 } },
    { kind: 'grace', noteId: 'd', pitch: { step: 'E', octave: 4 }, style: 'appoggiatura' },
    { noteId: 'd', style: 'appoggiatura', pitch: { step: 'E', octave: 4 } }
  );
  const id = inspectScoreDocument(insert.document).notes.find((n) => n.grace)!.id;
  assert.equal(inspectScoreDocument(update.document).notes.find((n) => n.grace)!.id, id);
  assert.equal(inspectScoreDocument(remove.document).notes.filter((n) => n.grace).length, 0);
  assert.ok(
    parseMidi(await exportScoreMidi(update.document))
      .tracks.flat()
      .some((e) => e.type === 'noteOn' && e.noteNumber === 64)
  );
});
test('octave shift preserves performed pitch while moving the printed interval', async () => {
  const { update, remove } = await lifecycle(
    { kind: 'octave-shift', start: position('0'), end: position('2'), shift: 'down', size: 8, placement: 'above' },
    { kind: 'octave-shift', start: position('1'), end: position('3'), size: 15, shift: 'up' },
    { start: position('1'), end: position('3'), size: 15, shift: 'up' }
  );
  assert.deepEqual(await exportScoreMidi(update.document), await exportScoreMidi(remove.document));
});
test('pedal endpoints emit damper controls at the moved beats', async () => {
  const { update } = await lifecycle(
    { kind: 'pedal', start: position('0'), end: position('2'), placement: 'below', line: true },
    { kind: 'pedal', start: position('1/2'), end: position('5/2'), line: false },
    { start: position('1/2'), end: position('5/2'), line: false }
  );
  const midi = parseMidi(await exportScoreMidi(update.document));
  const controls = midi.tracks.flatMap((track) => {
    let at = 0;
    return track.flatMap((e) => {
      at += e.deltaTime;
      return e.type === 'controller' && e.controllerType === 64 ? [[at / midi.header.ticksPerBeat!, e.value]] : [];
    });
  });
  assert.deepEqual(controls, [
    [0.5, 127],
    [2.5, 0],
  ]);
});
test('bar styles, repeat counts and numbered endings retain measure ownership', async () => {
  await lifecycle(
    { kind: 'barline', position: boundary(0, 'right'), style: 'regular' },
    { kind: 'barline', position: boundary(1, 'left'), style: 'heavy-light' },
    { barPosition: boundary(1, 'left'), style: 'heavy-light' }
  );
  await lifecycle(
    { kind: 'repeat', position: boundary(0, 'left'), direction: 'forward', times: 2 },
    { kind: 'repeat', position: boundary(1, 'right'), direction: 'backward', times: 3 },
    { barPosition: boundary(1, 'right'), times: 3 }
  );
  await lifecycle(
    { kind: 'ending', start: boundary(0, 'left'), end: boundary(0, 'right'), numbers: [1], endType: 'stop' },
    { kind: 'ending', end: boundary(1, 'right'), numbers: [1, 3], endType: 'discontinue' },
    { endBar: boundary(1, 'right'), numbers: [1, 3], endType: 'discontinue' }
  );
});
for (const symbol of ['segno', 'coda', 'dc', 'ds', 'to-coda', 'fine'] as const)
  test('navigation lifecycle: ' + symbol, async () => {
    const target = symbol === 'dc' || symbol === 'fine' ? 'yes' : 'A';
    await lifecycle(
      { kind: 'navigation', position: position('1'), placement: 'above', symbol, target },
      { kind: 'navigation', position: position('3'), target },
      { symbol, target, position: position('3') }
    );
  });
test('invalid symbols fail admission before editing', () => {
  for (const annotation of [
    { kind: 'note-mark', noteId: 'a', mark: { type: 'fermata', shape: 'free' } },
    { kind: 'paired-tremolo', startNoteId: 'a', endNoteId: 'b', strokes: 9 },
    { kind: 'octave-shift', start: position('0'), end: position('1'), shift: 'up', size: 9, placement: 'below' },
  ])
    assert.throws(() => parseScoreEdits([{ type: 'insert-annotation', annotation }]));
});

test('an imported ornament moves its accidentals and retains other notation on the original note', async () => {
  const doc = score(
    note(
      'a',
      1,
      '<notations><ornaments><turn/><accidental-mark placement="above">sharp</accidental-mark><mordent/></ornaments></notations>'
    ) + note('b')
  );
  const editor = await createScoreEditor(doc),
    mark = inspectScoreDocument(doc).annotations.find(
      (v) => v.kind === 'note-mark' && v.mark?.type === 'ornament' && v.mark.symbol === 'turn'
    )!;
  const result = await editor.apply(
    [
      {
        type: 'update-annotation',
        annotationId: mark.id,
        change: { kind: 'note-mark', noteId: 'b', mark: { type: 'ornament', symbol: 'inverted-turn' } },
      },
    ],
    0
  );
  const xml = parseMusicXml(result.document.xml),
    a = xml.getElementById('a')!,
    b = xml.getElementById('b')!;
  assert.equal(a.getElementsByTagName('mordent').length, 1);
  assert.equal(a.getElementsByTagName('accidental-mark').length, 0);
  assert.equal(b.getElementsByTagName('accidental-mark')[0]!.getAttribute('placement'), 'above');
  assert.equal(b.getElementsByTagName('inverted-turn')[0]!.nextSibling!.textContent, 'sharp');
});
test('deleting a principal tremolo note removes its paired notation and restores the written durations', async () => {
  const editor = await createScoreEditor(score());
  const added = await editor.apply(
    [{ type: 'insert-annotation', annotation: { kind: 'paired-tremolo', startNoteId: 'a', endNoteId: 'b', strokes: 3 } }],
    0
  );
  const changed = await editor.apply([{ type: 'delete-note', noteId: 'a' }], added.document.revision);
  const xml = parseMusicXml(changed.document.xml);
  assert.equal(xml.getElementsByTagName('tremolo').length, 0);
  assert.equal(xml.getElementsByTagName('time-modification').length, 0);
  assert.equal(childText(xml.getElementById('b')!, 'type'), 'quarter');
  assert.equal((await editor.undo(changed.document.revision)).xml, added.document.xml);
});
test('unpaired hammer-on endpoints can be recovered without changing other staff markings', async () => {
  const xml = score(
    note('a', 1, '<notations><technical><hammer-on type="start" number="2">H</hammer-on></technical></notations>') +
      note('b', 1, '<notations><technical><hammer-on type="stop" number="3"/></technical></notations>')
  );
  const editor = await createScoreEditor(xml),
    endpoints = inspectScoreDocument(xml).annotations.filter((v) => v.kind === 'endpoint');
  assert.equal(endpoints.length, 2);
  const recovered = await editor.apply(
    [
      {
        type: 'resolve-annotation-span',
        kind: 'hammer-on',
        startEndpointId: endpoints[0]!.id,
        endEndpointId: endpoints[1]!.id,
        continueEndpointIds: [],
      },
    ],
    0
  );
  const span = inspectScoreDocument(recovered.document).annotations.find((v) => v.kind === 'hammer-on');
  assert.ok(span?.kind === 'hammer-on');
  assert.deepEqual(
    span.endpoints.map((e) => e.noteId),
    ['a', 'b']
  );
  assert.equal((await editor.undo(recovered.document.revision)).xml, xml.xml);
});
