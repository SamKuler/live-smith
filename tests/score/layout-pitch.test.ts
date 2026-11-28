import { exportScoreMidi } from '../../src/score/midi-export.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, indexScoreView } from '../../src/score/document.js';
import { projectPitchXml } from '../../src/score/layout-pitch.js';
import { child, childText, parseMusicXml } from '../../src/score/xml.js';

const interval = (diatonic: number, chromatic: number, octave = 0) =>
  '<diatonic>' + diatonic + '</diatonic><chromatic>' + chromatic + '</chromatic>' + (octave ? '<octave-change>' + octave + '</octave-change>' : '');
const key = (fifths: number) => '<key><fifths>' + fifths + '</fifths><mode>major</mode></key>';
const clef = (sign: 'G' | 'F') => '<sign>' + sign + '</sign><line>' + (sign === 'G' ? 2 : 4) + '</line>';
function score(parts: { id: string; setup: string; step: string; octave: number; alter?: number }[], concert = false) {
  const list = parts.map(p => '<score-part id="' + p.id + '"><part-name>' + p.id + '</part-name></score-part>').join('');
  const measures = parts.map(p => '<part id="' + p.id + '"><measure number="1"><attributes><divisions>1</divisions>' + p.setup +
    '</attributes><note id="note-' + p.id + '"><pitch><step>' + p.step + '</step>' +
    (p.alter ? '<alter>' + p.alter + '</alter>' : '') + '<octave>' + p.octave + '</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type>' +
    (p.alter === 0.5 ? '<accidental parentheses="yes">quarter-sharp</accidental>' : '') + '</note></measure></part>').join('');
  return importScoreDocument('<score-partwise>' + (concert ? '<defaults><concert-score/></defaults>' : '') + '<part-list>' + list + '</part-list>' + measures + '</score-partwise>');
}
const written = (fifths: number, d: number, c: number, o = 0) => key(fifths) + '<clef>' + clef('G') + '</clef><transpose>' + interval(d, c, o) + '</transpose>';
function facts(xml: string) {
  const index = indexScoreView({ xml }, true);
  return [...index.notes.values()].map(({ view, clef }) => {
    const declaration = index.view.declarations.find(d => d.partId === view.partId && d.kind === 'key-signature');
    return [view.id, view.pitch, view.midiPitch, clef, declaration?.kind === 'key-signature' && declaration.value?.fifths];
  });
}

test('written and concert layouts spell each instrument in its own key while preserving sounding pitch and IDs', () => {
  const source = score([
    { id: 'Clar', setup: written(2, -1, -2), step: 'D', octave: 4 },
    { id: 'Horn', setup: written(1, -4, -7), step: 'G', octave: 4 },
    { id: 'Flute', setup: key(0) + '<clef>' + clef('G') + '</clef>', step: 'C', octave: 4 },
    { id: 'Piccolo', setup: written(0, 0, 0, 1), step: 'C', octave: 5 },
    { id: 'Bass', setup: written(2, -1, -2, -1), step: 'D', octave: 4 },
  ]).xml;
  const concert = projectPitchXml(source, 'concert');
  assert.deepEqual(facts(concert), [['Clar', 4, 60], ['Horn', 4, 60], ['Flute', 4, 60], ['Piccolo', 5, 84], ['Bass', 3, 48]].map(([id, octave, midi]) =>
    ['note-' + id, { step: 'C', octave }, midi, 'G', 0]));
  const root = parseMusicXml(concert, true).documentElement!;
  assert.ok(child(child(root, 'defaults')!, 'concert-score'));
  assert.deepEqual(facts(projectPitchXml(concert, 'written')), facts(source));
  assert.equal(projectPitchXml(source, 'written'), source);
});

test('native concert bass clarinet restores its declared part clef and keeps an explicit microtonal accidental', () => {
  const original = score([{
    id: 'Bass', setup: key(0) + '<clef>' + clef('F') + '</clef><for-part><part-clef>' + clef('G') +
      '</part-clef><part-transpose>' + interval(-1, -2, -1) + '</part-transpose></for-part>', step: 'C', octave: 3, alter: 0.5
  }], true);
  const result = projectPitchXml(original.xml, 'written');
  assert.deepEqual(facts(result), [['note-Bass', { step: 'D', alter: 0.5, octave: 4 }, 48.5, 'G', 2]]);
  const note = indexScoreView({ xml: result }).notes.get('note-Bass')!.element;
  assert.equal(childText(note, 'accidental'), 'quarter-sharp');
  assert.equal(child(note, 'accidental')!.getAttribute('parentheses'), 'yes');
  assert.equal(projectPitchXml(original.xml, 'concert'), original.xml);
});

test('an octave instrument changing to a transposing instrument restores both written contexts', () => {
  const first = score([{ id: 'P', setup: written(0, 0, 0, 1), step: 'C', octave: 4 }]);
  const xml = first.xml.replace('</measure>', '<attributes><transpose>' + interval(-1, -2) + '</transpose></attributes><note id="second"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration></note></measure>');
  const displayed = projectPitchXml(xml, 'concert');
  assert.deepEqual(facts(displayed).map(n => n[2]), [72, 58]);
  assert.deepEqual(facts(projectPitchXml(displayed, 'written')), facts(xml));
});

test('native concert multistaff part clefs and signed alternative key pitches follow each staff', () => {
  const source = score([{
    id: 'P', setup: key(0) + '<staves>2</staves><clef number="1">' + clef('F') + '</clef><clef number="2">' + clef('F') +
      '</clef><for-part><part-clef>' + clef('G') + '</part-clef><part-transpose>' + interval(-1, -2, -1) + '</part-transpose></for-part>', step: 'C', octave: 3
  }], true);
  const shown = indexScoreView({ xml: projectPitchXml(source.xml, 'written') }, true);
  assert.deepEqual(shown.view.declarations.filter(d => d.kind === 'clef').map(d => d.value?.clef), ['treble', 'treble']);
});

