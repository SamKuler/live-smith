import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser } from '@xmldom/xmldom';
import { hasUnsupportedNotePlay, readNotePlayback, resolveNotePlayback, unreadableNotePlaybackFields, writeNotePlayback } from '../../src/score/note-playback.js';
import { parseScoreEdits } from '../../src/score/commands.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { parseMidiPerformance, performanceNotes } from '../../src/score/midi-performance.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { appendScoreSource } from '../../src/score/project.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { bookmarkTarget } from '../../src/score/xml-bookmarks.js';
import { child, childElements, parseMusicXml } from '../../src/score/xml.js';

const note = (contents: string) => new DOMParser().parseFromString(contents, 'application/xml').documentElement!;
const other = (type: string, value: string) => `<other-play type="live-smith-${type}">${value}</other-play>`;

test('reads explicit defaults ahead of captured values and clears only selected author fields', () => {
  const node = note('<note id="n"><listen/></note>');
  const captured = { muted: true, probability: 0.4, velocityDeviation: -2.25 };
  assert.deepEqual(resolveNotePlayback(node, captured), captured);
  writeNotePlayback(node, { muted: false, probability: 1, velocityDeviation: 0 });
  assert.deepEqual(readNotePlayback(node), { muted: false, probability: 1, velocityDeviation: 0 });
  assert.deepEqual(childElements(node).map(element => element.localName), ['play', 'listen']);
  assert.equal(hasUnsupportedNotePlay(node), false);
  writeNotePlayback(node, { probability: null, velocityDeviation: -32.125 });
  assert.deepEqual(resolveNotePlayback(node, captured), { muted: false, probability: 0.4, velocityDeviation: -32.125 });
  writeNotePlayback(node, { muted: null, velocityDeviation: null });
  assert.equal(child(node, 'play'), undefined);
  assert.equal(node.getAttribute('id'), 'n');
});

test('requires exact field names and complete finite numbers or booleans in the note namespace', () => {
  const node = note(`<n:note xmlns:n="urn:score" xmlns:x="urn:vendor">
    <x:play><x:other-play type="live-smith-muted">true</x:other-play></x:play>
    <n:play><n:other-play type="live-smith-probability">1e-7</n:other-play>
    <n:other-play type="live-smith-muted">True</n:other-play>
    <n:other-play type="live-smith-velocity-deviation">-3.25junk</n:other-play>
    <n:other-play type="live-smith-Muted">true</n:other-play></n:play>
  </n:note>`);
  assert.deepEqual(readNotePlayback(node), { probability: 1e-7 });
  assert.equal(hasUnsupportedNotePlay(node), true);
  for (const value of ['', ' ', '0x1', 'Infinity', '1.01', '-0.1', 'NaN']) {
    const malformed = note(`<note><play>${other('probability', value)}</play></note>`);
    assert.deepEqual(readNotePlayback(malformed), {});
    assert.equal(hasUnsupportedNotePlay(malformed), true);
    assert.deepEqual([...unreadableNotePlaybackFields(malformed)], ['probability']);
    assert.throws(() => resolveNotePlayback(malformed, { probability: 0.5 }), { code: 'unsupported-musicxml' });
  }
  const duplicate = note(`<note><play>${other('muted', 'false')}${other('muted', 'true')}</play></note>`);
  assert.deepEqual([...unreadableNotePlaybackFields(duplicate)], ['muted']);
  assert.throws(() => resolveNotePlayback(duplicate), { code: 'unsupported-musicxml' });
  assert.throws(() => writeNotePlayback(node, { probability: NaN }), { code: 'invalid-edit' });
  assert.deepEqual(readNotePlayback(node), { probability: 1e-7 });
});

test('retains foreign playback markup and its addresses and respects instrument-scoped play', () => {
  const node = note(`<note xmlns:x="urn:vendor"><play x:href="https://example.org/technique"><!--authored-->
    <mute>harmon</mute><other-play type="vendor-bend" xml:id="bend">bend</other-play><x:other-play type="live-smith-muted">true</x:other-play>
  </play></note>`);
  const play = child(node, 'play')!, original = play.toString();
  writeNotePlayback(node, { velocityDeviation: -3.25 });
  assert.deepEqual(readNotePlayback(node), { velocityDeviation: -3.25 });
  assert.equal(hasUnsupportedNotePlay(node), true);
  writeNotePlayback(node, { velocityDeviation: null });
  assert.equal(play.toString(), original);
  const scoped = note(`<note><play id="I1">${other('muted', 'true')}<ipa>z</ipa></play></note>`);
  const scopedXml = scoped.toString();
  assert.deepEqual(readNotePlayback(scoped), {});
  assert.deepEqual([...unreadableNotePlaybackFields(scoped)], ['muted']);
  assert.throws(() => resolveNotePlayback(scoped), { code: 'unsupported-musicxml' });
  assert.throws(() => writeNotePlayback(scoped, { probability: 0 }), { code: 'unsupported-musicxml' });
  writeNotePlayback(scoped, { muted: null });
  assert.equal(scoped.toString(), scopedXml);
});

