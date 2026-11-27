import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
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
import { scorePerformanceView } from '../../src/score/performance-groups.js';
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
  const midi = writeStandardMidi({ durationBeats: 4, tracks: [{ name: 'Piano', channel: 2, notes: [{ pitch: 60, startTime: 0.125, duration: 0.75, velocity: 91 }] }] });
  const imported = await importMidiScore(midi, { title: '钢琴 🎵' });
  const clip = await importClipScore([{ pitch: 67, startTime: 0.125, duration: 0.75, velocity: 87, releaseVelocity: 33 }], { title: '现场', sourceEndBeat: 4 });
  const leaf = scorePerformanceView(imported.document), captured = scorePerformanceView(clip.document);
  const partId = inspectScoreDocument(leaf).parts[0]!.id;
  leaf.layouts = [{ id: 'piano', name: '钢琴', partIds: [partId] }];
  const project = appendScoreSource(leaf, captured);
  for (const owner of [importScoreDocument(annotatedScore), leaf, captured, project]) {
    const xml = exportScoreOwnerXml(owner), bytes = compressMusicXml(Buffer.from(xml));
    assert.equal(readArchive(bytes).xml.toString(), xml);
    const restored = importPortableScore(importScoreFile(bytes, 'score.mxl'));
    assert.deepEqual(restored, importPortableScore(importScoreDocument(xml)));
    if (owner.version !== 1) assert.deepEqual(await exportScoreMidi(restored), await exportScoreMidi(owner));
  }
  const projectedId = inspectScoreDocument(scoreOwnerView(project)).parts[0]!.id;
  project.layouts = [{ id: 'solo', name: '独奏', partIds: [projectedId] }];
  const solo = importPortableScore(importScoreFile(compressMusicXml(Buffer.from(exportScoreOwnerXml(project, 'solo'))), 'solo.mxl'));
  assert.equal(solo.version, 1);
  assert.deepEqual(inspectScoreDocument(scoreOwnerView(solo)).parts.map(part => part.id), [projectedId]);
  assert.deepEqual(solo.layouts, project.layouts);
});


for (const [kind, version, tag, legacy, exact] of [
  ['notation', 1, 'alter', '0.3', '0.30000000001'],
  ['clip', 2, 'root-alter', '0.1', '0.10000000001'],
] as const) test(`full concert ${kind} restores its original source only against its own projection`, () => {
  const old = readFileSync(new URL(`./fixtures/portable-concert-${kind}-unversioned.musicxml`, import.meta.url), 'utf8');
  const sourceField = (xml: string) => parseMusicXml(xml, true).getElementsByTagName('miscellaneous-field')[0]!;
  const decode = (xml: string) => JSON.parse(gunzipSync(Buffer.from(sourceField(xml).textContent!.slice('gzip-base64:'.length), 'base64')).toString());
  const open = (xml: string) => importPortableScore(importScoreDocument(xml));
  const original = snapshotScoreDocument(decode(old));
  const current = exportScoreOwnerXml(original, undefined, 'concert');
  for (const [file, bodyAlter, otherGenerationAlter] of [[old, legacy, exact], [current, exact, legacy]] as const) {
    const body = parseMusicXml(file);
    const visible = body.getElementsByTagName(tag)[0]!;
    assert.equal(visible.textContent, bodyAlter);
    const restored = open(file);
    assert.deepEqual(restored, original);
    assert.equal(restored.version, version);
    if (restored.version === 2) {
      assert.deepEqual(restored.bindings, [{noteId:'P1-note-1',source:{groupId:'legacy-clip',sourceId:'clip-note-1'}}]);
      assert.deepEqual(restored.groups[0], {id:'legacy-clip',kind:'clip',sourceOrigin:'0',sourceEnd:'4',
        sources:[{id:'clip-note-1',pitch:64,startTime:0.037,duration:0.92,velocity:91,releaseVelocity:37,probability:0.63}],
        endpointResiduals:[{sourceId:'clip-note-1',startBeats:'37/1000',endBeats:'-43/1000'}]});
    } else {
      assert.equal(restored.xml, decode(old).xml);
      assert.equal(inspectScoreDocument(restored).notes[0]!.midiPitch, 62.30000000001);
    }
    visible.textContent = otherGenerationAlter;
    const changed = open(serializeMusicXml(body));
    assert.equal(changed.version, 1);
    assert.equal(parseMusicXml(changed.xml).getElementsByTagName('concert-score').length, 1);
    assert.equal(parseMusicXml(changed.xml).getElementsByTagName(tag)[0]!.textContent, otherGenerationAlter);
  }
  const field = sourceField(current), envelope = decode(current);
  for (const projectionVersion of [2, '1', null]) {
    field.textContent = JSON.stringify({...envelope, projectionVersion});
    const retained = open(serializeMusicXml(field.ownerDocument!));
    assert.equal(retained.version, 1);
    assert.equal(parseMusicXml(retained.xml).getElementsByTagName('concert-score').length, 1);
    assert.equal(parseMusicXml(retained.xml).getElementsByTagName(tag)[0]!.textContent, exact);
  }
});

