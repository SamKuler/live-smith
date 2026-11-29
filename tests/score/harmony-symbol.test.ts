import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHarmonySymbol } from '../../src/score/harmony-symbol.js';
import { parseScoreEdits } from '../../src/score/commands.js';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { child, childElements, parseMusicXml } from '../../src/score/xml.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { importScoreFile } from '../../src/score/files.js';
import { projectFromLeaf, exportScoreOwnerXml, importPortableScore } from '../../src/score/project.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';

const blank = () => createScoreDocument({ title: 'Harmony', parts: [{ id: 'P1', name: 'Piano', presetId: 'treble-staff' }], measures: 2, meter: { beats: 4, beatType: 4 } });
const position = { partId: 'P1', measureIndex: 0, offset: '1/3', staff: 1 };
const insert = (symbol: string) => ({ type: 'insert-annotation', annotation: { kind: 'harmony', position, placement: 'above', symbol } });
const degrees = (symbol: string) => parseHarmonySymbol(symbol).degrees.map(({ printObject: _, ...degree }) => degree);

test('common, altered, extended, omitted and slash symbols retain MusicXML degree meaning', () => {
  assert.equal(parseHarmonySymbol('Cm7').kindValue, 'minor-seventh');
  assert.deepEqual(parseHarmonySymbol(' F#7(b9)/A# '), { root: { step: 'F', alter: 1 }, kindValue: 'dominant', bass: { step: 'A', alter: 1 }, degrees: [{ value: 9, alter: -1, type: 'add', printObject: false }], kindText: '7(b9)' });
  assert.deepEqual(degrees('Cadd9'), [{ value: 9, alter: 0, type: 'add' }]);
  assert.deepEqual(degrees('C6/9'), [{ value: 9, alter: 0, type: 'add' }]);
  assert.equal(parseHarmonySymbol('Csus4').kindValue, 'suspended-fourth');
  assert.deepEqual(degrees('D7sus4'), [{ value: 7, alter: 0, type: 'add' }]);
  assert.deepEqual(degrees('Cmaj7b13b9b5'), [{ value: 5, alter: -1, type: 'alter' }, { value: 9, alter: -1, type: 'add' }, { value: 13, alter: -1, type: 'add' }]);
  assert.deepEqual(degrees('C7(b9,#9)'), [{ value: 9, alter: -1, type: 'add' }, { value: 9, alter: 1, type: 'add' }]);
  assert.deepEqual(degrees('C7(no3)'), [{ value: 3, alter: 0, type: 'subtract' }]);
  assert.deepEqual(degrees('C7(#5,b5)'), [{ value: 5, alter: -1, type: 'alter' }, { value: 5, alter: 1, type: 'add' }]);
  assert.equal(parseHarmonySymbol('C11').kindValue, 'dominant-11th');
  assert.deepEqual(degrees('C11'), [{ value: 3, alter: 0, type: 'subtract' }]);
  assert.deepEqual(degrees('C13'), [{ value: 11, alter: 0, type: 'subtract' }]);
  assert.equal(parseHarmonySymbol('C9sus').kindText, '9sus');
  assert.deepEqual(degrees('C9sus'), [{ value: 3, alter: 0, type: 'subtract' }, { value: 4, alter: 0, type: 'add' }]);
  assert.deepEqual(parseHarmonySymbol('B#maj7/Eb').root, { step: 'B', alter: 1 });
  assert.deepEqual(parseHarmonySymbol('C♯m7♭5/G♭').bass, { step: 'G', alter: -1 });
  assert.deepEqual(parseHarmonySymbol('C/Db').bass, { step: 'D', alter: -1 });
  assert.equal(parseHarmonySymbol('Cø7').kindValue, 'minor-seventh');
  assert.equal(parseHarmonySymbol('C°7').kindValue, 'diminished-seventh');
  assert.equal(parseHarmonySymbol('CΔ7').kindValue, 'major-seventh');
  assert.deepEqual(degrees('C7alt'), [{ value: 5, alter: -1, type: 'alter' }, { value: 5, alter: 1, type: 'add' }, { value: 9, alter: -1, type: 'add' }, { value: 9, alter: 1, type: 'add' }, { value: 11, alter: 1, type: 'add' }, { value: 13, alter: -1, type: 'add' }]);
  for (const symbol of ['', 'H7', 'C7junk', 'C##7', 'Cbb', 'C7#9#9', 'C7(add9,omit9)', 'C/E/G', 'C♮', 'C7\n<script>']) assert.throws(() => parseHarmonySymbol(symbol), /Enter a chord/, symbol);
});

