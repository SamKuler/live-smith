import assert from 'node:assert/strict';
import { gzipSync, gunzipSync } from 'node:zlib';
import { Buffer } from 'node:buffer';
import test from 'node:test';
import AdmZip from 'adm-zip';
import { DOMParser } from '@xmldom/xmldom';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { MAX_SCORE_FILE_BYTES } from '../../src/score/export-contracts.js';
import { snapshotScoreDocument } from '../../src/score/snapshot.js';
import { importScoreFile } from '../../src/score/files.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { exportScoreOwnerXml, importPortableScore, appendScoreSource, scoreOwnerView, scoreLayoutView } from '../../src/score/project.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { importMidiScore } from '../../src/score/midi.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { writeStandardMidi } from '../../src/attachments/midi-writer.js';
import { childElements, parseMusicXml, SCORE_PERFORMANCE_FIELD, serializeMusicXml } from '../../src/score/xml.js';
import { layoutXml, LAYOUT_FIELD } from '../../src/score/layout-xml.js';
import { DEFAULT_SCORE_PAGE } from '../../src/score/layouts.js';
import { annotatedScore } from './support/musicxml.js';

function readArchive(bytes: Uint8Array) {
  const archive = new AdmZip(Buffer.from(bytes));
  const container = new DOMParser().parseFromString(archive.readAsText('META-INF/container.xml'), 'application/xml');
  const root = container.getElementsByTagName('rootfile')[0]!;
  assert.equal(root.getAttribute('media-type'), 'application/vnd.recordare.musicxml+xml');
  return { archive, xml: archive.readFile(root.getAttribute('full-path')!)! };
}

test('MXL writes the standard uncompressed first MIME entry and preserves the full UTF-8 document', () => {
  const xml = Buffer.from(annotatedScore), original = Buffer.from(xml);
  const bytes = Buffer.from(compressMusicXml(xml)), { archive, xml: unpacked } = readArchive(bytes);
  assert.equal(bytes.readUInt32LE(0), 0x04034b50);
  assert.equal(bytes.readUInt16LE(8), 0);
  assert.equal(bytes.readUInt16LE(28), 0);
  assert.equal(bytes.subarray(30, 30 + bytes.readUInt16LE(26)).toString(), 'mimetype');
  assert.equal(archive.readAsText('mimetype'), 'application/vnd.recordare.musicxml');
  assert.equal(archive.getEntry('score.musicxml')!.header.method, 8);
  assert.deepEqual(unpacked, original); assert.deepEqual(xml, original);
  assert.equal(importScoreFile(bytes, '春のété.mxl').xml, importScoreDocument(annotatedScore).xml);
});

test('MXL roundtrips source performance, layouts and composed projects through the actual importer', async () => {
  const midi = writeStandardMidi({ midiFile: { version: 1, ticksPerQuarterNote: 960, globalEvents: [] }, durationBeats: 4, tracks: [{ name: 'Piano', channel: 2, notes: [{ pitch: 60, startTime: 0.125, duration: 0.75, velocity: 91 }] }] });
  const imported = await importMidiScore(midi, { title: '钢琴 🎵' });
  const clip = await importClipScore([{ pitch: 67, startTime: 0.125, duration: 0.75, velocity: 87, releaseVelocity: 33 }], { title: '现场', sourceEndBeat: 4 });
  const leaf = imported.document, captured = clip.document;
  const partId = inspectScoreDocument(leaf).parts[0]!.id;
  leaf.layouts = [{ id: 'piano', name: '钢琴', partIds: [partId] }];
  const project = appendScoreSource(leaf, captured);
  for (const owner of [importScoreDocument(annotatedScore), leaf, captured, project]) {
    const xml = exportScoreOwnerXml(owner), bytes = compressMusicXml(Buffer.from(xml));
    assert.equal(readArchive(bytes).xml.toString(), xml);
    const restored = importPortableScore(importScoreFile(bytes, 'score.mxl'));
    assert.deepEqual(restored, importPortableScore(importScoreDocument(xml)));
    assert.deepEqual(await exportScoreMidi(restored), await exportScoreMidi(owner));
  }
  const projectedId = inspectScoreDocument(scoreOwnerView(project)).parts[0]!.id;
  project.layouts = [{ id: 'solo', name: '独奏', partIds: [projectedId] }];
  const solo = importPortableScore(importScoreFile(compressMusicXml(Buffer.from(exportScoreOwnerXml(project, 'solo'))), 'solo.mxl'));
  assert.ok(solo.version === 2); assert.deepEqual(solo.groups, []);
  assert.deepEqual(inspectScoreDocument(scoreOwnerView(solo)).parts.map(part => part.id), [projectedId]);
  assert.deepEqual(solo.layouts, project.layouts);
});


