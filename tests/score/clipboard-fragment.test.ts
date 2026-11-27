import assert from 'node:assert/strict';
import test from 'node:test';
import { writeMidi } from 'midi-file';
import { importMidiScore } from '../../src/score/midi.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { captureScorePassage, prepareScoreClipboard } from '../../src/score/clipboard-fragment.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { decodeScoreClipboard } from '../../src/score/clipboard-codec.js';

interface Captured { anchor: string; events: { segments: { id: string; at: string; xml: string }[]; source?: { group: string; note: string } }[]; groups: { kind: string; notes: Record<string, unknown>[]; routes?: { id: string; channel: number }[] }[] }

test('an untitled passage names only selected parts in native score order', () => {
  const parts = ['Drums', 'Bass', 'Flute'];
  const declarations = parts.map(name => `<score-part id="${name}"><part-name>${name}</part-name></score-part>`).join('');
  const bodies = parts.map(name => `<part id="${name}"><measure><attributes><divisions>1</divisions></attributes><note id="attack-${name}"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice></note></measure></part>`).join('');
  const document = importScoreDocument(`<score-partwise><part-list>${declarations}</part-list>${bodies}</score-partwise>`);
  assert.equal(captureScorePassage(document,['attack-Flute','attack-Bass'],'attack-Bass').sourceTitle, 'Bass / Flute');
});

test('capture includes only selected MIDI notes and retains source performance properties', async () => {
  const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 100 }, tracks: [[
    { type: 'controller', channel: 2, deltaTime: 0, controllerType: 64, value: 127 },
    { type: 'noteOn', channel: 2, deltaTime: 1, noteNumber: 60, velocity: 91 },
    { type: 'noteOn', channel: 2, deltaTime: 99, noteNumber: 60, velocity: 0 },
    { type: 'noteOn', channel: 2, deltaTime: 0, noteNumber: 67, velocity: 70 },
    { type: 'noteOff', channel: 2, deltaTime: 100, noteNumber: 67, velocity: 30 },
    { type: 'endOfTrack', deltaTime: 0 },
  ]] }));
  const document = (await importMidiScore(bytes, { title: 'Private title' })).document;
  const note = inspectScoreDocument(document).notes.find(value => value.kind === 'pitched' && value.midiPitch === 60)!;
  const encoded = prepareScoreClipboard(document, [note.id], note.id);
  const fragment = decodeScoreClipboard(encoded.text).value as Captured;
  assert.equal(fragment.events.length, 1);
  assert.equal(fragment.anchor, fragment.events[0]!.segments[0]!.id);
  assert.equal(fragment.events[0]!.segments[0]!.at, '0');
  assert.equal(fragment.groups[0]!.kind, 'midi');
  assert.deepEqual(fragment.groups[0]!.notes.map(({ velocity, off, startResidualTicks }) => ({ velocity, off, startResidualTicks })), [{ velocity: 91, off: 'note-on-zero', startResidualTicks: '1' }]);
  assert.deepEqual(fragment.groups[0]!.routes, [{ id: 'route-1', channel: 3 }]);
  const plain = JSON.stringify(fragment);
  assert.equal(plain.includes('Private title'), false);
  assert.equal(plain.includes('controller'), false);
  assert.equal(plain.includes('track-0'), false);
});

test('capture preserves Clip expression while clearing selection and excluding other notes', async () => {
  const document = (await importClipScore([{ pitch: 60, startTime: 0.013, duration: 0.974, velocity: 67.5, probability: 0.35, velocityDeviation: 9.25, releaseVelocity: 42.5, muted: true, selected: true }, { pitch: 67, startTime: 2, duration: 1 }], { title: 'Clip', grid: '1/16' })).document;
  const note = inspectScoreDocument(document).notes.find(value => value.kind === 'pitched' && value.midiPitch === 60)!;
  const fragment = decodeScoreClipboard(prepareScoreClipboard(document, [note.id], note.id).text).value as Captured;
  assert.equal(fragment.events.length, 1);
  assert.deepEqual(fragment.groups[0]!.notes.map(({ velocity, releaseVelocity, muted, probability, velocityDeviation, selected }) => ({ velocity, releaseVelocity, muted, probability, velocityDeviation, selected })), [{ velocity: 67.5, releaseVelocity: 42.5, muted: true, probability: 0.35, velocityDeviation: 9.25, selected: undefined }]);
});