test('text admission rejects mixed fields and writes standard structure, history and MXL round trips', async () => {
  assert.throws(() => parseScoreEdits([{ ...insert('Cm7'), annotation: { ...insert('Cm7').annotation, root: { step: 'C', alter: 0 } } }]));
  const editor = await createScoreEditor(blank()), initial = editor.snapshot();
  const result = await editor.apply(parseScoreEdits([insert('F#7(b9)/A#')]), initial.revision);
  const written = editor.snapshot(), mark = inspectScoreDocument(written).annotations.find(value => value.kind === 'harmony')!;
  assert.ok(mark.kind === 'harmony'); assert.equal(mark.position.offset, '1/3'); assert.equal(mark.id, result.annotationSelection);
  assert.equal(mark.chords[0]!.symbol, 'F#7(b9)/A#');
  const xml = parseMusicXml(written.xml), harmony = xml.getElementById(mark.id)!;
  assert.equal(child(harmony, 'kind')?.textContent, 'dominant'); assert.equal(child(harmony, 'kind')?.getAttribute('text'), '7(b9)');
  assert.equal(child(harmony, 'degree')?.getAttribute('print-object'), 'no');
  const reopened = await importScoreFile(compressMusicXml(new TextEncoder().encode(written.xml)), 'harmony.mxl');
  assert.deepEqual(inspectScoreDocument(reopened).annotations, inspectScoreDocument(written).annotations);
  assert.deepEqual(inspectScoreDocument(written).notes, inspectScoreDocument(initial).notes);
  await assert.rejects(async () => editor.apply(parseScoreEdits([insert('C'), insert('invalid')]), written.revision));
  assert.deepEqual(editor.snapshot(), written);
  await editor.undo(written.revision); assert.equal(editor.snapshot().xml, initial.xml);
  await editor.redo(editor.snapshot().revision); assert.equal(editor.snapshot().xml, written.xml);
  await editor.apply(parseScoreEdits([{ type: 'update-annotation', annotationId: mark.id, change: { kind: 'harmony', chordIndex: 0, symbol: 'N.C.' } }]), editor.snapshot().revision);
  const nc = parseMusicXml(editor.snapshot().xml).getElementById(mark.id)!;
  assert.equal(child(nc, 'kind')?.textContent, 'none'); assert.equal(child(child(nc, 'root')!, 'root-step')?.getAttribute('text'), ''); assert.equal(child(nc, 'bass'), undefined); assert.equal(child(nc, 'degree'), undefined);
  const ncv = inspectScoreDocument(editor.snapshot()).annotations.find(a => a.id === mark.id)!;
  assert.ok(ncv.kind === 'harmony'); assert.equal(ncv.chords[0]!.symbol, 'N.C.');
});

