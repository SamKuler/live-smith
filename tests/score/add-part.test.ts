import assert from 'node:assert/strict';
import test from 'node:test';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { child, childElements, parseMusicXml } from '../../src/score/xml.js';

const add = (partId: string, clef: 'treble'|'bass'|'tab'|'grand' = 'treble') => ({ type: 'add-part' as const, partId, name: partId, clef, referencePartId: 'P' });
const base = () => createScoreDocument({ title: 'Test', parts: [{ id: 'P', name: 'P', clef: 'treble' }], measures: 2, meter: { beats: 4, beatType: 4 } });
for (const clef of ['treble', 'bass', 'tab', 'grand'] as const) test(`${clef} part supports writing and atomic history`, async () => {
  const initial = base(), editor = await createScoreEditor(initial);
  const position = { partId: 'N', measureIndex: 0, offset: '0', voice: clef === 'grand' ? '2' : '1', staff: clef === 'grand' ? 2 : 1 };
  const content = clef === 'tab' ? { kind: 'chord' as const, notes: [{ kind: 'tab' as const, string: 1, fret: 3 }] } : { kind: 'chord' as const, notes: [{ kind: 'pitched' as const, pitch: { step: 'C' as const, octave: 4 } }] };
  const result = await editor.apply([add('N', clef), { type: 'insert-event', position, duration: { value: 'quarter', dots: 0 }, content }, { type: 'reorder-parts', partIds: ['N', 'P'] }], 0);
  const written = inspectScoreDocument(result.document).notes.find(note => note.partId === 'N' && note.kind === 'pitched')!;
  assert.equal(written.staff, position.staff); if (clef === 'tab') assert.deepEqual(written.tab, { string: 1, fret: 3 });
  assert.ok(result.selection?.includes(written.id)); assert.equal((await editor.undo(1)).xml, initial.xml); assert.equal((await editor.redo(2)).xml, result.document.xml);
});

test('part IDs and grouping reject invalid transactions without history and support Unicode', async () => {
  const editor = await createScoreEditor(base());
  for (const command of [add('P'), add('bad id'), { ...add('Q'), referencePartId: 'missing' }]) await assert.rejects(async () => await editor.apply([command], 0));
  assert.equal(editor.snapshot().revision, 0); assert.equal(editor.canUndo, false);
  const result = await editor.apply([add('声部𐀀')], 0); assert.equal(inspectScoreDocument(importScoreDocument(result.document.xml)).parts[1]!.id, '声部𐀀');
  assert.deepEqual(result.cursor, { partId: '声部𐀀', measureIndex: 0, offset: '0', voice: '1', staff: 1 });
});

test('copies measure spans and exact meter changes without changing original part', async () => {
  const xml = `<score-partwise><part-list><score-part id="P"><part-name>P</part-name></score-part></part-list><part id="P"><measure number="0" implicit="yes"><attributes><divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><forward><duration>1</duration></forward><attributes><time><beats>3</beats><beat-type>4</beat-type></time></attributes><forward><duration>2</duration></forward></measure><measure number="A"><forward><duration>3</duration></forward></measure></part></score-partwise>`;
  const initial = importScoreDocument(xml), result = await (await createScoreEditor(initial)).apply([add('N')], 0), view = inspectScoreDocument(result.document);
  assert.deepEqual(view.parts[1]!.measures.map(measure => [measure.number, measure.duration]), [['0', '3/2'], ['A', '3/2']]);
  const doc = parseMusicXml(result.document.xml), parts = childElements(doc.documentElement!, 'part');
  assert.equal(parts[0]!.toString(), childElements(parseMusicXml(initial.xml).documentElement!, 'part')[0]!.toString());
  const first = childElements(parts[1]!, 'measure')[0]!; assert.equal(first.getAttribute('implicit'), 'yes');
  const tags = childElements(first).map(element => element.localName); assert.deepEqual(tags, ['attributes', 'forward', 'attributes', 'backup', 'note']);
  assert.equal(child(childElements(first, 'forward')[0]!, 'duration')!.textContent, '1');
});