const chordHead = (id: string, pitch = 'C', duration = 1, content = '', playback = '') =>
  `<note id="${id}"><pitch><step>${pitch}</step><octave>4</octave></pitch><duration>${duration}</duration>${content}<voice>1</voice>${playback}</note>`;
const measure = (number: number, body: string) => `<measure number="${number}">${body}</measure>`;
const attributes = '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>';
const score = (music: string) => importScoreDocument(
  '<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P">' + music + '</part></score-partwise>'
);
const play = (...fields: string[]) => `<play>${fields.join('')}</play>`;
const position = (measureIndex: number, offset: string, voice = '1') => ({ partId: 'P', measureIndex, offset, voice, staff: 1 });
const authored = (xml: string, id: string) => readNotePlayback(parseMusicXml(xml).getElementById(id)!);

test('public playback fields edit one complete sustain, preserve identity and survive undo and redo', async () => {
  const original = score(measure(1, attributes + '<forward><duration>3</duration></forward>' +
    chordHead('head', 'C', 1, '<tie type="start"/>', play(other('probability', '0.4')))) +
    measure(2, chordHead('tail', 'C', 1, '<tie type="stop"/>') + chordHead('independent', 'D')));
  const editor = await createScoreEditor(original);
  const before = inspectScoreDocument(original).notes;
  for (const bad of [{}, { probability: 2 }, { muted: 'false' }, { velocityDeviation: -128 }]) {
    assert.throws(() => parseScoreEdits([{ type: 'set-note-playback', noteId: 'head', ...bad }]), { code: 'invalid-edit' });
  }
  const edits = parseScoreEdits([
    { type: 'set-note-playback', noteId: 'tail', muted: false, velocityDeviation: -1.25 },
    { type: 'set-note-playback', noteId: 'head', probability: 0 },
  ]);
  const changed = (await editor.apply(edits, 0)).document;
  assert.deepEqual(inspectScoreDocument(changed).notes, before);
  assert.deepEqual(authored(changed.xml, 'head'), { muted: false, probability: 0, velocityDeviation: -1.25 });
  assert.deepEqual(authored(changed.xml, 'tail'), authored(changed.xml, 'head'));
  assert.deepEqual(authored(changed.xml, 'independent'), {});
  await assert.rejects(editor.apply([
    { type: 'set-note-playback', noteId: 'head', probability: 1 },
    { type: 'set-note-playback', noteId: 'tail', probability: 0 },
  ], 1), { code: 'invalid-edit' });
  assert.equal(editor.snapshot().xml, changed.xml);
  assert.equal((await editor.undo(1)).xml, original.xml);
  assert.equal((await editor.redo(2)).xml, changed.xml);
});