test('unrelated group edits retain imported text, slash, degrees and opaque frame while suffix edits refresh dependent text', async () => {
  const score = blank();
  score.xml = score.xml.replace('<note ', '<harmony id="imported"><root><root-step text="Do">C</root-step></root><kind text="custom">other</kind><inversion>1</inversion><bass><bass-separator> over </bass-separator><bass-step>E</bass-step></bass><degree><degree-value text="nine">9</degree-value><degree-alter>1</degree-alter><degree-type text="plus ">add</degree-type></degree><!--keep--><root><root-step>F</root-step></root><kind>minor</kind><frame><frame-strings>6</frame-strings><frame-frets>4</frame-frets><frame-note><string>1</string><fret>0</fret></frame-note></frame></harmony><note ');
  const editor = await createScoreEditor(importScoreDocument(score.xml));
  const get = () => { const mark = inspectScoreDocument(editor.snapshot()).annotations.find(a => a.id === 'imported')!; assert.ok(mark.kind === 'harmony'); return mark; };
  assert.equal(get().chords[0]!.symbol, 'Docustom(plus #nine) over E');
  const before = parseMusicXml(editor.snapshot().xml).getElementById('imported')!;
  const frame = child(before, 'frame')!.toString(), first = childElements(before).slice(0, 5).map(e => e.toString());
  await editor.apply(parseScoreEdits([{ type: 'update-annotation', annotationId: 'imported', change: { kind: 'harmony', chordIndex: 1, root: { step: 'F', alter: 2 } } }]), editor.snapshot().revision);
  const after = parseMusicXml(editor.snapshot().xml).getElementById('imported')!;
  assert.deepEqual(childElements(after).slice(0, 5).map(e => e.toString()), first); assert.equal(child(after, 'frame')!.toString(), frame); assert.equal(get().chords[1]!.symbol, 'F##m');
  await editor.apply(parseScoreEdits([{ type: 'update-annotation', annotationId: 'imported', change: { kind: 'harmony', chordIndex: 0, symbol: 'Cadd9' } }]), editor.snapshot().revision);
  assert.equal(get().chords[0]!.symbol, 'Cadd9'); assert.equal(child(parseMusicXml(editor.snapshot().xml).getElementById('imported')!, 'frame')!.toString(), frame);
  await editor.apply(parseScoreEdits([{ type: 'update-annotation', annotationId: 'imported', change: { kind: 'harmony', chordIndex: 0, kindValue: 'minor' } }]), editor.snapshot().revision);
  assert.equal(get().chords[0]!.symbol, 'Cm(plus nine)');
});

test('concert text maps to native spelling and repeated cropped occurrences share one atomic source edit', async () => {
  const source = importScoreDocument('<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Clarinet</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes><harmony id="h"><root><root-step>D</root-step></root><kind>major</kind><offset>1</offset><staff>1</staff></harmony><note id="n"><pitch><step>D</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type></note></measure></part></score-partwise>');
  const project = projectFromLeaf(source), occurrence = project.occurrences[0]!, sourceId = occurrence.sourceId;
  const editor = await createScoreOwnerEditor(project);
  await editor.apply([{ type: 'place-occurrence', sourceId, laneId: occurrence.id, at: '4', sourceStart: '1', sourceEnd: '4' }], 0);
  const before = editor.snapshot(), midi = await exportScoreMidi(before);
  const marks = () => inspectScoreDocument(editor.documentView(undefined, 'concert')).annotations.filter(a => a.kind === 'harmony');
  assert.equal(marks().length, 2);
  await editor.apply(marks().map(mark => ({ type: 'update-annotation', annotationId: mark.id, change: { kind: 'harmony', chordIndex: 0, symbol: 'C/E' } })), before.revision, { pitchView: 'concert' });
  assert.deepEqual(marks().map(mark => mark.chords[0]!.symbol), ['C/E', 'C/E']);
  const local = inspectScoreDocument(editor.documentView(sourceId, 'written')).annotations.find(a => a.kind === 'harmony')!;
  assert.ok(local.kind === 'harmony'); assert.equal(local.id, 'h'); assert.equal(local.chords[0]!.symbol, 'D/F#');
  assert.deepEqual(await exportScoreMidi(editor.snapshot()), midi);
  const saved = editor.snapshot(), shared = marks();
  await assert.rejects(() => editor.apply(shared.map((mark, i) => ({ type: 'update-annotation', annotationId: mark.id, change: { kind: 'harmony', chordIndex: 0, symbol: i ? 'Cm7' : 'Cmaj7' } })), saved.revision, { pitchView: 'concert' }));
  assert.deepEqual(editor.snapshot(), saved);
  const restored = importPortableScore(importScoreFile(compressMusicXml(new TextEncoder().encode(exportScoreOwnerXml(saved))), 'project.mxl'));
  assert.equal(restored.version, 3); if (restored.version !== 3 || saved.version !== 3) assert.fail();
  assert.deepEqual(restored.sources, saved.sources); assert.deepEqual(restored.occurrences, saved.occurrences);
  await editor.undo(saved.revision); assert.deepEqual(marks().map(mark => mark.chords[0]!.symbol), ['C', 'C']);
});