test('capture localizes used instrument declarations and rejects opaque references', async () => {
  const { importScoreDocument } = await import('../../src/score/document.js');
  const document = importScoreDocument('<score-partwise xmlns:x="urn:test"><part-list><score-part id="P1"><part-name>Piano</part-name><score-instrument id="original-instrument"><instrument-name>Piano</instrument-name></score-instrument><score-instrument id="unused-instrument"><instrument-name>Unused</instrument-name></score-instrument></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions></attributes><note id="a"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><instrument id="original-instrument"/><voice>1</voice></note></measure></part></score-partwise>');
  const fragment = decodeScoreClipboard(prepareScoreClipboard(document, ['a'], 'a').text).value as Captured & { parts: { instruments: string[] }[] };
  assert.equal(fragment.parts[0]!.instruments.length, 1);
  assert.match(fragment.parts[0]!.instruments[0]!, /instrument-1-1/u);
  assert.match(fragment.events[0]!.segments[0]!.xml, /instrument-1-1/u);
  assert.equal(JSON.stringify(fragment).includes('unused-instrument'), false);
  const opaque = importScoreDocument(document.xml.replace('</note>', '<x:payload ref="outside"/></note>'));
  assert.throws(() => prepareScoreClipboard(opaque, ['a'], 'a'), /opaque XML reference/u);
});

test('fragment admission rejects unknown fields, broken references and malformed note XML', async () => {
  const { importScoreDocument } = await import('../../src/score/document.js');
  const { parseScoreClipboard } = await import('../../src/score/clipboard-validation.js');
  const { encodeScoreClipboard } = await import('../../src/score/clipboard-codec.js');
  const document = importScoreDocument('<score-partwise><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure><attributes><divisions>1</divisions></attributes><note id="a"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice></note></measure></part></score-partwise>');
  const encoded = prepareScoreClipboard(document, ['a'], 'a');
  const fragment = parseScoreClipboard(encoded.text);
  assert.equal(fragment.events.length, 1);
  const extra = structuredClone(fragment) as typeof fragment & { extra?: boolean }; extra.extra = true;
  assert.throws(() => parseScoreClipboard(encodeScoreClipboard(extra).text));
  const missing = structuredClone(fragment); missing.events[0]!.segments[0]!.lane = 'missing';
  assert.throws(() => parseScoreClipboard(encodeScoreClipboard(missing).text));
  const malformed = structuredClone(fragment); malformed.events[0]!.segments[0]!.xml = '<note><pitch/>';
  assert.throws(() => parseScoreClipboard(encodeScoreClipboard(malformed).text));
});

test('a decoded fragment rebuilds an isolated source index with the clicked continuation as anchor', async () => {
  const { importScoreDocument } = await import('../../src/score/document.js');
  const { parseScoreClipboard } = await import('../../src/score/clipboard-validation.js');
  const { clipboardSourceDocument } = await import('../../src/score/clipboard-source.js');
  const { applyRhythmEdit } = await import('../../src/score/rhythm-edit.js');
  const { parseMusicXml } = await import('../../src/score/xml.js');
  const { indexMusicXml } = await import('../../src/score/index.js');
  const document = importScoreDocument('<score-partwise><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure><attributes><divisions>1</divisions></attributes><note id="a"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><tie type="start"/><voice>1</voice><notations><tied type="start"/></notations></note><note id="b"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><tie type="stop"/><voice>1</voice><notations><tied type="stop"/></notations></note></measure></part></score-partwise>');
  const fragment = parseScoreClipboard(prepareScoreClipboard(document, ['b'], 'b').text);
  const source = clipboardSourceDocument(fragment);
  assert.equal(source.index.notes.size, 2);
  assert.equal(source.index.notes.get(source.anchor)!.view.at, '1');
  const target = parseMusicXml('<score-partwise><part-list><score-part id="P2"><part-name>Target</part-name></score-part></part-list><part id="P2"><measure><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note id="r"><rest/><duration>4</duration><voice>1</voice></note></measure></part></score-partwise>');
  const effect = applyRhythmEdit(target, { type: 'transform-events', mode: 'copy', noteIds: [source.anchor], anchorNoteId: source.anchor, target: { partId: 'P2', measureIndex: 0, offset: '2' }, lanes: [{ from: { partId: 'part-1', voice: '1', staff: 1 }, to: { partId: 'P2', voice: '1', staff: 1 } }] }, undefined, source);
  assert.equal(indexMusicXml(target).notes.get(effect.selection[0]!)!.view.at, '2');
  assert.equal(effect.selection.length, 2);
});