test('key changes at an instrument change are generated and portable reopens the exact authored leaf', async () => {
  const { exportScoreOwnerXml, importPortableScoreWithView } = await import('../../src/score/project.js');
  const source = score([{ id: 'P', setup: written(2, -1, -2), step: 'D', octave: 4 }]);
  source.xml = source.xml.replace('</measure>', '<attributes><transpose>' + interval(0, 0) + '</transpose></attributes></measure>');
  const xml = exportScoreOwnerXml(source, undefined, 'concert');
  const loaded = importPortableScoreWithView(importScoreDocument(xml));
  assert.equal(loaded.openingPitchView, 'concert');
  assert.deepEqual(loaded.document, source);
});

test('written editing of a concert bass clarinet addresses the declared alternative clef', async () => {
  const { createScoreEditor } = await import('../../src/score/editor.js');
  const source = score([{ id: 'Bass', setup: key(0) + '<clef>' + clef('F') + '</clef><for-part><part-clef>' + clef('G') + '</part-clef><part-transpose>' + interval(-1, -2, -1) + '</part-transpose></for-part>', step: 'C', octave: 3 }], true);
  const editor = await createScoreEditor(source);
  const before = parseMusicXml(source.xml), midi = await exportScoreMidi(source);
  const target = indexScoreView(editor.documentView(undefined, 'written'), true).view.declarations.find(d => d.kind === 'clef')!;
  await editor.apply([{ type: 'set-clef', partId: 'Bass', measureIndex: 0, staff: 1, offset: '0', clef: 'C5', octaveChange: -2, declarationId: target.id }], 0, { pitchView: 'written' });
  const result = parseMusicXml(editor.snapshot().xml);
  assert.equal(childText(result.getElementsByTagName('clef')[0]!, 'sign'), 'F');
  assert.equal(childText(result.getElementsByTagName('part-clef')[0]!, 'sign'), 'C');
  assert.equal(childText(result.getElementsByTagName('part-clef')[0]!, 'clef-octave-change'), '-2');
  assert.equal(childText(result.getElementsByTagName('part-clef')[0]!, 'line'), '5');
  assert.equal(result.getElementsByTagName('clef')[0]!.toString(),before.getElementsByTagName('clef')[0]!.toString());
  assert.equal(result.getElementsByTagName('part-transpose')[0]!.toString(),before.getElementsByTagName('part-transpose')[0]!.toString());
  assert.deepEqual(await exportScoreMidi(editor.snapshot()),midi);
  const edited=editor.snapshot();
  assert.equal((await editor.undo(1)).xml, source.xml);
  assert.equal((await editor.redo(2)).xml,edited.xml);
});

test('concert note, chord, grace, harmony and key edits resolve at the actual staff and beat', async () => {
  const { createScoreEditor } = await import('../../src/score/editor.js');
  const source = score([{ id: 'Clar', setup: written(2, -1, -2), step: 'D', octave: 4 }, { id: 'Horn', setup: written(1, -4, -7), step: 'G', octave: 4 }]);
  source.xml = source.xml.replaceAll('</measure>', '<note><rest/><duration>1</duration><voice>1</voice></note></measure>');
  const editor = await createScoreEditor(source);
  const position = { partId: 'Clar', staff: 1, measureIndex: 0, offset: '0' };
  const concert = { pitchView: 'concert' } as const;
  await editor.apply([
    { type: 'set-pitch', noteId: 'note-Clar', pitch: { step: 'D', octave: 4 } },
    { type: 'set-pitch', noteId: 'note-Horn', pitch: { step: 'D', octave: 4 } },
    { type: 'add-chord-note', noteId: 'note-Clar', input: { kind: 'pitched', pitch: { step: 'F', octave: 4 } } },
    { type: 'insert-annotation', annotation: { kind: 'grace', noteId: 'note-Clar', pitch: { step: 'B', alter: -1, octave: 3 }, style: 'acciaccatura' } },
    { type: 'insert-annotation', annotation: { kind: 'harmony', position, placement: 'above', root: { step: 'C', alter: 0 }, kindValue: 'major', bass: { step: 'G', alter: 0 }, degrees: [] } },
    { type: 'set-key-signature', ...position, staff: null, fifths: 1, mode: 'major' },
  ], 0, concert);
  const native = indexScoreView(editor.documentView());
  assert.deepEqual(native.view.notes.filter(n => n.pitch).map(n => [n.pitch!.step, n.pitch!.octave, n.midiPitch]), [['C', 4, 58], ['E', 4, 62], ['G', 4, 65], ['A', 4, 62]]);
  const keyDecl = native.view.declarations.find(d => d.kind === 'key-signature' && d.partId === 'Clar');
  assert.ok(keyDecl?.kind === 'key-signature' && keyDecl.value?.fifths === 3);
  const grace = native.view.annotations.find(a => a.kind === 'grace')!, chord = native.view.annotations.find(a => a.kind === 'harmony')!;
  assert.deepEqual(chord.chords[0]!.root, { step: 'D', alter: 0 }); assert.deepEqual(chord.chords[0]!.bass, { step: 'A', alter: 0 });
  await editor.apply([
    { type: 'update-annotation', annotationId: grace.id, change: { kind: 'grace', noteId: 'note-Horn', pitch: { step: 'B', octave: 3 } } },
    { type: 'update-annotation', annotationId: chord.id, change: { kind: 'harmony', chordIndex: 0, root: { step: 'F', alter: 0 }, bass: { step: 'A', alter: 0 } } },
    { type: 'move-harmony', harmonyId: chord.id, position: { ...position, partId: 'Horn' } },
    { type: 'insert-event', position: { ...position, offset: '1', voice: '1' }, duration: { value: 'quarter', dots: 0 }, content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'A', octave: 4 } }] } },
  ], 1, concert);
  const shown = indexScoreView(editor.documentView(undefined, 'concert')).view;
  assert.deepEqual(shown.notes.filter(n => n.grace).map(n => [n.partId, n.pitch, n.midiPitch]), [['Horn', { step: 'B', octave: 3 }, 59]]);
  assert.ok(shown.notes.some(n => n.partId === 'Clar' && n.midiPitch === 69 && n.pitch?.step === 'A'));
  const moved = shown.annotations.find(a => a.kind === 'harmony')!;
  assert.equal(moved.position.partId, 'Horn');
  assert.deepEqual([moved.chords[0]!.root, moved.chords[0]!.bass], [{ step: 'F', alter: 0 }, { step: 'A', alter: 0 }]);
});