test('text replacement owns pitch spelling and degree visibility while preserving foreign payload', async () => {
  const base = blank();
  const initial = importScoreDocument(base.xml.replace('<note ', '<harmony id="hidden-spelling" xmlns:v="urn:vendor"><root><root-step text="Do">C</root-step><root-alter print-object="no">1</root-alter></root><kind text="custom">major</kind><bass><bass-separator> over </bass-separator><bass-step text="So">G</bass-step><bass-alter print-object="no">-1</bass-alter></bass><degree print-object="no"><degree-value text="nine">9</degree-value><degree-alter>0</degree-alter><degree-type>add</degree-type><v:meta text="retained"/></degree></harmony><note '));
  const editor = await createScoreEditor(initial);
  const mark = () => { const value = inspectScoreDocument(editor.snapshot()).annotations.find(a => a.id === 'hidden-spelling')!; assert.ok(value.kind === 'harmony'); return value.chords[0]!; };
  await editor.apply([{ type: 'update-annotation', annotationId: 'hidden-spelling', change: { kind: 'harmony', chordIndex: 0, symbol: 'D#add9/B#' } }], 0);
  assert.equal(mark().symbol, 'D#add9/B#');
  assert.equal(parseMusicXml(editor.snapshot().xml).getElementsByTagNameNS('urn:vendor', 'meta')[0]!.getAttribute('text'), 'retained');
  await editor.apply([{ type: 'update-annotation', annotationId: 'hidden-spelling', change: { kind: 'harmony', chordIndex: 0, kindText: null } }], 1);
  assert.equal(mark().symbol, 'D#(addnine)/B#'); assert.equal(mark().degrees[0]!.printObject, undefined);
});

test('degree removal and reorder retain the matching musical degree XML owners', async () => {
  const initial = importScoreDocument(blank().xml.replace('<note ', '<harmony id="h" xmlns:v="urn:vendor"><root><root-step>C</root-step></root><kind text="7(b9,#11)">dominant</kind><degree><degree-value color="#FF0000">9</degree-value><!--ninth--><degree-alter>-1</degree-alter><degree-type>add</degree-type><v:payload owner="ninth"/></degree><degree><degree-value color="#0000FF">11</degree-value><!--eleventh--><degree-alter>1</degree-alter><degree-type>add</degree-type><v:payload owner="eleventh"/></degree></harmony><note '));
  const editor = await createScoreEditor(initial);
  await editor.apply([{ type: 'update-annotation', annotationId: 'h', change: { kind: 'harmony', chordIndex: 0, symbol: 'C7#11' } }], 0);
  const node = child(parseMusicXml(editor.snapshot().xml).getElementById('h')!, 'degree')!;
  assert.equal(child(node, 'degree-value')!.textContent, '11'); assert.equal(child(node, 'degree-value')!.getAttribute('color'), '#0000FF');
  assert.deepEqual(Array.from(node.childNodes).filter(n => n.nodeType === 8).map(n => n.nodeValue), ['eleventh']);
  assert.equal(node.getElementsByTagNameNS('urn:vendor', 'payload')[0]!.getAttribute('owner'), 'eleventh');
  await editor.undo(1);
  await editor.apply([{ type: 'update-annotation', annotationId: 'h', change: { kind: 'harmony', chordIndex: 0, degrees: [{ value: 11, alter: 1, type: 'add' }, { value: 9, alter: 1, type: 'add' }] } }], editor.snapshot().revision);
  const nodes = childElements(parseMusicXml(editor.snapshot().xml).getElementById('h')!, 'degree');
  assert.deepEqual(nodes.map(node => child(node, 'degree-value')!.getAttribute('color')), ['#0000FF', '#FF0000']);
  assert.deepEqual(nodes.map(node => node.getElementsByTagNameNS('urn:vendor', 'payload')[0]!.getAttribute('owner')), ['eleventh', 'ninth']);
});

