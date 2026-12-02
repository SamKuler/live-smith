import { endpointResiduals } from '../../src/score/midi-endpoints.js';
import { midiGroup } from './support/performance.js';
import Fraction from 'fraction.js';
import { contextAt, indexMusicXml } from '../../src/score/index.js';
import { applyRhythmEdit } from '../../src/score/rhythm-edit.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { writeMidi, type MidiEvent } from 'midi-file';
import { createScoreEditor } from '../../src/score/editor.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { importMidiScore } from '../../src/score/midi.js';
import { projectScoreNotes } from '../../src/score/note-performance.js';
import { snapshotScoreDocument } from '../../src/score/snapshot.js';
import { parseMusicXml, serializeMusicXml, childElements, child, childText } from '../../src/score/xml.js';
import { performanceNotes, writeMidiPerformance } from '../../src/score/midi-performance.js';
import { parseScoreEdits } from '../../src/score/commands.js';
import type { ScoreDocument, WrittenDuration } from '../../src/score/types.js';

const note = (id: string, duration: string, extra = '', pitch = 'C') => `<note id="${id}">${extra.startsWith('<chord') ? '<chord/>' : ''}<pitch><step>${pitch}</step><octave>4</octave></pitch><duration>${duration}</duration><voice>1</voice>${extra.replace('<chord/>', '')}</note>`;
const rest = (id: string, duration: string, voice = '1') => `<note id="${id}"><rest/><duration>${duration}</duration><voice>${voice}</voice></note>`;
const attributes = (divisions = 1, meter = '<beats>4</beats><beat-type>4</beat-type>') => `<attributes><divisions>${divisions}</divisions><time>${meter}</time></attributes>`;
const score = (measures: string[]) => importScoreDocument(`<score-partwise version="4.0" xmlns:x="urn:test"><part-list><score-part id="P1"><part-name>Part</part-name></score-part></part-list><part id="P1">${measures.map((content, i) => `<measure number="${i + 1}">${content}</measure>`).join('')}</part></score-partwise>`);
const duration = (value: WrittenDuration['value'], dots = 0): WrittenDuration => ({ value, dots });
// An independent XML stream reader checks actual exported cursor positions, without the production index.
function timeline(document: ScoreDocument) {
  const xml = parseMusicXml(document.xml), result: { id: string; at: number; duration: number; rest: boolean; voice: string; chord: boolean }[] = [], directions: number[] = [];
  let start = 0, units = 1;
  for (const measure of childElements(child(xml.documentElement!, 'part')!, 'measure')) {
    let cursor = 0, extent = 0, onset = 0;
    for (const element of childElements(measure)) {
      if (element.namespaceURI) continue;
      if (element.localName === 'attributes' && childText(element, 'divisions')) units = Number(childText(element, 'divisions'));
      if (element.localName === 'backup') cursor -= Number(childText(element, 'duration')) / units;
      if (element.localName === 'forward') cursor += Number(childText(element, 'duration')) / units;
      if (element.localName === 'direction') directions.push(start + cursor + Number(childText(element, 'offset') ?? 0) / units);
      if (element.localName === 'note') {
        const chord = !!child(element, 'chord'), length = Number(childText(element, 'duration')) / units;
        if (!chord) { onset = cursor; cursor += length; }
        result.push({ id: element.getAttribute('id')!, at: start + onset, duration: length, rest: !!child(element, 'rest'), voice: childText(element, 'voice') ?? '1', chord });
        extent = Math.max(extent, onset + length);
      }
      extent = Math.max(extent, cursor);
    }
    start += extent;
  }
  return { notes: result, directions, xml };
}
const voices = (document: ScoreDocument, voice = '1') => timeline(document).notes.filter(note => note.voice === voice).map(note => [note.at, note.duration, note.rest]).sort((a, b) => Number(a[0]) - Number(b[0]));

test('inserting inside a whole rest retains both silent sides, other voices, directions and subsequent measures', async () => {
  const initial = score([attributes() + rest('r', '4') + '<direction><direction-type><words>late</words></direction-type><offset>-1</offset></direction><backup><duration>4</duration></backup>' + rest('v2', '4', '2'), note('later', '4')]);
  const editor = await createScoreEditor(initial), result = await editor.apply([{ type: 'insert-event', position: { partId: 'P1', measureIndex: 0, offset: '1', voice: '1', staff: 1 }, duration: duration('quarter'), content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'E', octave: 4 } }] } }], 0);
  assert.deepEqual(voices(result.document), [[0, 1, true], [1, 1, false], [2, 2, true], [4, 4, false]]);
  assert.deepEqual(voices(result.document, '2'), [[0, 4, true]]); assert.deepEqual(timeline(result.document).directions, [3]);
  assert.equal(result.selection.length, 1); assert.equal(timeline(result.document).notes.find(note => note.id === result.selection[0])!.at, 1);
  assert.deepEqual(result.cursor, { partId: 'P1', measureIndex: 0, offset: '2', voice: '1', staff: 1 });
  assert.equal((await editor.undo(1)).xml, initial.xml); assert.equal((await editor.redo(2)).xml, result.document.xml);
});

test('deleting a voiced continuation leaves silent rhythm that accepts the same note again',async ()=>{
  const initial=score([attributes(2)+rest('first','8','3'),rest('second','8','3')]);
  const editor=await createScoreEditor(initial);
  const insert={type:'insert-event',position:{partId:'P1',measureIndex:0,offset:'7/2',staff:1,voice:'3'},
    duration:duration('quarter',1),content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'C',octave:5}}]}} as const;
  async function add() {
    const {selection} = await editor.apply([{...insert,content:{...insert.content,notes:[...insert.content.notes]}}],editor.snapshot().revision);
    assert.equal(selection.length,2);
    const noteId=selection[0]!;
    await editor.apply([{type:'set-note-velocity',noteId,velocity:96},{type:'set-note-release-velocity',noteId,releaseVelocity:23}],editor.snapshot().revision);
    return noteId;
  }
  const sound = async () => (await projectScoreNotes(editor.snapshot())).notes
    .map(note=>[note.pitch,note.start.toFraction(),note.end.toFraction(),note.velocity,note.releaseVelocity]);
  const firstId=await add(), expected=[[72,'7/2','5',96,23]];
  assert.deepEqual(await sound(),expected);
  await editor.apply([{type:'delete-note',noteId:firstId}],editor.snapshot().revision);
  assert.deepEqual(await sound(),[]);
  await editor.undo(editor.snapshot().revision);
  assert.deepEqual(await sound(),expected);
  await editor.redo(editor.snapshot().revision);
  assert.deepEqual(await sound(),[]);
  await add();
  assert.deepEqual(await sound(),expected);
});