test('retiming copies the written segment value and preserves that value when shortening', async () => {
  const source = score(measure(1, attributes + '<forward><duration>3</duration></forward>' +
    chordHead('head', 'C', 1, '<tie type="start"/>', play(other('probability', '0.2')))) +
    measure(2, chordHead('tail', 'C', 1, '<tie type="stop"/>', play(other('probability', '0.8')))));
  const editor = await createScoreEditor(source);
  const extended = (await editor.apply([
    { type: 'set-duration', noteIds: ['tail'], duration: { value: 'whole', dots: 1 } },
  ], 0)).document;
  const retained = inspectScoreDocument(extended).notes.filter(entry => entry.kind !== 'rest');
  assert.deepEqual(retained.map(entry => [entry.id === 'head' ? 'head' : entry.id === 'tail' ? 'tail' : 'new', entry.at, entry.duration]),
    [['head', '3', '1'], ['tail', '4', '1'], ['new', '5', '4']]);
  assert.deepEqual(retained.map(entry => authored(extended.xml, entry.id).probability), [0.2, 0.8, 0.8]);
  const shortened = (await editor.apply([
    { type: 'set-duration', noteIds: ['tail'], duration: { value: 'half', dots: 0 } },
  ], 1)).document;
  assert.deepEqual(inspectScoreDocument(shortened).notes.filter(entry => entry.kind !== 'rest').map(entry => [entry.id, entry.at, entry.duration]),
    [['head', '3', '1'], ['tail', '4', '1']]);
  assert.deepEqual(authored(shortened.xml, 'tail'), { probability: 0.8 });
  const moved = (await editor.apply([{
    type: 'transform-events', mode: 'move', noteIds: ['head'], anchorNoteId: 'head', target: { partId: 'P', measureIndex: 0, offset: '2' },
  }], 2)).document;
  assert.deepEqual(inspectScoreDocument(moved).notes.filter(entry => entry.kind === 'pitched').map(entry => [entry.id, entry.at, entry.duration, authored(moved.xml, entry.id).probability]),
    [['head', '2', '1', 0.2], ['tail', '3', '1', 0.8]]);
  const attackOnly = (await editor.apply([
    { type: 'set-duration', noteIds: ['tail'], duration: { value: 'quarter', dots: 0 } },
  ], 3)).document;
  assert.deepEqual(inspectScoreDocument(attackOnly).notes.filter(entry => entry.kind === 'pitched').map(entry => [entry.id, entry.at, entry.duration]),
    [['head', '2', '1']]);
  assert.deepEqual(authored(attackOnly.xml, 'head'), { probability: 0.2 });
});

test('removing a tied attack merges equal playback values and carries its protected MusicXML', async () => {
  const fixture = (tailValue: string) => score(
    measure(1, attributes + chordHead('before', 'D', 3) +
      chordHead('head', 'C', 1, '<tie type="start"/>',
        '<play xml:id="expression"><!-- technique --><ipa>z</ipa>' + other('probability', '0.25') + '</play>')) +
      measure(2, chordHead('tail', 'C', 2, '<tie type="stop"/>',
        play(other('probability', tailValue), other('muted', 'false'))))
  );
  const remove = [{ type: 'remove-time' as const, position: position(0, '3'), durationBeats: '1', scope: 'voice' as const }];
  const editor = await createScoreEditor(fixture('.25'));
  const { document } = await editor.apply(remove, 0);
  const xml = parseMusicXml(document.xml);
  const tail = xml.getElementById('tail')!;
  assert.equal(xml.getElementById('head'), null);
  const written = inspectScoreDocument(document).notes.filter(note => note.kind === 'pitched');
  assert.deepEqual(written.slice(0, 2).map(note => [note.id, note.at, note.duration]), [['before', '0', '3'], ['tail', '3', '1']]);
  assert.deepEqual(written.slice(2).map(note => [note.at, note.duration, note.midiPitch]), [['4', '1', 60]]);
  const retained = child(tail, 'play')!;
  assert.equal(retained.getAttribute('xml:id'), 'expression');
  assert.equal(child(retained, 'ipa')?.textContent, 'z');
  assert.equal(Array.from(retained.childNodes).find(node => node.nodeType === 8)?.nodeValue, ' technique ');
  assert.equal(childElements(retained, 'other-play').length, 2);
  assert.deepEqual(readNotePlayback(tail), { muted: false, probability: 0.25 });

  const incompatible = fixture('.5'), rejected = await createScoreEditor(incompatible);
  await assert.rejects(rejected.apply(remove, 0), /P.*measure 1/i);
  assert.deepEqual(rejected.snapshot(), incompatible);
});

test('overwriting an attack retains its separate tail value and leaves new heads and reused rests independent', async () => {
  const editor = await createScoreEditor(score(measure(1, attributes + chordHead('head', 'C', 4, '',
    play(other('velocity-deviation', '-0.125'))))));
  const entered = await editor.apply([{
    type: 'insert-event', placement: 'overwrite', position: position(0,'0'), duration: { value: 'quarter', dots: 0 },
    content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'E', octave: 4 } }] },
  }], 0);
  const [replacement, ...tails] = inspectScoreDocument(entered.document).notes.filter(note => note.kind === 'pitched');
  assert.ok(replacement && tails.length);
  assert.deepEqual([replacement.at, replacement.duration, replacement.midiPitch], ['0', '1', 64]);
  assert.deepEqual(authored(entered.document.xml, replacement.id), {});
  assert.deepEqual(tails.map(tail => [tail.at, tail.duration, tail.midiPitch, authored(entered.document.xml, tail.id).velocityDeviation]),
    [['1', '1', 60, -0.125], ['2', '2', 60, -0.125]]);
  const wiped = (await editor.apply([{ type: 'delete-note', noteId: tails[0]!.id }], 1)).document;
  const reused = parseMusicXml(wiped.xml).getElementById(tails[0]!.id)!;
  assert.ok(child(reused, 'rest'));
  assert.equal(child(reused, 'play'), undefined);
});