test('N.C. has no transposable root in admission, written and concert projections, or MXL', async () => {
  const source = importScoreDocument(blank().xml.replace('</attributes>', '<transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes>'));
  for (const pitchView of ['written', 'concert'] as const) {
    const editor = await createScoreEditor(source);
    await editor.apply(parseScoreEdits([insert('N.C.')]), 0, { pitchView });
    const native = child(parseMusicXml(editor.snapshot().xml).getElementsByTagName('harmony')[0]!, 'root')!.toString();
    for (const mode of ['written', 'concert'] as const) {
      const view = editor.documentView(undefined, mode), chord = inspectScoreDocument(view).annotations.find(a => a.kind === 'harmony')!;
      assert.ok(chord.kind === 'harmony'); assert.equal(chord.chords[0]!.symbol, 'N.C.');
      assert.equal(child(parseMusicXml(view.xml).getElementsByTagName('harmony')[0]!, 'root')!.toString(), native);
      const reopened = importScoreFile(compressMusicXml(new TextEncoder().encode(view.xml)), 'nc.mxl');
      const again = inspectScoreDocument(reopened).annotations.find(a => a.kind === 'harmony')!; assert.ok(again.kind === 'harmony'); assert.equal(again.chords[0]!.symbol, 'N.C.');
    }
  }
});

test('numeral root and key are separate from display and degree formatting follows explicit attributes', () => {
  const score = importScoreDocument(blank().xml.replace('<note ', '<harmony id="nr"><numeral><numeral-root text="V">5</numeral-root><numeral-alter>-1</numeral-alter><numeral-key><numeral-fifths>0</numeral-fifths><numeral-mode>major</numeral-mode></numeral-key></numeral><kind text="7">dominant</kind></harmony><harmony id="dg"><root><root-step>B</root-step></root><kind parentheses-degrees="no">dominant</kind><degree><degree-value>9</degree-value><degree-alter plus-minus="yes">1</degree-alter><degree-type text="">add</degree-type></degree></harmony><note '));
  const marks = inspectScoreDocument(score).annotations.filter(a => a.kind === 'harmony');
  assert.equal(marks[0]!.chords[0]!.numeral, '5'); assert.deepEqual(marks[0]!.chords[0]!.numeralKey, { fifths: 0, mode: 'major' });
  assert.equal(marks[0]!.chords[0]!.symbol, 'bV7'); assert.equal(marks[1]!.chords[0]!.symbol, 'B7+9');
});

test('root and bass each refresh their dependent spelling and preserve the other pitch display', async () => {
  const source = importScoreDocument(blank().xml.replace('<note ', '<harmony id="h"><root><root-step text="C" color="#FF0000">C</root-step></root><kind>major</kind><bass><bass-step text="E" font-style="italic">E</bass-step></bass></harmony><note '));
  const editor = await createScoreEditor(source);
  const read = () => { const v = inspectScoreDocument(editor.snapshot()).annotations.find(a => a.id === 'h')!; assert.ok(v.kind === 'harmony'); return v.chords[0]!; };
  const bass = child(parseMusicXml(source.xml).getElementById('h')!, 'bass')!.toString();
  await editor.apply([{ type: 'update-annotation', annotationId: 'h', change: { kind: 'harmony', chordIndex: 0, root: { step: 'D', alter: 0 } } }], 0);
  assert.equal(read().symbol, 'D/E'); assert.equal(child(parseMusicXml(editor.snapshot().xml).getElementById('h')!, 'bass')!.toString(), bass);
  const root = child(parseMusicXml(editor.snapshot().xml).getElementById('h')!, 'root')!.toString();
  await editor.apply([{ type: 'update-annotation', annotationId: 'h', change: { kind: 'harmony', chordIndex: 0, bass: { step: 'F', alter: 0 } } }], 1);
  assert.equal(read().symbol, 'D/F'); assert.equal(child(parseMusicXml(editor.snapshot().xml).getElementById('h')!, 'root')!.toString(), root);
});

test('explicit simple and compound degrees retain their written MusicXML identity', () => {
  for (const symbol of ['Csus2', 'Csuspended2']) { assert.equal(parseHarmonySymbol(symbol).kindValue, 'suspended-second'); assert.deepEqual(degrees(symbol), []); }
  assert.deepEqual(degrees('C7sus2'), [{ value: 7, alter: 0, type: 'add' }]);
  for (const symbol of ['C2', 'Cadd2', 'C(2)', 'Cadd2/E']) assert.deepEqual(degrees(symbol), [{ value: 2, alter: 0, type: 'add' }]);
  assert.deepEqual(degrees('Cadd9'), [{ value: 9, alter: 0, type: 'add' }]);
  assert.deepEqual(degrees('Cadd4'), [{ value: 4, alter: 0, type: 'add' }]);
  assert.deepEqual(degrees('Cadd11'), [{ value: 11, alter: 0, type: 'add' }]);
});

