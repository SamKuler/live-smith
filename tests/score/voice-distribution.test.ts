import assert from 'node:assert/strict';
import test from 'node:test';
import { writeMidi } from 'midi-file';
import { importClipScore } from '../../src/score/clip-source.js';
import { parseScoreEdits } from '../../src/score/commands.js';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { indexMusicXml } from '../../src/score/index.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { importMidiScore } from '../../src/score/midi.js';
import { projectScoreNotes } from '../../src/score/note-performance.js';
import { exportScoreOwnerXml, importPortableScore } from '../../src/score/project.js';
import type { ScoreDocument } from '../../src/score/types.js';
import { bookmarkTarget } from '../../src/score/xml-bookmarks.js';
import { child, childText, parseMusicXml } from '../../src/score/xml.js';

const make = (body: string) => importScoreDocument(`<score-partwise version="4.0" xmlns:x="urn:test"><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>12</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>${body}</measure></part></score-partwise>`);
const note = (id: string, step: string, voice = '1', duration = 12, marks = '', staff = 1) =>
  `<note id="${id}"><pitch><step>${step}</step><octave>4</octave></pitch><duration>${duration}</duration><voice>${voice}</voice><staff>${staff}</staff>${marks}</note>`;
const chord = (xml: string) => xml.replace('<pitch>', '<chord/><pitch>');
const back = (duration: number) => `<backup><duration>${duration}</duration></backup>`;
const pad = (duration: number, voice = '') => `<forward><duration>${duration}</duration>${voice && '<voice>' + voice + '</voice>'}</forward>`;
const notes = (score: ScoreDocument) => inspectScoreDocument(score).notes;
const pitches = (score: ScoreDocument) => notes(score).filter(n => n.pitch);
const voices = (score: ScoreDocument) => Object.fromEntries(pitches(score).map(n => [n.id, n.voice]));
const playback = async (score: ScoreDocument) => (await projectScoreNotes(score)).notes
  .map(n => [n.pitch, n.start.toFraction(), n.end.toFraction(), n.velocity, n.releaseVelocity]).sort();

test('one head selects the complete new chord, pads each active voice and merges without empty voices', async () => {
  const editor = await createScoreEditor(createScoreDocument({ title: 'Trio', parts: [{ id: 'P', name: 'Piano', presetId: 'piano' }],
    measures: 1, meter: { beats: 4, beatType: 4 } }));
  const original = (await editor.apply([{ type: 'insert-event', position: { partId: 'P', measureIndex: 0, offset: '1', voice: '1', staff: 1 },
    duration: { value: 'quarter', dots: 0 }, content: { kind: 'chord', notes: (['C', 'G', 'E'] as const)
      .map(step => ({ kind: 'pitched', pitch: { step, octave: 4 } })) } }], 0)).document;
  const ids = pitches(original).sort((a, b) => b.midiPitch! - a.midiPitch!).map(n => n.id);
  const split = await editor.apply(parseScoreEdits([{ type: 'split-voices', noteIds: [ids[1]] }]), 1);
  assert.deepEqual(split.selection, ids);
  assert.deepEqual(split.cursor, { partId: 'P', measureIndex: 0, offset: '1', voice: '1', staff: 1 });
  assert.ok(pitches(split.document).every(n => !n.chord));
  for (const [i, id] of ids.entries()) {
    const lane = notes(split.document).filter(n => n.staff === 1 && n.voice === String(i + 1)).sort((a, b) => Number(a.at) - Number(b.at));
    assert.deepEqual(lane.map(n => [n.kind, n.at, n.duration]), [['rest', '0', '1'], ['pitched', '1', '1'], ['rest', '2', '2']]);
    assert.equal(lane[1]!.id, id);
  }
  const merged = await editor.apply([{ type: 'merge-voices', noteIds: split.selection! }], 2);
  assert.deepEqual(notes(merged.document).sort((a, b) => a.id.localeCompare(b.id)), notes(original).sort((a, b) => a.id.localeCompare(b.id)));
  assert.deepEqual(await exportScoreMidi(merged.document), await exportScoreMidi(original));
  assert.deepEqual(await editor.undo(3), { ...split.document, revision: 4 });
  assert.deepEqual(await editor.redo(4), { ...merged.document, revision: 5 });
});