test('written and sounding transforms match the visible preview independently for each selected sustain', async () => {
  const { createScoreEditor } = await import('../../src/score/editor.js');
  const { projectEventTransform, deriveTransformAnchorPitch } = await import('../../src/score/event-transform-preview.js');
  const original = score([{ id: 'Clar', setup: written(2, -1, -2), step: 'D', octave: 4 }, { id: 'Horn', setup: written(1, -4, -7), step: 'G', octave: 4 }]);
  const xml = original.xml.replace('</note></measure>', '</note><attributes><transpose>' + interval(0, 0) + '</transpose></attributes><note id="flute"><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice></note></measure>')
    .replace(/<note id="note-Horn">.*?<\/note>/, '<note id="target"><rest/><duration>2</duration><voice>1</voice></note>');
  const source = importScoreDocument(xml);
  for (const mode of ['concert', 'written'] as const) for (const basis of ['written', 'sounding', 'drag'] as const) {
    const editor = await createScoreEditor(source), index = indexScoreView(editor.documentView(undefined, mode), true);
    const command = {
      type: 'transform-events', mode: 'copy', noteIds: ['note-Clar', 'flute'], anchorNoteId: 'note-Clar',
      target: { partId: 'Horn', measureIndex: 0, offset: '0' }, lanes: [{ from: { partId: 'Clar', staff: 1, voice: '1' }, to: { partId: 'Horn', staff: 1, voice: '1' } }]
    } as const;
    const motion = { ...command, noteIds: [...command.noteIds], lanes: [...command.lanes] };
    const pitch = basis === 'drag' ? deriveTransformAnchorPitch(index, motion, { step: mode === 'concert' ? 'D' : 'A', octave: 4 }) : { basis, chromatic: 2, diatonic: 1 };
    assert.ok(pitch);
    const edit = { ...motion, pitch }, preview = projectEventTransform(index, edit).notes;
    const result = await editor.apply([edit], 0, { pitchView: mode });
    const shown = indexScoreView(editor.documentView(undefined, mode), true).view.notes.filter(n => result.selection.includes(n.id));
    assert.deepEqual(shown.map(n => [n.pitch, n.midiPitch]), preview.map(n => [n.pitch, n.soundingPitch]));
    const expected = mode === 'written' && basis === 'written' ? [57, 57] : [62, 64];
    assert.deepEqual(shown.map(n => n.midiPitch), expected);
    assert.deepEqual(shown[0]!.pitch, { step: mode === 'concert' ? 'D' : basis === 'written' ? 'E' : 'A', octave: 4 });
  }
});

test('key selection and part-wide key entry route to staff-dependent source signatures', async () => {
  const { createScoreEditor } = await import('../../src/score/editor.js');
  const { contextAt } = await import('../../src/score/index.js');
  const { default: Fraction } = await import('fraction.js');
  const source = score([{ id: 'P', setup: key(2) + '<staves>2</staves><transpose>' + interval(-1, -2) + '</transpose><transpose number="2">' + interval(-4, -7) + '</transpose>', step: 'D', octave: 4 }]);
  const editor = await createScoreEditor(source), shown = indexScoreView(editor.documentView(undefined, 'concert'), true);
  const staffKeys = (xml: string) => { const bar = indexScoreView({ xml }, true).measures[0]!; return [1, 2].map(staff => childText(contextAt(bar, new Fraction(0), staff).key!, 'fifths')); };
  assert.deepEqual(staffKeys(editor.documentView(undefined, 'concert').xml), ['0', '1']);
  const key1 = shown.declarations.find(d => d.view.kind === 'key-signature' && d.view.staff === 1)!.view;
  await editor.apply([{ type: 'set-key-signature', partId: 'P', measureIndex: 0, offset: '0', staff: 1, fifths: -1, mode: 'major', declarationId: key1.id }], 0, { pitchView: 'concert' });
  assert.deepEqual(staffKeys(editor.documentView(undefined, 'concert').xml), ['-1', '1']);
  await editor.undo(1);
  await editor.apply([{ type: 'set-key-signature', partId: 'P', measureIndex: 0, offset: '0', staff: null, fifths: -1, mode: 'major' }], 2, { pitchView: 'concert' });
  assert.deepEqual(staffKeys(editor.documentView(undefined, 'concert').xml), ['-1', '-1']);
  assert.deepEqual(staffKeys(editor.snapshot().xml), ['1', '0']);
});

test('concert projection preserves octave signs, fingering, fixed chord intervals and rewrites ornament accidentals', () => {
  const setup = written(2, -1, -2).replace('</line>', '</line><clef-octave-change>1</clef-octave-change>');
  const source = score([{ id: 'P', setup, step: 'D', octave: 4 }]);
  const chord = '<harmony id="symbol"><root><root-step text="D">D</root-step></root><kind>major</kind><bass><bass-step>A</bass-step></bass><degree><degree-value>9</degree-value><degree-alter>1</degree-alter><degree-type>add</degree-type></degree><frame><frame-strings>6</frame-strings><frame-frets>4</frame-frets><frame-note><string>1</string><fret>2</fret></frame-note></frame></harmony>';
  const line = '<direction><direction-type><octave-shift type="down" size="15"/></direction-type></direction>';
  source.xml = source.xml.replace('<note id="note-P">', chord + line + '<note id="note-P">').replace('</note>', '<notations><ornaments><mordent/><accidental-mark placement="below">natural</accidental-mark></ornaments><technical><string>1</string><fret>2</fret></technical></notations></note>');
  const xml = projectPitchXml(source.xml, 'concert'), doc = parseMusicXml(xml, true), before = parseMusicXml(source.xml, true);
  const label = doc.getElementsByTagName('root-step')[0]!;
  assert.deepEqual([label.textContent, label.getAttribute('text'), doc.getElementsByTagName('bass-step')[0]!.textContent], ['C', 'C', 'G']);
  assert.equal(doc.getElementsByTagName('accidental-mark')[0]!.textContent, 'flat');
  for (const element of ['octave-shift', 'clef-octave-change', 'frame', 'degree', 'technical']) assert.ok(doc.getElementsByTagName(element)[0]!.isEqualNode(before.getElementsByTagName(element)[0]!));
  assert.equal(indexScoreView({ xml }).view.notes[0]!.midiPitch, 60);
});