const portableField = (doc: ReturnType<typeof parseMusicXml>, name: string) =>
  Array.from(doc.getElementsByTagName('miscellaneous-field')).find(field => field.getAttribute('name') === name)!;
const encodePortable = (value: object) => 'gzip-base64:' + gzipSync(Buffer.from(JSON.stringify(value))).toString('base64');
const decodePortable = (raw: string) => JSON.parse(gunzipSync(Buffer.from(raw.slice('gzip-base64:'.length),'base64')).toString());

test('concert notation keeps authored microtonal precision and accepts a changed standard body', () => {
  const owner = importScoreDocument(`<score-partwise version="4.0"><part-list><score-part id="P"><part-name>Wind</part-name></score-part></part-list>
    <part id="P"><measure number="1"><attributes><divisions>1</divisions><transpose><diatonic>0</diatonic><chromatic>0.2</chromatic></transpose></attributes>
    <note id="n"><pitch><step>D</step><alter>0.10000000001</alter><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>
    </measure></part></score-partwise>`);
  const xml = exportScoreOwnerXml(owner, undefined, 'concert'), body = parseMusicXml(xml);
  const alter = body.getElementsByTagName('alter')[0]!;
  assert.equal(alter.textContent, '0.30000000001');
  assert.deepEqual(importPortableScore(importScoreDocument(xml)), owner);
  alter.textContent = '0.3';
  const changed = importPortableScore(importScoreDocument(serializeMusicXml(body)));
  assert.ok(changed.version === 2);
  assert.equal(parseMusicXml(changed.xml).getElementsByTagName('alter')[0]!.textContent, '0.3');
  assert.equal(parseMusicXml(changed.xml).getElementsByTagName('concert-score').length, 1);
});

test('concert Clip exports preserve raw performance and reject stale or mismatched envelopes', async () => {
  const capture = await importClipScore([{ pitch: 64, startTime: 0.037, duration: 0.92, velocity: 91, releaseVelocity: 37, probability: 0.63 }],
    { title: 'Expressive', sourceEndBeat: 4, grid: '1/16' });
  const owner = snapshotScoreDocument({ ...capture.document, xml: capture.document.xml
    .replace('</attributes>', '<transpose><diatonic>1</diatonic><chromatic>2</chromatic></transpose></attributes><harmony><root><root-step>C</root-step><root-alter>0.10000000001</root-alter></root><kind>major</kind></harmony>')
    .replace('<step>E</step>', '<step>D</step>') });
  const xml = exportScoreOwnerXml(owner, undefined, 'concert');
  const restored = importPortableScore(importScoreDocument(xml));
  assert.deepEqual(restored, owner);
  assert.ok(restored.version === 2);
  assert.deepEqual(restored.groups, [capture.group]);

  const body = parseMusicXml(xml), alter = body.getElementsByTagName('root-alter')[0]!;
  assert.equal(alter.textContent, '0.10000000001');
  const field = portableField(body, SCORE_PERFORMANCE_FIELD), envelope = decodePortable(field.textContent!);
  const openVisible = () => {
    const visible = importPortableScore(importScoreDocument(serializeMusicXml(body)));
    assert.ok(visible.version === 2);
    assert.deepEqual(visible.groups, []);
    assert.equal(parseMusicXml(visible.xml).getElementsByTagName('concert-score').length, 1);
    return parseMusicXml(visible.xml).getElementsByTagName('root-alter')[0]!.textContent;
  };
  alter.textContent = '0.1';
  assert.equal(openVisible(), '0.1');
  alter.textContent = '0.10000000001';
  for (const bad of [
    JSON.stringify(envelope),
    ...[undefined, 1, 3, '2', null].map(projectionVersion => encodePortable({...envelope, projectionVersion})),
    encodePortable({...envelope, pitchView: undefined}),
    encodePortable({...envelope, pitchView: 'written'}),
  ]) {
    field.textContent = bad;
    assert.equal(openVisible(), '0.10000000001');
  }
});