test('shortening fills released silence, lengthening consumes it and collisions roll back the complete batch', async () => {
  const initial = score([attributes() + note('a', '2') + rest('r', '1') + note('b', '1', '', 'D'), note('later', '4')]);
  const editor = await createScoreEditor(initial);
  const shortened = (await editor.apply([{ type: 'set-duration', noteIds: ['a'], duration: duration('quarter') }], 0)).document;
  assert.deepEqual(voices(shortened), [[0, 1, false], [1, 1, true], [2, 1, true], [3, 1, false], [4, 4, false]]);
  const lengthened = (await editor.apply([{ type: 'set-duration', noteIds: ['a'], duration: duration('half', 1) }], 1)).document;
  assert.deepEqual(voices(lengthened), [[0, 3, false], [3, 1, false], [4, 4, false]]);
  await assert.rejects(async () => await editor.apply([{ type: 'set-lyric', noteId: 'a', verse: '1', text: 'discard' }, { type: 'set-duration', noteIds: ['a'], duration: duration('whole') }], 2), /overlap/u);
  assert.deepEqual(editor.snapshot(), lengthened); assert.equal((await editor.undo(2)).xml, shortened.xml);
});

test('changing a chord member promotes the longest and preserves other endpoints', async () => {
  const initial = score([attributes() + note('lead', '2') + note('member', '1', '<chord/>', 'E') + rest('r', '2')]);
  const editor = await createScoreEditor(initial), longer = (await editor.apply([{ type: 'set-duration', noteIds: ['member'], duration: duration('half', 1) }], 0)).document;
  const notes = timeline(longer).notes;
  assert.deepEqual(notes.filter(note => !note.rest).map(note => [note.id, note.at, note.duration, note.chord]), [['member', 0, 3, false], ['lead', 0, 2, true]]);
  assert.deepEqual(voices(longer), [[0, 3, false], [0, 2, false], [3, 1, true]]);
  const shorter = (await editor.apply([{ type: 'set-duration', noteIds: ['member'], duration: duration('quarter') }], 1)).document;
  assert.deepEqual(timeline(shorter).notes.filter(note => !note.rest).map(note => [note.id, note.at, note.duration, note.chord]), [['lead', 0, 2, false], ['member', 0, 1, true]]);
});

test('split preserves root, annotations and performance identity; selecting a later segment changes the complete sustain', async () => {
  const events: MidiEvent[] = [{ type: 'noteOn', channel: 0, noteNumber: 60, velocity: 91, deltaTime: 7 }, { type: 'noteOff', channel: 0, noteNumber: 60, velocity: 23, deltaTime: 392 }, { type: 'endOfTrack', meta: true, deltaTime: 1 }];
  const initial = (await importMidiScore(Uint8Array.from(writeMidi({ header: { format: 0, ticksPerBeat: 100, numTracks: 1 }, tracks: [events] })), { title: 'Timing', grid: '1/16' })).document;
  const root = initial.bindings[0]!.noteId, editor = await createScoreEditor(initial);
  const split = await editor.apply([{ type: 'split-event', noteId: root, offset: '1' }], 0);
  assert.deepEqual(writeMidiPerformance(midiGroup(split.document).performance), writeMidiPerformance(midiGroup(initial).performance));
  assert.equal(split.selection[0], root); assert.equal(new Set(split.document.bindings.flatMap(binding => binding.source.sourceId)).size, 1);
  const changed = (await editor.apply([{ type: 'set-duration', noteIds: [split.selection.at(-1)!, root], duration: duration('half') }], 1)).document;
  const before = performanceNotes(midiGroup(initial).performance)[0]!, after = performanceNotes(midiGroup(changed).performance)[0]!;
  assert.deepEqual(after, { ...before, endTick: 199 }); assert.equal(changed.bindings.find(binding => binding.noteId === root)!.source.sourceId, before.id);
  assert.deepEqual(snapshotScoreDocument(changed), changed);
});

test('explicit rest split keeps independently selectable fragments', async () => {
  const editor = await createScoreEditor(score([attributes() + rest('r', '4')]));
  const result = await editor.apply([{ type: 'split-event', noteId: 'r', offset: '1' }], 0);
  assert.ok(result.selection.length >= 2); assert.equal(result.selection[0], 'r');
  assert.deepEqual(voices(result.document), [[0, 1, true], [1, 1, true], [2, 2, true]]);
});

test('cross-measure duration keeps frozen pickup boundaries and surviving tied segment IDs', async () => {
  const tie = (type: string) => `<tie type="${type}"/><notations><tied type="${type}"/></notations>`;
  const initial = score([attributes() + note('root', '1', tie('start')), note('mid', '4', tie('stop') + tie('start')), note('tail', '4', tie('stop'))]);
  const editor = await createScoreEditor(initial), result = (await editor.apply([{ type: 'set-duration', noteIds: ['mid'], duration: duration('whole', 1) }], 0)).document;
  const notes = timeline(result).notes;
  assert.equal(notes.find(note => note.id === 'root')!.duration, 1); assert.equal(notes.find(note => note.id === 'mid')!.at, 1); assert.equal(notes.find(note => note.id === 'tail')!.at, 5);
  assert.deepEqual(notes.filter(note => !note.rest).map(note => [note.at, note.duration]), [[0, 1], [1, 4], [5, 1]]);
  assert.equal(Math.max(...notes.map(note => note.at + note.duration)), 9);
});

test('compound and additive meter rest remainders respect group boundaries', async () => {
  for (const [meter, length, expected] of [
    ['<beats>6</beats><beat-type>8</beat-type>', '3', [[0, 0.5, false], [0.5, 1, true], [1.5, 1.5, true]]],
    ['<beats>2+2+3</beats><beat-type>8</beat-type>', '3.5', [[0, 0.5, false], [0.5, 0.5, true], [1, 1, true], [2, 1.5, true]]],
  ] as const) {
    const result = (await (await createScoreEditor(score([attributes(1, meter) + rest('r', length)]))).apply([{ type: 'insert-event', position: { partId: 'P1', measureIndex: 0, offset: '0', voice: '1', staff: 1 }, duration: duration('eighth'), content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'C', octave: 4 } }] } }], 0)).document;
    assert.deepEqual(voices(result), expected);
  }
});

test('shared schema admits rhythm commands and rejects malformed durations and positions', () => {
  assert.equal(parseScoreEdits([{ type: 'set-duration', noteIds: ['a'], duration: duration('1024th', 3) }])[0]!.type, 'set-duration');
  assert.equal(parseScoreEdits([{ type: 'split-event', noteId: 'a', offset: '1/3' }])[0]!.type, 'split-event');
  assert.throws(() => parseScoreEdits([{ type: 'set-duration', noteIds: ['a'], duration: duration('quarter', 4) }]));
  assert.throws(() => parseScoreEdits([{ type: 'split-event', noteId: 'a', offset: 'NaN' }]));
});

const tm = '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes><normal-type>quarter</normal-type></time-modification>';
const tuplet = (type: string) => `<notations><tuplet type="${type}" number="1"/></notations>`;