test('explicit low degrees retain independent extension and modifier contributions across equivalent spellings', () => {
  const structure = (symbol: string) => { const { kindText: _, ...value } = parseHarmonySymbol(symbol); return value; };
  for (const root of ['C', 'F#', 'Bb']) for (const quality of ['', 'm', 'maj']) {
    for (const extension of ['9', '11', '13']) {
      const symbol = root + quality + extension;
      assert.equal(parseHarmonySymbol(symbol + 'add2').kindValue, parseHarmonySymbol(symbol).kindValue);
      assert.deepEqual(degrees(symbol + 'add2'), [...degrees(symbol), { value: 2, alter: 0, type: 'add' }], symbol);
    }
    for (const prefix of ['', '7']) for (const variant of ['69', '6/9', '96', '9/6']) {
      assert.deepEqual(structure(root + quality + prefix + variant + 'add2'), structure(root + quality + prefix + '69add2'));
    }
  }
  assert.deepEqual(degrees('C69add2'), [{ value: 9, alter: 0, type: 'add' }, { value: 2, alter: 0, type: 'add' }]);
  assert.deepEqual(degrees('C7sus2add2'), degrees('C7sus2'));
  assert.deepEqual(degrees('C9sus2add2'), degrees('C9sus2'));
  assert.deepEqual(degrees('Cm9sus2add3'), [{ value: 3, alter: 0, type: 'add' }, { value: 7, alter: 0, type: 'add' }, { value: 9, alter: 0, type: 'add' }]);
  assert.deepEqual(degrees('C13add6'), [...degrees('C13'), { value: 6, alter: 0, type: 'add' }]);
  assert.deepEqual(degrees('C7add6'), [{ value: 6, alter: 0, type: 'add' }]);
});

test('explicit chord spelling owns accidental placement while structural pitch edits retain imported engraving', async () => {
  const initial = importScoreDocument(blank().xml.replace('<note ', '<harmony id="left" xmlns:v="urn:vendor"><root><root-step>F</root-step><root-alter location="left" color="#AA0000">1<!--root--><v:meta owner="root"/></root-alter></root><kind text="7" use-symbols="no">dominant</kind><bass><bass-step>A</bass-step><bass-alter location="left" color="#0000AA">1<!--bass--><v:meta owner="bass"/></bass-alter></bass></harmony><note '));
  const editor = await createScoreEditor(initial);
  const symbol = () => { const mark = inspectScoreDocument(editor.snapshot()).annotations.find(mark => mark.id === 'left')!; assert.ok(mark.kind === 'harmony'); return mark.chords[0]!.symbol; };
  await editor.apply([{ type: 'update-annotation', annotationId: 'left', change: { kind: 'harmony', chordIndex: 0, root: { step: 'D', alter: 1 } } }], 0);
  assert.equal(symbol(), '#D7/#A');
  await editor.apply([{ type: 'update-annotation', annotationId: 'left', change: { kind: 'harmony', chordIndex: 0, symbol: 'D#7/A#' } }], 1);
  assert.equal(symbol(), 'D#7/A#');
  const after = editor.snapshot();
  for (const prefix of ['root', 'bass']) {
    const parent = child(parseMusicXml(after.xml).getElementById('left')!, prefix)!, alter = child(parent, prefix + '-alter')!;
    assert.equal(alter.hasAttribute('location'), false);
    assert.equal(alter.getAttribute('color'), prefix === 'root' ? '#AA0000' : '#0000AA');
    assert.equal(alter.getElementsByTagNameNS('urn:vendor', 'meta')[0]!.getAttribute('owner'), prefix);
    assert.deepEqual(Array.from(alter.childNodes).filter(node => node.nodeType === 8).map(node => node.nodeValue), [prefix]);
  }
  await editor.apply([{ type: 'update-annotation', annotationId: 'left', change: { kind: 'harmony', chordIndex: 0, symbol: 'D#7/A#' } }], 2);
  assert.deepEqual(editor.snapshot(), after);
});