test('a leaf without recorded groups retains its authored playback-meter mode through MXL', () => {
  const owner = snapshotScoreDocument({ ...importScoreDocument(annotatedScore), meterPlayback: 'primary-part' });
  assert.deepEqual(owner.groups, []);
  const xml = exportScoreOwnerXml(owner);
  const restored = importPortableScore(importScoreFile(compressMusicXml(Buffer.from(xml)), 'score.mxl'));
  assert.deepEqual(restored, owner);
});

test('portable leaf performance retains its layout baseline and yields to changed or malformed visible notation', async () => {
  const { document } = await importClipScore([{ pitch: 67, startTime: 0.125, duration: 0.75, velocity: 87 }], { title: '独奏', sourceEndBeat: 4 });
  const owner = document;
  owner.layouts = [{ id: 'full-score', name: 'Full score', page: { ...DEFAULT_SCORE_PAGE, staffSize: 8 } }, { id: 'solo', name: 'Solo', partIds: [inspectScoreDocument(owner).parts[0]!.id] }];
  const exported = exportScoreOwnerXml(owner), reopened = importPortableScore(importScoreDocument(exported));
  assert.equal(reopened.version, 2); assert.equal(reopened.xml, owner.xml); assert.deepEqual(reopened.layouts, owner.layouts);
  const notation = parseMusicXml(exported), note = Array.from(notation.getElementsByTagName('note')).find(note => childElements(note, 'pitch').length)!;
  note.getElementsByTagName('step')[0]!.textContent = 'A';
  const changed = importPortableScore(importScoreDocument(serializeMusicXml(notation)));
  assert.ok(changed.version === 2); assert.deepEqual(changed.groups, []); assert.equal(inspectScoreDocument(changed).notes.find(note => note.kind === 'pitched')!.midiPitch, 69);
  assert.deepEqual(changed.layouts, owner.layouts);
  assert.equal(parseMusicXml(changed.xml).getElementsByTagName('defaults').length, parseMusicXml(owner.xml).getElementsByTagName('defaults').length);
  const envelope = decodePortable(portableField(parseMusicXml(exported), SCORE_PERFORMANCE_FIELD).textContent!);
  const invalidBinding = encodePortable({ ...envelope, bindings: [{ noteId: 'missing', source: { groupId: 'missing', sourceId: 'missing' } }] });
  for (const payload of ['{broken', 'gzip-base64:invalid', invalidBinding]) {
    const malformed = parseMusicXml(exported);
    portableField(malformed, SCORE_PERFORMANCE_FIELD).textContent = payload;
    const retained = importPortableScore(importScoreDocument(serializeMusicXml(malformed)));
    assert.ok(retained.version === 2); assert.deepEqual(retained.groups, []); assert.equal(inspectScoreDocument(retained).notes.find(note => note.kind === 'pitched')!.midiPitch, 67);
    assert.deepEqual(retained.layouts, owner.layouts);
  }
  const selected = layoutXml(exported, { id: 'solo', name: 'Solo', partIds: [inspectScoreDocument(owner).parts[0]!.id] });
  const part = importPortableScore(importScoreDocument(selected));
  assert.equal(part.version, 2);
  assert.equal(Array.from(parseMusicXml(selected).getElementsByTagName('miscellaneous-field')).some(field => field.getAttribute('name') === SCORE_PERFORMANCE_FIELD), false);
});