test('existing tuplets retain bracket boundaries while durations and rest intervals change exactly', async () => {
  const initial = score([attributes(3) + note('a', '1', '<type>eighth</type>' + tm + tuplet('start')) + `<note id="r"><rest/><duration>5</duration><voice>1</voice><type>quarter</type>${tm}${tuplet('stop')}</note>` + rest('outside', '6')]);
  const editor = await createScoreEditor(initial), result = (await editor.apply([{ type: 'set-duration', noteIds: ['a'], duration: duration('quarter') }], 0)).document;
  const actual = timeline(result);
  assert.equal(actual.notes.find(note => note.id === 'a')!.duration, 2 / 3);
  assert.equal(actual.notes.find(note => note.id === 'outside')!.at, 2);
  const marks = actual.notes.flatMap(value => childElements(actual.xml.getElementById(value.id)!, 'notations').flatMap(notations => childElements(notations, 'tuplet').map(mark => ({ type: mark.getAttribute('type'), at: mark.getAttribute('type') === 'stop' ? value.at + value.duration : value.at }))));
  assert.deepEqual(marks.map(mark => mark.type), ['start', 'stop']); assert.equal(marks[0]!.at, 0); assert.ok(Math.abs(marks[1]!.at - 2) < 1e-12);
  assert.deepEqual(snapshotScoreDocument(result), result);
  await assert.rejects(async () => await editor.apply([{ type: 'set-duration', noteIds: ['a'], duration: duration('whole') }], 1), /tuplet/u);
});

test('divisions changes scale standard time fields and retain metadata positions and following inherited units', async () => {
  const initial = score([attributes(2) + `<note id="a" attack="1" release="0.5"><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>quarter</type><notations><slur type="start" bezier-offset="1"/><technical><bend><bend-alter>1</bend-alter><release offset="0.5"/></bend></technical></notations><x:keep offset="7">retained</x:keep></note>` + '<direction><direction-type><words>here</words></direction-type><offset>0.5</offset><sound divisions="2"><offset>1</offset></sound></direction><harmony><root><root-step>C</root-step></root><kind>major</kind><offset>1</offset></harmony><figured-bass><figure><figure-number>6</figure-number></figure><duration>1</duration></figured-bass><!-- anchor -->' + rest('r', '6'), note('later', '8')]);
  const result = (await (await createScoreEditor(initial)).apply([{ type: 'split-event', noteId: 'a', offset: '1/4' }], 0)).document;
  const actual = timeline(result), node = actual.xml.getElementById('a')!, measure = node.parentNode!;
  const units = Number(childText(child(measure, 'attributes')!, 'divisions'));
  assert.equal(Number(node.getAttribute('attack')) / units, 0.5);
  const tail = actual.notes.find(value => !value.rest && value.at === 0.25)!;
  assert.equal(Number(actual.xml.getElementById(tail.id)!.getAttribute('release')) / units, 0.25);
  const technical = child(child(node, 'notations')!, 'technical')!;
  assert.equal(Number(child(child(technical, 'bend')!, 'release')!.getAttribute('offset')) / units, 0.25);
  assert.deepEqual(actual.directions, [1.25]); assert.equal(actual.notes.find(value => value.id === 'later')!.duration, 4);
  assert.equal(node.getElementsByTagNameNS('urn:test', 'keep')[0]!.getAttribute('offset'), '7'); assert.ok(result.xml.includes('<!-- anchor -->'));
});

test('endpoint residuals survive repeated tuplet duration changes, save/reopen and undo without drift', async () => {
  const events: MidiEvent[] = [{ type: 'noteOn', channel: 0, noteNumber: 60, velocity: 91, deltaTime: 7 }, { type: 'noteOff', channel: 0, noteNumber: 60, velocity: 23, deltaTime: 32 }, { type: 'controller', channel: 0, controllerType: 64, value: 0, deltaTime: 200 }, { type: 'endOfTrack', meta: true, deltaTime: 161 }];
  const imported = (await importMidiScore(Uint8Array.from(writeMidi({ header: { format: 0, ticksPerBeat: 100, numTracks: 1 }, tracks: [events] })), { title: 'Residuals', grid: '1/16' })).document;
  const xml = score([attributes(3) + note('a', '1', '<type>eighth</type>' + tm + tuplet('start')) + `<note id="r"><rest/><duration>5</duration><voice>1</voice><type>quarter</type>${tm}${tuplet('stop')}</note>` + rest('outside', '6')]).xml;
  const source = performanceNotes(midiGroup(imported).performance)[0]!;
  const group=midiGroup(imported), local=[{noteId:'a',sourceId:source.id}];
  group.endpointResiduals=endpointResiduals(group.performance,local,indexMusicXml(parseMusicXml(xml)));
  const initial = snapshotScoreDocument({ ...imported, xml, bindings:[{noteId:'a',source:{groupId:group.id,sourceId:source.id}}] });
  let editor = await createScoreEditor(initial);
  const ticks: number[] = [];
  for (const value of [duration('quarter'), duration('quarter', 1), duration('half')]) {
    const result = (await editor.apply([{ type: 'set-duration', noteIds: ['a'], duration: value }], editor.snapshot().revision)).document;
    ticks.push(performanceNotes(midiGroup(result).performance)[0]!.endTick);
    editor = await createScoreEditor(JSON.parse(JSON.stringify(result)) as ScoreDocument);
  }
  assert.deepEqual(ticks, [72, 106, 139]);
  const direct = (await (await createScoreEditor(initial)).apply([{ type: 'set-duration', noteIds: ['a'], duration: duration('half') }], 0)).document;
  assert.deepEqual(performanceNotes(midiGroup(editor.snapshot()).performance), performanceNotes(midiGroup(direct).performance));
  const restored = (await editor.apply([{ type: 'set-duration', noteIds: ['a'], duration: duration('eighth') }], 3)).document;
  assert.deepEqual(writeMidiPerformance(midiGroup(restored).performance), writeMidiPerformance(midiGroup(initial).performance));
  assert.deepEqual(midiGroup(restored).endpointResiduals, midiGroup(initial).endpointResiduals);
  const corrupted = structuredClone(restored); midiGroup(corrupted).endpointResiduals![0]!.endTicks = '0';
  await assert.rejects(async () => await createScoreEditor(corrupted), /residuals/u);
  const missing = structuredClone(restored); midiGroup(missing).endpointResiduals![0]!.sourceId = 'unknown';
  await assert.rejects(async () => await createScoreEditor(missing), /residuals/u);
});

