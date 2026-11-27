import { readLeafDraft as readScoreDraft } from '../../score/support/leaf-storage.js';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import test from 'node:test';
import { TextEncoder, TextDecoder } from 'node:util';
import { WebSocket } from 'ws';
import { JSDOM, VirtualConsole } from 'jsdom';
import { inspectScoreDocument } from '../../../src/score/document.js';
import { importScoreFile } from '../../../src/score/files.js';
import { saveScoreArtifact } from '../../../src/storage/score-artifacts.js';
import { readScoreOriginal } from '../../../src/storage/score-drafts.js';
import { clarinetLayoutProject } from '../../app/score/support/transposing-score.js';
import { annotatedScore } from '../../score/support/musicxml.js';
import { scoreWindowFixture, waitForScore } from '../../app/score/support/window-fixture.js';
import { installNotationDom } from '../tools/support/notation-dom.js';

async function renderedScoreWindow(t: test.TestContext, languages?: string[]) {
  const h = await scoreWindowFixture(t), errors: Error[] = [];
  const console = new VirtualConsole(); console.on('jsdomError', error => errors.push(error));
  const sockets: WebSocket[] = [];
  const dom = new JSDOM(h.html, { url: h.bridge.url, runScripts: 'dangerously', virtualConsole: console,
    beforeParse(window) {
      if (languages) Object.defineProperty(window.navigator, 'languages', {value:languages});
      Object.assign(window, { TextEncoder, TextDecoder });
      window.WebSocket = class extends WebSocket {
        constructor(url: string) { super(url, { origin: new URL(h.bridge.url).origin }); sockets.push(this); }
      } as unknown as typeof window.WebSocket;
      window.fetch = (async (input: string, options: RequestInit = {}) => {
        let body = options.body;
        if (body instanceof window.Blob) {
          body = await new Promise<ArrayBuffer>((resolve, reject) => {
            const reader = new window.FileReader(); reader.onload = () => resolve(reader.result as ArrayBuffer); reader.onerror = () => reject(reader.error); reader.readAsArrayBuffer(body as Blob);
          });
        }
        const controller = new AbortController();
        if (options.signal?.aborted) controller.abort();
        options.signal?.addEventListener('abort', () => controller.abort(), { once: true });
        return fetch(new URL(input, h.bridge.url), { ...options, signal: controller.signal, ...(body === undefined ? {} : { body }), headers: { ...options.headers, Origin: new URL(h.bridge.url).origin } });
      }) as typeof window.fetch;
    },
  });
  installNotationDom(dom.window);
  t.after(() => { dom.window.dispatchEvent(new dom.window.Event('pagehide')); dom.window.close(); for (const socket of sockets) socket.terminate(); assert.deepEqual(errors, []); });
  const doc = dom.window.document;
  const button = (label: string) => label === 'Apply annotation' || label === 'Cancel annotation' ? doc.querySelector<HTMLButtonElement>(`[data-score-action="${label === 'Apply annotation' ? 'apply-annotation' : 'cancel-annotation'}"]`)! : doc.querySelector<HTMLButtonElement>(`button[data-text="${label}"],button[data-label="${label}"],button[data-icon-label="${label}"]`)!;
  const field = <T extends HTMLElement>(name: string) => doc.querySelector<T>(`[name="${name}"]`)!;
  await h.bridge.ready; await waitForScore(() => Boolean(button('File')) && !button('File').disabled);
  return { h, dom, doc, button, field };
}