test('empty authored metadata containers survive an exact performance-backed MXL roundtrip', async () => {
  const { document } = await importClipScore([{ pitch: 60, startTime: 0.13, duration: 0.79, velocity: 93, releaseVelocity: 27 }], { title: '元数据', sourceEndBeat: 4 });
  for (const metadata of ['<identification/>', '<identification><creator>Composer</creator><miscellaneous/></identification>', '<identification><miscellaneous><!-- retain --></miscellaneous></identification>']) {
    const owner = snapshotScoreDocument({ ...document, xml: document.xml.replace('<part-list>', metadata + '<part-list>') });
    const reopened = importPortableScore(importScoreFile(compressMusicXml(Buffer.from(exportScoreOwnerXml(owner))), 'metadata.mxl'));
    assert.equal(reopened.version, 2); assert.deepEqual(reopened, owner);
    assert.deepEqual(await exportScoreMidi(reopened), await exportScoreMidi(owner));
  }
});

test('normalization past the UTF-8 import limit fails before XML or MXL export succeeds', () => {
  const head = '<score-partwise version="4.0"><work><work-title>';
  const tail = '</work-title></work><part-list><score-part id="P"><part-name>P</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note><rest/><duration>4</duration><type>whole</type></note></measure></part></score-partwise>';
  const source = head + '中'.repeat(Math.floor((MAX_SCORE_FILE_BYTES - 5 - Buffer.byteLength(head + tail)) / 3)) + tail;
  const original = Buffer.from(source); assert.ok(original.byteLength <= MAX_SCORE_FILE_BYTES);
  const owner = snapshotScoreDocument(importScoreFile(original, 'boundary.musicxml'));
  const normalized = Buffer.from(owner.xml); assert.ok(normalized.byteLength > MAX_SCORE_FILE_BYTES);
  assert.throws(() => exportScoreOwnerXml(owner), /32 MiB import limit/);
  assert.throws(() => compressMusicXml(normalized), /32 MiB import limit/);
});


test('a damaged independent layout baseline preserves the matching performance owner and its validated page', async () => {
  const { document } = await importClipScore([{ pitch: 60, startTime: 0.13, duration: 0.79, velocity: 93 }], { title: 'A3', sourceEndBeat: 4 });
  const owner = document;
  owner.layouts = [{ id: 'full-score', name: 'Full score', page: { ...DEFAULT_SCORE_PAGE, paper: 'a3', orientation: 'landscape' } }, { id: 'solo', name: 'Solo', partIds: [inspectScoreDocument(owner).parts[0]!.id] }];
  const exported = parseMusicXml(exportScoreOwnerXml(owner));
  const layoutField = Array.from(exported.getElementsByTagName('miscellaneous-field')).find(field => field.getAttribute('name') === LAYOUT_FIELD)!;
  const metadata = JSON.parse(layoutField.textContent!); metadata.baseline.defaults = ''; layoutField.textContent = JSON.stringify(metadata);
  const restored = importPortableScore(importScoreFile(compressMusicXml(Buffer.from(serializeMusicXml(exported))), 'A3.mxl'));
  assert.deepEqual(restored, owner);
  const page = (xml: string) => parseMusicXml(xml).getElementsByTagName('page-width')[0]!.textContent;
  assert.equal(page(scoreLayoutView(restored).xml), page(serializeMusicXml(exported)));
  assert.deepEqual(await exportScoreMidi(restored), await exportScoreMidi(owner));
});