test('successive attacks on both staves rank independently, retaining ties, words, lyrics, payload and exact performance', async () => {
  const tied = (id: string, type: string) => note(id, 'C', '1', 12, `<notations><tied type="${type}"/></notations>`)
    .replace('<voice>', `<tie type="${type}"/><voice>`);
  const original = make('<direction id="words"><direction-type><words>dolce</words></direction-type><staff>1</staff></direction>' +
    note('a', 'D', '1', 36) + tied('b', 'start') +
    chord(note('c', 'A', '1', 12, '<lyric id="word"><text>La</text></lyric><x:engrave>hold</x:engrave>')
      .replace('<note ', '<note dynamics="77" attack="1" release="-2" end-dynamics="44" ')) +
    back(48) + note('d', 'G', '4', 48, '', 2) + chord(note('e', 'B', '4', 48, '', 2)) +
    '</measure><measure number="2">' + tied('f', 'stop') + chord(note('g', 'F')) + note('h', 'E', '1', 36) + chord(note('i', 'D', '1', 36)));
  const editor = await createScoreEditor(original);
  const result = await editor.apply([{ type: 'split-voices', noteIds: ['i', 'c', 'e', 'f'], voices: ['lead', 'bass'] }], 0);
  assert.deepEqual(voices(result.document), { a: '1', b: 'bass', c: 'lead', d: 'bass', e: 'lead', f: 'bass', g: 'lead', h: 'lead', i: 'bass' });
  assert.deepEqual(await exportScoreMidi(result.document), await exportScoreMidi(original));
  const xml = parseMusicXml(result.document.xml), before = parseMusicXml(original.xml);
  assert.equal(xml.getElementById('word')!.parentElement!.getAttribute('id'), 'c');
  assert.equal(xml.getElementById('words')!.toString(), before.getElementById('words')!.toString());
  assert.equal(xml.getElementById('c')!.getElementsByTagNameNS('urn:test', 'engrave')[0]!.textContent, 'hold');
  const merged = await editor.apply([{ type: 'merge-voices', noteIds: result.selection!, voice: 'melody' }], 1);
  assert.deepEqual(pitches(merged.document).map(n => [n.id, n.at, n.duration, n.staff, n.chord]),
    pitches(original).map(n => [n.id, n.at, n.duration, n.staff, n.chord]));
  assert.deepEqual(await playback(merged.document), await playback(original));
});

test('merge chooses the longest carrier and retains note-local playback through changed divisions and bookmarks', async () => {
  const original = make(note('a', 'G', 'top', 6).replace('<note ', '<note attack="1" release="-1" dynamics="83" ') +
    note('b', 'A', 'top', 6) + back(12) + '<attributes><divisions>9</divisions></attributes>' +
    '<bookmark id="anchor" element="pitch"/>' + note('c', 'C', 'low', 9).replace('<note ', '<note release="-1" end-dynamics="42" ') +
    '</measure><measure number="2">' + note('next', 'G', '1', 9));
  const editor = await createScoreEditor(original);
  await assert.rejects(editor.apply([{ type: 'merge-voices', noteIds: ['a', 'b', 'c'] }], 0), /overlapping attacks/);
  const merged = await editor.apply([{ type: 'merge-voices', noteIds: ['a', 'c'], voice: 'both' }], 0);
  const xml = parseMusicXml(merged.document.xml), index = indexMusicXml(xml);
  assert.equal(index.notes.get('a')!.chordLeaderId, 'c');
  assert.equal(index.notes.get('a')!.view.duration, '1/2');
  assert.equal(index.notes.get('next')!.view.duration, '1');
  assert.equal(bookmarkTarget(xml.getElementById('anchor')!), child(index.notes.get('c')!.element, 'pitch'));
  assert.deepEqual(await playback(merged.document), await playback(original));
});