test('simultaneous instrument and key changes cancel the prior printed key', () => {
  const source = score([{ id: 'P', setup: written(3, -1, -2), step: 'D', octave: 4 }]);
  const next = '<attributes><key><cancel>3</cancel><fifths>2</fifths><key-octave number="1" cancel="yes">4</key-octave></key><transpose>' + interval(-4, -7) + '</transpose></attributes>';
  const doc = parseMusicXml(projectPitchXml(source.xml.replace('</measure>', next + '</measure>'), 'concert'), true);
  const keys = Array.from(doc.getElementsByTagName('key'));
  assert.deepEqual(keys.map(k => [childText(k, 'fifths'), childText(k, 'cancel')]), [['1', undefined], ['1', '1']]);
});

test('overridden clefs revert to the native concert clef when the instrument changes', () => {
  const source = score([{ id: 'P', setup: key(0) + '<clef>' + clef('F') + '</clef><for-part><part-clef>' + clef('G') + '</part-clef><part-transpose>' + interval(-1, -2, -1) + '</part-transpose></for-part>', step: 'C', octave: 3 }], true);
  const xml = source.xml.replace('</measure>', '<attributes><for-part><part-transpose>' + interval(0, 0) + '</part-transpose></for-part></attributes><note id="ordinary"><pitch><step>C</step><octave>3</octave></pitch><duration>1</duration></note></measure>');
  assert.deepEqual(facts(projectPitchXml(xml, 'written')).map(r => [r[0], r[1], r[2], r[3]]), [
    ['note-P', { step: 'D', octave: 4 }, 48, 'G'], ['ordinary', { step: 'C', octave: 3 }, 48, 'F'],
  ]);
});

test('chromatic-only instruments use one spelling per key and diagnose an unrepresentable octave', () => {
  const source = score([{ id: 'P', setup: '<key><fifths>-7</fifths></key><transpose><chromatic>-2</chromatic></transpose>', step: 'C', octave: 4 }]);
  const shown = indexScoreView({ xml: projectPitchXml(source.xml, 'concert') }, true), key = shown.view.declarations[0]!;
  assert.ok(key.kind === 'key-signature' && key.value?.fifths === 3);
  assert.deepEqual(shown.notes.get('note-P')!.view.pitch, { step: 'A', octave: 3, alter: 1 });
  const away = source.xml.replace('<key id="ls-declaration-1"><fifths>-7</fifths></key>', '');
  const noKey = projectPitchXml(away, 'concert');
  assert.deepEqual(indexScoreView({ xml: noKey }, true).notes.get('note-P')!.view.pitch, { step: 'B', alter: -1, octave: 3 });
  assert.equal(parseMusicXml(noKey).getElementsByTagName('key').length, 0);
  const extreme = away.replace('<octave>4</octave>', '<octave>0</octave>');
  assert.throws(() => projectPitchXml(extreme, 'concert'), /note-P/);
});

test('full native sources survive mixed pitch formats and cropped repeats; each public default write matches its read', async () => {
  const { createScoreOwnerEditor } = await import('../../src/score/editor.js');
  const { appendScoreSource, scoreOwnerView, exportScoreOwnerXml, importPortableScoreWithView } = await import('../../src/score/project.js');
  const { projectNotation } = await import('../../src/score/project-notation.js');
  const { scorePerformanceView } = await import('../../src/score/performance-groups.js');
  const concert = score([{ id: 'P', setup: key(0) + '<clef>' + clef('F') + '</clef><for-part><part-clef>' + clef('G') + '</part-clef><part-transpose>' + interval(-1, -2, -1) + '</part-transpose></for-part>', step: 'C', octave: 3 }], true);
  const horn = score([{ id: 'H', setup: written(1, -4, -7), step: 'G', octave: 4 }]);
  const project = appendScoreSource(concert, horn);
  const first = project.occurrences[0]!, display = projectNotation(project).displayId(first.id, 'note-P')!;
  const editor = await createScoreOwnerEditor(project);
  assert.deepEqual(indexScoreView(editor.documentView()).notes.get(display)!.view.pitch, { step: 'D', octave: 4 });
  assert.deepEqual(indexScoreView(editor.documentView(first.sourceId)).notes.get('note-P')!.view.pitch, { step: 'C', octave: 3 });
  await editor.apply([{ type: 'set-pitch', noteId: display, pitch: { step: 'E', octave: 4 } }], 0);
  assert.deepEqual(indexScoreView(editor.documentView(first.sourceId)).notes.get('note-P')!.view.pitch, { step: 'D', octave: 3 });
  await editor.apply([{ type: 'set-pitch', noteId: 'note-P', pitch: { step: 'C', octave: 3 } }], 1, { sourceId: first.sourceId });
  assert.deepEqual(indexScoreView(editor.documentView()).notes.get(display)!.view.pitch, { step: 'D', octave: 4 });
  const extended = scorePerformanceView(horn);
  extended.xml = extended.xml.replace('</part>', '<measure number="2"><note id="repeat"><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration></note></measure></part>');
  const repeated = {
    ...project, sources: project.sources.map((s, i) => i === 1 ? { ...s, document: extended } : s),
    occurrences: project.occurrences.map((o, i) => i === 1 ? { ...o, sourceStart: '1', sourceEnd: '2', playLength: '2', repeatFrom: '1' } : o)
  };
  for (const mode of ['concert', 'written'] as const) {
    const file = exportScoreOwnerXml(repeated, undefined, mode), reopened = importPortableScoreWithView(importScoreDocument(file));
    assert.equal(reopened.document.version, 3);
    assert.deepEqual(reopened.document.sources.map(s => s.document.xml), repeated.sources.map(s => s.document.xml));
    const notes = indexScoreView(scoreOwnerView(reopened.document, undefined, mode), true).view.notes;
    assert.deepEqual(notes.filter(n => n.partId !== notes[0]!.partId && n.kind === 'pitched').map(n => [n.pitch, n.midiPitch]), Array.from({ length: 2 }, () => [{ step: mode === 'written' ? 'G' : 'C', octave: 4 }, 60]));
  }
});