test('tail extension appends aligned measures, consumes new rests and moves the final barline', async () => {
  const initial = score([attributes() + note('a', '4') + '<barline location="right"><bar-style>light-heavy</bar-style></barline>']);
  const result = (await (await createScoreEditor(initial)).apply([{ type: 'set-duration', noteIds: ['a'], duration: duration('breve') }], 0)).document;
  assert.deepEqual(voices(result), [[0, 4, false], [4, 4, false]]);
  const measures = childElements(child(timeline(result).xml.documentElement!, 'part')!, 'measure');
  assert.equal(childElements(measures[0]!, 'barline').length, 0); assert.equal(childText(child(measures[1]!, 'barline')!, 'bar-style'), 'light-heavy');
  const repeated = score([attributes() + note('a', '4') + '<barline location="right"><repeat direction="backward"/></barline>']);
  const expanded=(await (await createScoreEditor(repeated)).apply([{type:'set-duration',noteIds:['a'],duration:duration('breve')}],0)).document;
  assert.deepEqual(voices(expanded),[[0,4,false],[4,4,false]]);
  const {projectXmlPlayback}=await import('../../src/score/midi-export.js');
  assert.deepEqual((await projectXmlPlayback(expanded,'P1',new Set())).map(note=>[note.start.toFraction(),note.end.toFraction()]),[['0','4'],['4','12']]);
});

test('unknown annotations on a removed tie segment reject shortening and leave history untouched', async () => {
  const initial = score([attributes() + note('a', '4', '<tie type="start"/>'), note('b', '4', '<tie type="stop"/><x:keep value="retained"/>')]);
  const editor = await createScoreEditor(initial);
  await assert.rejects(async () => await editor.apply([{ type: 'set-duration', noteIds: ['b'], duration: duration('half') }], 0), /annotations/u);
  assert.deepEqual(editor.snapshot(), initial); assert.equal(editor.canUndo, false);
});

test('empty-measure input writes remaining rests and the returned tail cursor accepts the next event', async () => {
  const editor = await createScoreEditor(score([attributes()]));
  const first = await editor.apply([{ type: 'insert-event', position: { partId: 'P1', measureIndex: 0, offset: '3', voice: '1', staff: 1 }, duration: duration('quarter'), content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'C', octave: 4 } }] } }], 0);
  assert.deepEqual(voices(first.document), [[0, 3, true], [3, 1, false]]);
  assert.deepEqual(first.cursor, { partId: 'P1', measureIndex: 1, offset: '0', voice: '1', staff: 1 });
  const next = await editor.apply([{ type: 'insert-event', position: first.cursor!, duration: duration('eighth'), content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'D', octave: 4 } }] } }], 1);
  assert.equal(timeline(next.document).notes.find(note => note.id === next.selection[0])!.at, 4);
  assert.deepEqual(next.cursor, { partId: 'P1', measureIndex: 1, offset: '1/2', voice: '1', staff: 1 });
});

test('TAB input spans tuning changes with one sounding pitch and rejects duplicated strings atomically', async () => {
  const tuning = (step: string) => `<staff-details><staff-lines>2</staff-lines><staff-tuning line="1"><tuning-step>B</tuning-step><tuning-octave>3</tuning-octave></staff-tuning><staff-tuning line="2"><tuning-step>${step}</tuning-step><tuning-octave>4</tuning-octave></staff-tuning></staff-details>`;
  const initial = score([attributes().replace('</attributes>', `<clef><sign>TAB</sign></clef>${tuning('E')}</attributes>`) + `<forward><duration>1</duration></forward><attributes>${tuning('D')}</attributes><backup><duration>1</duration></backup>` + rest('r', '4')]);
  const editor = await createScoreEditor(initial), command = { type: 'insert-event' as const, position: { partId: 'P1', measureIndex: 0, offset: '0', voice: '1', staff: 1 }, duration: duration('half'), content: { kind: 'chord' as const, notes: [{ kind: 'tab' as const, string: 1, fret: 0 }] } };
  const result = await editor.apply([command], 0), actual = timeline(result.document);
  assert.equal(result.selection.length, 2);
  const positions = result.selection.map(id => { const node = actual.xml.getElementById(id)!, technical = child(child(node, 'notations')!, 'technical')!; return [childText(child(node, 'pitch')!, 'step'), childText(technical, 'string'), childText(technical, 'fret')]; });
  assert.deepEqual(positions, [['E', '1', '0'], ['E', '1', '2']]);
  const failed = await createScoreEditor(initial);
  await assert.rejects(async () => await failed.apply([{ ...command, content: { kind: 'chord', notes: [{ kind: 'tab', string: 1, fret: 0 }, { kind: 'tab', string: 1, fret: 2 }] } }], 0), /strings/u);
  assert.deepEqual(failed.snapshot(), initial);
});

test('cross-measure chord edits keep original carriers and every surviving member endpoint', async () => {
  const first = '<tie type="start"/>', last = '<tie type="stop"/>';
  const initial = score([attributes() + note('c1', '4', first) + note('e1', '4', '<chord/>' + first, 'E'), note('c2', '4', last) + note('e2', '4', '<chord/>' + last, 'E')]);
  const result = (await (await createScoreEditor(initial)).apply([{ type: 'set-duration', noteIds: ['e2'], duration: duration('whole', 1) }], 0)).document;
  const actual = timeline(result).notes;
  assert.deepEqual(actual.filter(note => !note.rest).map(note => [note.id, note.at, note.duration, note.chord]), [['c1', 0, 4, false], ['e1', 0, 4, true], ['c2', 4, 4, false], ['e2', 4, 2, true]]);
  assert.equal(actual.filter(note => note.rest).length, 0);
});

test('MIDI timing edits reject a changed same-pitch FIFO identity and roll back XML, residuals and history', async () => {
  const events: MidiEvent[] = [{ type: 'noteOn', channel: 0, noteNumber: 60, velocity: 91, deltaTime: 0 }, { type: 'noteOn', channel: 0, noteNumber: 60, velocity: 72, deltaTime: 100 }, { type: 'noteOff', channel: 0, noteNumber: 60, velocity: 23, deltaTime: 100 }, { type: 'noteOff', channel: 0, noteNumber: 60, velocity: 17, deltaTime: 100 }, { type: 'endOfTrack', meta: true, deltaTime: 100 }];
  const initial = (await importMidiScore(Uint8Array.from(writeMidi({ header: { format: 0, ticksPerBeat: 100, numTracks: 1 }, tracks: [events] })), { title: 'Overlaps', grid: '1/16' })).document;
  const first = performanceNotes(midiGroup(initial).performance)[0]!, root = initial.bindings.find(binding => binding.source.sourceId === first.id)!.noteId;
  const editor = await createScoreEditor(initial);
  await assert.rejects(async () => await editor.apply([{ type: 'set-duration', noteIds: [root], duration: duration('whole') }], 0), /FIFO/u);
  assert.deepEqual(editor.snapshot(), initial); assert.equal(editor.canUndo, false); assert.equal(editor.canRedo, false);
});