test('portable leaf performance retains its layout baseline and yields to changed or malformed visible notation', async () => {
  const { document } = await importClipScore([{ pitch: 67, startTime: 0.125, duration: 0.75, velocity: 87 }], { title: '独奏', sourceEndBeat: 4 });
  const owner = scorePerformanceView(document);
  owner.layouts = [{ id: 'full-score', name: 'Full score', page: { ...DEFAULT_SCORE_PAGE, staffSize: 8 } }, { id: 'solo', name: 'Solo', partIds: [inspectScoreDocument(owner).parts[0]!.id] }];
  const exported = exportScoreOwnerXml(owner), reopened = importPortableScore(importScoreDocument(exported));
  assert.equal(reopened.version, 2); assert.equal(reopened.xml, owner.xml); assert.deepEqual(reopened.layouts, owner.layouts);
  const notation = parseMusicXml(exported), note = Array.from(notation.getElementsByTagName('note')).find(note => childElements(note, 'pitch').length)!;
  note.getElementsByTagName('step')[0]!.textContent = 'A';
  const changed = importPortableScore(importScoreDocument(serializeMusicXml(notation)));
  assert.equal(changed.version, 1); assert.equal(inspectScoreDocument(changed).notes.find(note => note.kind === 'pitched')!.midiPitch, 69);
  assert.deepEqual(changed.layouts, owner.layouts);
  assert.equal(parseMusicXml(changed.xml).getElementsByTagName('defaults').length, parseMusicXml(owner.xml).getElementsByTagName('defaults').length);
  for (const payload of ['{broken', 'gzip-base64:invalid', JSON.stringify({ ...owner, bindings: [{ noteId: 'missing', source: { groupId: 'missing', sourceId: 'missing' } }] })]) {
    const malformed = parseMusicXml(exported);
    Array.from(malformed.getElementsByTagName('miscellaneous-field')).find(field => field.getAttribute('name') === SCORE_PERFORMANCE_FIELD)!.textContent = payload;
    const retained = importPortableScore(importScoreDocument(serializeMusicXml(malformed)));
    assert.equal(retained.version, 1); assert.equal(inspectScoreDocument(retained).notes.find(note => note.kind === 'pitched')!.midiPitch, 67);
    assert.deepEqual(retained.layouts, owner.layouts);
  }
  const selected = layoutXml(exported, { id: 'solo', name: 'Solo', partIds: [inspectScoreDocument(owner).parts[0]!.id] });
  const part = importPortableScore(importScoreDocument(selected));
  assert.equal(part.version, 1);
  assert.equal(Array.from(parseMusicXml(selected).getElementsByTagName('miscellaneous-field')).some(field => field.getAttribute('name') === SCORE_PERFORMANCE_FIELD), false);
});


test('empty authored metadata containers survive an exact performance-backed MXL roundtrip', async () => {
  const { document } = await importClipScore([{ pitch: 60, startTime: 0.13, duration: 0.79, velocity: 93, releaseVelocity: 27 }], { title: '元数据', sourceEndBeat: 4 });
  for (const metadata of ['<identification/>', '<identification><creator>Composer</creator><miscellaneous/></identification>', '<identification><miscellaneous><!-- retain --></miscellaneous></identification>']) {
    const owner = snapshotScoreDocument({ ...scorePerformanceView(document), xml: document.xml.replace('<part-list>', metadata + '<part-list>') });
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
  const owner = scorePerformanceView(document);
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