test('clipboard copies canonical sound through concert and written views', async () => {
  const { createScoreEditor } = await import('../../src/score/editor.js');
  const source = score([{ id: 'Clar', setup: written(2, -1, -2), step: 'D', octave: 4 }]);
  const from = await createScoreEditor(source);
  const concert = indexScoreView(from.documentView(undefined, 'concert'), true).view.notes[0]!;
  const payload = from.prepareClipboard([concert.id], concert.id, 0).text;
  for (const [partId, fifths, d, c, step, mode] of [['Horn', 1, -4, -7, 'G', 'written'], ['Clar', 2, -1, -2, 'D', 'concert']] as const) {
    const leaf = score([{ id: partId, setup: written(fifths, d, c), step: 'D', octave: 4 }]);
    leaf.xml = leaf.xml.replace(/<pitch>.*?<\/pitch>/, '<rest/>');
    const editor = await createScoreEditor(leaf);
    const target = indexScoreView(editor.documentView(undefined, mode), true).view.notes[0]!;
    const { selection } = await editor.pasteClipboard(payload, { partId: target.partId, staff: 1, voice: '1', measureIndex: 0, offset: '0' }, undefined, 0);
    const native = indexScoreView(editor.documentView(undefined, 'written')).view.notes.find(n => selection.includes(n.id))!;
    assert.deepEqual([native.pitch, native.midiPitch], [{ step, octave: 4 }, 60]);
  }
});

test('portable projection protects source text whitespace and declines an incompatible standard body', async () => {
  const { exportScoreOwnerXml, importPortableScoreWithView } = await import('../../src/score/project.js');
  const leaf = score([{ id: 'P', setup: written(2, -1, -2), step: 'D', octave: 4 }]);
  leaf.xml = leaf.xml.replace('<score-partwise ', '<score-partwise xmlns:x="urn:author" ').replace('<note id="note-P">', '<direction><direction-type><words>  <x:display>Text</x:display> </words></direction-type></direction><note id="note-P">');
  const owner = importScoreDocument(leaf.xml), portable = exportScoreOwnerXml(owner, undefined, 'concert');
  const exact = importPortableScoreWithView(importScoreDocument(portable)).document;
  assert.equal(exact.version, 1);
  assert.equal(exact.xml, owner.xml);
  const edited = portable.replace('  <x:display>', ' <x:display>');
  const visible = importPortableScoreWithView(importScoreDocument(edited));
  assert.equal(visible.openingPitchView, 'concert');
  assert.equal(visible.document.version, 1);
  assert.equal(parseMusicXml(visible.document.xml).getElementsByTagName('words')[0]!.firstChild!.nodeValue, ' ');
  assert.deepEqual(indexScoreView(visible.document).view.notes[0]!.pitch, { step: 'C', octave: 4 });
});

test('older mixed project files with placed time windows recover their editable source graph', async () => {
  const { appendScoreSource, importPortableScoreWithView } = await import('../../src/score/project.js');
  const { projectNotation } = await import('../../src/score/project-notation.js');
  const { writeScoreField } = await import('../../src/score/layout-xml.js');
  const { SCORE_PROJECT_FIELD, serializeMusicXml } = await import('../../src/score/xml.js');
  const concert = score([{ id: 'P', setup: key(0) + '<clef>' + clef('F') + '</clef><for-part><part-clef>' + clef('G') + '</part-clef><part-transpose>' + interval(-1, -2, -1) + '</part-transpose></for-part>', step: 'C', octave: 3 }], true);
  const writtenHorn = score([{ id: 'H', setup: written(1, -4, -7), step: 'G', octave: 4 }]);
  const project = appendScoreSource(concert, writtenHorn);
  project.occurrences[1] = { ...project.occurrences[1]!, at: '1' };
  const historical = parseMusicXml(projectNotation(project, 'stable', 'native-pitch').view.xml, true);
  writeScoreField(historical.documentElement!, SCORE_PROJECT_FIELD, JSON.stringify(project));
  const loaded = importPortableScoreWithView(importScoreDocument(serializeMusicXml(historical)));
  assert.equal(loaded.openingPitchView, 'concert');
  assert.equal(loaded.document.version, 3);
  assert.deepEqual(loaded.document.occurrences, project.occurrences);
  assert.deepEqual(loaded.document.sources, project.sources);
});

for (const decimal of ['0.5', '0.0000001']) test(`an instrument interval of ${decimal} projects seven MusicXML key alterations`, () => {
  const setup = '<key><fifths>0</fifths></key><transpose><diatonic>0</diatonic><chromatic>' + decimal + '</chromatic></transpose>';
  const leaf = score([{ id: 'P', setup, step: 'C', octave: 4 }]);
  const shown = projectPitchXml(leaf.xml, 'concert'), doc = parseMusicXml(shown, true);
  assert.equal(doc.getElementsByTagName('key-step').length, 7);
  assert.deepEqual(Array.from(doc.getElementsByTagName('key-alter')).map(a => a.textContent), Array(7).fill(decimal));
  assert.deepEqual(indexScoreView({ xml: shown }).view.notes[0]!.pitch, { step: 'C', alter: Number(decimal), octave: 4 });
  assert.throws(() => projectPitchXml(leaf.xml.replace('</fifths>', '</fifths><mode>major</mode>'), 'concert'), /ls-declaration/);
});