test('MIDI rest input creates one source per chord tone and keeps complete bindings after split and reopen', async () => {
  const initial = (await importMidiScore(Uint8Array.from(writeMidi({ header: { format: 0, ticksPerBeat: 100, numTracks: 1 }, tracks: [[{ type: 'endOfTrack', meta: true, deltaTime: 400 }]] })), { title: 'Empty', grid: '1/16' })).document;
  const editor = await createScoreEditor(initial), result = await editor.apply([{ type: 'insert-event', position: { partId: 'P1', measureIndex: 0, offset: '1', voice: '1', staff: 1 }, duration: duration('half'), content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'C', octave: 4 } }, { kind: 'pitched', pitch: { step: 'E', octave: 4 } }] } }], 0);
  assert.deepEqual(performanceNotes(midiGroup(result.document).performance).map(note => [note.pitch, note.startTick, note.endTick]), [[60, 100, 300], [64, 100, 300]]);
  const split = (await editor.apply([{ type: 'split-event', noteId: result.selection[0]!, offset: '1' }], 1)).document;
  assert.deepEqual(midiGroup(split).performance, midiGroup(result.document).performance); assert.deepEqual(snapshotScoreDocument(split), split);
});

test('duration arithmetic budget rejects huge generated spans while preserving the small source document', async () => {
  const initial = score([attributes(1024, '<beats>1</beats><beat-type>1024</beat-type>') + note('a', '1')]);
  const editor = await createScoreEditor(initial);
  await assert.rejects(async () => await editor.apply([{ type: 'set-duration', noteIds: ['a'], duration: duration('maxima', 3) }], 0), /too many measures/u);
  assert.deepEqual(editor.snapshot(), initial);
});


test('simultaneously enlarged selected rests reject overlapping final intervals', async () => {
  const initial = score([attributes() + rest('a', '1') + rest('b', '1') + rest('c', '2')]), editor = await createScoreEditor(initial);
  await assert.rejects(async () => await editor.apply([{ type: 'set-duration', noteIds: ['a', 'b'], duration: duration('half') }], 0), /overlap/u);
  assert.deepEqual(editor.snapshot(), initial);
});

test('TAB duration growth respects occupied strings in another voice', async () => {
  const tab = '<notations><technical><string>1</string><fret>0</fret></technical></notations>';
  const initial = score([attributes().replace('</attributes>', '<clef><sign>TAB</sign></clef><staff-details><staff-lines>1</staff-lines><staff-tuning line="1"><tuning-step>E</tuning-step><tuning-octave>4</tuning-octave></staff-tuning></staff-details></attributes>') + note('a', '1', tab, 'E') + rest('r', '3') + '<backup><duration>4</duration></backup><forward><duration>1</duration><voice>2</voice></forward>' + note('other', '1', tab, 'E').replace('<voice>1</voice>', '<voice>2</voice>')]);
  const editor = await createScoreEditor(initial);
  await assert.rejects(async () => await editor.apply([{ type: 'set-duration', noteIds: ['a'], duration: duration('half') }], 0), /string.*occupied/u);
  assert.deepEqual(editor.snapshot(), initial);
});

test('splitting a beamed event extends its beam run and shortening inserts a semantic beam break', async () => {
  const initial = score([attributes(2) + note('a', '1', '<type>eighth</type><beam number="1">begin</beam>') + note('b', '1', '<type>eighth</type><beam number="1">end</beam>', 'D') + rest('r', '6')]);
  const split = (await (await createScoreEditor(initial)).apply([{ type: 'split-event', noteId: 'a', offset: '1/4' }], 0)).document;
  const beamEvents = (document: ScoreDocument) => { const actual = timeline(document); return actual.notes.filter(note => !note.rest).map(note => [note.at, childText(actual.xml.getElementById(note.id)!, 'beam')]); };
  assert.deepEqual(beamEvents(split), [[0, 'begin'], [0.25, 'continue'], [0.5, 'end']]);
  const shorter = (await (await createScoreEditor(initial)).apply([{ type: 'set-duration', noteIds: ['a'], duration: duration('16th') }], 0)).document;
  assert.deepEqual(beamEvents(shorter), [[0, undefined], [0.5, undefined]]);
});

test('numbered ties retain their logical chain through new segments and let-ring marks survive', async () => {
  const initial = score([attributes() + note('a', '4', '<tie type="start"/><notations><tied type="start" number="2" line-type="dashed"/><tied type="let-ring"/></notations>'), note('b', '4', '<tie type="stop"/><notations><tied type="stop" number="2"/></notations>')]);
  const editor = await createScoreEditor(initial), split = await editor.apply([{ type: 'split-event', noteId: 'b', offset: '1' }], 0);
  const result = (await editor.apply([{ type: 'set-duration', noteIds: [split.selection[1]!], duration: duration('half') }], 1)).document;
  assert.deepEqual(timeline(result).notes.filter(note => !note.rest).map(note => [note.at, note.duration]), [[0, 1], [1, 1]]);
  const a = timeline(result).xml.getElementById('a')!;
  assert.ok(childElements(child(a, 'notations')!, 'tied').some(mark => mark.getAttribute('type') === 'let-ring'));
});

test('implicit voice participates in occupancy, beam reconstruction and stream placement', async () => {
  for (const explicitVoice of [true, false]) {
    let initial = score([attributes(2) + note('a', '2') + rest('r', '6')]);
    if (!explicitVoice) initial = { ...initial, xml: initial.xml.replaceAll('<voice>1</voice>', '') };
    const split = (await (await createScoreEditor(initial)).apply([{ type: 'split-event', noteId: 'a', offset: '1/4' }], 0)).document;
    assert.deepEqual(voices(split), [[0, 0.25, false], [0.25, 0.75, false], [1, 3, true]]);
    let beamed = score([attributes(2) + note('a', '1', '<type>eighth</type><beam number="1">begin</beam>') + note('b', '1', '<type>eighth</type><beam number="1">end</beam>', 'D') + rest('r', '6')]);
    if (!explicitVoice) beamed = { ...beamed, xml: beamed.xml.replaceAll('<voice>1</voice>', '') };
    const result = (await (await createScoreEditor(beamed)).apply([{ type: 'set-duration', noteIds: ['a'], duration: duration('eighth') }], 0)).document;
    const xml = timeline(result).xml;
    assert.deepEqual(['a', 'b'].map(id => childText(xml.getElementById(id)!, 'beam')), ['begin', 'end']);
    assert.deepEqual(voices(result), [[0, 0.5, false], [0.5, 0.5, false], [1, 3, true]]);
  }
});

