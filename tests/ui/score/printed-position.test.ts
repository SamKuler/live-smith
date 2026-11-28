import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { createScoreOwnerEditor } from '../../../src/score/editor.js';
import { projectFromLeaf } from '../../../src/score/project.js';
import { scoreWorkspaceState } from '../../../src/score/workspace-state.js';
import { scoreWorkspaceHarness as harness } from './support/workspace.js';

type Workspace = Awaited<ReturnType<typeof harness>>;
const attrs = '<attributes><divisions>2</divisions><time><beats>4</beats><beat-type>8</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>';
const note = (id: string, duration = 4) => `<note id="${id}"><pitch><step>C</step><octave>4</octave></pitch><duration>${duration}</duration><voice>1</voice><type>half</type></note>`;
const parts = (body: string, second = '') => importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Choir</part-name></score-part>${second ? '<score-part id="Q"><part-name>Solo</part-name></score-part>' : ''}</part-list><part id="P">${body}</part>${second ? '<part id="Q">'+second+'</part>' : ''}</score-partwise>`);
const select = (h: Workspace, name: string) => h.view.element.querySelector<HTMLSelectElement>(`select[name="${name}"]`)!;
function change(h: Workspace, name: string, value: string) {
  const field = h.view.element.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)!;
  field.value = value;
  field.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  field.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
}
const footer = (h: Workspace) => h.view.element.querySelector('.score-current-position')!.textContent!;
const addWords = (h: Workspace, text: string) => { h.control('Add annotation…').click(); change(h, 'annotation-text', text); };

test('measure choices retain printed numbers, order, keyboard focus and the actual text edit address', async t => {
  const score = parts(['10', '10', '', '0012'].map((number, i) => `<measure number="${number}">${!i ? attrs : ''}${note('n'+i)}</measure>`).join(''), '<measure number="0">'+attrs+note('solo')+'</measure>');
  const h = await harness(t, score);
  await h.view.whenIdle(); await h.clickNote('n0');
  const cursor = select(h, 'cursor-measure');
  const labels = () => [...cursor.options].map(option => option.textContent);
  assert.deepEqual(labels().slice(1), ['10 (bar in score order 1)', '10 (bar in score order 2)', 'Bar in score order 3', '0012', 'After the last measure']);
  const first = cursor.options[1];
  await h.clickNote('n1'); assert.equal(cursor.options[1], first); assert.equal(cursor.value, '2');
  assert.match(footer(h), /Measure 10 · Beat 1 \(1\/8\)/);
  cursor.focus(); h.dom.window.document.documentElement.lang = 'zh-CN'; h.view.translate();
  assert.equal(h.dom.window.document.activeElement, cursor); assert.equal(cursor.value, '2');
  assert.match(cursor.selectedOptions[0]!.textContent!, /10.*第 2 小节/);
  h.dom.window.document.documentElement.lang = 'en'; h.view.translate();
  for (const [i, text] of [[0, 'One'], [1, 'Two']] as const) {
    await h.clickNote('n1'); addWords(h, text);
    const field = select(h, 'annotation-position-measure');
    change(h, field.name, String(i + 1)); assert.match(field.selectedOptions[0]!.textContent!, /^10 /);
    field.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    assert.equal(h.calls.length, i);
    h.control('Apply annotation').click(); await h.view.whenIdle();
    const saved = inspectScoreDocument(h.editor.snapshot()).annotations.find(mark => mark.kind === 'words' && mark.text === text);
    assert.equal(saved?.position.measureIndex, i); assert.equal(saved.position.partId, 'P');
  }
  await h.clickNote('n3'); addWords(h, 'Long bar');
  change(h, 'annotation-position-part', 'Q');
  const field = select(h, 'annotation-position-measure');
  assert.equal(field.value, ''); assert.equal(field.checkValidity(), false); assert.equal([...field.options].some(o => o.value === '4'), false);
  h.control('Apply annotation').click(); await h.view.whenIdle(); assert.equal(h.calls.length, 2);
  change(h, 'annotation-position-measure', '1'); assert.equal(field.selectedOptions[0]!.textContent, '0');
  h.control('Apply annotation').click(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).annotations.find(mark => mark.kind === 'words' && mark.text === 'Long bar')?.position.partId, 'Q');
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).annotations.some(mark => mark.kind === 'words' && mark.text === 'Long bar'), false);
  await h.clickNote('n3'); change(h, 'cursor-part', 'Q'); assert.equal(cursor.selectedOptions[0]!.textContent, '0');
  change(h, 'cursor-measure', '2'); assert.match(footer(h), /After the last measure/);
  change(h, 'cursor-beat', '2'); assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-beat]')!.checkValidity(), false);
});

test('picking an endpoint on another part uses its own printed bar, beat unit and note identity', async t => {
  const h = await harness(t, parts('<measure number="10">'+attrs+note('s')+'</measure>', '<measure number="A-10a">'+attrs.replace('<beat-type>8', '<beat-type>4')+note('q0', 2)+note('q1', 2)+'</measure>'));
  await h.view.whenIdle(); await h.clickNote('s'); h.control('Add annotation…').click(); change(h, 'annotation-type', 'slur');
  h.control('Pick end').click(); await h.clickNote('q1');
  const outputs = [...h.view.element.querySelectorAll('.score-position-fields output')].map(node => node.textContent!);
  assert.ok(outputs.some(text => text.includes('Choir · Measure 10 · Beat 1 (1/8)')));
  assert.ok(outputs.some(text => text.includes('Solo · Measure A-10a · Beat 2 (1/4)')));
  change(h, 'annotation-type', 'wedge'); h.control('Pick end').click(); await h.clickNote('q1');
  assert.equal(select(h, 'annotation-end-part').value, 'Q');
  assert.equal(select(h, 'annotation-end-measure').selectedOptions[0]!.textContent, 'A-10a');
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=annotation-end-beat]')!.value, '2');
  assert.equal(h.calls.length, 0);
});

test('cropped project bars and native source bars resolve against the current view when editing', async t => {
  const leaf = parts('<measure number="0" implicit="yes">'+attrs+note('p',2)+'</measure><measure number="A-10a"><barline location="left"><repeat direction="forward"/></barline>'+note('r')+'<barline location="right"><repeat direction="backward"/></barline></measure><measure number="0012">'+note('last')+'</measure>');
  const project = projectFromLeaf(leaf), sourceId = project.sources[0]!.id;
  const owner = await createScoreOwnerEditor({ ...project, occurrences: [{ id: 'crop', sourceId, sourceStart: '2', sourceEnd: '6', at: '2' }] });
  let source: string | undefined;
  const h = await harness(t, leaf, undefined, { workspace: scoreWorkspaceState(owner), actions: {
    async sourceView(id) { source = id; return scoreWorkspaceState(owner, id); },
    async edit(commands, revision) {
      await owner.apply(JSON.parse(JSON.stringify(commands)), revision, source ? { sourceId: source } : {});
      return scoreWorkspaceState(owner, source);
    },
    async history(direction, revision) { await owner[direction](revision); return scoreWorkspaceState(owner, source); },
  } });
  await h.view.whenIdle();
  const projected = inspectScoreDocument(owner.documentView()), part = projected.parts[0]!;
  const cropped = projected.notes.find(n => n.kind === 'pitched' && part.measures[n.measureIndex]!.number === 'A-10a.1')!;
  await h.clickNote(cropped.id); assert.match(footer(h), /Measure A-10a\.1/);
  addWords(h, 'Projection'); const bar = select(h, 'annotation-position-measure');
  assert.ok([...bar.options].some(o => /Bar in score order/.test(o.textContent!)));
  assert.equal(bar.value, String(cropped.measureIndex + 1));
  h.control('Apply annotation').click(); await h.view.whenIdle();
  const saved = () => inspectScoreDocument(owner.documentView(sourceId)).annotations.filter(mark => mark.kind === 'words');
  const projectedWrite = saved().find(mark => mark.text === 'Projection'); assert.equal(projectedWrite?.position.measureIndex, 1); assert.equal(projectedWrite.position.offset, '1');
  change(h, 'score-source', sourceId); await h.view.whenIdle();
  await h.clickNote('r'); assert.match(footer(h), /Measure A-10a ·/);
  addWords(h, 'Source'); const native = select(h, 'annotation-position-measure');
  assert.equal(native.value, '2'); assert.equal(native.selectedOptions[0]!.textContent, 'A-10a');
  h.control('Apply annotation').click(); await h.view.whenIdle();
  assert.equal(saved().find(mark => mark.text === 'Source')?.position.offset, '0');
});

test('copy requires a new destination when the same ordinal changes between a bar and append', async t => {
  const h = await harness(t, parts('<measure number="10">'+attrs+note('first')+'</measure><measure number="11">'+note('next')+'</measure>', '<measure number="07">'+attrs+note('short')+'</measure>'));
  await h.view.whenIdle(); await h.clickNote('next'); h.control('Copy to…').click();
  const field = select(h, 'transform-measure'), submit = h.view.element.querySelector<HTMLButtonElement>('.score-transform-properties [data-label=Apply]')!;
  change(h, 'transform-part-0', 'Q'); assert.equal(field.value, '');
  submit.click(); await h.view.whenIdle(); assert.equal(h.calls.length, 0);
  change(h, 'transform-measure', '2'); change(h, 'transform-part-0', 'P'); assert.equal(field.value, '');
  submit.click(); await h.view.whenIdle(); assert.equal(h.editor.snapshot().revision, 0);
  change(h, 'transform-measure', '1'); change(h, 'transform-part-0', 'Q');
  assert.equal(field.selectedOptions[0]!.textContent, '07');
  change(h, 'transform-measure', '2'); submit.click(); await h.view.whenIdle();
  const result = inspectScoreDocument(h.editor.snapshot());
  assert.equal(h.editor.snapshot().revision, 1);
  assert.deepEqual(result.parts.find(part => part.id === 'Q')!.measures.map(bar => bar.number), ['07', '07.1']);
  assert.equal(result.notes.filter(n => n.partId === 'Q' && n.measureIndex === 1 && n.kind === 'pitched').length, 1);
});

test('printed text remains identifiable alongside localized system choices and generated order labels', async t => {
  const numbers = ['Choose a measure', 'After the last measure', '', 'Bar in score order 3', 'A', 'A', 'A (bar in score order 5)', '末小节之后', '选择小节'];
  const score = parts(numbers.map((number, i) => `<measure number="${number}">${i === 0 ? attrs : ''}${note('s'+i)}</measure>`).join(''));
  const h = await harness(t, score); await h.view.whenIdle(); await h.clickNote('s6');
  const field = select(h, 'cursor-measure'); field.focus();
  for (const lang of ['en', 'zh-CN']) {
    h.dom.window.document.documentElement.lang = lang; h.view.translate();
    const captions = [...field.options].map(option => option.textContent!);
    assert.equal(new Set(captions).size, captions.length); assert.equal(field.value, '7');
    for (const [i, number] of numbers.entries()) if (number) assert.ok(captions[i + 1]!.includes(number));
    assert.equal(h.dom.window.document.activeElement, field);
  }
});

test('identical written notes in repeated bars retain distinguishable target choices and select the intended note', async t => {
  const first = note('first').replace('</note>', '<notations><fermata id="mark">normal</fermata></notations></note>');
  const h = await harness(t, parts('<measure number="10">'+attrs+first+'</measure><measure number="10">'+note('second')+'</measure>'));
  await h.view.whenIdle(); h.control('Select annotation…').click();
  const picker = select(h, 'annotation-selection');
  change(h, picker.name, [...picker.options].find(o => /Fermata/.test(o.textContent!))!.value);
  const notes = select(h, 'symbol-note');
  for (const [i, id] of ['first', 'second'].entries()) {
    const label = [...notes.options].find(o => o.value === id)!.textContent!;
    assert.ok(label.includes('Measure 10')); assert.ok(label.includes('bar in score order ' + (i + 1)));
  }
  change(h, notes.name, 'second'); h.control('Apply annotation').click(); await h.view.whenIdle();
  const mark = inspectScoreDocument(h.editor.snapshot()).annotations.find(m => m.kind === 'note-mark' && m.id === 'mark');
  assert.ok(mark?.kind === 'note-mark'); assert.equal(mark.noteId, 'second');
});

test('an open continuation endpoint retranslates without losing its checked state or focus', async t => {
  const endpoint = (id: string, kind: string, number: number) => note(id).replace('</note>', `<notations><slur type="${kind}" number="${number}" id="slur-${id}"/></notations></note>`);
  const h = await harness(t, parts('<measure number="0012">'+attrs+endpoint('first','start',1)+'</measure><measure number="0013">'+endpoint('middle','continue',3)+'</measure><measure number="0014">'+endpoint('last','stop',2)+'</measure>'));
  await h.view.whenIdle(); h.control('Select annotation…').click();
  const picker = select(h, 'annotation-selection');
  change(h, picker.name, [...picker.options].find(o => o.textContent!.startsWith('Slur start (unpaired)'))!.value);
  const checkbox = h.view.element.querySelector<HTMLInputElement>('[name=annotation-continue-slur-middle]')!;
  checkbox.click(); checkbox.focus(); assert.equal(checkbox.checked, true);
  assert.match(checkbox.labels![0]!.textContent!, /Measure 0013/);
  h.dom.window.document.documentElement.lang = 'zh-CN'; h.view.translate();
  assert.match(checkbox.labels![0]!.textContent!, /第 0013 小节/);
  assert.equal(h.dom.window.document.activeElement, checkbox); assert.equal(checkbox.checked, true);
  assert.equal(h.calls.length, 0);
});

test('unpaired slur choices in repeated bars identify each endpoint by score order in both languages', async t => {
  const ends = [['s1', 'start', 1], ['s2', 'start', 1], ['c1', 'continue', 3], ['c2', 'continue', 3], ['e1', 'stop', 2], ['e2', 'stop', 2]] as const;
  const bars = ends.map(([id, type, number], index) => '<measure number="007">' +
    (index === 0 ? '<attributes><divisions>1</divisions><time><beats>1</beats><beat-type>4</beat-type></time></attributes>' : '') +
    '<note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type>' +
    '<notations><slur id="' + id + '" type="' + type + '" number="' + number + '"/></notations></note></measure>');
  const h = await harness(t, parts(bars.join('')));
  h.control('Select annotation…').click();
  const picker = select(h, 'annotation-selection');
  change(h, picker.name, [...picker.options].find(option => option.textContent.startsWith('Slur start (unpaired)'))!.value);
  const start = select(h, 'annotation-start-endpoint'), end = select(h, 'annotation-end-endpoint');
  const checks = [...h.view.element.querySelectorAll<HTMLInputElement>('input[name^=annotation-continue-]')];
  const captions = () => [
    ...[...start.options].slice(1).map(option => option.textContent),
    ...checks.map(input => input.labels![0]!.textContent),
    ...[...end.options].slice(1).map(option => option.textContent),
  ];
  assert.equal(captions().length, 6);
  for (const [i, caption] of captions().entries()) {
    assert.ok(caption.includes('Measure 007') && caption.includes('bar in score order ' + (i + 1)), caption);
  }
  const startChoice = [...start.options].find(option => option.textContent.includes('bar in score order 2'))!;
  const endChoice = [...end.options].find(option => option.textContent.includes('bar in score order 5'))!;
  const middle = checks.find(input => input.labels![0]!.textContent.includes('bar in score order 3'))!;
  change(h, start.name, startChoice.value);
  change(h, end.name, endChoice.value);
  middle.click(); middle.focus();
  h.dom.window.document.documentElement.lang = 'zh-CN'; h.view.translate();
  for (const [i, caption] of captions().entries()) {
    assert.ok(caption.includes('第 007 小节') && caption.includes('谱面顺序第 ' + (i + 1) + ' 小节'), caption);
  }
  assert.equal(start.selectedOptions[0], startChoice); assert.equal(end.selectedOptions[0], endChoice);
  assert.equal(h.dom.window.document.activeElement, middle); assert.equal(middle.checked, true);
  h.control('Apply annotation').click(); await h.view.whenIdle();
  const saved = h.editor.snapshot(), slur = inspectScoreDocument(saved).annotations.find(mark => mark.kind === 'slur');
  assert.equal(saved.revision, 1); assert.ok(slur?.kind === 'slur');
  assert.deepEqual(slur.endpoints.map(endpoint => endpoint.id), ['s2', 'c1', 'e1']);
});