test('note entry at a closing barline uses the next measure instrument', async () => {
  const { createScoreEditor } = await import('../../src/score/editor.js');
  const leaf = score([{ id: 'P', setup: written(2, -1, -2), step: 'D', octave: 4 }]);
  leaf.xml = leaf.xml.replace('</part>', '<measure number="2"><attributes><transpose>' + interval(-4, -7) + '</transpose></attributes><note id="r"><rest/><duration>1</duration><voice>1</voice></note></measure></part>');
  const editor = await createScoreEditor(leaf);
  const result = await editor.apply([{
    type: 'insert-event', position: { partId: 'P', measureIndex: 0, offset: '1', staff: 1, voice: '1' },
    duration: { value: 'quarter', dots: 0 }, content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'C', octave: 4 } }] }
  }], 0, { pitchView: 'concert' });
  const entered = indexScoreView(editor.documentView()).notes.get(result.selection[0]!)!.view;
  assert.deepEqual([entered.measureIndex, entered.pitch, entered.midiPitch], [1, { step: 'G', octave: 4 }, 60]);
});

test('moving and deleting a written part clef leaves its concert clef and transposition in place', async () => {
  const { createScoreEditor } = await import('../../src/score/editor.js');
  const native = score([{ id: 'P', setup: key(0) + '<clef>' + clef('F') + '</clef><for-part><part-clef>' + clef('G') + '</part-clef><part-transpose>' + interval(-1, -2, -1) + '</part-transpose></for-part>', step: 'C', octave: 3 }], true);
  const editor = await createScoreEditor(native);
  const target = indexScoreView(editor.documentView(undefined, 'written'), true).declarations.find(d => d.view.kind === 'clef')!.view;
  const result = await editor.apply([{ type: 'move-declaration', declarationId: target.id, position: { partId: 'P', measureIndex: 0, offset: '1', staff: 1 } }], 0, { pitchView: 'written' });
  const shown = indexScoreView(editor.documentView(undefined, 'written'), true).declarations.filter(d => d.view.kind === 'clef');
  assert.deepEqual(shown.map(d => [d.view.offset, d.element.getElementsByTagName('sign')[0]!.textContent]), [['0', 'F'], ['1', 'G']]);
  assert.equal(result.declarationSelection, shown[1]!.view.id);
  await editor.apply([{ type: 'delete-declaration', declarationId: shown[1]!.view.id }], 1, { pitchView: 'written' });
  const root = parseMusicXml(editor.snapshot().xml);
  assert.equal(root.getElementsByTagName('part-clef').length, 0);
  assert.equal(root.getElementsByTagName('clef').length, 1);
  assert.deepEqual(facts(editor.documentView(undefined, 'written').xml)[0]!.slice(1, 4), [{ step: 'D', octave: 4 }, 48, 'F']);
});

test('one staff may replace a shared written part clef without changing the other staff', async () => {
  const { createScoreEditor } = await import('../../src/score/editor.js');
  const native = score([{
    id: 'P', setup: key(0) + '<staves>2</staves><clef number="1">' + clef('F') + '</clef><clef number="2">' + clef('F') +
      '</clef><for-part><part-clef>' + clef('G') + '</part-clef><part-transpose>' + interval(-1, -2, -1) + '</part-transpose></for-part>', step: 'C', octave: 3
  }], true);
  const editor = await createScoreEditor(native);
  const decl = indexScoreView(editor.documentView(undefined, 'written'), true).declarations.find(d => d.view.kind === 'clef' && d.view.staff === 2)!;
  await editor.apply([{ type: 'set-clef', partId: 'P', staff: 2, measureIndex: 0, offset: '0', clef: 'alto', declarationId: decl.view.id }], 0, { pitchView: 'written' });
  for (const [mode, expected] of [['concert', ['bass', 'bass']], ['written', ['treble', 'alto']]] as const) {
    const views = indexScoreView(editor.documentView(undefined, mode), true).view.declarations.filter(d => d.kind === 'clef');
    assert.deepEqual(views.map(d => d.value!.clef), expected);
  }
});

test('moving a key between instrument contexts retains its concert signature', async () => {
  const { createScoreEditor } = await import('../../src/score/editor.js');
  const source = score([{ id: 'Clar', setup: written(2, -1, -2), step: 'D', octave: 4 }, { id: 'Horn', setup: written(1, -4, -7), step: 'G', octave: 4 }]);
  const editor = await createScoreEditor(source);
  const keyId = indexScoreView(editor.documentView(undefined, 'concert'), true).view.declarations.find(d => d.kind === 'key-signature' && d.partId === 'Clar')!.id;
  await editor.apply([{ type: 'move-declaration', declarationId: keyId, position: { partId: 'Horn', measureIndex: 0, offset: '1', staff: null } }], 0, { pitchView: 'concert' });
  for (const [mode, fifths] of [['written', 1], ['concert', 0]] as const) {
    const key = indexScoreView(editor.documentView(undefined, mode), true).view.declarations.find(d => d.id === keyId);
    assert.ok(key?.kind === 'key-signature');
    assert.deepEqual([key.partId, key.offset, key.value?.fifths], ['Horn', '1', fifths]);
  }
});