test('implicit voice retains exact tuplet bracket endpoints while consuming rests', async () => {
  const initial = score([attributes(3) + note('a', '1', '<type>eighth</type>' + tm + tuplet('start')) + `<note id="r"><rest/><duration>5</duration><type>quarter</type>${tm}${tuplet('stop')}</note>` + rest('outside', '6')]);
  initial.xml = initial.xml.replaceAll('<voice>1</voice>', '');
  const result = (await (await createScoreEditor(initial)).apply([{ type: 'set-duration', noteIds: ['a'], duration: duration('quarter') }], 0)).document;
  const actual = timeline(result);
  const stops = actual.notes.filter(note => childElements(actual.xml.getElementById(note.id)!, 'notations').some(container => childElements(container, 'tuplet').some(mark => mark.getAttribute('type') === 'stop')));
  assert.equal(stops.length, 1); assert.ok(Math.abs(stops[0]!.at + stops[0]!.duration - 2) < 1e-12);
  assert.equal(actual.notes.filter(note => note.rest && note.at < 2 / 3).length, 0);
});

test('following measures restore inherited units before the first consumer even when a declaration follows a backup', async () => {
  for (const declarationFirst of [false, true]) {
    const following = declarationFirst
      ? `<attributes><divisions>8</divisions></attributes>${note('b', '8')}<backup><duration>8</duration></backup>${note('c', '8', '', 'E').replace('<voice>1</voice>', '<voice>2</voice>')}`
      : `${note('b', '2')}<backup><duration>2</duration></backup><attributes><divisions>2</divisions></attributes>${note('c', '2', '', 'E').replace('<voice>1</voice>', '<voice>2</voice>')}`;
    const initial = score([attributes(2) + note('a', '2') + rest('r', '6'), following]);
    const result = (await (await createScoreEditor(initial)).apply([{ type: 'split-event', noteId: 'a', offset: '1/4' }], 0)).document;
    assert.deepEqual(timeline(result).notes.filter(note => ['b', 'c'].includes(note.id)).map(note => [note.id, note.at, note.duration]), [['b', 4, 1], ['c', 4, 1]]);
  }
});

test('mixed denominator meters give empty measures their exact span and equivalent display meter', async () => {
  const initial = score([attributes(1, '<beats>2</beats><beat-type>4</beat-type><beats>3</beats><beat-type>8</beat-type>'), note('later', '3.5')]);
  const editor = await createScoreEditor(initial), result = (await editor.apply([{ type: 'insert-event', position: { partId: 'P1', measureIndex: 0, offset: '0', voice: '1', staff: 1 }, duration: duration('quarter'), content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'C', octave: 4 } }] } }], 0)).document;
  assert.deepEqual(voices(result), [[0, 1, false], [1, 1, true], [2, 1.5, true], [3.5, 3.5, false]]);
  const view = inspectScoreDocument(initial);
  assert.deepEqual(view.parts[0]!.measures[0]!.meter, { beats: 7, beatType: 8 });
  assert.equal(view.parts[0]!.measures[0]!.duration, '7/2');
  const pickup = score([attributes(1, '<beats>2</beats><beat-type>4</beat-type><beats>3</beats><beat-type>8</beat-type>') + note('pickup', '1'), note('next', '3.5')]);
  assert.equal(inspectScoreDocument(pickup).parts[0]!.measures[1]!.at, '1');
});

test('a valid beam hook retains its direction and attributes, and splitting rebuilds its new neighbours', async () => {
  const initial = score([attributes(4) + note('a', '1', '<type>16th</type><beam number="1">begin</beam><beam number="2" color="#123456">forward hook</beam>') + note('b', '3', '<type>eighth</type><dot/><beam number="1">end</beam>', 'D') + rest('r', '12')]);
  const same = (await (await createScoreEditor(initial)).apply([{ type: 'set-duration', noteIds: ['a'], duration: duration('16th') }], 0)).document;
  const hook = childElements(timeline(same).xml.getElementById('a')!, 'beam').find(beam => beam.getAttribute('number') === '2');
  assert.equal(hook?.textContent, 'forward hook'); assert.equal(hook?.getAttribute('color'), '#123456');
  const annotated = { ...initial, xml: initial.xml.replace('<beam number="1">begin</beam>', '<beam number="1">begin<!--retain-beam--></beam>') };
  const annotatedResult = (await (await createScoreEditor(annotated)).apply([{ type: 'set-duration', noteIds: ['a'], duration: duration('16th') }], 0)).document;
  const primary = childElements(timeline(annotatedResult).xml.getElementById('a')!, 'beam').find(beam => beam.getAttribute('number') === '1')!;
  assert.deepEqual(Array.from({ length: primary.childNodes.length }, (_, i) => primary.childNodes.item(i)!).filter(node => node.nodeType === 8).map(node => node.nodeValue), ['retain-beam']);
  const annotatedEditor = await createScoreEditor(annotated);
  await assert.rejects(async () => await annotatedEditor.apply([{ type: 'set-duration', noteIds: ['a'], duration: duration('32nd') }], 0), /comment/u);
  assert.deepEqual(annotatedEditor.snapshot(), annotated);
  const split = (await (await createScoreEditor(initial)).apply([{ type: 'split-event', noteId: 'a', offset: '1/8' }], 0)).document;
  const actual = timeline(split);
  assert.deepEqual(actual.notes.filter(note => note.at < 0.25).map(note => childElements(actual.xml.getElementById(note.id)!, 'beam').find(beam => beam.getAttribute('number') === '2')?.textContent), ['begin', 'end']);
  const detached = (await (await createScoreEditor(initial)).apply([{ type: 'set-duration', noteIds: ['a'], duration: duration('32nd') }], 0)).document;
  assert.deepEqual(childElements(timeline(detached).xml.getElementById('a')!, 'beam').map(beam => beam.textContent), []);
  const reversed = { ...initial, xml: initial.xml.replace('<beam number="1">begin</beam><beam number="2" color="#123456">forward hook</beam>', '<beam number="2" color="#123456">forward hook</beam><beam number="1">begin</beam>') };
  const reversedDetached = (await (await createScoreEditor(reversed)).apply([{ type: 'set-duration', noteIds: ['a'], duration: duration('32nd') }], 0)).document;
  assert.deepEqual(childElements(timeline(reversedDetached).xml.getElementById('a')!, 'beam').map(beam => beam.textContent), []);
  const backwards = score([attributes(4) + note('b', '3', '<type>eighth</type><dot/><beam number="1">begin</beam>', 'D') + note('a', '1', '<type>16th</type><beam number="1">end</beam><beam number="2" color="#123456">backward hook</beam>') + rest('r', '12')]);
  const backwardResult = (await (await createScoreEditor(backwards)).apply([{ type: 'set-duration', noteIds: ['a'], duration: duration('16th') }], 0)).document;
  const backwardHook = childElements(timeline(backwardResult).xml.getElementById('a')!, 'beam').find(beam => beam.getAttribute('number') === '2');
  assert.equal(backwardHook?.textContent, 'backward hook'); assert.equal(backwardHook?.getAttribute('color'), '#123456');
});

