import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { importScoreDocument } from '../../../src/score/document.js';
import { exportScoreMidi } from '../../../src/score/midi-export.js';
import { ScoreError } from '../../../src/score/types.js';
import type { UiMessage } from '../../../src/i18n/ui-message.js';
import { serializeUiI18nData } from '../../../src/ui/i18n/messages.js';

function formatter(t: test.TestContext) {
  const script = readFileSync(new URL('../../../src/ui/client/i18n.script.html', import.meta.url), 'utf8').replace('__UI_I18N__', serializeUiI18nData());
  const dom = new JSDOM(`<output></output><script>${script}</script>`, { runScripts: 'dangerously' });
  t.after(() => dom.window.close());
  const i18n = (dom.window as unknown as { LiveSmithI18n: { configure(locale: string): void; format(message: UiMessage): string } }).LiveSmithI18n;
  return (error: ScoreError, english: string, chinese: string) => {
    assert.equal(error.message, english);
    const message: UiMessage = JSON.parse(JSON.stringify(error.displayMessage));
    for (const [locale, expected] of [['en', english], ['zh-CN', chinese]] as const) {
      i18n.configure(locale);
      dom.window.document.querySelector('output')!.textContent = i18n.format(message);
      assert.equal(dom.window.document.querySelector('output')!.textContent, expected);
    }
  };
}
async function exportError(content: string, declaration = ''): Promise<ScoreError> {
  const document = importScoreDocument(`<score-partwise><part-list><score-part id="P1"><part-name>Piano</part-name>${declaration}</score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>12</divisions></attributes>${content}<note><pitch><step>C</step><octave>4</octave></pitch><duration>12</duration><type>quarter</type></note></measure></part></score-partwise>`);
  let caught: ScoreError | undefined;
  await assert.rejects(exportScoreMidi(document), error => { assert.ok(error instanceof ScoreError); caught = error; return true; });
  return caught!;
}

test('MIDI export numeric errors translate nested field labels and retain English diagnostics', async t => {
  const check = formatter(t);
  const tempo = await exportError('<sound tempo="invalid"/>');
  check(tempo, 'MIDI export requires a finite tempo.', '导出 MIDI 需要有效的播放速度数值。');
  assert.deepEqual(tempo.displayMessage, { source: 'MIDI export requires a finite {label}.', values: { label: { source: 'tempo', values: {} } } });
  const program = await exportError('', '<midi-instrument id="I1"><midi-program>129</midi-program></midi-instrument>');
  check(program, 'MIDI export cannot represent this MIDI program.', 'MIDI 音色编号超出 MIDI 导出支持范围。');
});

test('MIDI export formats unsupported MusicXML identifiers as raw protocol data', async t => {
  const check = formatter(t);
  const attribute = await exportError('<sound pan="0"/>');
  check(attribute, 'MIDI export does not yet interpret the explicit sound attribute pan.', 'MIDI 导出暂不支持 sound 属性 pan。');
  assert.deepEqual(attribute.displayMessage, { source: 'MIDI export does not yet interpret the explicit sound attribute {attribute}.', values: { attribute: 'pan' } });
  const element = await exportError('<sound><swing><straight/></swing></sound>');
  check(element, 'MIDI export does not yet interpret explicit sound swing.', 'MIDI 导出暂不支持 sound 子元素 swing。');
  assert.deepEqual(element.displayMessage, { source: 'MIDI export does not yet interpret explicit sound {element}.', values: { element: 'swing' } });
});

test('MIDI export grace and repeat failures reach the same localized formatter', async t => {
  const check = formatter(t);
  check(await exportError('<note><grace steal-time-following="100"/><pitch><step>D</step><octave>4</octave></pitch><type>eighth</type></note>'),
    'Grace borrowing leaves an adjacent note without positive duration.', '装饰音借时后相邻音符的时值不足，请减少借时比例。');
  check(await exportError('<barline location="left"><repeat direction="forward"/></barline>'),
    'A forward repeat has no closing backward repeat.', '前反复记号缺少对应的后反复记号，请补全反复范围。');
});

test('mixed source conflicts, unavailable Clip and invalid bindings reach the localized formatter', async t => {
  const check = formatter(t);
  const { scorePerformanceView } = await import('../../../src/score/performance-groups.js');
  const { projectLinkedClip } = await import('../../../src/score/linked-clip-projection.js');
  const { snapshotScoreDocument } = await import('../../../src/score/snapshot.js');
  const xml = importScoreDocument('<score-partwise><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions></attributes><note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note></measure></part></score-partwise>');
  const score = scorePerformanceView(xml);
  const group = (id: string, tempo: string) => ({ id, kind: 'midi' as const, parts: [], endpointResiduals: [], performance: { version: 1 as const, format: 0 as const, ticksPerQuarterNote: 480, nextNoteId: 1,
    tracks: [{ id: 'track', events: [{ id: 'tempo', tick: 0, kind: 'meta' as const, metaType: 0x51, dataBase64: tempo }, { id: 'end', tick: 1920, kind: 'meta' as const, metaType: 0x2f, dataBase64: '' }] }] } });
  score.groups.push(group('a', 'B6Eg'), group('b', 'CSfA'));
  let conflict: ScoreError | undefined;
  await assert.rejects(exportScoreMidi(score), error => { assert.ok(error instanceof ScoreError); conflict = error; return true; });
  check(conflict!, 'Mixed sources have conflicting effective tempo or meter.', '不同来源的播放速度或拍号存在冲突，请先统一后再导出。');
  await assert.rejects(projectLinkedClip(score, 'missing', 'P1'), error => {
    assert.ok(error instanceof ScoreError);
    check(error, 'The linked Clip source group is unavailable.', '已关联的 Clip 来源不可用，请重新选择 Clip。'); return true;
  });
  assert.throws(() => snapshotScoreDocument({ ...score, bindings: [{ noteId: 'missing', source: { groupId: 'a', sourceId: 'private-id' } }] }), error => {
    assert.ok(error instanceof ScoreError);
    check(error, 'Invalid score document: invalid binding.', '乐谱的音符来源绑定无效。'); return true;
  });
});

test('a MIDI note spanning a port change produces a localized mixed-export error', async t => {
  const { writeMidi } = await import('midi-file');
  const { importMidiScore } = await import('../../../src/score/midi.js');
  const { scorePerformanceView } = await import('../../../src/score/performance-groups.js');
  const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[
    { type: 'noteOn', channel: 0, noteNumber: 60, velocity: 80, deltaTime: 0 },
    { type: 'portPrefix', port: 1, deltaTime: 240 },
    { type: 'noteOff', channel: 0, noteNumber: 60, velocity: 64, deltaTime: 240 },
    { type: 'endOfTrack', deltaTime: 0 },
  ]] }));
  const score = scorePerformanceView((await importMidiScore(bytes, { title: 'Port change' })).document);
  score.groups.push({ id: 'empty', kind: 'clip', sources: [], sourceOrigin: '0', endpointResiduals: [] });
  let caught: ScoreError | undefined;
  await assert.rejects(exportScoreMidi(score), error => { assert.ok(error instanceof ScoreError); caught = error; return true; });
  formatter(t)(caught!, 'A MIDI note crosses a source port change.', 'MIDI 音符跨越来源端口切换，无法保留其播放目标。');
});
