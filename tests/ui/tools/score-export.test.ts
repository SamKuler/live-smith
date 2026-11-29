import assert from 'node:assert/strict';
import test from 'node:test';
import process from 'node:process';
import { Buffer } from 'node:buffer';
import * as esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import { XMLParser } from 'fast-xml-parser';
import { completeScore, createScoreFile } from '../../../src/ui/client/notation/export.js';
import { importScoreFile } from '../../../src/score/files.js';
import { inspectScoreDocument } from '../../../src/score/document.js';
import { scoreFileName } from '../../../src/score/export-contracts.js';
import type { InteractiveToolState } from '../../../src/tools/author-contract.js';
import type * as Save from '../../../src/ui/client/notation/save-file.js';
import type * as Menu from '../../../src/ui/client/notation/export-menu.js';
import type * as Selection from '../../../src/ui/client/tool-score-export.js';
import type * as Wire from '../../../src/ui/client/wire-contracts/tool-score-export.js';

const note = (pitch: number, startTime: number, duration: number) => ({ pitch, startTime, duration, velocity: 90 });
test('complete score exports all source measures and keeps ties across preview page boundaries', async () => {
  const data = { durationBeats: 96, notes: [note(60, 0, 40), note(67, 95, 1)] };
  const original = JSON.stringify(data);
  const score = await completeScore(data, { grid: 'auto', view: 'staff' });
  assert.equal(score.measures.length, 24);
  assert.equal(score.measures[8]!.voices[0]!.events[0]!.pitches[0]!.tieFromPrevious, true);
  const file = await createScoreFile(data, { view: 'staff', grid: 'auto', format: 'musicxml' }, '完整乐谱 <&>');
  const doc = new XMLParser({ ignoreAttributes: false }).parse(new TextDecoder().decode(file.bytes));
  const xml = doc['score-partwise'];
  assert.equal(xml.work['work-title'], '完整乐谱 <&>');
  assert.equal(xml.part.measure.length, 24);
  assert.equal(xml.part.measure.at(-1)['@_number'], '24');
  const boundaryNote = xml.part.measure[8].note;
  assert.deepEqual(boundaryNote.tie.map((tie: Record<string, string>) => tie['@_type']), ['stop', 'start']);
  assert.equal(JSON.stringify(data), original);
});

test('full TAB export preserves tuning, source pitch and assigned physical strings through MusicXML', async () => {
  const data = { durationBeats: 4, notes: [40, 45, 50, 55, 59, 64].map(pitch => note(pitch, 0, 4)) };
  const file = await createScoreFile(data, { view: 'guitar-tab', grid: 'auto', format: 'musicxml' }, '六弦');
  const doc = new XMLParser({ ignoreAttributes: false }).parse(new TextDecoder().decode(file.bytes));
  const measure = doc['score-partwise'].part.measure;
  assert.equal(measure.attributes.clef.sign, 'TAB');
  assert.equal(measure.attributes['staff-details']['staff-lines'], 6);
  const notes = measure.note.filter((n: Record<string, unknown>) => n.pitch);
  assert.equal(notes.length, 6);
  assert.deepEqual(notes.map((n: any) => n.notations.technical.string).sort(), [1, 2, 3, 4, 5, 6]);
  assert.ok(notes.every((n: any) => n.notations.technical.fret === 0));
  await assert.rejects(createScoreFile({ durationBeats: 1, notes: [note(39, 0, 1)] }, { view: 'guitar-tab', grid: 'auto', format: 'musicxml' }, '低音'));
});

test('export cancellation and excessive source length fail without returning a truncated file or retaining the export lock', async () => {
  const controller = new AbortController();
  const pending = createScoreFile({ durationBeats: 96, notes: [note(60, 0, 1)] }, { view: 'staff', grid: 'auto', format: 'musicxml' }, '取消', controller.signal);
  controller.abort(); await assert.rejects(pending, { name: 'AbortError' });
  await assert.rejects(completeScore({ durationBeats: 4100, notes: [] }, { grid: 'auto', view: 'staff' }), /too long/);
  const file = await createScoreFile({ durationBeats: 1, notes: [note(60, 0, 1)] }, { view: 'staff', grid: 'auto', format: 'musicxml' }, '../乐谱/版本');
  assert.equal(file.name, scoreFileName('../乐谱/版本', 'musicxml'));
  assert.ok(!/[\\/]/.test(file.name)); assert.ok(file.bytes.length > 0);
});

const bundle = (await esbuild.build({ stdin: { contents: `
export {saveScoreFile} from './src/ui/client/notation/save-file.ts';
export {createScoreExportMenu, notationExportFormats} from './src/ui/client/notation/export-menu.ts';
export {resolveToolScore} from './src/ui/client/tool-score-export.ts';
export {isToolScoreExportRequest} from './src/ui/client/wire-contracts/tool-score-export.ts';`, resolveDir: process.cwd(), loader: 'ts' },
  bundle: true, platform: 'browser', format: 'iife', globalName: 'ScoreTest', write: false })).outputFiles[0]!.text;
type Api = typeof Save & typeof Menu & typeof Selection & typeof Wire;
function harness(t: test.TestContext) {
  const dom = new JSDOM('<!doctype html><body><button id="outside">Outside</button></body>', { runScripts: 'outside-only' });
  dom.window.eval(`${bundle}\nglobalThis.ScoreTest = ScoreTest;`);
  t.after(() => dom.window.close());
  return { dom, api: (dom.window as unknown as { ScoreTest: Api }).ScoreTest };
}