test('system-language instrumentation keeps row focus and saves the ordered parts for reopening and further additions', async t => {
  const {h, doc, dom, button, field} = await renderedScoreWindow(t, ['zh-CN', 'en']);
  h.state.updateLanguage('system');
  await waitForScore(() => doc.documentElement.lang === 'zh-CN');
  const original = h.state.snapshot().draft.id;
  const requests: { method: string; params: unknown }[] = [];
  const socket = dom.window.WebSocket.prototype, send = socket.send;
  socket.send = function (data) { if (typeof data === 'string') requests.push(JSON.parse(data)); send.call(this, data); };
  button('File').click(); button('New score').click();
  const title = field<HTMLInputElement>('title'), form = title.form!;
  const picker = field<HTMLSelectElement>('new-score-instrument');
  const byName = (name: string) => form.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
  const rows = () => [...form.querySelectorAll('li')];
  function add(preset: string) { picker.value = preset; byName('加入乐器').click(); }
  assert.equal(doc.activeElement, title); assert.equal(rows()[0]?.textContent, '钢琴');
  assert.deepEqual(['measures','beats','beatType'].map(name => field<HTMLInputElement>(name).value), ['8','4','4']);
  byName('移除钢琴').click(); assert.equal(rows().length, 0); assert.equal(doc.activeElement, picker);
  assert.equal(button('Create score').disabled, true);
  add('clarinet-bb'); add('horn-f'); add('clarinet-bb'); add('viola');
  const clarinet = rows()[2]!;
  byName('上移3 · 降 B 单簧管').click();
  assert.equal(rows()[1], clarinet); assert.ok(clarinet.contains(doc.activeElement));
  byName('下移2 · 降 B 单簧管').click(); assert.equal(rows()[2], clarinet); assert.ok(clarinet.contains(doc.activeElement));
  byName('移除2 · F 调圆号').click(); assert.ok(clarinet.contains(doc.activeElement));
  add('horn-f');
  assert.equal(button('Create score').disabled, false); title.value = '管弦乐';
  button('Create score').click();
  await waitForScore(() => h.state.snapshot().draft.title === '管弦乐' && !button('File').disabled);
  const id = h.state.snapshot().draft.id;
  assert.deepEqual(requests.find(request => request.method === 'create')!.params, {
    title:'管弦乐', parts:['clarinet-bb','clarinet-bb','viola','horn-f'], locale:'zh-CN', measures:8, meter:{beats:4,beatType:4},
  });
  const names = ['降 B 单簧管', '降 B 单簧管', '中提琴', 'F 调圆号'];
  assert.deepEqual(inspectScoreDocument((await readScoreDraft(h.directory,h.session.id,id)).document).parts.map(part => part.name), names);
  async function open(draft: string) {
    button('File').click(); button('Open saved score…').click();
    const saved = field<HTMLSelectElement>('score-draft'); saved.value = draft; saved.dispatchEvent(new dom.window.Event('change'));
    await waitForScore(() => h.state.snapshot().draft.id === draft && !button('File').disabled);
  }
  await open(original); await open(id);
  assert.deepEqual(inspectScoreDocument(h.state.snapshot().workspace.document).parts.map(part => part.name), names);
  const menu = [...doc.querySelectorAll<HTMLButtonElement>('button[aria-haspopup=menu]')].find(item => item.textContent?.startsWith('乐谱'))!;
  menu.click(); button('Add part…').click();
  const next = field<HTMLSelectElement>('add-part-instrument'); next.value = 'clarinet-bb'; next.dispatchEvent(new dom.window.Event('change'));
  assert.equal(field<HTMLInputElement>('add-part-name').value, names[0]);
  const reference = field<HTMLSelectElement>('add-part-reference'); reference.selectedIndex = 1; reference.dispatchEvent(new dom.window.Event('change'));
  doc.querySelector<HTMLButtonElement>('[data-score-action="create-part"]')!.click();
  await waitForScore(() => h.state.snapshot().workspace.document.revision === 1 && !doc.querySelector('[name=add-part-name]'));
  assert.deepEqual(inspectScoreDocument(h.state.snapshot().workspace.document).parts.map(part => part.name), [...names, names[0]]);
});