test('rejects conflicting staff-specific meters', async () => {
  const xml = `<score-partwise><part-list><score-part id="P"><part-name>P</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><time number="1"><beats>4</beats><beat-type>4</beat-type></time><time number="2"><beats>3</beats><beat-type>4</beat-type></time><staves>2</staves></attributes><forward><duration>4</duration></forward></measure></part></score-partwise>`;
  const editor = await createScoreEditor(importScoreDocument(xml)); await assert.rejects(async () => await editor.apply([add('N')], 0), /different effective meters/); assert.equal(editor.canUndo, false);
});

test('new XML-owned note is present in independently decoded MIDI', async () => {
  const { exportScoreMidi } = await import('../../src/score/midi-export.js');
  const { parseMidi } = await import('midi-file');
  const editor = await createScoreEditor(base());
  const result = await editor.apply([add('N'), { type: 'insert-event', position: { partId: 'N', measureIndex: 0, offset: '1', voice: '1', staff: 1 }, duration: { value: 'quarter', dots: 0 }, content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'D', octave: 4 } }] } }], 0);
  const midi = parseMidi(await exportScoreMidi(result.document));
  const found: { tick: number; pitch: number }[] = [];
  for (const track of midi.tracks) { let tick = 0; for (const event of track) { tick += event.deltaTime; if (event.type === 'noteOn' && event.velocity) found.push({ tick, pitch: event.noteNumber }); } }
  assert.deepEqual(found, [{ tick: midi.header.ticksPerBeat!, pitch: 62 }]);
});

test('identical staff meters retain shared inheritance through later measures', async () => {
  const xml = `<score-partwise><part-list><score-part id="P"><part-name>P</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><time number="1"><beats>4</beats><beat-type>4</beat-type></time><time number="2"><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes><forward><duration>4</duration></forward></measure><measure number="2"><forward><duration>4</duration></forward></measure></part></score-partwise>`;
  const result = await (await createScoreEditor(importScoreDocument(xml))).apply([add('N')], 0);
  assert.deepEqual(inspectScoreDocument(result.document).parts[1]!.measures.map(value => value.meter), [{ beats: 4, beatType: 4 }, { beats: 4, beatType: 4 }]);
});

test('adding after closed groups preserves all members and rejects unclosed boundaries', async () => {
  const xml = `<score-partwise><part-list><part-group type="start" number="1"><group-name>Pair</group-name></part-group><score-part id="P"><part-name>P</part-name></score-part><part-group type="stop" number="1"/></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes><note id="original"><rest/><duration>1</duration></note></measure></part></score-partwise>`;
  const result = await (await createScoreEditor(importScoreDocument(xml))).apply([add('N')], 0);
  const list = child(parseMusicXml(result.document.xml).documentElement!, 'part-list')!;
  assert.deepEqual(childElements(list).map(node => node.localName === 'score-part' ? node.getAttribute('id') : node.getAttribute('type')), ['start', 'P', 'stop', 'N']);
  const unclosed = await createScoreEditor(importScoreDocument(xml.replace('<part-group type="stop" number="1"/>', '')));
  await assert.rejects(async () => await unclosed.apply([add('N')], 0)); assert.equal(unclosed.canUndo, false);
  const collision = await createScoreEditor(importScoreDocument(xml)); await assert.rejects(async () => await collision.apply([add('original')], 0)); assert.equal(collision.canUndo, false);
});

test('new part keeps MIDI source identity and backing while remaining unrouted', async () => {
  const { writeMidi } = await import('midi-file');
  const { importMidiScore } = await import('../../src/score/midi.js');
  const { scorePerformanceView } = await import('../../src/score/performance-groups.js');
  const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[
    { type: 'programChange', deltaTime: 0, channel: 1, programNumber: 5 },
    { type: 'noteOn', deltaTime: 0, channel: 1, noteNumber: 60, velocity: 77 },
    { type: 'noteOff', deltaTime: 480, channel: 1, noteNumber: 60, velocity: 31 },
    { type: 'endOfTrack', deltaTime: 0 },
  ]] }));
  const original = (await importMidiScore(bytes, { title: 'source' })).document;
  const originalView = scorePerformanceView(original), referencePartId = inspectScoreDocument(original).parts[0]!.id;
  const result = await (await createScoreEditor(original)).apply([{ ...add('N'), referencePartId }], 0);
  const view = scorePerformanceView(result.document);
  assert.deepEqual(view.groups, originalView.groups); assert.deepEqual(view.bindings, originalView.bindings); assert.deepEqual(view.defaults, originalView.defaults);
});