test('secondary role analysis preserves root and modifier boundaries for accidentals and compound tokens', async () => {
  const groups = [
    ['sus2#11', 'sus2add#11', '(sus2,#11)'],
    ['add2#11', '(add2,#11)', '(add2)(#11)'],
    ['add2b13', '(add2,b13)', '(add2)(b13)'],
    ['6/9(add2)(6)', '69(add2)(6)', '96(add2)(6)', '9/6(add2)(6)'],
  ];
  for (const root of ['C', 'F#', 'Bb']) for (const variants of groups) {
    let expected: unknown;
    for (const variant of variants) {
      const editor = await createScoreEditor(blank());
      await editor.apply(parseScoreEdits([insert(root + variant)]), 0);
      const mark = inspectScoreDocument(editor.snapshot()).annotations.find(value => value.kind === 'harmony')!; assert.ok(mark.kind === 'harmony');
      const { text: _, symbol: _symbol, ...chord } = mark.chords[0]!;
      if (expected) assert.deepEqual(chord, expected, root + variant); else expected = chord;
    }
  }
  assert.deepEqual(degrees('Csus2#11'), [{ value: 11, alter: 1, type: 'add' }]);
  assert.deepEqual(degrees('Cadd2#11'), [{ value: 2, alter: 0, type: 'add' }, { value: 11, alter: 1, type: 'add' }]);
});

test('public admission retains text intent while grouped and split structural patches share display ownership in every pitch route', async () => {
  const source = importScoreDocument(blank().xml.replace('</attributes>', '<transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes>').replace('<note ', '<harmony id="h" xmlns:v="urn:vendor"><root><root-step>F</root-step><root-alter location="left" color="#AA0000">1<!--root--><v:meta owner="root"/></root-alter></root><kind text="7" use-symbols="no">dominant</kind><bass><bass-step>A</bass-step><bass-alter location="left" color="#0000AA">1<!--bass--><v:meta owner="bass"/></bass-alter></bass></harmony><note '));
  const pitch = { root: { step: 'D' as const, alter: 1 }, bass: { step: 'B' as const, alter: -1 } };
  for (const route of ['leaf', 'project', 'source'] as const) for (const pitchView of ['written', 'concert'] as const) {
    const owner = route === 'leaf' ? source : projectFromLeaf(source);
    const sourceId = owner.version === 3 ? owner.sources[0]!.id : undefined;
    const work = { pitchView, ...(route === 'source' ? { sourceId: sourceId! } : {}) };
    let expectedXml = '';
    for (const split of [false, true]) {
      const editor = await createScoreOwnerEditor(owner);
      const mark = inspectScoreDocument(editor.documentView(work.sourceId, pitchView)).annotations.find(value => value.kind === 'harmony')!;
      const patch = (fields: object) => ({ type: 'update-annotation', annotationId: mark.id, change: { kind: 'harmony', chordIndex: 0, ...fields } });
      const commands = parseScoreEdits(split ? [patch(pitch), patch({ kindText: 'dom7' })] : [patch({ ...pitch, kindText: 'dom7' })]);
      await editor.apply(commands, 0, work);
      const native = editor.documentView(sourceId, 'written').xml;
      if (split) assert.equal(native, expectedXml, route + '/' + pitchView); else expectedXml = native;
      const harmony = parseMusicXml(native).getElementById('h')!;
      for (const name of ['root', 'bass']) {
        const alter = child(child(harmony, name)!, name + '-alter')!;
        assert.equal(alter.getAttribute('location'), 'left');
        assert.equal(alter.getElementsByTagNameNS('urn:vendor', 'meta')[0]!.getAttribute('owner'), name);
      }
      const symbolCommand = patch({ symbol: 'D#7/Bb' });
      assert.deepEqual(parseScoreEdits(parseScoreEdits([symbolCommand])), [symbolCommand]);
      await editor.apply(parseScoreEdits([symbolCommand]), 1, work);
      const printed = inspectScoreDocument(editor.documentView(work.sourceId, pitchView)).annotations.find(value => value.kind === 'harmony')!;
      assert.ok(printed.kind === 'harmony'); assert.equal(printed.chords[0]!.symbol, 'D#7/Bb');
      assert.throws(() => parseScoreEdits([patch({ ...pitch, kindText: 'dom7', replaceSpelling: true })]));
    }
  }
});