test('standalone tuning reads preserve the current score and selection', async t => {
  const { h, doc, dom, field } = await renderedScoreWindow(t);
  const before = await h.state.importFile('Guitar.musicxml', Buffer.from(annotatedScore));
  const note = () => doc.querySelector<SVGElement>('[data-note-id="melody"]');
  await waitForScore(() => Boolean(note()));
  note()!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await waitForScore(() => note()?.getAttribute('aria-pressed') === 'true');
  const score = [...doc.querySelectorAll<HTMLButtonElement>('button[aria-haspopup=menu]')].find(button => button.textContent?.startsWith('Score'))!;
  score.click(); doc.querySelector<HTMLButtonElement>('button:has([data-label="Tuning and capo…"])')!.click();
  await waitForScore(() => field<HTMLInputElement>('tuning-string-1')?.value === 'E4');
  assert.equal(field<HTMLInputElement>('tuning-capo').value, '0');
  assert.equal(note()?.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(h.state.snapshot(), before);
});

test('rendered score page imports a real file and saves selected pitch, undo and reopen through HTTP and WebSocket', async t => {
  const { h, dom, doc, button, field } = await renderedScoreWindow(t);
  const file = new dom.window.File([annotatedScore], 'Theme.musicxml', { type: 'application/vnd.recordare.musicxml+xml' });
  const upload = doc.querySelector<HTMLInputElement>('input[type=file]')!;
  Object.defineProperty(upload, 'files', { configurable: true, value: [file] });
  upload.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await waitForScore(() => h.state.snapshot().draft.original?.name === 'Theme.musicxml' && !button('File').disabled, 'Imported score did not become the saved active draft');
  const imported = h.state.snapshot(), draftId = imported.draft.id;
  assert.equal((await readScoreOriginal(h.directory, h.session.id, draftId))!.bytes.toString(), annotatedScore);
  await waitForScore(() => Boolean(doc.querySelector('[data-note-id="melody"]')));
  doc.querySelector<HTMLElement>('[data-note-id="melody"]')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  field<HTMLSelectElement>('note-input-mode').value = 'pitched'; field('note-input-mode').dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await waitForScore(() => !field<HTMLSelectElement>('pitch').disabled);
  field<HTMLSelectElement>('pitch').value = 'F'; field('pitch').dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  button('Apply').click();
  await waitForScore(() => h.state.snapshot().workspace.document.revision === 1 && h.state.snapshot().saveState === 'saved' && !button('Undo').disabled);
  assert.equal(inspectScoreDocument((await readScoreDraft(h.directory, h.session.id, draftId)).document).notes.find(note => note.id === 'melody')!.midiPitch, 65);
  button('Undo').click();
  await waitForScore(() => h.state.snapshot().workspace.document.revision === 2 && h.state.snapshot().saveState === 'saved' && !button('Redo').disabled);
  assert.equal(inspectScoreDocument((await readScoreDraft(h.directory, h.session.id, draftId)).document).notes.find(note => note.id === 'melody')!.midiPitch, 64);
  button('File').click(); button('Save version').click();
  await waitForScore(() => h.state.snapshot().draft.published?.documentRevision === 2 && !button('File').disabled);
  [...doc.querySelectorAll<HTMLButtonElement>('button[aria-haspopup=menu]')].find(button => button.textContent?.startsWith('Edit'))!.click(); button('Add annotation…').click(); field<HTMLInputElement>('annotation-text').value = '轻柔地'; field('annotation-text').dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  button('Apply annotation').click();
  await waitForScore(() => h.state.snapshot().workspace.document.revision === 3 && h.state.snapshot().saveState === 'saved' && !button('Undo').disabled);
  const annotation = inspectScoreDocument(h.state.snapshot().workspace.document).annotations.find(value => value.kind === 'words' && value.text === '轻柔地')!;
  assert.ok(annotation); await waitForScore(() => [...doc.querySelectorAll<SVGElement>('[data-annotation-ids][aria-pressed=true]')].some(glyph => (JSON.parse(glyph.dataset.annotationIds!) as string[]).includes(annotation.id)));
  assert.equal(doc.querySelector<HTMLElement>('.score-publication-state')!.hidden, true);
  button('File').click(); button('Save version').click(); await waitForScore(() => h.state.snapshot().draft.published?.documentRevision === 3 && !button('File').disabled);
  assert.equal(doc.querySelector<HTMLElement>('.score-publication-state')!.hidden, false);
  button('File').click(); button('New score').click(); field<HTMLInputElement>('title').value = 'Second score';
  doc.querySelector<HTMLFormElement>('.score-new-form')!.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await waitForScore(() => h.state.snapshot().draft.title === 'Second score' && !button('File').disabled);
  assert.notEqual(h.state.snapshot().draft.id, draftId);
  button('File').click(); const drafts = field<HTMLSelectElement>('score-draft'); drafts.value = draftId;
  drafts.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await waitForScore(() => h.state.snapshot().draft.id === draftId && !button('File').disabled);
  assert.equal(doc.title, 'Theme & variation 🎵 — Live Smith');
  assert.ok(inspectScoreDocument(h.state.snapshot().workspace.document).annotations.some(value => value.id === annotation.id));
  assert.equal(inspectScoreDocument(h.state.snapshot().workspace.document).notes.find(note => note.id === 'melody')!.midiPitch, 64);
  assert.equal((await readScoreDraft(h.directory, h.session.id, draftId)).document.revision, 3);
});

test('the standalone window reads and exports a written part when the hidden part needs concert pitch', async t => {
  const { h, dom, doc, button } = await renderedScoreWindow(t);
  const owner = clarinetLayoutProject(), partId = owner.layouts![0]!.partIds![0]!;
  const artifact = await saveScoreArtifact(h.directory, h.session.id, { document: owner, label: 'Clarinet layout', source: { kind: 'editor' } });
  const opened = await h.state.operate('open_artifact', { artifactId: artifact.id });
  const initial = opened.workspace.document;
  assert.equal(initial.pitchView, 'concert');
  const note = inspectScoreDocument(initial).notes.find(value => value.partId === partId)!;
  const label = () => doc.querySelector(`[data-note-id="${note.id}"]`)?.getAttribute('aria-label');
  await waitForScore(() => label()?.includes('C4') === true);

  const written = () => doc.querySelector<HTMLButtonElement>('[data-pitch-view=written]')!;
  (written().closest('[role=menu]')!.previousElementSibling as HTMLButtonElement).click();
  written().click();
  await waitForScore(() => [...doc.querySelectorAll('[role=alert]:not([hidden])')].some(alert => alert.textContent?.includes('falls outside MusicXML octaves')));
  assert.match(label()!, /C4/);

  doc.querySelector<HTMLButtonElement>('[data-layout-id=solo]')!.click();
  await waitForScore(() => label()?.includes('D4') === true);
  assert.equal(written().getAttribute('aria-checked'), 'true');
  assert.deepEqual(h.state.snapshot().workspace.document, initial);

  const files: Array<{ id: string; name: string; base64: string }> = [];
  Object.defineProperty(dom.window, 'webkit', { value: { messageHandlers: { scoreFile: { postMessage(file: typeof files[number]) {
    files.push(file);
    (dom.window as unknown as { LiveSmithScoreFiles: { receive(value: unknown): void } }).LiveSmithScoreFiles.receive({ id: file.id, status: 'saved' });
  } } } } });
  button('File').click(); button('Export score').click();
  const formats = doc.querySelector('[role=menu][aria-label="Export score"]')!;
  [...formats.querySelectorAll('button')].find(item => item.textContent === 'Current layout · MusicXML')!.click();
  await waitForScore(() => files.length === 1);
  const [saved] = files;
  const score = inspectScoreDocument(importScoreFile(Buffer.from(saved!.base64, 'base64'), saved!.name));
  assert.deepEqual(score.parts.map(part => part.id), [partId]);
  assert.deepEqual(score.notes.map(value => [value.pitch?.step, value.midiPitch]), [['D', 60]]);
});

test('printed rehearsal marks select their own source, including grouped runs and a shared orchestral label', async t => {
  const { h, dom, doc, button, field } = await renderedScoreWindow(t);
  const section = (runs: string, offset: number) => '<direction system="only-top"><direction-type>' + runs + '</direction-type><offset>' + offset + '</offset></direction>';
  const run = (id: string, label: string) => '<rehearsal id="' + id + '">' + label + '</rehearsal>';
  const note = '<note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>';
  const part = (id: string, markings: string) => '<part id="' + id + '"><measure number="1"><attributes><divisions>1</divisions></attributes>' + markings + note.repeat(4) + '</measure></part>';
  const xml = '<score-partwise><part-list><score-part id="P"><part-name>Keys</part-name></score-part><score-part id="S"><part-name>Strings</part-name></score-part></part-list>' +
    part('P', section(run('a','A') + run('one','1'),0) + section(run('b','B'),2)) + part('S',section(run('strings','A1'),0)) + '</score-partwise>';
  await h.state.importFile('Sections.musicxml', Buffer.from(xml));
  const glyph = (ids: string[]) => [...doc.querySelectorAll<SVGElement>('[data-annotation-ids]')].find(element =>
    JSON.stringify(JSON.parse(element.dataset.annotationIds!).sort()) === JSON.stringify(ids));
  await waitForScore(() => !!glyph(['a','one','strings']) && !!glyph(['b']));
  glyph(['a','one','strings'])!.dispatchEvent(new dom.window.MouseEvent('click',{ bubbles:true }));
  assert.ok(field<HTMLSelectElement>('annotation-selection').options.length >= 3);
  glyph(['b'])!.dispatchEvent(new dom.window.MouseEvent('click',{ bubbles:true }));
  const text = field<HTMLInputElement>('annotation-text'); assert.equal(text.value,'B');
  text.value='桥段'; text.dispatchEvent(new dom.window.Event('input',{bubbles:true}));
  button('Apply annotation').click();
  const marks = () => inspectScoreDocument(h.state.snapshot().workspace.document).annotations.filter(mark=>mark.kind==='rehearsal');
  await waitForScore(() => marks().some(mark=>mark.id==='b' && mark.text==='桥段'));
  assert.deepEqual(marks().map(mark=>[mark.id,mark.text]),[['a','A'],['one','1'],['b','桥段'],['strings','A1']]);
  await waitForScore(() => !button('Undo').disabled && button('Undo').getAttribute('aria-disabled') !== 'true');
  button('Undo').click(); await waitForScore(() => marks().some(mark=>mark.id==='b' && mark.text==='B'));
});

test('ordinary rehearsal marks own their individual piano staves and also-top keeps both copies editable', async t => {
  const { h, dom, doc, button, field } = await renderedScoreWindow(t);
  const mark = (id: string, text: string, staff: number, system: string, placement: string, offset: number) =>
    `<direction system="${system}" placement="${placement}"><direction-type><rehearsal id="${id}">${text}</rehearsal></direction-type><offset>${offset}</offset><staff>${staff}</staff></direction>`;
  const music = (staff: number) => '<note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type><staff>' + staff + '</staff></note>';
  const both = music(1) + '<backup><duration>4</duration></backup>' + music(2);
  const xml = '<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>' +
    mark('upper', 'S', 1, 'none', 'above', 0) + mark('lower', 'S', 2, 'none', 'below', 0) + mark('echo','Trio',2,'also-top','above',5) + both + '</measure><measure number="2">' + both + '</measure></part></score-partwise>';
  await h.state.importFile('Piano.musicxml', Buffer.from(xml));
  const glyphs = (id: string) => [...doc.querySelectorAll<SVGElement>('[data-annotation-id]')].filter(g => g.dataset.annotationId === id);
  await waitForScore(() => glyphs('echo').length === 2);
  const staff = (node: SVGElement) => node.closest('.osmd-staffline')!;
  assert.notEqual(staff(glyphs('upper')[0]!), staff(glyphs('lower')[0]!));
  const echoed = glyphs('echo');
  assert.deepEqual(new Set(echoed.map(staff)), new Set([staff(glyphs('upper')[0]!),staff(glyphs('lower')[0]!) ]));
  assert.notEqual(echoed[0]!.closest('.vf-measure'),glyphs('upper')[0]!.closest('.vf-measure'));
  glyphs('lower')[0]!.dispatchEvent(new dom.window.MouseEvent('click',{ bubbles:true }));
  const text = field<HTMLInputElement>('annotation-text'); text.value = 'Bass entry'; text.dispatchEvent(new dom.window.Event('input',{bubbles:true}));
  button('Apply annotation').click();
  const rehearsals = () => inspectScoreDocument(h.state.snapshot().workspace.document).annotations.filter(item => item.kind === 'rehearsal');
  await waitForScore(() => rehearsals().some(item=>item.id==='lower' && item.text==='Bass entry'));
  assert.equal(rehearsals().find(item=>item.id==='upper')!.text,'S');
});

test('the File menu adds a source and editing an overlapping local note advances the whole project history', async t => {
  const { h, dom, doc, button, field } = await renderedScoreWindow(t);
  const upload = doc.querySelector<HTMLInputElement>('input[type=file]')!;
  async function importFile(action: string, text: string) {
    button('File').click(); button(action).click();
    const file = new dom.window.File([text], 'Theme.musicxml', { type: 'application/vnd.recordare.musicxml+xml' });
    Object.defineProperty(upload, 'files', { configurable: true, value: [file] });
    upload.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  }
  await importFile('Import score', annotatedScore);
  await waitForScore(() => !!h.state.snapshot().draft.original && !button('File').disabled);
  const draftId = h.state.snapshot().draft.id;
  await importFile('Add to project…', annotatedScore.replace('Test composer', 'Singer'));
  const picker = () => field<HTMLSelectElement>('score-source');
  await waitForScore(() => h.state.snapshot().workspace.document.revision === 1 && !button('File').disabled && picker().options.length === 3);
  const melody = () => {
    const score = inspectScoreDocument(h.state.snapshot().workspace.document);
    return score.parts.map(part => score.notes.find(note => note.partId === part.id && note.tab?.string === 2)!);
  };
  const pitches = () => melody().map(note => note.midiPitch);
  const glyph = (i: number) => doc.querySelector<HTMLElement>(`[data-note-id="${melody()[i]!.id}"]`)!;
  const key = () => doc.querySelector<HTMLElement>('.score-canvas')!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
  const settled = (revision: number) => waitForScore(() => h.state.snapshot().workspace.document.revision === revision && !button('Undo').disabled && !!glyph(1));
  await settled(1);
  glyph(1).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); key();
  await settled(2); assert.deepEqual(pitches(), [64, 65]);
  glyph(0).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, metaKey: true })); key();
  await settled(3); assert.deepEqual(pitches(), [65, 66]);
  button('Undo').click(); await settled(4); assert.deepEqual(pitches(), [64, 65]);
  button('Redo').click(); await settled(5); assert.deepEqual(pitches(), [65, 66]);
  const source = picker().options[2]!.value;
  picker().value = source; picker().dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await waitForScore(() => Boolean(doc.querySelector('[data-note-id="melody"]')));
  doc.querySelector<HTMLElement>('[data-note-id="melody"]')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  field<HTMLSelectElement>('note-input-mode').value = 'pitched'; field('note-input-mode').dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await waitForScore(() => !field<HTMLSelectElement>('pitch').disabled);
  field<HTMLSelectElement>('pitch').value = 'G'; field<HTMLSelectElement>('accidental').value = '0'; field('pitch').dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  button('Apply').click();
  await waitForScore(() => h.state.snapshot().workspace.document.revision === 6 && !button('Undo').disabled);
  assert.deepEqual(pitches(), [65, 67]);
  button('Undo').click(); await waitForScore(() => h.state.snapshot().workspace.document.revision === 7);
  assert.deepEqual(pitches(), [65, 66]);
  assert.equal(h.state.snapshot().draft.id, draftId);
  assert.equal(picker().value, source);
  await waitForScore(() => !button('Note input').disabled);
  const noteChoices = field<HTMLSelectElement>('note-selection');
  if ([...noteChoices.options].some(option => option.value === 'rest')) {
    noteChoices.value = 'rest'; noteChoices.dispatchEvent(new dom.window.Event('change'));
  }
  doc.querySelector<HTMLElement>('[data-note-id="rest"]')?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  button('Note input').click();
  const length = field<HTMLSelectElement>('note-value'); length.value = 'quarter'; length.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  const canvas = doc.querySelector<HTMLElement>('.score-canvas')!;
  for (const key of ['c', 'd']) canvas.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  await waitForScore(() => h.state.snapshot().workspace.document.revision === 9, 'Both queued notes must be saved');
  const result = await h.state.operate('source_view', { draftId, expectedRevision: 9, sourceId: source });
  assert.deepEqual(inspectScoreDocument(result.workspace.document).notes.filter(note => note.measureIndex === 1 && note.kind === 'pitched').map(note => [note.at, note.pitch!.step]), [['4','C'],['5','D']]);

});
