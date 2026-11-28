import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import type { ScoreOwnerEdit } from '../../../src/score/types.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

const source = importScoreDocument(`<score-partwise xmlns:x="urn:extension"><part-list><score-part id="P"><part-name>Duo</part-name></score-part></part-list><part id="P">
  <measure number="11a"><attributes><divisions>2</divisions>
    <key id="key"><key-step>F</key-step><key-alter>0.5</key-alter><key-accidental>quarter-sharp</key-accidental>
    <key-step>B</key-step><key-alter>-1</key-alter><key-octave number="2">3</key-octave></key>
    <time id="dual"><beats>2+3</beats><beat-type>8</beat-type>
    <interchangeable><time-relation>equals</time-relation><beats>3+2</beats><beat-type>8</beat-type></interchangeable></time>
    <staves>2</staves><clef id="tab"><sign>TAB</sign><line>5</line></clef>
    <clef id="extra" number="2" additional="yes"><sign>C</sign><line>3</line><clef-octave-change>-1</clef-octave-change></clef></attributes>
    <note id="a"><pitch><step>C</step><octave>4</octave></pitch><duration>5</duration><staff>2</staff></note></measure>
  <measure number="11b"><attributes><time id="free"><senza-misura>ad lib.</senza-misura></time></attributes>
    <note id="b"><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration><staff>2</staff></note></measure>
  </part></score-partwise>`);

test('the native declaration picker opens its exact notation and closes without changing the score or history', async t => {
  const h = await scoreWorkspaceHarness(t, source, undefined, { locale: 'zh-CN' });
  const before = h.editor.snapshot(), original = inspectScoreDocument(before);
  const cases = [
    ['dual', ['(2+3)/8 = (3+2)/8', '11a']],
    ['free', ['自由节拍', 'ad lib.', '11b']],
    ['tab', ['TAB5', '11a']],
    ['extra', ['附加谱号（C）', '-1', '11a']],
    ['key', ['F(+0.5)', 'B♭3', '11a']],
  ] as const;
  for (const [id, notation] of cases) {
    h.control('Select annotation…').click();
    const picker = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-selection]')!;
    const option = [...picker.options].find(choice => notation.every(token => choice.textContent.includes(token)));
    assert.ok(option, `${id} in ${[...picker.options].map(item => item.textContent).join(' / ')}`);
    picker.value = option.value;
    picker.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
    await h.view.whenIdle();
    assert.equal(h.decoration().declarationId, id);
    const form = h.view.element.querySelector<HTMLElement>('.score-annotation-properties')!;
    const summary = form.querySelector('output')!.textContent;
    assert.ok(notation.every(token => summary.includes(token)), summary);
    assert.equal(form.querySelector('input,select'), null);
    const close = h.control('Cancel annotation');
    assert.equal(close.textContent, '关闭');
    assert.equal(h.dom.window.document.activeElement, close);
    assert.equal(form.querySelector('[data-score-action=apply-annotation]'), null);
    form.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await h.key('Delete');
    const declaration = original.declarations.find(entry => entry.id === id)!;
    const {partId, measureIndex, offset, staff} = declaration;
    const edit: ScoreOwnerEdit = declaration.kind === 'clef' ? {type:'set-clef',partId,measureIndex,offset,staff:staff!,clef:'bass',declarationId:id}
      : declaration.kind === 'key-signature' ? {type:'set-key-signature',partId,measureIndex,offset,staff,fifths:1,mode:'major',declarationId:id}
      : {type:'set-time-signature',partId,measureIndex,offset,scope:'part',groups:[{beats:2,beatType:4}],declarationId:id};
    for (const command of [edit, {type:'move-declaration',declarationId:id,position:{partId,measureIndex,offset:'1/2',staff}},
      {type:'delete-declaration',declarationId:id}] as const) {
      await assert.rejects(h.editor.apply([command], before.revision), /original notation|editable part-wide time signature/);
    }
    if (id === 'dual') close.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key:'Escape',bubbles:true }));
    else close.click();
    assert.equal(form.isConnected, false);
  }
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.editor.snapshot(), before);
  assert.deepEqual([h.editor.canUndo, h.editor.canRedo], [false,false]);
});

