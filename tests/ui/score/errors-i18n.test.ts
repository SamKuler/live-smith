import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { createScoreWindowState, scoreWindowError } from '../../../src/app/score/window-state.js';
import { writeStandardMidi } from '../../../src/attachments/midi-writer.js';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { parseScoreEdits } from '../../../src/score/commands.js';
import { createScoreEditor } from '../../../src/score/editor.js';
import { childElements, parseMusicXml, serializeMusicXml } from '../../../src/score/xml.js';
import { importScoreFile } from '../../../src/score/files.js';
import { importMidiScore } from '../../../src/score/midi.js';
import { createSession } from '../../../src/storage/sessions.js';
import { serializeUiI18nData } from '../../../src/ui/i18n/messages.js';
import type { UiMessage } from '../../../src/i18n/ui-message.js';
import { interceptStoredWrites } from '../../storage/support/sqlite-fault-test-helpers.js';

function localization(t: test.TestContext) {
  const script = readFileSync(new URL('../../../src/ui/client/i18n.script.html', import.meta.url), 'utf8')
    .replace('__UI_I18N__', serializeUiI18nData());
  const dom = new JSDOM(`<output></output><script>${script}</script>`, { runScripts: 'dangerously' });
  t.after(() => dom.window.close());
  const i18n = (dom.window as unknown as { LiveSmithI18n: { configure(locale: string): void; format(message: UiMessage): string } }).LiveSmithI18n;
  return (error: unknown, english: string, chinese: string) => {
    const message: UiMessage = JSON.parse(JSON.stringify(scoreWindowError(error)));
    for (const [locale, expected] of [['en', english], ['zh-CN', chinese]] as const) {
      i18n.configure(locale);
      dom.window.document.querySelector('output')!.textContent = i18n.format(message);
      assert.equal(dom.window.document.querySelector('output')!.textContent, expected);
    }
  };
}

async function thrown(operation: () => unknown): Promise<Error> {
  let caught: Error | undefined;
  await assert.rejects(async () => operation(), error => { assert.ok(error instanceof Error); caught = error; return true; });
  return caught!;
}

function blank(title = '') {
  return createScoreDocument({ title, parts: [{ id: 'P1', name: 'Piano', presetId: 'treble-staff' }], measures: 1, meter: { beats: 4, beatType: 4 } });
}

function freeMeter(xml: string) {
  const document = parseMusicXml(xml);
  for (const time of Array.from(document.getElementsByTagName('time'))) {
    for (const child of childElements(time)) time.removeChild(child);
    time.appendChild(document.createElement('senza-misura'));
  }
  return importScoreDocument(serializeMusicXml(document));
}

test('insert-measures diagnostics identify the invalid boundary and free-meter duration in both languages',async t=>{
  const check=localization(t),score=blank(),editor=await createScoreEditor(score);
  check(await thrown(async ()=>await editor.apply([{type:'insert-measures',partId:'P1',staff:1,beforeMeasureIndex:2}],0)),
    'Choose an existing measure boundary.','请选择已有的小节边界。');
  const free=freeMeter(score.xml),freeEditor=await createScoreEditor(free);
  check(await thrown(async ()=>await freeEditor.apply([{type:'insert-measures',partId:'P1',staff:1,beforeMeasureIndex:0}],0)),
    'A free-meter insertion requires an exact positive duration.','自由节拍插入需要明确的大于零的时长。');
  assert.deepEqual(editor.snapshot(),score);assert.deepEqual(freeEditor.snapshot(),free);
});

test('a MIDI-backed score edit localizes the nested pitch label and numeric range', async t => {
  const check = localization(t);
  const bytes = writeStandardMidi({ midiFile: { version: 1, ticksPerQuarterNote: 960, globalEvents: [] }, tracks: [{ name: 'Phrase', channel: 1, notes: [{ pitch: 60, startTime: 0, duration: 1, velocity: 80 }] }], durationBeats: 4 });
  const { document } = await importMidiScore(bytes, { title: 'MIDI pitch' });
  const editor = await createScoreEditor(document), noteId = inspectScoreDocument(document).notes.find(note => note.kind === 'pitched')!.id;
  const error = await thrown(async () => await editor.apply([{ type: 'set-pitch', noteId, pitch: { step: 'B', octave: 9 } }], 0));
  check(error, 'MIDI pitch must be an integer from 0 through 127.', 'MIDI 音高需要为 0 至 127 之间的整数。');
  assert.equal(inspectScoreDocument(editor.snapshot()).title, 'MIDI pitch');
  assert.equal(inspectScoreDocument(editor.snapshot()).notes.find(note => note.id === noteId)!.midiPitch, 60);
  assert.equal(editor.canUndo, false);
});