test('Clip clipboard material retains captured inheritance beside explicit author defaults in a new voice', async () => {
  const captured = await importClipScore([{ pitch: 60, startTime: 0, duration: 1, muted: true, probability: 0.4, velocityDeviation: -1.25 }],
    { title: 'Clip', sourceEndBeat: 4 });
  const original = captured.document, [sourceId] = original.bindings.map(binding => binding.noteId);
  const source = await createScoreEditor(original);
  const edited = (await source.apply([{ type: 'set-note-playback', noteId: sourceId!, muted: false, probability: 1 }], 0)).document;
  assert.deepEqual(edited.groups, original.groups);
  assert.deepEqual(edited.bindings, original.bindings);
  const clipboard = source.prepareClipboard([sourceId!], sourceId!, 1);
  const destination = await createScoreEditor(score(measure(1, attributes + chordHead('unrelated', 'E', 4))));
  const result = await destination.pasteClipboard(clipboard.text, position(0, '1', '2'), undefined, 0);
  const moved = inspectScoreDocument(result.document).notes.find(note => note.id === result.selection[0])!;
  assert.notEqual(moved.id, sourceId);
  assert.deepEqual([moved.at, moved.duration, moved.voice], ['1', '1', '2']);
  const clip = result.document.groups.find(group => group.kind === 'clip')!;
  assert.deepEqual(clip.sources.map(({ muted, probability, velocityDeviation }) => [muted, probability, velocityDeviation]), [[true, 0.4, -1.25]]);
  assert.deepEqual(authored(result.document.xml, moved.id), { muted: false, probability: 1 });
  const cleared = (await destination.apply([{ type: 'set-note-playback', noteId: moved.id, muted: null, probability: null }], 1)).document;
  assert.deepEqual(cleared.groups, result.document.groups);
  assert.deepEqual(authored(cleared.xml, moved.id), {});
  assert.deepEqual(resolveNotePlayback(parseMusicXml(cleared.xml).getElementById(moved.id)!, clip.sources[0]), {
    muted: true, probability: 0.4, velocityDeviation: -1.25,
  });
});

test('repeated project aliases share a field claim while independent fields merge on the native note', async () => {
  const leaf = score(measure(1, attributes + chordHead('note', 'C', 4)));
  const project = appendScoreSource(leaf, leaf);
  const occurrence = project.occurrences[0]!;
  project.occurrences = [occurrence, { ...occurrence, id: 'again' }];
  const editor = await createScoreOwnerEditor(project);
  const ids = inspectScoreDocument(editor.documentView()).notes.map(note => note.id);
  assert.equal(ids.length, 2);
  const commands = (secondProbability: number) => parseScoreEdits([
    { type: 'set-note-playback', noteId: ids[0], probability: 0, muted: false },
    { type: 'set-note-playback', noteId: ids[1], probability: secondProbability, velocityDeviation: 1.25 },
  ]);
  await assert.rejects(editor.apply(commands(1), 0), /same source item/);
  assert.deepEqual(editor.snapshot(), project);
  const result = await editor.apply(commands(0), 0);
  assert.equal(result.document.version, 3);
  if (result.document.version !== 3) return;
  const xml = parseMusicXml(result.document.sources[0]!.document.xml), played = xml.getElementById('note')!;
  assert.deepEqual(readNotePlayback(played), { muted: false, probability: 0, velocityDeviation: 1.25 });
  assert.equal(childElements(child(played, 'play')!, 'other-play').length, 3);
  assert.deepEqual(result.selection, ids);
});