test('discarded tie subtrees preserve nested comments, processing instructions and foreign annotations through rollback', async () => {
  for (const nested of ['<notations><!--preserve-me--><tied type="stop"/></notations>', '<notations><technical><?retain value?><string>1</string><fret>0</fret></technical><tied type="stop"/></notations>', '<notations><tied type="stop"><x:keep/></tied></notations>']) {
    const initial = score([attributes() + note('a', '4').replace('<voice>', '<tie type="start"/><voice>'), note('b', '4', nested).replace('<voice>', '<tie type="stop"/><voice>')]);
    const editor = await createScoreEditor(initial);
    await assert.rejects(async () => await editor.apply([{ type: 'set-duration', noteIds: ['a'], duration: duration('whole') }], 0), /comment|processing|annotation/u);
    assert.deepEqual(editor.snapshot(), initial); assert.equal(editor.canUndo, false);
  }
  const movable = score([attributes() + note('a', '4').replace('<voice>', '<tie type="start"/><voice>'), note('b', '4', '<notations><slur type="stop"><!--retain-endpoint--></slur></notations>').replace('<voice>', '<tie type="stop"/><voice>')]);
  const result = (await (await createScoreEditor(movable)).apply([{ type: 'set-duration', noteIds: ['a'], duration: duration('whole') }], 0)).document;
  assert.ok(result.xml.includes('<!--retain-endpoint-->')); assert.ok(!timeline(result).notes.some(note => note.id === 'b'));
});


test('inherited divisions protect a direction offset before a leading score-time declaration', async () => {
  const initial = score([attributes(2) + note('a', '2') + rest('r', '6'), '<direction><direction-type><words>before</words></direction-type><offset>1</offset></direction><attributes><divisions>8</divisions></attributes>' + note('b', '8')]);
  const result = (await (await createScoreEditor(initial)).apply([{ type: 'split-event', noteId: 'a', offset: '1/4' }], 0)).document;
  assert.deepEqual(timeline(result).directions, [4.5]);
  assert.equal(timeline(result).notes.find(note => note.id === 'b')!.duration, 1);
});

test('missing staff input is rejected before XML mutation, including a virtual tail position', async () => {
  const initial = score([attributes() + rest('r', '4')]);
  for (const measureIndex of [0, 1]) {
    const command = { type: 'insert-event' as const, position: { partId: 'P1', measureIndex, offset: '0', voice: '2', staff: 99 }, duration: duration('quarter'), content: { kind: 'chord' as const, notes: [{ kind: 'pitched' as const, pitch: { step: 'C' as const, octave: 4 } }] } };
    const parsed = parseMusicXml(initial.xml), before = serializeMusicXml(parsed);
    assert.throws(() => applyRhythmEdit(parsed, command), /staff.*exists/u);
    assert.equal(serializeMusicXml(parsed), before);
    const editor = await createScoreEditor(initial);
    await assert.rejects(async () => await editor.apply([command], 0), /staff.*exists/u);
    assert.deepEqual(editor.snapshot(), initial); assert.equal(editor.canUndo, false);
  }
});

test('grand-staff input uses an existing second staff and inherits the declaration into later measures', async () => {
  const initial = score([attributes().replace('</attributes>', '<staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>') + rest('r', '4'), rest('r2', '4')]);
  const indexed = indexMusicXml(parseMusicXml(initial.xml));
  assert.equal(contextAt(indexed.measures[1]!, new Fraction(0), 2).staffCount, 2);
  const editor = await createScoreEditor(initial), result = (await editor.apply([{ type: 'insert-event', position: { partId: 'P1', measureIndex: 1, offset: '1', voice: '2', staff: 2 }, duration: duration('quarter'), content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'C', octave: 4 } }] } }], 0)).document;
  assert.deepEqual(voices(result, '2'), [[4, 1, true], [5, 1, false], [6, 2, true]]);
  assert.ok(inspectScoreDocument(result).notes.filter(note => note.voice === '2').every(note => note.staff === 2));
  assert.deepEqual(voices(result), [[0, 4, true], [4, 4, true]]);
});

test('staff-count changes follow score time across backup and fill silence only while the target staff exists', async () => {
  const initial = score([attributes() + '<forward><duration>2</duration></forward><attributes><staves>2</staves></attributes><forward><duration>2</duration></forward><backup><duration>4</duration></backup><attributes><staves>1</staves></attributes>' + rest('r', '4'), rest('r2', '4')]);
  const indexed = indexMusicXml(parseMusicXml(initial.xml));
  assert.deepEqual([0, 1, 2, 3].map(at => contextAt(indexed.measures[0]!, new Fraction(at), 2).staffCount), [1, 1, 2, 2]);
  assert.equal(contextAt(indexed.measures[1]!, new Fraction(0), 2).staffCount, 2);
  const editor = await createScoreEditor(initial);
  const command = { type: 'insert-event' as const, position: { partId: 'P1', measureIndex: 0, offset: '0', voice: '2', staff: 2 }, duration: duration('quarter'), content: { kind: 'chord' as const, notes: [{ kind: 'pitched' as const, pitch: { step: 'C' as const, octave: 4 } }] } };
  await assert.rejects(async () => await editor.apply([command], 0), /staff.*exists/u);
  const result = (await editor.apply([{ ...command, position: { ...command.position, offset: '2' } }], 0)).document;
  assert.deepEqual(voices(result, '2'), [[2, 1, false], [3, 1, true]]);
  assert.deepEqual(voices(result), [[0, 4, true], [4, 4, true]]);
});

test('staff admission checks interior and next-measure contexts using a half-open event interval', async () => {
  const initial = score([attributes().replace('</attributes>', '<staves>2</staves></attributes>') + '<forward><duration>1</duration></forward><attributes><staves>1</staves></attributes><forward><duration>3</duration></forward><backup><duration>4</duration></backup>' + rest('r', '4')]);
  const command = { type: 'insert-event' as const, position: { partId: 'P1', measureIndex: 0, offset: '0', voice: '2', staff: 2 }, duration: duration('half'), content: { kind: 'chord' as const, notes: [{ kind: 'pitched' as const, pitch: { step: 'C' as const, octave: 4 } }] } };
  const parsed = parseMusicXml(initial.xml), before = serializeMusicXml(parsed);
  assert.throws(() => applyRhythmEdit(parsed, command), /staff.*exists/u); assert.equal(serializeMusicXml(parsed), before);
  const result = (await (await createScoreEditor(initial)).apply([{ ...command, duration: duration('quarter') }], 0)).document;
  assert.deepEqual(voices(result, '2'), [[0, 1, false]]);
  const crossBar = score([attributes().replace('</attributes>', '<staves>2</staves></attributes>') + rest('r', '4'), '<attributes><staves>1</staves></attributes>' + rest('r2', '4')]);
  const editor = await createScoreEditor(crossBar);
  await assert.rejects(async () => await editor.apply([{ ...command, position: { ...command.position, offset: '3' } }], 0), /staff.*exists/u);
  assert.deepEqual(editor.snapshot(), crossBar);
  const extension = score([attributes().replace('</attributes>', '<staves>2</staves></attributes>') + note('a', '1', '<staff>2</staff>') + '<attributes><staves>1</staves></attributes>' + rest('r', '3')]);
  const extensionEditor = await createScoreEditor(extension);
  await assert.rejects(async () => await extensionEditor.apply([{ type: 'set-duration', noteIds: ['a'], duration: duration('half') }], 0), /staff.*exists/u);
  assert.deepEqual(extensionEditor.snapshot(), extension);
});