test('a dual meter identifies the independent appearance of both written fractions', async t => {
  const doc = importScoreDocument(source.xml.replace(/<time id="dual">[\s\S]*?<\/time>/u,
    '<time id="dual" symbol="common"><beats>4</beats><beat-type>4</beat-type>' +
    '<interchangeable symbol="cut"><time-relation>equals</time-relation><beats>2</beats><beat-type>2</beat-type></interchangeable></time>'));
  for (const [locale, expected] of [['en', 'Common time (4/4) = Cut time (2/2)'], ['zh-CN', '四四拍符号 (4/4) = 二二拍符号 (2/2)']] as const) {
    const h = await scoreWorkspaceHarness(t, doc, undefined, { locale });
    h.control('Select annotation…').click();
    const picker = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-selection]')!;
    const choice = [...picker.options].find(option => option.textContent.includes(expected));
    assert.ok(choice, [...picker.options].map(option => option.textContent).join(' / '));
    picker.value = choice.value;
    picker.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
    await h.view.whenIdle();
    assert.equal(h.decoration().declarationId, 'dual');
    assert.ok(h.view.element.querySelector('.score-annotation-properties output')!.textContent.includes(expected));
    assert.deepEqual(h.editor.snapshot(), doc);
  }
});

test('closing a native summary with host writes disabled returns focus to the score menu', async t => {
  const h = await scoreWorkspaceHarness(t, source);
  h.view.setReadOnly(true);
  const menu = h.view.element.querySelector<HTMLElement>('[role=menu][aria-label=Score]')!;
  const toggle = menu.previousElementSibling as HTMLButtonElement;
  for (const dismiss of ['Close', 'Escape']) {
    toggle.click();
    h.control('Select annotation…').click();
    const picker = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-selection]')!;
    picker.value = [...picker.options].find(option => option.textContent.includes('TAB5'))!.value;
    picker.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
    await h.view.whenIdle();
    assert.equal(h.decoration().declarationId, 'tab');
    const form = h.view.element.querySelector<HTMLElement>('.score-annotation-properties')!;
    const close = h.control('Cancel annotation');
    assert.equal(close.disabled, false);
    assert.equal(h.dom.window.document.activeElement, close);
    if (dismiss === 'Close') close.click();
    else close.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(form.isConnected, false);
    assert.equal(h.dom.window.document.activeElement, toggle);
    assert.equal(toggle.disabled, false);
  }
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.editor.snapshot(), source);
  assert.deepEqual([h.editor.canUndo, h.editor.canRedo], [false, false]);
});

test('native key summaries in repeated bars use the selected staff meter and declaration identity', async t => {
  const setup = '<attributes><divisions>4</divisions><time number="1"><beats>4</beats><beat-type>4</beat-type></time>' +
    '<time number="2"><beats>8</beats><beat-type>8</beat-type><interchangeable><beats>4</beats><beat-type>4</beat-type></interchangeable></time><staves>2</staves></attributes>';
  function bar(id: string, attributes = '') {
    return '<measure number="007">' + attributes + '<note><rest/><duration>4</duration><staff>2</staff></note>' +
      '<attributes><key number="2" id="' + id + '"><key-step>F</key-step><key-alter>0.5</key-alter></key></attributes>' +
      '<note><rest/><duration>12</duration><staff>2</staff></note></measure>';
  }
  const score = importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Duo</part-name></score-part></part-list>' +
    '<part id="P">' + bar('first-key', setup) + bar('second-key') + '</part></score-partwise>');
  const h = await scoreWorkspaceHarness(t, score);
  h.view.setReadOnly(true);
  h.control('Select annotation…').click();
  const picker = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-selection]')!;
  const keys = [...picker.options].filter(option => option.textContent.includes('F(+0.5)'));
  assert.equal(keys.length, 2);
  assert.notEqual(keys[0]!.textContent, keys[1]!.textContent);
  for (const option of keys) assert.match(option.textContent, /Staff 2 · Measure 007 · Beat 3 \(1\/8\)/);
  picker.value = keys[1]!.value;
  picker.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  await h.view.whenIdle();
  assert.equal(h.decoration().declarationId, 'second-key');
  const close = h.control('Cancel annotation');
  const summary = h.view.element.querySelector('.score-annotation-properties output')!;
  h.dom.window.document.documentElement.lang = 'zh-CN';
  h.view.translate();
  assert.match(summary.textContent, /F\(\+0\.5\).*谱表 2 · 第 007 小节 · 第 3 拍（1\/8）/);
  assert.equal(h.dom.window.document.activeElement, close);
  close.click();
  assert.equal(summary.isConnected, false);
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.editor.snapshot(), score);
});