test('separate performance doubling survives canonical concert to written conversion and resets at the next change', () => {
  const setup = key(0) + '<for-part><part-transpose>' + interval(-1, -2) + '</part-transpose></for-part>';
  const leaf = score([{ id: 'P', setup, step: 'C', octave: 4 }], true);
  leaf.xml = leaf.xml.replace('<note id="note-P">', '<attributes><transpose><chromatic>0</chromatic><double above="yes"/></transpose></attributes><note id="note-P">')
    .replace('</measure>', '<attributes><transpose><chromatic>0</chromatic></transpose></attributes><note id="tail"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration></note></measure>');
  const shown = indexScoreView({ xml: projectPitchXml(leaf.xml, 'written') }, true);
  const { contexts } = shown.measures[0]!;
  const doublings = contexts.filter(c => c.transpositions.has(1)).map(c => c.transpositions.get(1)?.doubling?.getAttribute('above'));
  assert.equal(doublings[0], 'yes'); assert.equal(doublings.at(-1), undefined);
  assert.deepEqual(shown.view.notes.map(n => [n.pitch?.step, n.midiPitch]), [['D', 60], ['D', 60]]);
});

test('removing or moving one concert key staff retains its sibling engraving and source scope', async () => {
  const { createScoreEditor } = await import('../../src/score/editor.js');
  const setup = '<key id="both" color="#334455"><fifths>2</fifths></key><staves>2</staves><transpose>' + interval(-1, -2) + '</transpose><transpose number="2">' + interval(-4, -7) + '</transpose>';
  const source = score([{ id: 'P', setup, step: 'D', octave: 4 }]);
  for (const moving of [false, true]) {
    const editor = await createScoreEditor(source);
    const result = await editor.apply([moving ? { type: 'move-declaration', declarationId: 'both', position: { partId: 'P', staff: 1, measureIndex: 0, offset: '1' } } : { type: 'delete-declaration', declarationId: 'both' }], 0, { pitchView: 'concert' });
    const keys = indexScoreView(editor.documentView(undefined, 'concert'), true).declarations.filter(d => d.view.kind === 'key-signature');
    assert.deepEqual(keys.map(d => [d.view.staff, d.view.offset, childText(d.element, 'fifths'), d.element.getAttribute('color')]), [
      [2, '0', '1', '#334455'], ...(moving ? [[1, '1', '0', '#334455']] : []),
    ]);
    assert.equal(result.declarationSelection, moving ? 'both' : undefined);
    assert.equal((await editor.undo(1)).xml, source.xml);
  }
});

test('a concert clef hidden by an inherited part clef cannot be moved or deleted through the written view', async () => {
  const { createScoreEditor } = await import('../../src/score/editor.js');
  const leaf = score([{ id: 'P', setup: '<clef>' + clef('F') + '</clef><for-part><part-clef>' + clef('G') + '</part-clef><part-transpose>' + interval(-1, -2) + '</part-transpose></for-part>', step: 'C', octave: 4 }], true);
  leaf.xml = leaf.xml.replace('</measure>', '<attributes><clef id="mid"><sign>C</sign><line>3</line></clef></attributes></measure>');
  const editor = await createScoreEditor(leaf);
  const visible = indexScoreView(editor.documentView(undefined, 'written'), true);
  assert.ok(!visible.declarations.some(d => d.view.id === 'mid'));
  assert.deepEqual(visible.declarations.filter(d => d.view.kind === 'clef').map(d => childText(d.element, 'sign')), ['G']);
  for (const edit of [{ type: 'delete-declaration', declarationId: 'mid' }, { type: 'move-declaration', declarationId: 'mid', position: { partId: 'P', staff: 1, measureIndex: 0, offset: '0' } }] as const)
    await assert.rejects(editor.apply([edit], 0, { pitchView: 'written' }), /displayed score/);
  assert.equal(editor.snapshot().xml, leaf.xml); assert.equal(editor.canUndo, false);
});

test('every tied segment and each new tied chord tone retain a visible flat or quarter-flat', async () => {
  const { createScoreEditor } = await import('../../src/score/editor.js');
  const setup = '<staves>2</staves><transpose number="1">' + interval(-1, -2) + '</transpose><transpose number="2">' + interval(-4, -7) + '</transpose>';
  const leaf = score([{ id: 'P', setup, step: 'D', octave: 4 }]);
  leaf.xml = leaf.xml.replace('<voice>1</voice><type>quarter</type>', '<tie type="start"/><voice>1</voice><type>quarter</type><staff>1</staff>')
    .replace('</measure>', '<note id="tail"><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration><tie type="stop"/><voice>1</voice><type>quarter</type><staff>2</staff></note></measure>');
  for (const alter of [-1, -0.5]) for (const chord of [false, true]) {
    const editor = await createScoreEditor(leaf), pitch = { step: 'E', alter, octave: 4 } as const;
    await editor.apply([chord ? { type: 'add-chord-note', noteId: 'note-P', input: { kind: 'pitched', pitch } } : { type: 'set-pitch', noteId: 'note-P', pitch }], 0, { pitchView: 'concert' });
    const group = indexScoreView(editor.documentView(undefined, 'concert'), true).view.notes.filter(n => chord ? n.chord : true);
    assert.deepEqual(group.map(n => [n.staff, n.pitch, n.midiPitch]), [[1, pitch, 64 + alter], [2, pitch, 64 + alter]]);
    assert.equal((await editor.undo(1)).xml, leaf.xml);
  }
});

test('key placement octaves reject both MusicXML range boundaries with the original key identity', () => {
  for (const [step, octave, d, c] of [['C', 0, -1, -2], ['B', 9, 1, 2]] as const) {
    const setup = '<key id="edge"><key-step>' + step + '</key-step><key-alter>1</key-alter><key-octave number="1">' + octave + '</key-octave></key><transpose>' + interval(d, c) + '</transpose>';
    const leaf = score([{ id: 'P', setup, step: 'D', octave: 4 }]);
    assert.throws(() => projectPitchXml(leaf.xml, 'concert'), /Key edge, placement 1/);
    assert.equal(projectPitchXml(leaf.xml, 'written'), leaf.xml);
  }
});