test('repeated visits pair equivalent harmony inserts once per visit and keep separate print choices', async () => {
  const project = projectFromLeaf(blank()), original = project.occurrences[0]!;
  project.occurrences.push({ ...original, id: 'repeat' });
  const editor = await createScoreOwnerEditor(project);
  const [first, second] = inspectScoreDocument(editor.documentView()).parts.map(part => part.id);
  const at = (partId: string, offset: string, fields: object) => ({ type: 'insert-annotation',
    annotation: { kind: 'harmony', placement: 'above', position: { ...position, partId, offset }, ...fields } });
  const structure = parseHarmonySymbol('C#7(b9)/Eb');
  const commands = [
    at(first!, '1/2', { symbol: 'C♯7(b9)/E♭' }),
    at(second!, '0.5', { degrees: structure.degrees.map(d => ({ printObject: d.printObject, type: d.type, alter: d.alter, value: d.value })),
      bass: { alter: -1, step: 'E' }, kindText: structure.kindText, root: { alter: 1, step: 'C' }, kindValue: structure.kindValue }),
    at(first!, '1/2', { symbol: 'C#7(b9)/Eb' }),
    at(second!, '1/2', { ...structure, kindText: 'dom7' }),
    at(second!, '1/2', { ...structure, degrees: structure.degrees.map(d => ({ ...d, printObject: true })) }),
    at(second!, '1/2', { symbol: 'C#7(b9)/Eb' }),
  ];
  const result = await editor.apply(parseScoreEdits(commands), 0);
  const source = inspectScoreDocument(editor.documentView(original.sourceId)).annotations.filter(a => a.kind === 'harmony');
  const written = source.map(a => a.chords[0]!);
  assert.deepEqual(written.map(c => [c.text, c.degrees[0]!.printObject]).sort(), [
    ['7(b9)', false], ['7(b9)', false], ['7(b9)', true], ['dom7', false],
  ]);
  assert.equal(new Set(source.map(a => a.id)).size, 4);
  const projected = inspectScoreDocument(editor.documentView()).annotations.filter(a => a.kind === 'harmony');
  for (const partId of [first, second]) assert.equal(projected.filter(a => a.position.partId === partId).length, 4);
  const selected = projected.find(mark => mark.id === result.annotationSelection)!;
  assert.equal(selected.position.partId, second);
  assert.equal(selected.chords[0]!.symbol, 'C#7(b9)/Eb');
});

test('harmony inserts across a source rebar retain their admitted beat and native concert-pitch spelling', async () => {
  const source = importScoreDocument(blank().xml.replace('</attributes>', '<transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes>'));
  const project = projectFromLeaf(source), original = project.occurrences[0]!;
  project.occurrences.push({ ...original, id: 'repeat' });
  const editor = await createScoreOwnerEditor(project);
  const [first, second] = inspectScoreDocument(editor.documentView()).parts.map(part => part.id);
  const at = (partId: string, fields: object) => ({ type: 'insert-annotation',
    annotation: { kind: 'harmony', placement: 'above', position: { partId, measureIndex: 1, offset: '1', staff: 1 }, ...fields } });
  const result = await editor.apply(parseScoreEdits([at(first!, { symbol: 'C/E' }),
    { type: 'set-time-signature', scope: 'part', partId: first, measureIndex: 0, offset: '0', groups: [{ beats: 3, beatType: 4 }] },
    at(second!, parseHarmonySymbol('C/E'))]), 0, { pitchView: 'concert' });
  const native = inspectScoreDocument(editor.documentView(original.sourceId, 'written')).annotations.filter(a => a.kind === 'harmony');
  assert.deepEqual(native.map(a => [a.at, a.position.measureIndex, a.position.offset, a.chords[0]!.symbol]), [['5', 1, '2', 'D/F#']]);
  const visible = inspectScoreDocument(editor.documentView(undefined, 'concert')).annotations.filter(a => a.kind === 'harmony');
  assert.deepEqual(visible.map(a => a.chords[0]!.symbol), ['C/E', 'C/E']);
  assert.equal(visible.find(a => a.position.partId === second)!.id, result.annotationSelection);
  assert.deepEqual(await editor.undo(1), { ...project, revision: 2 });
  assert.deepEqual(await editor.redo(2), { ...result.document, revision: 3 });
});
