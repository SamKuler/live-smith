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
  return (error: { message: string; displayMessage: UiMessage }, english: string, chinese: string) => {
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

test('MIDI export identifies the authored part, measure and musical instruction in both locales', async t => {
  const check = formatter(t);
  check(await exportError('<sound fine="3.5"/>'),
    'Part Piano (P1), measure 1, beat offset 0: This Fine duration (3.5) is not yet supported. Export MusicXML to preserve it.',
    '分部 Piano (P1) 第 1 小节内偏移 0 拍：Fine 时值 3.5 暂未支持。请导出 MusicXML 保留原始内容。');
  check(await exportError('<sound pan="0"/>'),
    'Part Piano (P1), measure 1: MIDI export cannot render playback attribute pan. Export MusicXML to preserve the score.',
    '分部 Piano (P1) 的第 1 小节包含当前 MIDI 导出尚未支持的 播放属性 pan。请导出 MusicXML 保存完整乐谱。');
  check(await exportError('<sound><swing><straight/></swing></sound>'),
    'Part Piano (P1), measure 1: MIDI export cannot render playback instruction swing. Export MusicXML to preserve the score.',
    '分部 Piano (P1) 的第 1 小节包含当前 MIDI 导出尚未支持的 播放指令 swing。请导出 MusicXML 保存完整乐谱。');
});

test('MIDI export grace and repeat failures reach the same localized formatter', async t => {
  const check = formatter(t);
  check(await exportError('<note><grace steal-time-following="100"/><pitch><step>D</step><octave>4</octave></pitch><type>eighth</type></note>'),
    'Grace borrowing leaves an adjacent note without positive duration.', '装饰音借时后相邻音符的时值不足，请减少借时比例。');
  check(await exportError('<barline location="left"><repeat direction="forward"/></barline>'),
    'Part Piano (P1), measure 1, beat offset 0: A forward repeat has no closing backward repeat.', '分部 Piano (P1) 第 1 小节内偏移 0 拍：前反复记号缺少对应的后反复记号，请补全反复范围。');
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

test('a MIDI note-off on another port fails admission with a localized pairing error', async t => {
  const { writeMidi } = await import('midi-file');
  const { importMidiScore } = await import('../../../src/score/midi.js');
  const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[
    { type: 'noteOn', channel: 0, noteNumber: 60, velocity: 80, deltaTime: 0 },
    { type: 'portPrefix', port: 1, deltaTime: 240 },
    { type: 'noteOff', channel: 0, noteNumber: 60, velocity: 64, deltaTime: 240 },
    { type: 'endOfTrack', deltaTime: 0 },
  ]] }));
  const { MidiPerformanceError } = await import('../../../src/score/midi-performance.js');
  await assert.rejects(importMidiScore(bytes, { title: 'Port change' }), error => {
    assert.ok(error instanceof MidiPerformanceError);
    formatter(t)(error, 'MIDI performance contains notes without a matching note-off.', 'MIDI 演奏中有音符缺少对应的释键事件。');
    return true;
  });
});

test('uncertain complete tie ownership uses the existing localized score error boundary', async t => {
  const { sourceContextScore } = await import('../../score/support/playback-source-context.js');
  const { projectLinkedClip } = await import('../../../src/score/linked-clip-projection.js');
  const check = formatter(t);
  await assert.rejects(projectLinkedClip(sourceContextScore('conditional-direction'), 'target', 'P'), error => {
    assert.ok(error instanceof ScoreError);
    check(error, 'The score contains an ambiguous tie source. Export MIDI to preserve its playback.', '乐谱中的延音来源存在歧义。请导出 MIDI 保留演奏结果。');
    return true;
  });
});

test('navigation errors show standard musical names in the actual localized DOM message', async t => {
  const check = formatter(t);
  for (const [attribute, english, chinese] of [['dalsegno', 'Dal segno (D.S.)', 'D.S.（从记号反复）'], ['tocoda', 'To Coda', 'To Coda（跳至尾声）']] as const) {
    check(await exportError(`<sound ${attribute}="MISSING"/>`),
      `Part Piano (P1), measure 1, beat offset 0: Playback jump ${english} has no matching named target MISSING.`,
      `分部 Piano (P1) 第 1 小节内偏移 0 拍：播放跳转 ${chinese} 缺少匹配的命名目标 MISSING。`);
  }
});

test('restored map conflicts identify both authored positions in the actual localized DOM message', async t => {
  const body = (id: string, tempo: number) => `<part id="${id}"><measure number="A"><attributes><divisions>1</divisions></attributes><forward><duration>1</duration></forward>${id === 'P' ? '<sound tocoda="Z" time-only="1"/>' : ''}</measure><measure number="B"><sound tempo="${tempo}"/><forward><duration>1</duration></forward></measure><measure number="C">${id === 'P' ? '<sound coda="Z"/>' : ''}<forward><duration>1</duration></forward></measure></part>`;
  const document = importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part><score-part id="Q"><part-name>Other</part-name></score-part></part-list>${body('P', 60)}${body('Q', 90)}</score-partwise>`);
  let captured: ScoreError | undefined;
  await assert.rejects(exportScoreMidi(document), error => { assert.ok(error instanceof ScoreError); captured = error; return true; });
  formatter(t)(captured!,
    'Parts contain conflicting simultaneous tempo or meter changes between Part Piano (P), measure B, beat offset 0 and Part Other (Q), measure B, beat offset 0.',
    '播放速度或拍号存在冲突：分部 Piano (P) 第 B 小节内偏移 0 拍 与 分部 Other (Q) 第 B 小节内偏移 0 拍。');
});

test('ambiguous target-phase actions name both actual musical declarations in the localized DOM', async t => {
  const forward = '<forward><duration>1</duration></forward>', measure = (body: string, index: number) => `<measure number="${index}">${index === 1 ? '<attributes><divisions>1</divisions></attributes>' : ''}${body}</measure>`;
  const document = importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part><score-part id="Q"><part-name>Other</part-name></score-part></part-list><part id="P">${measure(forward + '<sound tocoda="Z" time-only="1"/>', 1)}${measure(forward, 2)}${measure('<sound fine="yes" time-only="1"/>' + forward, 3)}</part><part id="Q">${measure(forward, 1)}${measure(forward, 2)}${measure('<sound coda="Z"/>' + forward, 3)}</part></score-partwise>`);
  let captured: ScoreError | undefined;
  await assert.rejects(exportScoreMidi(document), error => { assert.ok(error instanceof ScoreError); captured = error; return true; });
  formatter(t)(captured!, 'Part Other (Q), measure 3, beat offset 0: The order of Coda (Z) and Fine is ambiguous. Other declaration: part Piano (P), measure 3, beat offset 0.', '分部 Other (Q) 第 3 小节内偏移 0 拍：Coda（尾声）（Z） 与 Fine（终止） 的先后顺序尚不明确。 另一处声明位于分部 Piano (P) 第 3 小节内偏移 0 拍。');
});