test('score editing and import failures retain their meaning in both UI languages', async t => {
  const check = localization(t), document = blank(), editor = await createScoreEditor(document);
  const cases: Array<[() => unknown, string, string]> = [
    [async () => await editor.apply([{ type: 'delete-note', noteId: 'missing' }], 0),
      'The selected note is no longer in this score.', '所选音符已从乐谱中移除。'],
    [() => editor.documentView('source', 'written', 'solo'), 'Choose a score source or a score layout.', '请选择一个乐谱来源或一个乐谱布局。'],
    [async () => await editor.undo(1), 'The score revision changed. Reload before editing.', '乐谱版本已变化，请重新载入后编辑。'],
    [() => parseScoreEdits([{ type: 'set-pitch', noteId: 'missing', pitch: { step: 'H', octave: 4 } }]),
      'Choose a valid score edit.', '请选择有效的乐谱编辑操作。'],
    [() => importScoreFile(Buffer.from([0xff]), 'score.musicxml'),
      'The XML contains malformed text bytes. Use UTF-8 or BOM-declared UTF-16.', 'XML 文本编码有误，请使用 UTF-8 或带字节序标记的 UTF-16。'],
    [() => importScoreDocument(document.xml.replace('<divisions>4</divisions>', '<divisions>invalid</divisions>')),
      'MusicXML divisions must be a finite decimal.', 'MusicXML 时值精度需要为有限数值。'],
    [() => importScoreDocument(document.xml.replace('<divisions>4</divisions>', '<divisions>0</divisions>')),
      'MusicXML divisions must be positive.', 'MusicXML 时值精度需要大于零。'],
    [() => importScoreDocument(document.xml.replace('<beat-type>4</beat-type>', '<beat-type>0</beat-type>')),
      'MusicXML contains an invalid time signature.', 'MusicXML 含无效拍号，请修正后重新导入。'],
    [() => blank('A\u0001title'), 'MusicXML contains characters or markup that cannot be saved.', 'MusicXML 含无法保存的字符或标记。'],
  ];
  for (const [operation, english, chinese] of cases) {
    const error = await thrown(operation);
    assert.equal(error.message, english);
    check(error, english, chinese);
  }
  assert.deepEqual(editor.snapshot(), document);
});

test('event transform diagnostics retain their selected-anchor meaning through the localized error formatter', async t => {
  const check = localization(t), score = createScoreDocument({ title: 'Anchors', parts: [{ id: 'P1', name: 'Piano', presetId: 'treble-staff' }], measures: 2, meter: { beats: 4, beatType: 4 } });
  const notes = inspectScoreDocument(score).notes, editor = await createScoreEditor(score);
  const error = await thrown(async () => await editor.apply([{ type: 'transform-events', mode: 'copy', noteIds: [notes[0]!.id], anchorNoteId: notes[1]!.id, target: { partId: 'P1', measureIndex: 1, offset: '0' } }], 0));
  check(error, 'Choose an anchor inside the selected events.', '请选择选区内的定位音符。'); assert.deepEqual(editor.snapshot(), score);
});

test('window save, conflict and closed-window errors reach the existing localized formatter', async t => {
  const check = localization(t), directory = await mkdtemp(join(tmpdir(), 'score-errors-i18n-'));
  const states: Array<Awaited<ReturnType<typeof createScoreWindowState>>> = [];
  t.after(async () => { await Promise.allSettled(states.map(state => state.close())); await rm(directory, { recursive: true, force: true }); });
  const session = await createSession(directory, { title: 'Score', projectKey: 'project', scope: { kind: 'selection', identity: 'set', label: 'Set' } });
  const options = { storageDirectory: directory, sessionId: session.id, projectKey: 'project' };
  const first = await createScoreWindowState(options); states.push(first);
  const second = await createScoreWindowState(options); states.push(second);
  const input = { draftId: first.snapshot().draft.id, expectedRevision: 0 };
  const noteId = inspectScoreDocument(first.snapshot().workspace.document).notes[0]!.id;
  await first.operate('edit', { ...input, edits: [{ type: 'set-pitch', noteId, pitch: { step: 'C', octave: 4 } }] });
  await assert.rejects(second.operate('edit', { ...input, edits: [{ type: 'set-pitch', noteId, pitch: { step: 'D', octave: 4 } }] }), error => {
    check(error, 'Another window changed this score. Reload the saved version or export your changes.', '其他窗口已修改此乐谱，请重新载入已保存版本，或导出当前更改。'); return true;
  });
  const restore = interceptStoredWrites(t, { beforeWrite(write) {
    if (write.key.endsWith(`${input.draftId}.jsonl`)) throw new Error('Internal storage failure');
  } });
  try {
    await assert.rejects(first.operate('edit', { ...input, expectedRevision: 1, edits: [{ type: 'set-pitch', noteId, pitch: { step: 'E', octave: 4 } }] }), error => {
      check(error, 'The score operation could not finish. Try again.', '乐谱操作未能完成，请重试。'); return true;
    });
  } finally { restore(); }
  assert.equal(first.snapshot().saveState, 'unsaved');
  await first.close();
  await assert.rejects(first.operate('state', {}), error => {
    check(error, 'This score window has closed. Reopen it to continue.', '乐谱窗口已关闭，请重新打开后继续。'); return true;
  });
});

