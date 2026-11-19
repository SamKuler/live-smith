import assert from 'node:assert/strict';
import test from 'node:test';
import { writeMidi } from 'midi-file';
import { readClefNotation, scoreClefFor } from '../../src/score/clefs.js';
import { parseScoreEdits } from '../../src/score/commands.js';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { importMidiScore } from '../../src/score/midi.js';
import { scorePerformanceView } from '../../src/score/performance-groups.js';
import { appendScoreSource, exportScoreOwnerXml, importPortableScore } from '../../src/score/project.js';
import type { ScoreClef, ScoreDocument } from '../../src/score/types.js';
import { child, childElements, childText, parseMusicXml } from '../../src/score/xml.js';

const editClef = (partId: string, staff: number, clef: ScoreClef) => ({ type: 'set-clef' as const, partId, staff, clef });
const note = (id: string, staff: number, octave: number) =>
  `<note id="${id}"><pitch><step>C</step><octave>${octave}</octave></pitch><duration>1</duration><voice>${staff}</voice><type>quarter</type><staff>${staff}</staff></note>`;
const score = (body: string) => importScoreDocument(`<score-partwise xmlns:x="urn:test"><part-list>
  <score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P">${body}</part></score-partwise>`);
const clefNodes = (document: Pick<ScoreDocument, 'xml'>) => Array.from(parseMusicXml(document.xml).getElementsByTagName('clef'));
const clefs = (document: Pick<ScoreDocument, 'xml'>) => clefNodes(document).map(node => [
  Number(node.getAttribute('number') ?? 1), childText(node, 'sign'), childText(node, 'line'), childText(node, 'clef-octave-change'),
]);

test('set-clef presets round-trip through their exact MusicXML sign and line', async () => {
  const initial = score(`<measure number="1"><attributes><divisions>1</divisions>
    <clef><sign>C</sign><line> +04 </line></clef></attributes>${note('upper', 1, 4)}</measure>`);
  const editor = await createScoreEditor(initial);
  assert.equal(scoreClefFor(readClefNotation(clefNodes(initial)[0])), 'tenor');

  for (const [preset, sign, line] of [
    ['treble', 'G', '2'], ['bass', 'F', '4'], ['alto', 'C', '3'], ['tenor', 'C', '4'],
  ] as const) {
    const edits = parseScoreEdits([editClef('P', 1, preset)]);
    const { document } = await editor.apply(edits, editor.snapshot().revision);
    assert.deepEqual(clefs(document), [[1, sign, line, undefined]]);
    assert.equal(scoreClefFor(readClefNotation(clefNodes(document)[0])), preset);
  }
});

test('set-clef changes the effective initial declaration across voices while preserving octave, notes and later clefs', async () => {
  const initial = score(`<measure number="1"><attributes><divisions>1</divisions><staves>2</staves>
    <clef><sign>G</sign><line>2</line></clef></attributes>${note('upper', 1, 4)}
    <attributes><clef number="2"><sign>G</sign><line>2</line></clef></attributes>${note('upper-b', 1, 4)}
    <backup><duration>2</duration></backup>
    <attributes><clef number="02" id="original" color="#223344"><sign>F</sign><line>4</line>
    <clef-octave-change>-1</clef-octave-change><x:payload/></clef>
    <clef number="2" additional="yes"><sign>G</sign></clef></attributes>${note('lower', 2, 3)}${note('lower-b', 2, 3)}</measure>
    <measure number="2"><attributes><clef number="2"><sign>F</sign><line>4</line></clef></attributes>${note('lower-c', 2, 3)}</measure>`);
  const editor = await createScoreEditor(initial);
  const result = await editor.apply([editClef('P', 2, 'tenor')], 0);
  assert.deepEqual(clefs(result.document), [
    [1, 'G', '2', undefined], [2, 'G', '2', undefined], [2, 'C', '4', '-1'],
    [2, 'G', undefined, undefined], [2, 'F', '4', undefined],
  ]);
  const edited = clefNodes(result.document)[2]!;
  assert.equal(edited.getAttribute('id'), 'original');
  assert.equal(edited.getAttribute('color'), '#223344');
  assert.equal(edited.getElementsByTagNameNS('urn:test', 'payload').length, 1);
  assert.deepEqual(inspectScoreDocument(result.document).notes, inspectScoreDocument(initial).notes);
  assert.deepEqual(await exportScoreMidi(result.document), await exportScoreMidi(initial));
  assert.equal((await editor.apply([editClef('P', 2, 'tenor')], 1)).document.revision, 1);
  assert.equal((await editor.undo(1)).xml, initial.xml);
  assert.equal((await editor.redo(2)).xml, result.document.xml);
  assert.deepEqual(clefs(importScoreDocument(result.document.xml)), clefs(result.document));
});