test('staff-count admission preserves unrelated imported staff references and zero-staff declarations', async () => {
  const initial = score([attributes() + note('legacy', '1', '<staff>99</staff><x:keep>original</x:keep>') + rest('r', '3')]);
  const before = parseMusicXml(initial.xml).getElementById('legacy')!.toString();
  const result = (await (await createScoreEditor(initial)).apply([{ type: 'insert-event', position: { partId: 'P1', measureIndex: 0, offset: '0', voice: '2', staff: 1 }, duration: duration('quarter'), content: { kind: 'rest' } }], 0)).document;
  assert.equal(parseMusicXml(result.xml).getElementById('legacy')!.toString(), before);
  const zero = score([attributes().replace('</attributes>', '<staves>0</staves></attributes>')]);
  const indexed = indexMusicXml(parseMusicXml(zero.xml));
  assert.equal(contextAt(indexed.measures[0]!, new Fraction(0), 1).staffCount, 0);
  const editor = await createScoreEditor(zero);
  await assert.rejects(async () => await editor.apply([{ type: 'insert-event', position: { partId: 'P1', measureIndex: 0, offset: '0', voice: '1', staff: 1 }, duration: duration('quarter'), content: { kind: 'rest' } }], 0), /staff.*exists/u);
  assert.deepEqual(editor.snapshot(), zero);
});

test('tail extension retains a zero-staff companion part without creating an invisible staff', async () => {
  const source = score([attributes() + note('a', '4')]);
  const xml = source.xml.replace('</part-list>', '<score-part id="P2"><part-name>Hidden</part-name></score-part></part-list>').replace('</score-partwise>', '<part id="P2"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>0</staves></attributes><forward><duration>4</duration></forward></measure></part></score-partwise>');
  const result = (await (await createScoreEditor({ ...source, xml })).apply([{ type: 'insert-event', position: { partId: 'P1', measureIndex: 1, offset: '0', voice: '1', staff: 1 }, duration: duration('quarter'), content: { kind: 'rest' } }], 0)).document;
  const companion = childElements(parseMusicXml(result.xml).documentElement!, 'part').find(part => part.getAttribute('id') === 'P2')!;
  const measures = childElements(companion, 'measure');
  assert.equal(measures.length, 2); assert.equal(childElements(measures[1]!, 'note').length, 0);
  assert.equal(Number(childText(child(measures[1]!, 'forward')!, 'duration')) / Number(childText(child(measures[1]!, 'attributes')!, 'divisions')), 4);
});

const changingCrossStaffTie = () => score([attributes().replace('</attributes>', '<staves>2</staves></attributes>') +
  note('cross-start', '1', '<staff>2</staff><notations><tied type="start"/></notations>').replace('<voice>', '<tie type="start"/><voice>') +
  '<attributes><staves>1</staves></attributes>' +
  note('cross-end', '1', '<staff>1</staff><notations><tied type="stop"/></notations>').replace('<voice>', '<tie type="stop"/><voice>') + rest('remaining', '2')]);

test('cross-staff ties retain each existing staff through an unchanged duration and a valid split', async () => {
  const initial = changingCrossStaffTie();
  const unchanged = (await (await createScoreEditor(initial)).apply([{ type: 'set-duration', noteIds: ['cross-end'], duration: duration('half') }], 0)).document;
  const pieces = (document: ScoreDocument) => { const actual = timeline(document); return actual.notes.filter(note => !note.rest).map(note => [note.at, note.duration, Number(childText(actual.xml.getElementById(note.id)!, 'staff') ?? '1')]); };
  assert.deepEqual(pieces(unchanged), [[0, 1, 2], [1, 1, 1]]);
  const editor = await createScoreEditor(initial), split = await editor.apply([{ type: 'split-event', noteId: 'cross-end', offset: '1/2' }], 0);
  assert.deepEqual(pieces(split.document), [[0, 0.5, 2], [0.5, 0.5, 2], [1, 1, 1]]);
  assert.ok(split.selection.includes('cross-start')); assert.ok(split.selection.includes('cross-end'));
  assert.equal((await editor.undo(1)).xml, initial.xml); assert.equal((await editor.redo(2)).xml, split.document.xml);
});

test('cross-staff rhythm edits reject a generated fragment on an expired template staff and roll back the batch', async () => {
  for (const edit of [
    { type: 'split-event' as const, noteId: 'cross-end', offset: '3/2' },
    { type: 'set-duration' as const, noteIds: ['cross-end'], duration: duration('half', 1) },
  ]) {
    const initial = changingCrossStaffTie(), editor = await createScoreEditor(initial);
    await assert.rejects(async () => await editor.apply([{ type: 'set-lyric', noteId: 'cross-start', verse: '1', text: 'discard' }, edit], 0), /staff.*exists/u);
    assert.deepEqual(editor.snapshot(), initial); assert.equal(editor.canUndo, false); assert.equal(editor.canRedo, false);
  }
});

test('splitting a sustain follows the appearance of the written segment containing the split', async () => {
  const first = note('head', '1').replace('id="head"', 'id="head" print-object="no" color="#224488"')
    .replace('<voice>', '<tie type="start"/><voice>');
  const last = note('last', '3').replace('id="last"', 'id="last" color="#884422"').replace('<voice>', '<tie type="stop"/><voice>');
  const editor = await createScoreEditor(score([attributes() + first + last]));
  const { document } = await editor.apply([{ type: 'split-event', noteId: 'last', offset: '2' }], 0);
  const pieces = [...indexMusicXml(parseMusicXml(document.xml)).notes.values()].filter(n => n.view.pitch);
  assert.deepEqual(pieces.map(n => [n.view.at, n.element.getAttribute('color'), n.element.getAttribute('print-object')]), [
    ['0', '#224488', 'no'], ['1', '#884422', null], ['2', '#884422', null],
  ]);
  const shortened = await editor.apply([{ type: 'set-duration', noteIds: ['head'], duration: duration('half') }], 1);
  assert.deepEqual(timeline(shortened.document).notes.filter(n => !n.rest).map(n => [n.at, n.duration]), [[0, 1], [1, 1]]);
  await assert.rejects(editor.apply([{ type: 'set-duration', noteIds: ['head'], duration: duration('quarter') }], 2), /attributes.*destination/);
  assert.deepEqual(editor.snapshot(), shortened.document);
});