test('unbound ties reject mismatched sounding pitches before paste without changing history', async () => {
  const { importScoreDocument } = await import('../../src/score/document.js');
  const { parseScoreClipboard } = await import('../../src/score/clipboard-validation.js');
  const { encodeScoreClipboard } = await import('../../src/score/clipboard-codec.js');
  const source = importScoreDocument('<score-partwise><part-list><score-part id="P1"><part-name>Source</part-name></score-part></part-list><part id="P1"><measure><attributes><divisions>1</divisions></attributes><note id="a"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><tie type="start"/><voice>1</voice><notations><tied type="start"/></notations></note><note id="b"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><tie type="stop"/><voice>1</voice><notations><tied type="stop"/></notations></note></measure></part></score-partwise>');
  const original = await createScoreEditor(source), fragment = parseScoreClipboard(original.prepareClipboard(['a'], 'a', 0).text);
  fragment.events[0]!.segments[1]!.xml = fragment.events[0]!.segments[1]!.xml.replace('<step>C</step>', '<step>D</step>');
  const text = encodeScoreClipboard(fragment).text, editor = await createScoreEditor(source), before = editor.snapshot();
  assert.throws(() => parseScoreClipboard(text));
  await assert.rejects(async () => await editor.pasteClipboard(text, { partId: 'P1', measureIndex: 0, offset: '0', voice: '1', staff: 1 }, undefined, 0));
  assert.deepEqual(editor.snapshot(), before); assert.equal(editor.canUndo, false); assert.equal(editor.canRedo, false);
});

test('ties with distinct written pitches and staves are valid when sounding pitch agrees', async () => {
  const { importScoreDocument } = await import('../../src/score/document.js');
  const { parseScoreClipboard } = await import('../../src/score/clipboard-validation.js');
  const doc = importScoreDocument('<score-partwise><part-list><score-part id="P1"><part-name>Source</part-name></score-part></part-list><part id="P1"><measure><attributes><divisions>1</divisions><staves>2</staves></attributes><note id="a"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><tie type="start"/><voice>1</voice><staff>1</staff><notations><tied type="start"/></notations></note><attributes><transpose number="2"><chromatic>2</chromatic></transpose></attributes><note id="b"><pitch><step>B</step><alter>-1</alter><octave>3</octave></pitch><duration>1</duration><tie type="stop"/><voice>1</voice><staff>2</staff><notations><tied type="stop"/></notations></note></measure></part></score-partwise>');
  const text = (await createScoreEditor(doc)).prepareClipboard(['b'], 'b', 0).text;
  assert.equal(parseScoreClipboard(text).events[0]!.segments.length, 2);
});

test('unpitched tie identity rejects changing instrument between segments', async () => {
  const { importScoreDocument } = await import('../../src/score/document.js');
  const { parseScoreClipboard } = await import('../../src/score/clipboard-validation.js');
  const { encodeScoreClipboard } = await import('../../src/score/clipboard-codec.js');
  const doc = importScoreDocument('<score-partwise><part-list><score-part id="P1"><part-name>Drums</part-name><score-instrument id="I1"><instrument-name>Kick</instrument-name></score-instrument></score-part></part-list><part id="P1"><measure><attributes><divisions>1</divisions></attributes><note id="a"><unpitched><display-step>C</display-step><display-octave>5</display-octave></unpitched><duration>1</duration><tie type="start"/><instrument id="I1"/><voice>1</voice><notations><tied type="start"/></notations></note><note id="b"><unpitched><display-step>C</display-step><display-octave>5</display-octave></unpitched><duration>1</duration><tie type="stop"/><instrument id="I1"/><voice>1</voice><notations><tied type="stop"/></notations></note></measure></part></score-partwise>');
  const fragment = parseScoreClipboard((await createScoreEditor(doc)).prepareClipboard(['a'], 'a', 0).text);
  fragment.parts[0]!.instruments.push('<score-instrument id="instrument-1-2"><instrument-name>Snare</instrument-name></score-instrument>');
  fragment.events[0]!.segments[1]!.xml = fragment.events[0]!.segments[1]!.xml.replace('instrument-1-1', 'instrument-1-2');
  assert.throws(() => parseScoreClipboard(encodeScoreClipboard(fragment).text));
});