test('structured harmony changes its absolute tonic and uses visible accidentals for custom pitch labels', async () => {
  const { createScoreEditor } = await import('../../src/score/editor.js');
  const { exportScoreOwnerXml, importPortableScoreWithView } = await import('../../src/score/project.js');
  const leaf = score([{ id: 'Clar', setup: written(2, -1, -2), step: 'D', octave: 4 }, { id: 'Horn', setup: written(1, -4, -7), step: 'G', octave: 4 }]);
  const relative = '<harmony id="V"><numeral><numeral-root text="V">5</numeral-root><numeral-key><numeral-fifths>3</numeral-fifths><numeral-mode>major</numeral-mode></numeral-key></numeral><kind>major</kind></harmony>';
  const absolute = '<harmony id="custom"><root><root-step text="Do♭">C</root-step><root-alter print-object="no">-1</root-alter></root><kind>major</kind><bass><bass-step text="Fa">F</bass-step></bass></harmony>';
  leaf.xml = leaf.xml.replace('<note id="note-Clar">', relative + absolute + '<note id="note-Clar">');
  const editor = await createScoreEditor(leaf);
  const doc = parseMusicXml(exportScoreOwnerXml(leaf, undefined, 'concert'), true);
  const [root, bass] = ['root-step', 'bass-step'].map(n => doc.getElementsByTagName(n)[0]!);
  assert.deepEqual([root!.textContent, root!.getAttribute('text'), bass!.textContent, bass!.getAttribute('text')], ['B', null, 'E', null]);
  const actualAlter = doc.getElementsByTagName('root-alter')[0]!;
  assert.deepEqual([actualAlter.textContent, actualAlter.getAttribute('print-object')], ['-2', null]);
  assert.equal(doc.getElementsByTagName('bass-alter')[0]!.textContent, '-1');
  assert.deepEqual(['numeral-root', 'numeral-fifths', 'numeral-mode'].map(n => doc.getElementsByTagName(n)[0]!.textContent), ['5', '1', 'major']);
  const loaded = importPortableScoreWithView(importScoreDocument(exportScoreOwnerXml(leaf, undefined, 'concert'))).document;
  assert.equal(loaded.version, 1); assert.equal(loaded.xml, leaf.xml);
  await editor.apply([{ type: 'move-harmony', harmonyId: 'V', position: { partId: 'Horn', measureIndex: 0, offset: '0', staff: 1 } }], 0);
  assert.equal(parseMusicXml(editor.documentView(undefined, 'concert').xml).getElementsByTagName('numeral-fifths')[0]!.textContent, '1');
  assert.equal(parseMusicXml(editor.snapshot().xml).getElementsByTagName('numeral-fifths')[0]!.textContent, '2');
});

test('key projections use direct text while retaining foreign children on scalar leaves', () => {
  const leaf = score([{ id: 'P', setup: written(2, -1, -2), step: 'D', octave: 4 }]);
  const xml = leaf.xml.replace('<score-partwise ', '<score-partwise xmlns:x="urn:composer" ').replace('<fifths>2</fifths>', '<fifths>2<x:payload>token</x:payload></fifths>');
  const doc = parseMusicXml(projectPitchXml(xml, 'concert'), true), field = doc.getElementsByTagName('fifths')[0]!;
  assert.equal(field.firstChild!.nodeValue, '0');
  assert.equal(field.getElementsByTagNameNS('urn:composer', 'payload')[0]!.textContent, 'token');
});

test('a part clef shields every same-onset primary concert clef while retaining additional clefs', async () => {
  const { createScoreEditor } = await import('../../src/score/editor.js');
  const source = score([{ id: 'P', setup: '<clef>' + clef('F') + '</clef><for-part><part-clef>' + clef('G') + '</part-clef><part-transpose>' + interval(-1, -2) + '</part-transpose></for-part>', step: 'C', octave: 4 }], true);
  source.xml = source.xml.replace('</measure>', '<attributes><clef id="mid1">' + clef('F') + '</clef></attributes><attributes><clef id="alt" additional="yes">' + clef('F') + '</clef><clef id="mid2"><sign>C</sign><line>3</line></clef></attributes><note id="late"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration></note></measure>');
  const editor = await createScoreEditor(source);
  const current = () => indexScoreView(editor.documentView(undefined, 'written'), true);
  assert.deepEqual([...current().notes.values()].map(n => n.clef), ['G', 'G']);
  assert.deepEqual([...indexScoreView(editor.documentView(undefined, 'concert'), true).notes.values()].map(n => n.clef), ['F', 'C']);
  assert.equal(current().declarations.find(d => d.view.id === 'alt')?.element.getAttribute('additional'), 'yes');
  for (const id of ['mid1', 'mid2']) for (const moving of [true, false]) {
    const edit = moving ? { type: 'move-declaration' as const, declarationId: id, position: { partId: 'P', staff: 1, measureIndex: 0, offset: '2' } } : { type: 'delete-declaration' as const, declarationId: id };
    await assert.rejects(editor.apply([edit], 0, { pitchView: 'written' }), /displayed score/);
  }
  assert.equal(editor.snapshot().xml, source.xml); assert.equal(editor.canUndo, false);
});

test('a named layout of a single MusicXML owner filters hidden instruments before choosing its pitch view', async () => {
  const { scoreLayoutView, scoreLayoutPitchView } = await import('../../src/score/project.js');
  const original = score([{ id: 'ok', setup: '<for-part><part-transpose>' + interval(-1, -2) + '</part-transpose></for-part>', step: 'C', octave: 4 },
  { id: 'edge', setup: '<for-part><part-transpose>' + interval(1, 2) + '</part-transpose></for-part>', step: 'C', octave: 0 }], true);
  const owner = { ...original, layouts: [{ id: 'solo', name: 'Clarinet', partIds: ['ok'] }, { id: 'low', name: 'Low', partIds: ['edge'] }] };
  assert.deepEqual(owner.layouts.map(l => scoreLayoutPitchView(owner, l.id)), ['written', 'concert']);
  assert.deepEqual(indexScoreView(scoreLayoutView(owner, 'solo', 'written'), true).view.notes.map(n => [n.pitch, n.midiPitch]), [[{ step: 'D', octave: 4 }, 60]]);
});