test('adding retains unrelated foreign part-list content and checks actual group closure', async () => {
  const xml = `<score-partwise xmlns:x="urn:extension"><part-list><part-group type="start" number="1"/><score-part id="P"><part-name>P</part-name></score-part><x:metadata x:id="keep"><x:value>retained</x:value></x:metadata><part-group type="stop" number="1"/></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes><note><rest/><duration>1</duration></note></measure></part></score-partwise>`;
  const original = importScoreDocument(xml), editor = await createScoreEditor(original), result = await editor.apply([add('N')], 0);
  const list = child(parseMusicXml(result.document.xml).documentElement!, 'part-list')!;
  const extension = list.getElementsByTagNameNS('urn:extension', 'metadata')[0]!;
  assert.equal(extension.getAttributeNS('urn:extension', 'id'), 'keep'); assert.equal(extension.textContent, 'retained');
  assert.deepEqual(childElements(list).map(node => node.localName), ['part-group', 'score-part', 'metadata', 'part-group', 'score-part']);
  await assert.rejects(async () => await editor.apply([{ type: 'reorder-parts', partIds: ['N', 'P'] }], 1));
  const unclosed = await createScoreEditor(importScoreDocument(xml.replace('<part-group type="stop" number="1"/>', '')));
  await assert.rejects(async () => await unclosed.apply([add('N')], 0)); assert.equal(unclosed.canUndo, false);
});