test('plain destination rests and voiced forwards lose only covered beats', async () => {
  const original = make(pad(12) + note('low', 'C') + chord(note('mid', 'D')) + chord(note('high', 'G')) + pad(24) +
    back(48) + '<note id="r" print-object="no"><rest measure="yes"/><duration>48</duration><voice>2</voice></note>' +
    back(48) + pad(48, '3'));
  const editor = await createScoreEditor(original);
  const split = await editor.apply([{ type: 'split-voices', noteIds: notes(original).map(n => n.id) }], 0);
  const index = indexMusicXml(parseMusicXml(split.document.xml));
  const rests = index.view.notes.filter(n => n.voice === '2' && n.kind === 'rest');
  assert.deepEqual(rests.map(n => [n.at, n.duration]).sort(), [['0', '1'], ['2', '2']]);
  assert.ok(rests.every(n => index.notes.get(n.id)!.element.getAttribute('print-object') === 'no'));
  const forwards = index.measures[0]!.entries.filter(e => e.node.localName === 'forward' && childText(e.node, 'voice') === '3');
  assert.deepEqual(forwards.map(e => [e.before.toFraction(), e.after.toFraction()]), [['0', '1'], ['2', '4']]);
  assert.deepEqual(await playback(split.document), await playback(original));
});

for (const kind of ['midi', 'clip'] as const) test(`${kind} recordings retain source bindings, performance offsets and releases through portable split and merge`, async () => {
  const original = kind === 'clip' ? (await importClipScore([
    { pitch: 64, startTime: 0.04, duration: 0.97, velocity: 79, releaseVelocity: 34, probability: 0.78, velocityDeviation: 3 },
    { pitch: 67, startTime: 0.08, duration: 0.94, velocity: 92, releaseVelocity: 26 },
  ], { title: 'Take', grid: '1/16', sourceEndBeat: 4 })).document : (await importMidiScore(Uint8Array.from(writeMidi({
    header: { format: 0, ticksPerBeat: 480, numTracks: 1 },
    tracks: [[{ type: 'noteOn', deltaTime: 19, channel: 2, noteNumber: 64, velocity: 78 },
      { type: 'noteOn', deltaTime: 7, channel: 2, noteNumber: 67, velocity: 95 },
      { type: 'noteOff', deltaTime: 451, channel: 2, noteNumber: 67, velocity: 40 },
      { type: 'noteOff', deltaTime: 12, channel: 2, noteNumber: 64, velocity: 21 }, { type: 'endOfTrack', deltaTime: 1431 }]],
  })), { title: 'Take', grid: '1/16' })).document;
  const editor = await createScoreEditor(original), bytes = await exportScoreMidi(original);
  const split = await editor.apply([{ type: 'split-voices', noteIds: [pitches(original)[0]!.id] }], 0);
  const merged = await editor.apply([{ type: 'merge-voices', noteIds: split.selection! }], 1);
  assert.deepEqual(pitches(split.document).map(n => [n.midiPitch, n.voice, n.chord]).sort(), [[64, '2', false], [67, '1', false]]);
  assert.deepEqual(pitches(merged.document), pitches(original));
  for (const score of [split.document, merged.document]) {
    const reopened = importPortableScore(importScoreDocument(exportScoreOwnerXml(score)));
    assert.ok(reopened.version === 2);
    assert.deepEqual(reopened.bindings, original.bindings);
    assert.deepEqual(reopened.groups, original.groups);
    assert.deepEqual(await exportScoreMidi(reopened), bytes);
  }
});

