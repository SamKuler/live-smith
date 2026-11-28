import assert from 'node:assert/strict';
import test from 'node:test';
import Fraction from 'fraction.js';
import { scorePerformanceView } from '../../src/score/performance-groups.js';
import { parseMidi, writeMidi } from 'midi-file';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { importMidiScore } from '../../src/score/midi.js';
import { parseMidiPerformance, performanceNotes } from '../../src/score/midi-performance.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { snapshotScoreDocument } from '../../src/score/snapshot.js';
import { appendScoreSource } from '../../src/score/project.js';
import { parseScoreEdits } from '../../src/score/commands.js';
import { tiedNotes } from '../../src/score/ties.js';
import { indexMusicXml } from '../../src/score/index.js';
import { markedTuplets } from '../../src/score/rhythm-tuplets.js';
import { child, parseMusicXml } from '../../src/score/xml.js';
import type { ScoreDocument, ScoreRhythmScale } from '../../src/score/types.js';
import { clipBacking, midiBacking } from './support/performance.js';
import { portSourceBytes, noteValues } from './support/port-source.js';

const scale = (noteIds: string[], factor: ScoreRhythmScale['factor'] = 'double'): ScoreRhythmScale => ({ type: 'scale-rhythm', noteIds, factor });
const bar = '<attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>';
const note = (id: string, step: string, staff = 1, extra = '', chord = false) => `<note id="${id}" attack="1" dynamics="80">${chord ? '<chord/>' : ''}<pitch><step>${step}</step><octave>4</octave></pitch><duration>2</duration><voice>a</voice><type>eighth</type><staff>${staff}</staff>${extra}</note>`;
const forward = (n: number) => n ? `<forward><duration>${n}</duration></forward>` : '';
const score = (parts: string[]) => importScoreDocument('<score-partwise><part-list>' + parts.map((_, i) => `<score-part id="P${i}"><part-name>P</part-name></score-part>`).join('') + '</part-list>' + parts.map((s, i) => `<part id="P${i}"><measure number="1">${bar + s}</measure></part>`).join('') + '</score-partwise>');
function timings(doc: ScoreDocument) {
  const index = indexMusicXml(parseMusicXml(doc.xml));
  return Object.fromEntries([...index.notes.values()].filter(n => n.view.kind === 'pitched' && !Array.from(n.element.getElementsByTagName('tie')).some(tie => tie.getAttribute('type') === 'stop')).map(n => {
    const members = tiedNotes(n, index.notes.values());
    return [n.view.id, [n.view.at, members.reduce((sum, m) => sum.add(m.view.duration), new Fraction(0)).toFraction(), n.view.staff, n.view.voice]];
  }));
}
test('all parts, staves and chord members share the earliest attack and preserve their original XML and independent voices', async () => {
  const upper = note('a', 'B', 1, '<lyric number="1"><text>two</text></lyric>') + note('b', 'D', 2, '', true) + forward(2) + note('c', 'G', 2) + forward(10);
  const otherVoices = '<backup><duration>16</duration></backup>' + forward(3) + note('e', 'F').replace('<voice>a', '<voice>b')
    + '<backup><duration>5</duration></backup>' + note('u', 'A').replace('<voice>a', '<voice>c');
  const leaf = score([upper + otherVoices, forward(1) + note('d', 'E') + forward(13)]);
  const editor = await createScoreEditor(leaf);
  const result = await editor.apply([scale(['d', 'c', 'b', 'e'])], 0);
  assert.deepEqual(timings(result.document), {
    a: ['0', '1', 1, 'a'], b: ['0', '1', 2, 'a'], c: ['2', '1', 2, 'a'], d: ['1/2', '1', 1, 'a'],
    e: ['3/2', '1', 1, 'b'], u: ['0', '1/2', 1, 'c']
  });
  const xml = parseMusicXml(result.document.xml), a = xml.getElementById('a')!;
  assert.equal(child(a, 'lyric')!.textContent, 'two'); assert.equal(a.getAttribute('dynamics'), '80');
  const unit = indexMusicXml(xml).notes.get('a')!.divisions;
  assert.ok(new Fraction(a.getAttribute('attack')!).div(unit).equals('1/4'));
  assert.deepEqual(timings((await editor.apply([scale(result.selection, 'half')], 1)).document), timings(leaf));
  assert.deepEqual((await editor.undo(2)).xml, result.document.xml);
  await assert.rejects(editor.apply([scale(['a'])], 0)); assert.equal(editor.canRedo, true);
  assert.throws(() => parseScoreEdits([{ ...scale(['a']), insertion: { scope: 'voice' } }]));
});
test('partial passages, decorated silence and an insufficient final bar fail atomically at the affected lane', async () => {
  for (const [music, ids, reason] of [
    [note('a', 'C') + note('b', 'D') + note('c', 'E'), ['a', 'c'], /staff 1, voice a, Measure 1 · Beat 3\/2 \(1\/4\)/],
    [note('a', 'C') + '<note id="x"><rest/><duration>2</duration><voice>a</voice><notations><fermata/></notations></note>', ['a'], /staff 1/],
    [forward(14) + note('a', 'C'), ['a'], /Add measures/],
  ] as const) {
    const leaf = score([music]), editor = await createScoreEditor(leaf);
    await assert.rejects(editor.apply([scale([...ids])], 0), reason); assert.deepEqual(editor.snapshot(), leaf); assert.equal(editor.canUndo, false);
  }
});
test('an asynchronous part gap inside the scaled passage requires materialized measures', async () => {
  const leaf = score([note('a', 'C') + forward(2) + note('c', 'G') + forward(10), note('b', 'E') + forward(2) + '</measure><measure number="2">' + forward(16)]);
  const editor = await createScoreEditor(leaf);
  await assert.rejects(editor.apply([scale(['a', 'b', 'c'])], 0), /Add measures/);
  assert.deepEqual(editor.snapshot(), leaf);
});
test('native performance offsets require valid endpoints on the final sustain', async () => {
  const quarter = note('a', 'C').replace('<duration>2', '<duration>4').replace('eighth', 'quarter');
  for (const [music, ids] of [
    [quarter.replace('attack="1"', 'attack="3"') + forward(12), ['a']],
    [quarter.replace('attack="1"', 'release="-3"') + forward(12), ['a']],
    [note('a', 'C').replace('attack="1"', '') + note('b', 'D').replace('attack="1"', 'attack="-2"') + forward(12), ['a', 'b']],
  ] as const) {
    const leaf = score([music]), editor = await createScoreEditor(leaf);
    assert.ok(performanceNotes(parseMidiPerformance(await exportScoreMidi(leaf))).length);
    await assert.rejects(editor.apply([scale([...ids], 'half')], 0), /endpoint/);
    assert.deepEqual(editor.snapshot(), leaf); assert.equal(editor.canUndo, false);
  }
  const leaf = score([quarter.replace('attack="1"', 'attack="1" release="1"') + forward(12)]);
  const editor = await createScoreEditor(leaf), changed = await editor.apply([scale(['a'], 'half')], 0);
  assert.deepEqual(noteValues(parseMidiPerformance(await exportScoreMidi(changed.document))).map(n => [n.startTick, n.endTick]), [[120, 360]]);
});
test('a silent native note may cross a repeat exit while an audible note retains its visits', async () => {
  const barline = '<barline location="right"><repeat direction="backward"/></barline></measure><measure number="2">' + forward(16);
  for (const dynamics of [0, 80]) {
    const leaf = score([forward(8) + note('a', 'C') + forward(4) + note('b', 'G').replace('dynamics="80"', 'dynamics="' + dynamics + '"') + barline]);
    const editor = await createScoreEditor(leaf);
    if (dynamics === 0) {
      const changed = await editor.apply([scale(['a', 'b'])], 0);
      assert.deepEqual(noteValues(parseMidiPerformance(await exportScoreMidi(changed.document))).map(n => [n.pitch, n.startTick, n.endTick]), [[60, 1080, 1440], [60, 3000, 3360]]);
    } else {
      await assert.rejects(editor.apply([scale(['a', 'b'])], 0), /playback visit/); assert.deepEqual(editor.snapshot(), leaf);
    }
  }
});
test('silent source dynamics and a later unexportable control are scoped to the attacks they reach', async () => {
  const rep = '<barline location="right"><repeat direction="backward"/></barline></measure><measure number="2">' + forward(16);
  const leaf = score([forward(8) + note('a', 'C') + forward(4) + '<sound dynamics="0"/>' + note('b', 'G').replace('dynamics="80"', '') + rep]);
  const editor = await createScoreEditor(leaf), changed = await editor.apply([scale(['a', 'b'])], 0);
  assert.deepEqual(noteValues(parseMidiPerformance(await exportScoreMidi(changed.document))).map(n => n.pitch), [60, 60]);
  const other = score([note('a', 'C').replace('attack="1"', '') + forward(10) + '<sound dynamics="unresolved"/>' + forward(4)]);
  await assert.rejects(exportScoreMidi(other));
  const independent = await createScoreEditor(other), result = await independent.apply([scale(['a'], 'half')], 0);
  assert.equal(timings(result.document).a?.[1], '1/4');
});
test('a negative release on the final written fragment is validated against the sounding attack', async () => {
  const start = note('a', 'C').replace('attack="1"', '').replace('<duration>2', '<duration>4').replace('</duration>', '</duration><tie type="start"/>');
  const end = note('b', 'C').replace('attack="1"', 'release="-3"').replace('</duration>', '</duration><tie type="stop"/>');
  const leaf = score([forward(12) + start + '</measure><measure number="2">' + end + forward(14)]);
  const editor = await createScoreEditor(leaf);
  const before = noteValues(parseMidiPerformance(await exportScoreMidi(leaf)));
  assert.deepEqual(before.map(note => [note.startTick, note.endTick]), [[1440, 1800]]);
  const changed = await editor.apply([scale(['b'])], 0);
  assert.deepEqual(noteValues(parseMidiPerformance(await exportScoreMidi(changed.document))).map(note => [note.startTick, note.endTick]), [[1440, 2520]]);
});
test('scaled events retain each performed visit and the source interval played in that visit', async () => {
  const rep = '<barline location="right"><repeat direction="backward"/></barline></measure><measure number="2">' + forward(16);
  const notes = (offset: number, gap: number, hold = false) => score([forward(offset) + note('c', 'C').replace('attack="1"', '') + forward(gap) +
    note('g', 'G').replace('attack="1"', '').replace('<duration>2', hold ? '<duration>4' : '<duration>2') + forward(16 - offset - 2 - gap - (hold ? 4 : 2)) + rep]);
  for (const [leaf, factor, expected] of [
    [notes(8, 4), 'double', undefined], [notes(8, 4), 'half', [[1320, 1440], [3240, 3360]]],
    [notes(0, 2), 'double', [[960, 1440], [2880, 3360]]], [notes(6, 2, true), 'double', undefined],
  ] as const) {
    const editor = await createScoreEditor(leaf);
    if (!expected) {
      await assert.rejects(editor.apply([scale(['c', 'g'], factor)], 0), /playback visit/);
      assert.deepEqual(editor.snapshot(), leaf); assert.equal(editor.canUndo, false);
    } else {
      const changed = await editor.apply([scale(['c', 'g'], factor)], 0);
      assert.deepEqual(noteValues(parseMidiPerformance(await exportScoreMidi(changed.document))).filter(n => n.pitch === 67).map(n => [n.startTick, n.endTick]), expected);
    }
  }
});
test('authored string without a fret reserves the string and follows playable tunings', async () => {
  const declaration = (step: string) => '<attributes><staff-details><staff-lines>1</staff-lines><staff-tuning line="1"><tuning-step>' + step + '</tuning-step><tuning-octave>4</tuning-octave></staff-tuning></staff-details></attributes>';
  const string = '<notations><technical><string>1</string></technical></notations>';
  const part = declaration('E') + note('a', 'E', 1, string) + forward(2);
  const occupied = score([part + '<backup><duration>2</duration></backup>' + note('b', 'F', 1, string).replace('<voice>a', '<voice>b') + forward(12)]);
  const editor = await createScoreEditor(occupied);
  await assert.rejects(editor.apply([scale(['a'])], 0), /string is already occupied/); assert.deepEqual(editor.snapshot(), occupied);
  for (const [step, valid] of [['G', false], ['D', true]] as const) {
    const leaf = score([part + note('b', 'F', 1, string) + forward(2) + declaration(step) + forward(8)]);
    const owner = await createScoreEditor(leaf);
    if (!valid) {
      await assert.rejects(owner.apply([scale(['a', 'b'])], 0), /pitch or staff|playable/); assert.deepEqual(owner.snapshot(), leaf);
    } else {
      const next = await owner.apply([scale(['a', 'b'])], 0), xml = parseMusicXml(next.document.xml);
      const b = xml.getElementById('b')!;
      assert.equal(b.getElementsByTagName('string')[0]?.textContent, '1'); assert.equal(b.getElementsByTagName('fret').length, 0);
    }
  }
});
test('nested tuplets retain both bracket identities, their members and written units', async () => {
  const editor = await createScoreEditor(createScoreDocument({ title: 'Nested', parts: [{ id: 'P', name: 'P', clef: 'treble' }], measures: 2, meter: { beats: 4, beatType: 4 } }));
  const position = { partId: 'P', staff: 1, voice: '1', measureIndex: 0, offset: '0' };
  const outer = (await editor.apply([{ type: 'create-tuplet', position, actual: 5, normal: 4, unit: { value: 'eighth', dots: 0 } }], 0)).tupletSelection!;
  const inner = (await editor.apply([{ type: 'create-tuplet', position, actual: 3, normal: 2, unit: { value: '16th', dots: 0 } }], 1)).tupletSelection!;
  const inserted = await editor.apply([{ type: 'insert-event', position, duration: { value: '16th', dots: 0 }, content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'C', octave: 4 } }] } }], 2);
  const groups = (doc: ScoreDocument) => markedTuplets(indexMusicXml(parseMusicXml(doc.xml)).notes.values());
  const after = await editor.apply([scale(inserted.selection)], 3);
  for (const [key, unit] of [[outer, 'quarter'], [inner, 'eighth']] as const) {
    const old = groups(inserted.document).get(key)!.view, group = groups(after.document).get(key)!.view;
    assert.deepEqual([group.actual, group.normal, group.parentId, group.unit?.value, group.noteIds], [old.actual, old.normal, old.parentId, unit, old.noteIds]);
  }
  assert.equal(inspectScoreDocument(after.document).notes.find(n => n.id === inserted.selection[0])?.duration, '4/15');
});
test('actual SMF retains its own channel, track, port, events and IDs through off-grid endpoint changes', async () => {
  const midi = parseMidi(portSourceBytes());
  midi.header.format = 1; midi.header.numTracks = 2;
  for (const event of midi.tracks[0]!) {
    if ('channel' in event) event.channel = 7;
    if (event.type === 'noteOn' && event.noteNumber === 67) event.deltaTime += 7;
    if (event.type === 'noteOff' && event.noteNumber === 67) { event.deltaTime -= 3; event.velocity = 0; event.byte9 = true; }
  }
  midi.tracks[0]!.splice(1, 0, { type: 'pitchBend', channel: 7, deltaTime: 0, value: 193 });
  midi.tracks.unshift([{ type: 'setTempo', deltaTime: 0, microsecondsPerBeat: 520000 }, { type: 'endOfTrack', deltaTime: 3840 }]);
  const file = await importMidiScore(Uint8Array.from(writeMidi(midi)), { title: 'Ports', grid: '1/16' });
  const original = scorePerformanceView(file.document), backing = midiBacking(original);
  original.groups.push({ id: 'default-route', kind: 'midi', routing: 'part', performance: { ...backing.performance, format: 0, tracks: [{ id: 'default', events: [{ id: 'end', kind: 'meta', metaType: 47, tick: 0, dataBase64: '' }] }] }, parts: [{ partId: 'P1', trackId: 'default', channel: 1 }], endpointResiduals: [] });
  original.defaults = [{ partId: 'P1', groupId: 'default-route' }];
  const editor = await createScoreEditor(original), ids = inspectScoreDocument(original).notes.filter(n => n.kind === 'pitched').map(n => n.id);
  const result = await editor.apply([scale(ids, 'half')], 0);
  const raw = midiBacking(result.document), before = performanceNotes(backing.performance);
  assert.deepEqual(performanceNotes(raw.performance), before.map((n, i) => ({ ...n, startTick: i ? 607 : 0, endTick: i ? 664 : 120 })));
  const controls = (v: typeof backing.performance) => v.tracks.flatMap(t => t.events.filter(e => e.kind !== 'channel' || ![8, 9].includes(e.status >> 4)));
  assert.deepEqual(controls(raw.performance), controls(backing.performance));
  const exported = await exportScoreMidi(result.document), actual = noteValues(parseMidiPerformance(exported));
  assert.equal(parseMidi(exported).tracks.flat().find(e => e.type === 'noteOff' && e.noteNumber === 67 && e.byte9)?.type, 'noteOff');
  assert.deepEqual(raw.endpointResiduals, backing.endpointResiduals);
  assert.deepEqual(actual.map(n => [n.channel, n.port, n.startTick, n.endTick, n.velocity, n.releaseVelocity]), [[8, 3, 0, 120, 91, 37], [8, 4, 607, 664, 82, 64]]);
  assert.deepEqual(snapshotScoreDocument(JSON.parse(JSON.stringify(result.document))), result.document);
});
test('successive moves and scales use the port belonging to each command', async () => {
  const original = (await importMidiScore(portSourceBytes(), { title: 'Ports', grid: '1/16' })).document;
  const ids = inspectScoreDocument(original).notes.filter(n => n.kind === 'pitched').map(n => n.id);
  const move = (at: string) => ({ type: 'transform-events' as const, mode: 'move' as const, noteIds: [ids[1]!], anchorNoteId: ids[1]!, target: { partId: 'P1', sharedAt: at } });
  for (const [commands, at, port] of [[[move('3/2'), scale(ids, 'double')], 1440, 3], [[scale(ids, 'half'), move('1')], 480, 3]] as const) {
    const editor = await createScoreEditor(original), result = await editor.apply(commands, 0);
    const n = noteValues(parseMidiPerformance(await exportScoreMidi(result.document))).find(n => n.pitch === 67)!;
    assert.deepEqual([n.startTick, n.port], [at, port]);
  }
});
test('sub-tick time compression rejects zero-length performance endpoints before history changes', async () => {
  const bytes = Uint8Array.from(writeMidi({
    header: { format: 0, numTracks: 1, ticksPerBeat: 1 }, tracks: [[
      { type: 'noteOn', deltaTime: 0, channel: 0, noteNumber: 60, velocity: 90 }, { type: 'noteOff', deltaTime: 1, channel: 0, noteNumber: 60, velocity: 30 }, { type: 'endOfTrack', deltaTime: 3 },
    ]]
  }));
  const leaf = (await importMidiScore(bytes, { title: 'One tick', grid: '1/16' })).document, editor = await createScoreEditor(leaf);
  const id = inspectScoreDocument(leaf).notes.find(n => n.kind === 'pitched')!.id;
  await assert.rejects(editor.apply([scale([id], 'half'), scale([id], 'half')], 0), /tick/iu);
  assert.deepEqual(editor.snapshot(), leaf); assert.equal(editor.canUndo, false);
});
test('Clip with a negative origin preserves endpoint residuals and all expressive fields after reopen', async () => {
  const notes = [{ pitch: 60, startTime: -0.23, duration: 0.24, velocity: 89, releaseVelocity: 32, velocityDeviation: 5, probability: 0.75, muted: true, selected: true },
  { pitch: 64, startTime: 0.53, duration: 0.24, velocity: 79, releaseVelocity: 28 }];
  const leaf = (await importClipScore(notes, { title: 'Clip', grid: '1/16', sourceEndBeat: 4 })).document, old = clipBacking(leaf);
  const editor = await createScoreEditor(leaf), ids = old.sources.map(n => old.bindings.find(b => b.sourceIds.includes(n.id))!.noteId);
  const after = await editor.apply([scale(ids)], 0), back = clipBacking(snapshotScoreDocument(JSON.parse(JSON.stringify(after.document))));
  assert.deepEqual(back.endpointResiduals, old.endpointResiduals); assert.equal(back.sourceOrigin, old.sourceOrigin);
  assert.deepEqual(back.sources, old.sources.map((n, i) => ({ ...n, startTime: i ? 1.28 : -0.23, duration: 0.49 })));
});
test('cross-bar sustain keeps each authored segment, fingering and note-attached marks at its mapped attack', async () => {
  const first = note('p', 'E', 1, '<notations><tied type="start"/><technical><string>1</string><fret>0</fret></technical></notations>')
    .replace('<duration>2</duration>', '<duration>2</duration><tie type="start"/>');
  const last = note('q', 'E', 2, '<notations><tied type="stop"/></notations><lyric number="2"><text>held</text></lyric>')
    .replace('<duration>2</duration>', '<duration>2</duration><tie type="stop"/>').replace('attack="1"', 'release="1" end-dynamics="62"');
  const content = forward(14) + first + '</measure><measure number="2"><attributes><time><beats>6</beats><beat-type>8</beat-type></time></attributes>' + last + forward(10);
  const leaf = score([content]), editor = await createScoreEditor(leaf), result = await editor.apply([scale(['q'])], 0);
  const index = indexMusicXml(parseMusicXml(result.document.xml)), q = index.notes.get('q')!, members = tiedNotes(q, index.notes.values());
  assert.deepEqual(members.map(m => [m.view.at, m.view.staff]), [['7/2', 1], ['4', 1], ['9/2', 2]]);
  assert.equal(child(q.element, 'lyric')?.textContent, 'held');
  assert.equal(members.at(-1)!.element.getAttribute('end-dynamics'), '62');
  assert.equal(members[1]!.view.tab?.string, 1);
});
test('cross-bar tuplet preserves explicit actual and normal units and its reported original members', async () => {
  const element = (id: string, mark: string) => '<note id="' + id + '"><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><voice>a</voice><type>eighth</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes><normal-type>eighth</normal-type></time-modification>' + mark + '</note>';
  const start = '<notations><tuplet type="start" id="trip" number="2"><tuplet-actual><tuplet-number>3</tuplet-number><tuplet-type>eighth</tuplet-type></tuplet-actual><tuplet-normal><tuplet-number>4</tuplet-number><tuplet-type>16th</tuplet-type></tuplet-normal><x:metadata xmlns:x="urn:tuplet-unit"><x:tuplet-type>16th</x:tuplet-type></x:metadata><x:extra xmlns:x="urn:tuplet-unit"><x:tuplet-type>custom-metadata</x:tuplet-type></x:extra></tuplet></notations>';
  const leaf = score(['<attributes><divisions>6</divisions></attributes>' + forward(22) + element('a', start) + '</measure><measure number="2">' + element('b', '') + element('c', '<notations><tuplet type="stop" number="2"/></notations>') + forward(20)]);
  const editor = await createScoreEditor(leaf), result = await editor.apply([scale(['b'])], 0);
  const xml = parseMusicXml(result.document.xml), group = markedTuplets(indexMusicXml(xml).notes.values()).get('trip')!;
  assert.deepEqual(Array.from(group.start.getElementsByTagName('tuplet-type')).map(e => e.textContent), ['quarter', 'eighth']);
  assert.deepEqual(Array.from(group.start.getElementsByTagNameNS('urn:tuplet-unit', 'tuplet-type')).map(n => n.textContent), ['16th', 'custom-metadata']);
  assert.equal(group.stop?.getAttribute('number'), '2'); assert.deepEqual(group.view.noteIds.filter(id => ['a', 'b', 'c'].includes(id)), ['a', 'b', 'c']);
});
test('pitched instruments and TAB keep source spelling and authored strings, and reject a changed target setting', async () => {
  const transpose = '<attributes><transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes>';
  const tab = '<attributes><clef><sign>TAB</sign><line>5</line></clef><staff-details><staff-lines>1</staff-lines><staff-tuning line="1"><tuning-step>E</tuning-step><tuning-octave>4</tuning-octave></staff-tuning></staff-details></attributes>';
  for (const [declarations, change] of [[transpose, transpose.replace('-2', '-3')], [tab, tab.replace('<tuning-step>E', '<tuning-step>D')]]) {
    const original = declarations + note('a', 'E') + note('b', 'F', 1, declarations === tab ? '<notations><technical><string>1</string><fret>1</fret></technical></notations>' : '');
    const stable = await createScoreEditor(score([original + forward(12)])), before = inspectScoreDocument(stable.snapshot()).notes.find(n => n.id === 'b')!;
    const doc = (await stable.apply([scale(['a', 'b'])], 0)).document, after = inspectScoreDocument(doc).notes.find(n => n.id === 'b')!;
    assert.deepEqual([after.pitch, after.midiPitch, after.tab], [before.pitch, before.midiPitch, before.tab]);
    const leaf = score([original + change + forward(12)]), editor = await createScoreEditor(leaf);
    await assert.rejects(editor.apply([scale(['a', 'b'])], 0), /pitch or staff/); assert.deepEqual(editor.snapshot(), leaf);
  }
});
test('an authored percussion mapping follows its fixed beat and only a changed drum key conflicts', async () => {
  const drum = (id: string) => '<note id="' + id + '"><unpitched><display-step>G</display-step><display-octave>5</display-octave></unpitched><duration>2</duration><instrument id="kit"/><voice>a</voice><type>eighth</type></note>';
  for (const key of [40, 69]) {
    const xml = score([drum('a') + drum('b') + '<sound><midi-instrument id="kit"><midi-unpitched>' + key + '</midi-unpitched></midi-instrument></sound>' + forward(12)]).xml;
    const leaf = importScoreDocument(xml.replace('</score-part>', '<score-instrument id="kit"><instrument-name>Drum</instrument-name></score-instrument><midi-instrument id="kit"><midi-channel>10</midi-channel><midi-unpitched>40</midi-unpitched></midi-instrument></score-part>'));
    const editor = await createScoreEditor(leaf);
    if (key === 40) {
      const doc = (await editor.apply([scale(['a', 'b'])], 0)).document;
      assert.deepEqual(noteValues(parseMidiPerformance(await exportScoreMidi(doc))).map(n => [n.pitch, n.startTick, n.endTick]), [[39, 0, 480], [39, 480, 960]]);
    } else { await assert.rejects(editor.apply([scale(['a', 'b'])], 0), /instrument changes/); assert.deepEqual(editor.snapshot(), leaf); }
  }
});
test('grace borrowing from the selected release is detected at the exclusive boundary', async () => {
  const leaf = score([note('a', 'C') + '<note id="g"><grace steal-time-previous="20"/><pitch><step>D</step><octave>4</octave></pitch><voice>a</voice><type>eighth</type></note>' + forward(14)]);
  const editor = await createScoreEditor(leaf); await assert.rejects(editor.apply([scale(['a'], 'half')], 0), /grace notes/); assert.deepEqual(editor.snapshot(), leaf);
});
test('two MIDI groups with different tick grids scale against a single source clock in repeated project appearances', async () => {
  const mixed = scorePerformanceView(score([note('a', 'C') + forward(14), forward(4) + note('b', 'D') + forward(10)]));
  for (const [i, ppq, number] of [[0, 96, 60], [1, 480, 62]] as const) {
    const start = i * ppq + 1;
    const bytes = Uint8Array.from(writeMidi({
      header: { format: 0, numTracks: 1, ticksPerBeat: ppq }, tracks: [[
        { deltaTime: 0, type: 'portPrefix', port: 3 + i }, { deltaTime: start, type: 'noteOn', noteNumber: number, channel: i, velocity: 70 + i },
        { deltaTime: ppq / 2, type: 'noteOff', noteNumber: number, channel: i, velocity: 25 + i }, { deltaTime: ppq, type: 'endOfTrack' },
      ]]
    }));
    const origin = scorePerformanceView((await importMidiScore(bytes, { title: 'Group', grid: '1/16' })).document), group = origin.groups[0]!;
    if (group.kind !== 'midi') assert.fail();
    group.id = 'source-' + i; group.parts[0]!.partId = 'P' + i; mixed.groups.push(group);
    mixed.defaults.push({ partId: 'P' + i, groupId: group.id }); mixed.bindings.push({ noteId: i ? 'b' : 'a', source: { groupId: group.id, sourceId: performanceNotes(group.performance)[0]!.id } });
  }
  const project = appendScoreSource(mixed, mixed), occurrence = project.occurrences[0]!;
  project.occurrences = [occurrence, { ...occurrence, id: 'alternate', at: '8' }];
  const editor = await createScoreOwnerEditor(project), result = await editor.apply([scale(['b', 'a'])], 0, { sourceId: occurrence.sourceId });
  if (result.document.version !== 3) assert.fail();
  assert.deepEqual(result.document.occurrences, project.occurrences);
  assert.deepEqual(result.document.sources[1], project.sources[1]);
  const source = result.document.sources[0]!.document;
  assert.deepEqual(source.groups.map(g => g.kind === 'midi' && performanceNotes(g.performance).map(n => [n.startTick, n.endTick, n.port, n.channel])), [[[1, 97, 3, 1]], [[961, 1441, 4, 2]]]);
  assert.deepEqual(await editor.undo(1), { ...project, revision: 2 });
});
test('projected whole sources scale directly and repeated appearances share one native edit and history entry', async () => {
  const leaf = score([note('a', 'C') + forward(14)]), project = appendScoreSource(leaf, leaf);
  const editor = await createScoreOwnerEditor(project), id = inspectScoreDocument(editor.documentView()).notes.find(n => n.kind === 'pitched')!.id;
  await editor.apply([scale([id])], 0);
  assert.equal(inspectScoreDocument(editor.documentView()).notes.find(n => n.id === id)?.duration, '1');
  const crop = appendScoreSource(leaf, leaf);
  crop.occurrences[0] = { ...crop.occurrences[0]!, sourceStart: '1/4', sourceEnd: '1' };
  const cropped = await createScoreOwnerEditor(crop), cut = inspectScoreDocument(cropped.documentView()).notes.find(n => n.kind === 'pitched')!;
  await assert.rejects(cropped.apply([scale([cut.id])], 0), /source/);
  assert.deepEqual(cropped.snapshot(), crop);
  const occurrence = project.occurrences[0]!; project.occurrences = [occurrence, { ...occurrence, id: 'rep' }];
  const repeated = await createScoreOwnerEditor(project);
  const visible = inspectScoreDocument(repeated.documentView()).notes.filter(n => n.kind === 'pitched');
  await assert.rejects(repeated.apply([scale([visible[0]!.id])], 0), /source/);
  const result = await repeated.apply([scale(['a'])], 0, { sourceId: occurrence.sourceId });
  assert.deepEqual(inspectScoreDocument(repeated.documentView()).notes.filter(n => n.kind === 'pitched').map(n => n.duration), ['1', '1']);
  assert.deepEqual(await repeated.undo(1), { ...project, revision: 2 }); assert.deepEqual(await repeated.redo(2), { ...result.document, revision: 3 });
});