test('set-clef materializes the initial clef with the staff attributes and rejects unknown or non-pitched staves atomically', async () => {
  const initial = score(`<measure number="1"><attributes><divisions>1</divisions><staves>2</staves>
    <clef><sign>TAB</sign><line>5</line></clef><staff-details><staff-lines>6</staff-lines></staff-details></attributes>
    ${note('lower', 2, 3)}</measure>`);
  const editor = await createScoreEditor(initial);
  await assert.rejects(editor.apply([editClef('P', 2, 'alto'), editClef('P', 1, 'bass')], 0), /pitched staff/);
  await assert.rejects(editor.apply([editClef('P', 3, 'alto')], 0), /existing score staff/);
  await assert.rejects(editor.apply([editClef('missing', 1, 'alto')], 0), /existing score part/);
  assert.deepEqual(editor.snapshot(), initial);
  const result = await editor.apply([editClef('P', 2, 'alto')], 0);
  assert.deepEqual(clefs(result.document), [[1, 'TAB', '5', undefined], [2, 'C', '3', undefined]]);
  const attributes = clefNodes(result.document)[1]!.parentNode!;
  assert.deepEqual(childElements(attributes).map(node => node.localName), ['divisions', 'staves', 'clef', 'clef', 'staff-details']);

  const withoutAttributes = score(`<measure number="1"><print/>${note('upper', 1, 4)}</measure>
    <measure number="2"><attributes><clef><sign>G</sign><line>2</line></clef></attributes>${note('later', 1, 4)}</measure>`);
  const bare = await (await createScoreEditor(withoutAttributes)).apply([editClef('P', 1, 'bass')], 0);
  const measure = parseMusicXml(bare.document.xml).getElementsByTagName('measure')[0]!;
  assert.deepEqual(childElements(measure).map(node => node.localName), ['print', 'attributes', 'note']);
  assert.deepEqual(clefs(bare.document), [[1, 'F', '4', undefined], [1, 'G', '2', undefined]]);
  assert.equal(child(child(measure, 'attributes')!, 'divisions'), undefined);
});

test('set-clef preserves retained MIDI events and source bindings', async () => {
  const midi = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[
    { type: 'programChange', deltaTime: 0, channel: 0, programNumber: 42 },
    { type: 'noteOn', deltaTime: 20, channel: 0, noteNumber: 60, velocity: 71 },
    { type: 'noteOff', deltaTime: 123, channel: 0, noteNumber: 60, velocity: 33 },
    { type: 'endOfTrack', deltaTime: 4 },
  ]] }));
  const { document: initial } = await importMidiScore(midi, { title: 'Source' });
  const partId = inspectScoreDocument(initial).parts[0]!.id;
  const editor = await createScoreEditor(initial);
  const { document } = await editor.apply([editClef(partId, 1, 'bass')], 0);
  assert.deepEqual(clefs(document), [[1, 'F', '4', undefined]]);
  assert.deepEqual(scorePerformanceView(document), { ...scorePerformanceView(initial), xml: document.xml, revision: document.revision });
  assert.deepEqual(await exportScoreMidi(document), await exportScoreMidi(initial));
});

test('full-score set-clef resolves repeated source aliases independently per staff and round-trips the project', async () => {
  const initial = createScoreDocument({ title: 'Piano', parts: [{ id: 'P', name: 'Piano', clef: 'grand' }],
    measures: 1, meter: { beats: 4, beatType: 4 } });
  const project = appendScoreSource(initial, initial);
  project.occurrences.push({ ...project.occurrences[0]!, id: 'again' });
  const editor = await createScoreOwnerEditor(project);
  const [first, second, repeated] = inspectScoreDocument(editor.documentView()).parts.map(part => part.id);
  await assert.rejects(editor.apply([editClef(first!, 1, 'alto'), editClef(repeated!, 1, 'tenor')], 0), /same source item/);
  await assert.rejects(editor.apply([
    editClef(first!, 1, 'alto'), editClef(repeated!, 1, 'alto'), editClef(first!, 1, 'tenor'),
  ], 0), /same source item/);
  assert.deepEqual(editor.snapshot(), project);
  const result = await editor.apply([
    editClef(first!, 1, 'alto'), editClef(repeated!, 2, 'tenor'), editClef(repeated!, 1, 'alto'), editClef(second!, 1, 'bass'),
  ], 0);
  assert.equal(result.selection, undefined);
  if (result.document.version !== 3) assert.fail('Expected a project');
  assert.deepEqual(result.document.sources.map(source => clefs(source.document)), [
    [[1, 'C', '3', undefined], [2, 'C', '4', undefined]], [[1, 'F', '4', undefined], [2, 'F', '4', undefined]],
  ]);
  assert.deepEqual(clefs(editor.documentView()), [
    [1, 'C', '3', undefined], [2, 'C', '4', undefined], [1, 'F', '4', undefined], [2, 'F', '4', undefined],
    [1, 'C', '3', undefined], [2, 'C', '4', undefined],
  ]);
  const reopened = importPortableScore(importScoreDocument(exportScoreOwnerXml(result.document)));
  assert.deepEqual(reopened, { ...result.document, revision: 0 });
  const local = await (await createScoreOwnerEditor(reopened)).apply([editClef('P', 2, 'treble')], 0,
    { sourceId: result.document.sources[1]!.id });
  if (local.document.version !== 3) assert.fail('Expected a project');
  assert.deepEqual(clefs(local.document.sources[1]!.document), [[1, 'F', '4', undefined], [2, 'G', '2', undefined]]);
});

test('set-clef admission accepts only a part, positive staff and supported clef', () => {
  const command = editClef('P', 1, 'alto');
  assert.deepEqual(parseScoreEdits([command]), [command]);
  for (const input of [
    { ...command, staff: 0 }, { ...command, staff: 1.5 }, { ...command, staff: '1' },
    { ...command, clef: 'tab' }, { ...command, partId: '' }, { ...command, measureIndex: 0 },
  ]) assert.throws(() => parseScoreEdits([input]), /valid score edit/);
});