test('incompatible destinations, divided ties, marks, and collisions leave revision and history intact', async () => {
  const duo = note('low', 'C') + chord(note('high', 'G'));
  const lyric = '<lyric number="1"><text>La</text></lyric>';
  const cases = [
    { body: duo + back(12) + note('busy', 'E', '2'), problem: /occupying/ },
    { body: duo.replace('<voice>', '<tie type="start"/><voice>') + note('tail', 'C').replace('<voice>', '<tie type="stop"/><voice>'), problem: /tie/ },
    { body: duo + back(12) + '<note id="r"><rest/><duration>12</duration><voice>2</voice><notations><fermata/></notations></note>', problem: /attached MusicXML/ },
    { body: duo + back(12) + '<note id="r"><rest/><duration>12</duration><voice>2</voice></note><x:ref ref="r"/>', problem: /attached MusicXML/ },
    { body: note('low', 'C', '1', 12, lyric) + back(12) + note('high', 'G', '2', 12, lyric), problem: /lyric verse/, merge: true },
  ];
  for (const { body, problem, merge } of cases) {
    const original = make(body), editor = await createScoreEditor(original);
    await assert.rejects(editor.apply([{ type: merge ? 'merge-voices' : 'split-voices', noteIds: ['low', 'high'] }], 0), problem);
    assert.deepEqual(editor.snapshot(), original);
    assert.equal(editor.canUndo, false);
  }
});

test('a direction follows its own attack across voices while referenced rests survive on the vacated lane', async () => {
  const original = make(pad(12) + note('late', 'B', 'right') + back(24) +
    '<direction id="solo"><direction-type><words>Solo</words></direction-type><voice>left</voice><staff>1</staff></direction>' +
    note('early', 'D', 'left') + '<note id="pause"><rest/><duration>12</duration><voice>left</voice></note><x:cue ref="pause"/>');
  const editor = await createScoreEditor(original);
  const merged = await editor.apply([{ type: 'merge-voices', noteIds: ['late', 'early'], voice: 'solo' }], 0);
  const xml = parseMusicXml(merged.document.xml);
  assert.equal(merged.cursor!.offset, '0');
  assert.equal(childText(xml.getElementById('solo')!, 'voice'), 'solo');
  assert.deepEqual(voices(merged.document), { early: 'solo', late: 'solo' });
  assert.equal(childText(xml.getElementById('pause')!, 'voice'), 'left');
  assert.deepEqual(await playback(merged.document), await playback(original));
});

test('rank assignment requires enough labels and applying an existing assignment preserves revision and undo', async () => {
  const original = make(note('c', 'C') + chord(note('e', 'E')) + chord(note('g', 'G')));
  const editor = await createScoreEditor(original);
  await assert.rejects(editor.apply([{ type: 'split-voices', noteIds: ['c'], voices: ['A', 'B'] }], 0), /distinct voice/);
  const split = await editor.apply([{ type: 'split-voices', noteIds: ['g'] }], 0);
  const unchanged = await editor.apply([{ type: 'split-voices', noteIds: split.selection! }], 1);
  assert.deepEqual(unchanged.document, split.document);
  assert.deepEqual(await editor.undo(1), { ...original, revision: 2 });
});

test('rest padding starts and stops at staff count changes even inside gaps', async () => {
  const duo = note('lo', 'C', '3', 12, '', 2) + chord(note('hi', 'G', '3', 12, '', 2));
  const staves = (count: number) => `<attributes><staves>${count}</staves></attributes>`;
  for (const body of [duo + pad(12) + staves(1) + pad(24), staves(1) + pad(24) + staves(2) + pad(12) + duo]) {
    const original = make(body), editor = await createScoreEditor(original);
    const split = await editor.apply([{ type: 'split-voices', noteIds: ['lo'] }], 0);
    const rests = notes(split.document).filter(n => n.kind === 'rest' && n.staff === 2);
    const at = pitches(original)[0]!.at === '0' ? '1' : '2';
    assert.deepEqual(rests.map(n => [n.voice, n.at, n.duration]).sort(), [['1', at, '1'], ['2', at, '1']]);
    assert.equal(inspectScoreDocument(split.document).parts[0]!.measures[0]!.duration, '4');
    assert.deepEqual(await exportScoreMidi(split.document), await exportScoreMidi(original));
  }
});