test('clearing playback maintains MusicXML bookmark positions and protects the live link target', async () => {
  const bookmark = '<bookmark id="probability-mark" element="other-play" position="2"/>';
  const original = score(measure(1, attributes + bookmark + chordHead('head','C',4,'',play(other('muted','true'),other('probability','0.25')))));
  const editor = await createScoreEditor(original);
  const { document } = await editor.apply([{ type: 'set-note-playback', noteId: 'head', muted: null }], 0);
  const xml = parseMusicXml(document.xml), mark = xml.getElementById('probability-mark')!;
  assert.equal(mark.getAttribute('position'), '1');
  assert.equal(bookmarkTarget(mark)?.getAttribute('type'), 'live-smith-probability');
  await assert.rejects(editor.apply([{ type: 'set-note-playback', noteId: 'head', probability: null }], 1), { code: 'unsupported-musicxml' });
  assert.deepEqual(editor.snapshot(), document);

  const link = '<link xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="https://example.org/instructions" element="play"/>';
  const withLink = score(measure(1, attributes + link + chordHead('head','C',4,'',play(other('muted','true')))));
  const linked = await createScoreEditor(withLink);
  await assert.rejects(linked.apply([{ type: 'set-note-playback', noteId: 'head', muted: null }], 0), { code: 'unsupported-musicxml' });
  assert.deepEqual(linked.snapshot(), withLink);
});

test('adding playback to an earlier note preserves an ancestor bookmark target', async () => {
  const original = score('<bookmark id="mark" element="other-play" position="1"/>' +
    measure(1, attributes + chordHead('head','C',2) + chordHead('tail','D',2,'',play(other('probability','0.25')))));
  const editor = await createScoreEditor(original);
  const { document } = await editor.apply([{ type: 'set-note-playback', noteId: 'head', probability: 0.5 }], 0);
  const xml = parseMusicXml(document.xml), mark = xml.getElementById('mark')!;
  assert.equal(mark.getAttribute('position'), '2');
  assert.equal(bookmarkTarget(mark)?.textContent, '0.25');
});

test('shortening a sustain protects the MusicXML marker on an ending playback instruction', async () => {
  const original = score(measure(1, attributes + '<forward><duration>3</duration></forward>' +
    chordHead('head','C',1,'<tie type="start"/>')) +
    measure(2, '<bookmark id="expression" element="other-play" position="1"/>' +
      chordHead('tail','C',1,'<tie type="stop"/>',play(other('probability','0.25')))));
  const editor = await createScoreEditor(original);
  await assert.rejects(editor.apply([{ type: 'set-duration', noteIds: ['tail'], duration: { value: 'quarter', dots: 0 } }], 0),
    { code: 'unsupported-musicxml' });
  assert.deepEqual(editor.snapshot(), original);
});

test('splitting a preceding note keeps links on the original playback instruction', async () => {
  const link = '<link xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="https://example.org/clip" element="other-play"/>';
  const ancestor = '<bookmark id="measure-expression" element="other-play" position="2"/>';
  const original = score(ancestor + measure(1, attributes + chordHead('a','C',2,'',play(other('probability','0.4'))) +
    link + chordHead('b','D',2,'',play(other('probability','0.8')))));
  const editor = await createScoreEditor(original);
  const { document } = await editor.apply([{ type: 'split-event', noteId: 'a', offset: '1' }], 0);
  const xml = parseMusicXml(document.xml), target = child(child(xml.getElementById('b')!,'play')!, 'other-play');
  assert.equal(bookmarkTarget(xml.getElementsByTagName('link')[0]!) === target, true);
  assert.equal(bookmarkTarget(xml.getElementById('measure-expression')!) === target, true);
  assert.equal(xml.getElementById('measure-expression')!.getAttribute('position'), '3');
});

test('deleting a note with an addressed playback instruction leaves the source and history intact', async () => {
  const original = score(measure(1, attributes + '<bookmark id="keep-expression" element="play"/>' +
    chordHead('a','C',2,'',play(other('probability','0.4'))) + chordHead('b','D',2)));
  const editor = await createScoreEditor(original);
  await assert.rejects(editor.apply([{ type: 'delete-note', noteId: 'a' }], 0), { code: 'unsupported-musicxml' });
  assert.deepEqual(editor.snapshot(), original);
  assert.equal(editor.canUndo, false);
});

test('MusicXML namespace declarations preserve playback semantics and survive clearing an author field', async () => {
  const original = score(measure(1, attributes + chordHead('a','C',4,'',
    '<play xmlns="" xmlns:vendor="urn:vendor"><other-play xmlns:local="urn:local" type="live-smith-muted">false</other-play></play>')));
  const editor = await createScoreEditor(original);
  function pitches(bytes: Uint8Array) {
    return performanceNotes(parseMidiPerformance(bytes)).map(n => n.pitch);
  }
  assert.deepEqual(pitches(await exportScoreMidi(original)), [60]);
  const { document } = await editor.apply([{ type: 'set-note-playback', noteId: 'a', muted: null }], 0);
  const node = parseMusicXml(document.xml).getElementById('a')!;
  assert.deepEqual(readNotePlayback(node), {});
  assert.equal(child(node, 'play')?.getAttribute('xmlns:vendor'), 'urn:vendor');
  assert.deepEqual(pitches(await exportScoreMidi(document)), [60]);
});