test('score export menu supports keyboard choice, Escape, outside dismissal and busy state', t => {
  const { dom, api } = harness(t); const calls: string[] = [];
  const menu = api.createScoreExportMenu(api.notationExportFormats, format => calls.push(format)); menu.element.hidden = false; menu.update(false);
  dom.window.document.body.append(menu.element);
  menu.button.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  assert.equal(dom.window.document.activeElement?.textContent, 'PDF');
  dom.window.document.activeElement!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  assert.equal(dom.window.document.activeElement?.textContent, 'SVG');
  (dom.window.document.activeElement as HTMLElement).click(); assert.deepEqual(calls, ['svg']);
  assert.equal(dom.window.document.activeElement, menu.button);
  menu.button.click(); menu.element.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(menu.button.getAttribute('aria-expanded'), 'false');
  menu.button.click(); dom.window.document.getElementById('outside')!.focus();
  assert.equal(menu.button.getAttribute('aria-expanded'), 'false');
  menu.update(true); menu.button.click(); assert.equal(menu.button.getAttribute('aria-expanded'), 'false');
  menu.dispose();
});

test('native save sends exact bytes and resolves only its correlated save/cancel/error receipt', async t => {
  const { dom, api } = harness(t); const sent: Record<string, string>[] = [];
  Object.defineProperty(dom.window, 'webkit', { value: { messageHandlers: { scoreFile: { postMessage: (value: Record<string, string>) => sent.push(value) } } } });
  const file = { name: '乐谱.pdf', format: 'pdf' as const, bytes: new Uint8Array([37, 80, 68, 70, 0, 255]) };
  const receive = (value: unknown) => (dom.window as any).LiveSmithScoreFiles.receive(value);
  let finished = false; const saved = api.saveScoreFile(file).then(value => { finished = true; return value; });
  assert.deepEqual([...Buffer.from(sent[0]!.base64!, 'base64')], [...file.bytes]);
  receive({ id: 'unrelated', status: 'saved' }); await Promise.resolve(); assert.equal(finished, false);
  receive({ id: sent[0]!.id, status: 'saved' }); assert.equal(await saved, 'saved');
  const cancelled = api.saveScoreFile(file); receive({ id: sent[1]!.id, status: 'cancelled' }); assert.equal(await cancelled, 'cancelled');
  const failed = api.saveScoreFile(file); receive({ id: sent[2]!.id, status: 'error' }); await assert.rejects(failed, /could not be saved/);
});

test('tool export resolves the trusted selected snapshot and rejects stale or malformed selections', t => {
  const { api } = harness(t);
  const original = { durationBeats: 4, tracks: [{ name: 'Low', channel: 1, notes: [note(48, 0, 4)] }, { name: 'High', channel: 2, notes: [note(72, 0, 4)] }] };
  const midiFile = { version: 1 as const, ticksPerQuarterNote: 1920, globalEvents: [
    { type: 'time_signature' as const, tick: 0, numerator: 3, denominatorPower: 2, clocksPerMetronomeClick: 24, thirtySecondNotesPerQuarter: 8 },
  ] };
  const state: InteractiveToolState = { locale: 'zh-CN', tool: { id: 'tool', name: '和弦', version: { groupId: 'tool', number: 1 } }, parameters: {}, seed: 0,
    input: { ref: { kind: 'artifact', id: 'input' }, label: '输入', midi: original, midiFile }, status: 'ready',
    result: { resultId: 'result', input: original, midiFile, output: { durationBeats: 8, tracks: [{ name: 'Result', channel: 1, notes: [note(60, 0, 8)] }] }, parameters: {}, seed: 0 } };
  const request = { toolId: 'tool', inputId: 'input', resultId: 'result', side: 'original' as const, partIndex: 1, view: 'guitar-tab' as const, grid: 'auto' as const, format: 'musicxml' as const };
  assert.equal(api.isToolScoreExportRequest(request), true);
  assert.equal(api.isToolScoreExportRequest({ ...request, format: 'mxl' }), true);
  assert.equal(api.isToolScoreExportRequest({ ...request, format: 'midi' }), false);
  const resolved = api.resolveToolScore(state, request);
  assert.equal(resolved.data.durationBeats, 4); assert.deepEqual(JSON.parse(JSON.stringify(resolved.data.notes)), original.tracks[1]!.notes);
  assert.deepEqual(JSON.parse(JSON.stringify(resolved.data.notationTiming)), { ticksPerQuarterNote: 1920,
    timeSignatures: [{ tick: 0, sourceTrackIndex: 0, numerator: 3, denominatorPower: 2 }] });
  assert.throws(() => api.resolveToolScore(state, { ...request, resultId: 'stale' }), /changed/);
  assert.throws(() => api.resolveToolScore(state, { ...request, partIndex: 9 }), /Choose/);
  for (const bad of [{ ...request, format: ['pdf'] }, { ...request, grid: ['auto'] }, { ...request, partIndex: -1 }, { ...request, bytes: 'anything' }]) assert.equal(api.isToolScoreExportRequest(bad), false);
});


test('MIDI preview exports compressed staff and TAB scores through the shared document writer', async () => {
  const data = { durationBeats: 8, notes: [note(60, 0, 5), note(67, 7, 1)] };
  for (const view of ['staff', 'guitar-tab'] as const) {
    const plain = await createScoreFile(data, { view, grid: 'auto', format: 'musicxml' }, '旋律');
    const packed = await createScoreFile(data, { view, grid: 'auto', format: 'mxl' }, '旋律');
    assert.equal(packed.name, '旋律.mxl'); assert.equal(packed.format, 'mxl');
    assert.deepEqual(inspectScoreDocument(importScoreFile(packed.bytes, packed.name)), inspectScoreDocument(importScoreFile(plain.bytes, plain.name)));
  }
});