test('adding a part preserves decoded repeat, tempo and existing note trajectories across unequal measures', async () => {
  const { exportScoreMidi } = await import('../../src/score/midi-export.js');
  const { parseMidi } = await import('midi-file');
  const xml = `<score-partwise><part-list><score-part id="P"><part-name>Lead</part-name><score-instrument id="I1"><instrument-name>Lead</instrument-name></score-instrument><midi-instrument id="I1"><midi-channel>1</midi-channel><midi-program>2</midi-program></midi-instrument></score-part><score-part id="Q"><part-name>Lower</part-name><score-instrument id="I2"><instrument-name>Lower</instrument-name></score-instrument><midi-instrument id="I2"><midi-channel>2</midi-channel><midi-program>3</midi-program></midi-instrument></score-part></part-list>
  <part id="P"><measure number="0" implicit="yes"><attributes><divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><direction><direction-type><words>tempo</words></direction-type><sound tempo="120"/></direction><note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice></note></measure><measure number="1"><barline location="left"><repeat direction="forward"/></barline><direction><direction-type><words>slow</words></direction-type><sound tempo="75"/></direction><note><pitch><step>D</step><octave>4</octave></pitch><duration>8</duration><voice>1</voice></note></measure><measure number="2"><note><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice></note><barline><repeat direction="backward"/></barline></measure></part>
  <part id="Q"><measure number="0" implicit="yes"><attributes><divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note><pitch><step>G</step><octave>3</octave></pitch><duration>1</duration><voice>1</voice></note></measure><measure number="1"><note><pitch><step>A</step><octave>3</octave></pitch><duration>4</duration><voice>1</voice></note></measure><measure number="2"><note><pitch><step>B</step><octave>3</octave></pitch><duration>8</duration><voice>1</voice></note></measure></part></score-partwise>`;
  const source = importScoreDocument(xml), editor = await createScoreEditor(source);
  const blank = (await editor.apply([{ ...add('N'), referencePartId: 'Q' }], 0)).document;
  const written = (await editor.apply([{ type: 'insert-event', position: { partId: 'N', measureIndex: 1, offset: '0', voice: '1', staff: 1 }, duration: { value: 'quarter', dots: 0 }, content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'C', octave: 5 } }] } }], 1)).document;
  async function decode(document: typeof source | typeof blank) {
    const midi = parseMidi(await exportScoreMidi(document)), ppq = midi.header.ticksPerBeat!;
    const oldNotes: { time: number; type: string; channel: number; pitch: number; velocity: number }[] = [], newNotes: typeof oldNotes = [];
    const controls: ({ time: number; type: 'setTempo'; tempo: number } | { time: number; type: 'programChange'; channel: number; program: number } | { time: number; type: 'controller'; channel: number; controller: number; value: number })[] = [];
    for (const track of midi.tracks) { let tick = 0; for (const event of track) {
      tick += event.deltaTime; const time = tick / ppq;
      if (event.type === 'noteOn' || event.type === 'noteOff') {
        const target = event.noteNumber === 72 ? newNotes : oldNotes;
        target.push({ time, type: event.type, channel: event.channel, pitch: event.noteNumber, velocity: event.velocity });
      } else if (event.type === 'setTempo') controls.push({ time, type: event.type, tempo: event.microsecondsPerBeat });
      else if (event.type === 'programChange' && event.channel < 2) controls.push({ time, type: event.type, channel: event.channel, program: event.programNumber });
      else if (event.type === 'controller' && event.channel < 2) controls.push({ time, type: event.type, channel: event.channel, controller: event.controllerType, value: event.value });
    } }
    const tempos = controls.filter(value => value.type === 'setTempo').sort((a, b) => a.time - b.time);
    const secondsAt = (time: number) => {
      let previous = 0, microseconds = 0, tempo = 500000;
      for (const change of tempos) {
        if (change.time > time) break;
        microseconds += (change.time - previous) * tempo;
        previous = change.time; tempo = change.tempo;
      }
      return (microseconds + (time - previous) * tempo) / 1000000;
    };
    // The last tempo at a tick governs playback until the next effective change.
    const effectiveTempos = [...new Map(tempos.map(value => [value.time, value])).values()]
      .filter((value, index, values) => index === 0 || value.tempo !== values[index - 1]!.tempo)
      .map(value => [value.time, value.tempo]);
    const withSeconds = (notes: typeof oldNotes) => notes.map(value => ({ ...value, seconds: secondsAt(value.time) }));
    return { oldNotes: withSeconds(oldNotes), newNotes: withSeconds(newNotes), controls, effectiveTempos };
  }
  const before = await decode(source), afterBlank = await decode(blank), afterWritten = await decode(written);
  assert.deepEqual(afterBlank.oldNotes, before.oldNotes); assert.deepEqual(afterWritten.oldNotes, before.oldNotes);
  assert.deepEqual(afterBlank.controls, before.controls); assert.deepEqual(afterWritten.controls, before.controls);
  assert.deepEqual(before.oldNotes.filter(value => value.pitch === 62 && value.type === 'noteOn').map(value => value.time), [1, 9]);
  for (const result of [before, afterBlank, afterWritten]) assert.deepEqual(result.effectiveTempos, [[0, 500000], [1, 800000]]);
  assert.deepEqual(before.oldNotes.map(value => [value.pitch, value.type, value.seconds]), [
    [60, 'noteOn', 0], [60, 'noteOff', 0.5],
    [62, 'noteOn', 0.5], [62, 'noteOff', 3.7], [64, 'noteOn', 3.7], [64, 'noteOff', 5.3],
    [62, 'noteOn', 6.9], [62, 'noteOff', 10.1], [64, 'noteOn', 10.1], [64, 'noteOff', 11.7],
    [55, 'noteOn', 0], [55, 'noteOff', 0.25],
    [57, 'noteOn', 0.5], [57, 'noteOff', 2.1], [59, 'noteOn', 3.7], [59, 'noteOff', 6.9],
    [57, 'noteOn', 6.9], [57, 'noteOff', 8.5], [59, 'noteOn', 10.1], [59, 'noteOff', 13.3],
  ]);
  assert.deepEqual(afterBlank.newNotes, []); assert.deepEqual(afterWritten.newNotes.filter(value => value.type === 'noteOn').map(value => value.time), [1, 9]);
  assert.deepEqual(afterWritten.newNotes.map(value => [value.type, value.seconds]), [
    ['noteOn', 0.5], ['noteOff', 1.3], ['noteOn', 6.9], ['noteOff', 7.7],
  ]);
});

test('staff-specific additive beat grouping must match before creating a shared meter', async () => {
  const xml = `<score-partwise><part-list><score-part id="P"><part-name>P</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><time number="1"><beats>2+2</beats><beat-type>4</beat-type></time><time number="2"><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes><forward><duration>4</duration></forward></measure></part></score-partwise>`;
  const editor = await createScoreEditor(importScoreDocument(xml));
  await assert.rejects(async () => await editor.apply([add('N')], 0), /different effective meters/); assert.equal(editor.canUndo, false);
});