const grace = (id: string, voice: string, cue = true) =>
  `<note id="${id}"><grace slash="yes"/>${cue ? '<cue/>' : ''}<pitch><step>A</step><octave>3</octave></pitch><voice>${voice}</voice><type>eighth</type><staff>1</staff></note>`;
const graceOwners = (document: ScoreDocument) => inspectScoreDocument(document).annotations
  .filter(v => v.kind === 'grace').map(v => [v.graceNoteId, v.noteId, v.editableFields]);

for (const alternate of [true, false]) test(`written grace principal survives split and merge on ${alternate ? 'alternate' : 'cue'} notation`, async () => {
  const setup = alternate ? '<attributes><staff-details number="1"><staff-type>alternate</staff-type></staff-details></attributes>' : '';
  const original = make(setup + grace('ornament', '1', !alternate) + note('c', 'C') + chord(note('g', 'G')));
  const editor = await createScoreEditor(original);
  const split = await editor.apply([{ type: 'split-voices', noteIds: ['g'] }], 0);
  assert.deepEqual(graceOwners(split.document), [['ornament', 'c', ['noteId', 'pitch', 'style']]]);
  assert.equal(voices(split.document).ornament, '2');
  const merged = await editor.apply([{ type: 'merge-voices', noteIds: split.selection!, voice: 'joined' }], 1);
  assert.deepEqual(graceOwners(merged.document), graceOwners(original));
  assert.equal(voices(merged.document).ornament, 'joined');
});

test('a merged chord can keep a later written grace principal but rejects two distinct principals', async () => {
  const body = note('a', 'G') + back(12) + grace('ornament', '2') + note('b', 'C', '2');
  const original = make(body), editor = await createScoreEditor(original);
  const command = { type: 'merge-voices' as const, noteIds: ['a', 'b'], voice: 'merged' };
  const merged = await editor.apply([command], 0);
  assert.deepEqual(graceOwners(merged.document), graceOwners(original));
  assert.equal(voices(merged.document).ornament, 'merged');
  const pair = make(grace('other', '1') + body), other = await createScoreEditor(pair);
  await assert.rejects(other.apply([command], 0), /grace principal/);
  assert.deepEqual(other.snapshot(), pair);
  assert.equal(other.canUndo, false);
});

test('manual flags on the second voice remain engraved on merged stems and on each resulting split stem', async () => {
  const { prepareScoreEngraving } = await import('../../src/ui/client/score/binding.js');
  const marks = (document: ScoreDocument) => [...prepareScoreEngraving(document.xml).beamMarks.values()];
  const original = make(note('g', 'G', '1', 6) + note('f', 'F', '1', 6) + back(12) +
    note('c', 'C', '2', 6) + note('d', 'D', '2', 6));
  const editor = await createScoreEditor(original);
  const flagged = await editor.apply([{ type: 'set-beaming', noteIds: ['c', 'd'], change: { kind: 'split-primary', beforeNoteId: 'd' } }], 0);
  assert.deepEqual(marks(flagged.document), ['flag', 'flag']);
  const merge = { type: 'merge-voices' as const, noteIds: ['g', 'c', 'f', 'd'] };
  const merged = await editor.apply([merge], 1);
  assert.deepEqual(marks(merged.document), ['flag', 'flag']);
  const split = await editor.apply([{ type: 'split-voices', noteIds: merged.selection! }], 2);
  assert.deepEqual(marks(split.document), ['flag', 'flag', 'flag', 'flag']);
  const conflicting = await editor.apply([{ type: 'set-beaming', noteIds: ['g', 'f'], change: { kind: 'group' } }], 3);
  await assert.rejects(editor.apply([merge], 4), /beam/);
  assert.deepEqual(editor.snapshot(), conflicting.document);
});