test('key summaries localize written accidentals and keep explicit glyph names and unknown spellings', async t => {
  const key = '<key id="ink"><key-step>B</key-step><key-alter>0.0</key-alter><key-accidental>natural</key-accidental>' +
    '<key-step>F</key-step><key-alter>-.50</key-alter><key-accidental>quarter-flat</key-accidental>' +
    '<key-step>D</key-step><key-alter>2</key-alter><key-accidental smufl="accidentalSharpSharp">sharp-sharp</key-accidental>' +
    '<key-step>A</key-step><key-alter>1</key-alter><key-accidental>sharp-up</key-accidental>' +
    '<key-step>C</key-step><key-alter>0.5</key-alter><key-accidental smufl="accidentalSori">other</key-accidental>' +
    '<key-step>E</key-step><key-alter>-1</key-alter><key-accidental>custom-flat</key-accidental>' +
    '<key-octave number="2">2</key-octave><key-octave number="1">5</key-octave></key>';
  const score = importScoreDocument(source.xml.replace(/<key id="key">[\s\S]*?<\/key>/u, key));
  const cases = [
    ['zh-CN', ['B♮5 (还原号)', 'F(-0.5)2 (半降记号)', 'D𝄪 (两个升号 · accidentalSharpSharp)', 'A♯ (带向上箭头的升号)']],
    ['en', ['B♮5 (Natural)', 'F(-0.5)2 (Quarter flat)', 'D𝄪 (Two sharp signs · accidentalSharpSharp)', 'A♯ (Sharp with up arrow)']],
  ] as const;
  for (const [locale, spellings] of cases) {
    const h = await scoreWorkspaceHarness(t, score, undefined, {locale});
    h.control('Select annotation…').click();
    const picker = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-selection]')!;
    const selected = [...picker.options].find(option => option.textContent.includes('B♮5'))!;
    const labels = [...spellings, 'C(+0.5) (accidentalSori)', 'E♭ (custom-flat)'];
    for (const text of labels) assert.ok(selected.textContent.includes(text), selected.textContent);
    picker.value = selected.value;
    picker.dispatchEvent(new h.dom.window.Event('change', {bubbles:true}));
    await h.view.whenIdle();
    assert.equal(h.decoration().declarationId, 'ink');
    const form = h.view.element.querySelector('.score-annotation-properties')!;
    const summary = form.querySelector('output')!.textContent;
    for (const text of labels) assert.ok(summary.includes(text), summary);
    assert.equal(form.querySelector('input,select'), null);
    assert.deepEqual(h.editor.snapshot(), score);
  }
});

test('traditional key summaries distinguish current and cancellation octaves in repeated bars', async t => {
  function bar(id: string, current: number, cancelled: number) {
    return '<measure number="007"><attributes><divisions>1</divisions><key id="' + id + '">' +
      '<cancel>1</cancel><fifths>-1</fifths><mode>dorian</mode>' +
      '<key-octave number="1" cancel="yes">' + cancelled + '</key-octave><key-octave number="1">' + current +
      '</key-octave></key></attributes><note><rest/><duration>1</duration></note></measure>';
  }
  const score = importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Keys</part-name></score-part></part-list>' +
    '<part id="P">' + bar('k1', 2, 5) + bar('k2', 5, 3) + '</part></score-partwise>');
  for (const locale of ['en', 'zh-CN'] as const) {
    const h = await scoreWorkspaceHarness(t, score, undefined, {locale});
    for (const [id, current, cancelled] of [['k1', 2, 5], ['k2', 5, 3]] as const) {
      const expected = locale === 'en' ? ['Key accidental 1 at octave ' + current, 'Cancellation accidental 1 at octave ' + cancelled]
        : ['本调第 1 个记号（八度 ' + current + '）', '第 1 个还原记号（八度 ' + cancelled + '）'];
      h.control('Select annotation…').click();
      const pick = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-selection]')!;
      const matches = [...pick.options].filter(option => expected.every(value => option.textContent.includes(value)));
      assert.equal(matches.length, 1, [...pick.options].map(option => option.textContent).join(' / '));
      pick.value = matches[0]!.value;
      pick.dispatchEvent(new h.dom.window.Event('change', {bubbles:true}));
      await h.view.whenIdle();
      assert.equal(h.decoration().declarationId, id);
      const form = h.view.element.querySelector('.score-annotation-properties')!;
      for (const value of expected) assert.ok(form.querySelector('output')!.textContent.includes(value));
      assert.equal(form.querySelector('input,select'), null);
      h.control('Cancel annotation').click();
      assert.equal(form.isConnected, false);
    }
    assert.deepEqual(h.editor.snapshot(), score);
    assert.deepEqual(h.calls, []);
  }
});