test('removing a tied attack moves its playback link with the retained XML marking', async () => {
  const marker = '<bookmark id="attack-expression" element="other-play"/>';
  const original = score(measure(1, attributes + chordHead('before','D',3) + marker +
    chordHead('attack','C',1,'<tie type="start"/>','<play xml:id="protected">' + other('probability','0.4') + '</play>')) +
    measure(2, chordHead('tail','C',2,'<tie type="stop"/>')));
  const editor = await createScoreEditor(original);
  const { document } = await editor.apply([{ type: 'remove-time', position: position(0, '3'), durationBeats: '1', scope: 'voice' }], 0);
  const xml = parseMusicXml(document.xml), tail = xml.getElementById('tail')!, bookmark = xml.getElementById('attack-expression')!;
  assert.equal(bookmarkTarget(bookmark)?.parentNode?.parentNode === tail, true);
  assert.deepEqual(readNotePlayback(tail), { probability: .4 });
  assert.equal(child(tail, 'play')?.getAttribute('xml:id'), 'protected');
});

test('editing a known value retains comments and attributes on the other-play element', () => {
  const node = note('<note><play><other-play type="live-smith-probability" xml:id="mark">0.25<!--retain--></other-play></play></note>');
  const before = child(child(node,'play')!,'other-play')!;
  writeNotePlayback(node, { probability: 0.75 });
  assert.equal(before === child(child(node,'play')!,'other-play'), true);
  assert.deepEqual(readNotePlayback(node), { probability: .75 });
  assert.equal(before.getAttribute('xml:id'), 'mark');
  assert.equal(before.lastChild?.nodeType, 8);
  assert.equal(before.lastChild?.nodeValue, 'retain');
});

test('interleaved performance field edits reuse the same release projection as a grouped batch', async t => {
  const ids = Array.from({ length: 12 }, (_, i) => 'note' + i);
  const original = score(ids.map((id, i) => measure(i + 1, (i === 0 ? attributes : '') + chordHead(id, 'C', 4))).join(''));
  const editor = await createScoreEditor(original), grouped = await createScoreEditor(original);
  let lookups = 0;
  const prototype = Object.getPrototypeOf(parseMusicXml(original.xml).getElementById(ids[0]!)!) as import('@xmldom/xmldom').Element;
  const get = prototype.getAttribute;
  t.mock.method(prototype, 'getAttribute', function(this: import('@xmldom/xmldom').Element, name: string) {
    if (name === 'time-only' && this.localName === 'note' && get.call(this, 'id') === ids[0]) lookups++;
    return get.call(this, name);
  });
  const expression = ids.map(noteId => ({ type: 'set-note-playback' as const, noteId, probability: .75 }));
  const release = ids.map(noteId => ({ type: 'set-note-release-velocity' as const, noteId, releaseVelocity: 52 }));
  const first = await grouped.apply([...expression, ...release], 0), groupedLookups = lookups;
  const second = await editor.apply(expression.flatMap((edit, i) => [edit, release[i]!]), 0);
  assert.ok(groupedLookups > 0);
  assert.equal(lookups - groupedLookups, groupedLookups);
  assert.equal(second.document.xml, first.document.xml);
  const midi = parseMidiPerformance(await exportScoreMidi(second.document));
  assert.deepEqual(performanceNotes(midi).map(n => n.releaseVelocity), ids.map(() => 52));
});

test('time insertion keeps a note-owned playback bookmark when the note crosses a measure', async () => {
  const marker = '<bookmark id="moved-expression" element="other-play"/>';
  const original = score(measure(1, attributes + chordHead('before','D',3) + marker +
    chordHead('moved','C',1,'',play(other('probability','0.4')))) + measure(2, '<forward><duration>4</duration></forward>'));
  const editor = await createScoreEditor(original);
  const { document } = await editor.apply([{ type: 'insert-time', position: position(0, '3'), durationBeats: '2', scope: 'voice' }], 0);
  const xml = parseMusicXml(document.xml), moved = xml.getElementById('moved')!, bookmark = xml.getElementById('moved-expression')!;
  assert.equal(bookmarkTarget(bookmark)?.parentNode?.parentNode === moved, true);
  assert.equal(moved.parentElement?.getAttribute('number'), '2');
  assert.deepEqual(readNotePlayback(moved), { probability: .4 });
});