test('transform pitch rejection gives an actionable localized reason and preserves the source without internal identifiers', async t => {
  const score = blank(), editor = await createScoreEditor(score), id = inspectScoreDocument(score).notes[0]!.id;
  const error = await thrown(async () => await editor.apply([{ type: 'transform-events', mode: 'copy', noteIds: [id], anchorNoteId: id, target: { partId: 'P1', measureIndex: 1, offset: '0' }, pitch: { basis: 'sounding', chromatic: 2, diatonic: 1 } }], 0));
  localization(t)(error, 'Select pitched notes before applying a pitch interval.', '请先选择有音高的音符，再应用音程。');
  assert.deepEqual(editor.snapshot(), score); assert.equal(editor.canUndo, false);
});

test('shared score timing errors localize actual command and playback diagnostics',async t=>{
  const check=localization(t),{exportScoreMidi}=await import('../../../src/score/midi-export.js');
  const xml=readFileSync(new URL('../../score/support/async-measures/async12.musicxml',import.meta.url),'utf8'),document=importScoreDocument(xml);
  check(await thrown(async ()=>await (await createScoreEditor(document)).apply([{type:'transform-events',mode:'move',noteIds:['P1n0'],anchorNoteId:'P1n0',target:{partId:'P1',sharedAt:'-1'}}],0)),
    'Choose a beat inside the score.','请选择乐谱内的拍点。');
  const origin=importScoreDocument(xml.replace('<part id="P2"><measure number="start">','<part id="P2"><measure number="start" non-controlling="yes">'));
  check(await thrown(async ()=>await (await createScoreEditor(origin)).apply([{type:'insert-measures',partId:'P1',staff:1,beforeMeasureIndex:1}],0)),
    'Part P2, measure 1 has no controlling origin.','分部 P2 的第 1 小节缺少共同控制起点。');
  const free=freeMeter(blank().xml);
  const id=inspectScoreDocument(free).notes[0]!.id;
  check(await thrown(async ()=>await (await createScoreEditor(free)).apply([{type:'set-duration',noteIds:[id],duration:{value:'breve',dots:0}}],0)),
    'Extending free meter requires an explicit measure duration.','自由节拍续接需要明确的小节时长。');
  const repeat=readFileSync(new URL('../../score/support/async-measures/repeat12.musicxml',import.meta.url),'utf8').replace(/(.*<part id="P2">)([^]*)/u,(_all,left:string,right:string)=>left+right.replace('times="2"','times="3"'));
  const repeatDocument=importScoreDocument(repeat),repeatBefore=JSON.parse(JSON.stringify(repeatDocument));
  const repeatError=await exportScoreMidi(repeatDocument).then(()=>assert.fail('expected repeat conflict'),error=>error);
  check(repeatError,
    'Part B (P2), measure P2-3, beat offset 3: Conflicting playback navigation declarations: Backward repeat (2) and Backward repeat (3). Other declaration: part A (P1), measure P1-2, beat offset 4.',
    '分部 B (P2) 第 P2-3 小节内偏移 3 拍：播放导航声明存在冲突：后反复（2） 与 后反复（3）。 另一处声明位于分部 A (P1) 第 P1-2 小节内偏移 4 拍。');
  assert.deepEqual(repeatDocument,repeatBefore);
  const endings=xml.replace('<part id="P1"><measure number="start">','<part id="P1"><measure number="start"><barline location="left"><ending number="1" type="start"/></barline>').replace('<part id="P2"><measure number="start">','<part id="P2"><measure number="start"><barline location="left"><ending number="2" type="start"/></barline>');
  const endingDocument=importScoreDocument(endings),endingBefore=JSON.parse(JSON.stringify(endingDocument));
  const endingError=await exportScoreMidi(endingDocument).then(()=>assert.fail('expected ending conflict'),error=>error);
  check(endingError,
    'Part B (P2), measure start, beat offset 0: Conflicting playback navigation declarations: Alternate ending (1) and Alternate ending (2). Other declaration: part A (P1), measure start, beat offset 0.',
    '分部 B (P2) 第 start 小节内偏移 0 拍：播放导航声明存在冲突：不同结尾（1） 与 不同结尾（2）。 另一处声明位于分部 A (P1) 第 start 小节内偏移 0 拍。');
  assert.deepEqual(endingDocument,endingBefore);
});


test('a projected note outside MusicXML octaves identifies its part, measure and note in both locales', async t => {
  const doc = importScoreDocument('<score-partwise><part-list><score-part id="C"><part-name>Clarinet</part-name></score-part></part-list><part id="C"><measure number="1"><attributes><divisions>1</divisions><transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes><note id="low"><pitch><step>C</step><octave>0</octave></pitch><duration>1</duration></note></measure></part></score-partwise>');
  const editor = await createScoreEditor(doc);
  localization(t)(await thrown(() => editor.documentView(undefined, 'concert')),
    'Note low in part C, measure 1, falls outside MusicXML octaves 0–9.', '分部 C 第 1 小节的音符 low 超出 MusicXML 八度范围（0–9）。');
});
