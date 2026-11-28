import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../../src/score/editor.js';
import { projectFromLeaf } from '../../../src/score/project.js';
import { scoreWorkspaceState } from '../../../src/score/workspace-state.js';
import { rangeBoundaryScore } from '../../score/support/instrument-range.js';
import { scoreWorkspaceHarness } from './support/workspace.js';
import { importClipScore } from '../../../src/score/clip-source.js';

test('find omits independent unprinted heads and keeps visible cue, grace and muted notes selectable',async t=>{
  const note=(id:string,mark='',attributes='')=>`<note id="${id}"${attributes}>${mark}<pitch><step>C</step><octave>4</octave></pitch>${mark==='<grace/>'?'':'<duration>1</duration>'}<voice>1</voice><type>quarter</type></note>`;
  const input=importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P"><measure><attributes><divisions>1</divisions></attributes>${note('shown')}${note('hidden','',' print-object="no"')}${note('cue','<cue/>')}${note('grace','<grace/>')}</measure></part></score-partwise>`);
  const h=await scoreWorkspaceHarness(t,input),c=controls(h);await h.view.whenIdle();c.open();
  for(const mode of ['score','sounding']) {
    c.set('pitch-mode',mode);
    if(mode==='score')c.set('pitch',JSON.stringify(['C',0,4]));else {c.setBound('minimum','C4');c.setBound('maximum','C4');}
    assert.match(c.status()!,/^Matches: 3(?:$| \/)/);c.action('select').click();await h.view.whenIdle();
    assert.deepEqual(c.selected(),['shown','cue','grace']);
    c.action('next').click();await h.view.whenIdle();assert.equal(c.focusedNote(),mode==='score'?'cue':'grace');
  }
  assert.deepEqual(h.editor.snapshot(),input);assert.deepEqual(h.calls,[]);
  const clip=await importClipScore([{pitch:60,startTime:0,duration:1,velocity:80,muted:true}],{title:'Muted note'});
  const muted=await scoreWorkspaceHarness(t,clip.document),m=controls(muted);await muted.view.whenIdle();m.open();
  m.set('pitch-mode','sounding');m.setBound('minimum','C4');m.setBound('maximum','C4');m.action('select').click();await muted.view.whenIdle();
  assert.equal(m.selected().length,1);assert.deepEqual(muted.calls,[]);
});

test('a visible tie head still selects its unprinted continuation while the query counts printed heads',async t=>{
  const original=score(),input={...original,xml:original.xml.replace('<note id="tail">','<note id="tail" print-object="no">')};
  const h=await scoreWorkspaceHarness(t,input),c=controls(h);await h.view.whenIdle();c.open();
  c.set('pitch-mode','sounding');c.setBound('minimum','C4');c.setBound('maximum','C4');
  assert.equal(c.status(),'Matches: 1');c.action('select').click();await h.view.whenIdle();
  assert.deepEqual(c.selected(),['head','tail']);assert.deepEqual(h.calls,[]);
});

function score() {
  return importScoreDocument(`<score-partwise><part-list>
    <score-part id="P1"><part-name>One</part-name></score-part>
    <score-part id="P2"><part-name>Two</part-name></score-part>
    </part-list>
    <part id="P1"><measure number="1">
    <attributes><divisions>2</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>
    <direction><direction-type><words id="word">Dolce</words></direction-type></direction>
    <note id="head"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><tie type="start"/><voice>1</voice><type>half</type><notations><tied type="start"/></notations></note>
    </measure><measure number="2">
    <note id="tail"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><tie type="stop"/><voice>1</voice><type>eighth</type><notations><tied type="stop"/></notations></note>
    <note id="rest"><rest/><duration>1</duration><voice>1</voice><type>eighth</type></note>
    <note id="solo"><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>quarter</type></note>
    </measure></part>
    <part id="P2"><measure number="1">
    <attributes><divisions>2</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>
    <note id="other"><pitch><step>G</step><octave>4</octave></pitch><duration>4</duration><voice>2</voice><type>half</type></note>
    </measure></part></score-partwise>`);
}

function controls(h: Awaited<ReturnType<typeof scoreWorkspaceHarness>>) {
  const { document } = h.dom.window;
  const query = <T extends HTMLElement>(selector: string) => h.view.element.querySelector<T>(selector)!;
  const field = (name: string) => query<HTMLSelectElement>(`[name=score-find-${name}]`);
  const bound = (end: 'minimum' | 'maximum') => query<HTMLInputElement>(`[name=score-find-${end}]`);
  const action = (name: string) => query<HTMLButtonElement>(`[data-score-find-action=${name}]`);
  const panel = () => query('[role=search]');
  const canvas = () => query('[data-canvas]');
  const key = (target: HTMLElement, key: string, init: KeyboardEventInit = {}) =>
    target.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
  return {
    panel, field, bound, action, canvas, key,
    setBound(end: 'minimum' | 'maximum', value: string, isComposing = false) {
      const input = bound(end); input.value = value;
      input.dispatchEvent(new h.dom.window.InputEvent('input', { bubbles: true, isComposing }));
    },
    open() { canvas().focus(); assert.equal(key(canvas(), 'f', { ctrlKey: true }), false); },
    set(name: string, value: string) {
      const input = field(name); input.value = value;
      input.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
    },
    status: () => panel().querySelector('[role=status]')!.textContent,
    selected: () => Array.from(h.view.selection()),
    focusedNote: () => (document.activeElement as HTMLElement).dataset.noteId,
  };
}

const property = (h: Awaited<ReturnType<typeof scoreWorkspaceHarness>>, name: string) =>
  h.view.element.querySelector<HTMLInputElement | HTMLSelectElement>(`[name=${name}]`)!;

function changeProperty(h: Awaited<ReturnType<typeof scoreWorkspaceHarness>>, name: string, value: string) {
  const input = property(h, name);
  input.value = value;
  input.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
}

for (const destination of ['open find', 'open panel navigation', 'exit entry']) {
  test(`${destination} resets entry pitch to the selected note before an octave-only edit`, async t => {
    const h = await scoreWorkspaceHarness(t, score()), c = controls(h);
    await h.view.whenIdle(); await h.clickNote('solo');
    const written = JSON.stringify(['D', 0, 4]);
    if (destination === 'open panel navigation') { c.open(); c.set('pitch', written); }
    await h.key('n');
    changeProperty(h, 'pitch', 'G');
    assert.deepEqual(h.calls, []);

    if (destination === 'exit entry') {
      await h.key('Escape');
    } else {
      if (destination === 'open find') {
        c.open();
        assert.equal(property(h, 'pitch').value, 'D');
        c.set('pitch', written);
      }
      c.action('filter').click(); await h.view.whenIdle();
    }
    assert.deepEqual(c.selected(), ['solo']);
    assert.equal(property(h, 'pitch').value, 'D');
    assert.deepEqual(h.calls, []);
    changeProperty(h, 'octave', '5'); await h.view.whenIdle();
    assert.equal(h.calls.length, 1);
    assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.id === 'solo')?.pitch, {step: 'D', octave: 5});
  });
}

test('find selection clears an invalid property draft and the next edit reads the selected note', async t => {
  const h = await scoreWorkspaceHarness(t, score()), c = controls(h);
  await h.view.whenIdle(); await h.clickNote('solo');
  c.open(); c.set('pitch', JSON.stringify(['D', 0, 4]));
  changeProperty(h, 'octave', '11');
  assert.equal(property(h, 'octave').validity.valid, false);
  assert.deepEqual(h.calls, []);

  c.action('filter').click(); await h.view.whenIdle();
  assert.equal(property(h, 'octave').value, '4');
  changeProperty(h, 'pitch', 'E'); await h.view.whenIdle();
  assert.equal(h.calls.length, 1);
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.id === 'solo')?.pitch, {step: 'E', octave: 4});
});

test('note find navigates by fragment and reports complete ties accurately before selection', async t => {
  const h = await scoreWorkspaceHarness(t, score()), c = controls(h), document = h.dom.window.document;
  await h.view.whenIdle();
  const menu = h.view.element.querySelector<HTMLButtonElement>('[aria-label=Edit][role=menu]')!;
  (menu.previousElementSibling as HTMLButtonElement).click();
  menu.querySelector<HTMLButtonElement>('[data-score-command=findNotes]')!.click();
  assert.equal(document.activeElement, c.field('kind'));
  assert.equal(c.action('filter').disabled, true);
  c.set('kind', 'note'); c.set('part', 'P1'); c.set('value', 'eighth'); c.set('dots', '0');
  assert.equal(c.status(), 'Matches: 1');
  assert.equal(c.action('select').textContent, 'Select matches (1)');
  assert.equal(c.action('select').getAttribute('aria-description'), 'Includes connected tied notes');
  c.action('next').click(); await h.view.whenIdle();
  assert.equal(c.focusedNote(), 'tail');
  assert.equal(c.status(), 'Matches: 1 / Match 1');
  assert.deepEqual(c.selected(), ['head', 'tail']);
  assert.equal(c.action('filter').textContent, 'Filter selection (1)');
  assert.equal(c.action('filter').dataset.tooltip, 'Includes connected tied notes');
  c.set('value', '');
  c.action('next').click(); await h.view.whenIdle(); assert.equal(c.focusedNote(), 'solo');
  c.action('next').click(); await h.view.whenIdle(); assert.equal(c.focusedNote(), 'head');
  c.action('previous').click(); await h.view.whenIdle(); assert.equal(c.focusedNote(), 'solo');
  assert.equal(c.action('select').textContent, 'Select matches (2)');
  assert.equal(c.action('select').hasAttribute('aria-description'), false);
  c.action('select').click(); await h.view.whenIdle();
  assert.deepEqual(c.selected(), ['head', 'tail', 'solo']);
  assert.equal(c.focusedNote(), 'solo');
  assert.deepEqual(h.calls, []);
  assert.equal(h.editor.snapshot().revision, 0);
});

test('filter narrows the current selection, protects form shortcuts and uses existing edit history', async t => {
  const h = await scoreWorkspaceHarness(t, score()), c = controls(h);
  await h.view.whenIdle();
  await h.clickNote('head');
  await h.clickNote('solo', { ctrlKey: true });
  await h.clickNote('other', { ctrlKey: true });
  c.open();
  c.set('value', 'eighth');
  assert.equal(c.action('filter').textContent, 'Filter selection (1)');
  const field = c.field('value'); field.focus();
  for (const key of ['Delete', 'ArrowUp', 'n', 'i']) assert.equal(c.key(field, key), true);
  assert.equal(c.key(field, 'a', { ctrlKey: true }), true);
  assert.deepEqual(c.selected(), ['head', 'tail', 'solo', 'other']);
  c.action('filter').click(); await h.view.whenIdle();
  assert.deepEqual(c.selected(), ['head', 'tail']);
  assert.equal(c.focusedNote(), 'tail');
  assert.equal(h.calls.length, 0);
  await h.key('ArrowUp');
  assert.equal(h.calls.length, 1);
  const notes = () => Object.fromEntries(inspectScoreDocument(h.editor.snapshot()).notes.map(n => [n.id, n.midiPitch]));
  assert.deepEqual(notes(), { head: 61, tail: 61, rest: undefined, solo: 62, other: 67 });
  h.control('Undo').click(); await h.view.whenIdle();
  assert.deepEqual(notes(), { head: 60, tail: 60, rest: undefined, solo: 62, other: 67 });
  assert.equal(h.editor.snapshot().revision, 2);
  c.set('part', 'P2'); c.set('value', '');
  assert.equal(c.action('filter').textContent, 'Filter selection (0)');
  c.action('filter').click(); await h.view.whenIdle();
  assert.deepEqual(c.selected(), []);
  assert.equal(c.action('filter').disabled, true);
  assert.equal(c.key(c.field('kind'), 'Escape'), false);
  assert.equal(c.panel(), null);
  assert.equal(h.dom.window.document.activeElement, c.canvas());
});

test('same-view score edits retain an absent pitch query until the user changes it', async t => {
  const h = await scoreWorkspaceHarness(t, score(), undefined, { locale: 'zh-CN' }), c = controls(h);
  await h.view.whenIdle(); c.open();
  const pitch = JSON.stringify(['D', 0, 4]);
  c.set('pitch', pitch);
  assert.equal(c.action('next').getAttribute('aria-label'), '下一处匹配');
  c.action('next').click(); await h.view.whenIdle(); assert.equal(c.focusedNote(), 'solo');
  await h.key('ArrowUp');
  const choose = c.field('pitch');
  assert.equal(choose.value, pitch);
  assert.equal(c.action('select').disabled, true);
  assert.equal(c.status(), '没有匹配的音符或休止符');
  assert.deepEqual(c.selected(), ['solo']);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(choose.value, pitch);
  assert.equal(c.action('select').textContent, '选择匹配（1 项）');
  c.set('pitch', '');
  c.action('close').click(); c.open();
  assert.equal(c.field('pitch').value, '');
});

test('find waits for rest expansion and leaves focus with a user who moves elsewhere', async t => {
  const h = await scoreWorkspaceHarness(t, score()), c = controls(h), document = h.dom.window.document;
  await h.view.whenIdle(); c.open(); c.set('kind', 'rest');
  Object.defineProperty(document, 'hasFocus', { value: () => true });
  for (const move of ['none', 'outside', 'head', 'body']) {
    const gate = Promise.withResolvers<void>(), start = Promise.withResolvers<void>();
    h.setUnfoldGate(gate.promise, start.resolve);
    c.action('next').click(); await start.promise;
    const outside = document.createElement('button'); document.body.append(outside);
    const destination = move === 'body' ? document.body : move === 'outside' ? outside : c.canvas().querySelector<HTMLElement>('[data-note-id=solo]')!;
    if (move === 'body') {
      c.action('next').blur();
      assert.equal(document.activeElement, destination);
    } else if (move !== 'none') destination.focus();
    const reveals = h.reveals.length;
    gate.resolve(); await h.view.whenIdle();
    if (move === 'none') {
      assert.equal(c.focusedNote(), 'rest');
      assert.deepEqual(h.reveals.at(-1), { partId: 'P1', measureIndex: 1, offset: '1/2', voice: '1', staff: 1 });
    } else {
      assert.equal(document.activeElement, destination);
      assert.equal(h.reveals.length, reveals);
    }
    outside.remove();
  }
});

test('new navigation supersedes pending work and closing, replacement, read-only and disposal retire it', async t => {
  for (const retirement of ['next', 'close', 'replacement', 'read-only', 'disposed']) {
    const h = await scoreWorkspaceHarness(t, score()), c = controls(h);
    await h.view.whenIdle(); c.open(); c.set('part', 'P1');
    const gate = Promise.withResolvers<void>(), start = Promise.withResolvers<void>();
    h.setUnfoldGate(gate.promise, start.resolve);
    c.action('next').click(); await start.promise;
    if (retirement === 'next') c.action('next').click();
    if (retirement === 'close') c.action('close').click();
    if (retirement === 'read-only') h.view.setReadOnly(true);
    if (retirement === 'disposed') h.view.dispose();
    if (retirement === 'replacement') {
      const old = h.snapshot();
      h.view.update({ ...old, document: { ...old.document, xml: old.document.xml.replace('Dolce', 'Espressivo') } });
    }
    gate.resolve(); await h.view.whenIdle(); await new Promise(resolve => setImmediate(resolve));
    if (retirement === 'next') {
      assert.equal(c.focusedNote(), 'tail');
      assert.deepEqual(h.reveals.map(pos => pos.measureIndex), [1]);
    } else {
      assert.equal(c.panel(), null, retirement);
      assert.deepEqual(h.reveals, [], retirement);
    }
    assert.equal(h.calls.length, 0);
  }
});

test('status-only snapshots preserve pending find navigation and changed criteria or selection retire it', async t => {
  for (const change of ['status', 'criteria', 'selection']) {
    const h = await scoreWorkspaceHarness(t, score()), c = controls(h);
    await h.view.whenIdle(); c.open(); c.set('kind', 'rest');
    const gate = Promise.withResolvers<void>(), start = Promise.withResolvers<void>();
    h.setUnfoldGate(gate.promise, start.resolve);
    c.action('next').click(); await start.promise;
    if (change === 'status') h.view.update(h.snapshot());
    if (change === 'criteria') c.set('kind', 'note');
    if (change === 'selection') c.canvas().querySelector<HTMLButtonElement>('[data-note-id=solo]')!.click();
    gate.resolve(); await h.view.whenIdle();

    assert.deepEqual(c.selected(), change === 'selection' ? ['solo'] : ['rest'], change);
    assert.equal(h.reveals.length, change === 'status' ? 1 : 0, change);
    if (change === 'status') assert.equal(c.focusedNote(), 'rest');
    else assert.equal(h.dom.window.document.activeElement, c.action('next'), change);
  }
});

test('find indexes visible layouts and retires project navigation during source loading', async t => {
  const leaf = score();
  const layoutEditor = await createScoreEditor(leaf);
  await layoutEditor.apply([{ type: 'set-layout', layout: { id: 'lower', name: 'Second', partIds: ['P2'] } }], 0);
  const layout = await scoreWorkspaceHarness(t, leaf, layoutEditor), l = controls(layout);
  await layout.view.whenIdle();
  layout.view.element.querySelector<HTMLButtonElement>('[data-layout-id=lower]')!.click();
  await layout.view.whenIdle(); l.open();
  assert.deepEqual(Array.from(l.field('part').options, option => option.value), ['', 'P2']);
  l.action('select').click(); await layout.view.whenIdle();
  assert.deepEqual(l.selected(), ['other']);

  const project = projectFromLeaf(leaf);
  const original = project.occurrences[0]!;
  project.occurrences.push({ ...original, id: 'repeat', laneId: original.laneId ?? original.id, at: '4' });
  const editor = await createScoreOwnerEditor(project);
  const source = project.sources[0]!.id;
  const reply = Promise.withResolvers<void>();
  const h = await scoreWorkspaceHarness(t, leaf, undefined, { workspace: scoreWorkspaceState(editor), actions: {
    async sourceView(id) { await reply.promise; return scoreWorkspaceState(editor, id); },
    async edit() { throw new Error('Unexpected edit'); },
    async history() { throw new Error('Unexpected history'); },
  } });
  const c = controls(h);
  await h.view.whenIdle(); c.open();
  c.set('kind', 'rest'); c.set('value', 'eighth');
  assert.equal(c.action('select').textContent, 'Select matches (2)');
  c.action('select').click(); await h.view.whenIdle();
  assert.equal(c.selected().length, 2);
  assert.ok(c.selected().every(id => id !== 'rest'));
  h.reveals.length = 0;
  const gate = Promise.withResolvers<void>(), start = Promise.withResolvers<void>();
  h.setUnfoldGate(gate.promise, start.resolve);
  c.action('next').click(); await start.promise;
  const chooser = h.view.element.querySelector<HTMLSelectElement>('[name=score-source]')!;
  chooser.value = source;
  chooser.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  assert.equal(c.panel(), null);
  assert.equal(c.key(c.canvas(), 'f', { ctrlKey: true }), true);
  gate.resolve(); reply.resolve(); await h.view.whenIdle();
  assert.deepEqual(h.reveals, []);
  c.open(); c.set('kind', 'rest');
  c.action('next').click(); await h.view.whenIdle();
  assert.deepEqual(c.selected(), ['rest']);
  assert.equal(c.focusedNote(), 'rest');
});

test('sounding range matches both enharmonic spellings across written, concert and part views', async t => {
  const original = score(), leaf = importScoreDocument(original.xml
    .replace('<step>C</step><octave>4</octave>', '<step>F</step><alter>1</alter><octave>4</octave>')
    .replace('<step>C</step><octave>4</octave>', '<step>F</step><alter>1</alter><octave>4</octave>')
    .replace('<step>D</step><octave>4</octave>', '<step>G</step><alter>-1</alter><octave>4</octave>')
    .replace('</time></attributes>', '</time><transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes>'));
  const editor = await createScoreEditor(leaf);
  await editor.apply([{ type: 'set-layout', layout: { id: 'part-one', name: 'One', partIds: ['P1'] } }], 0);
  const h = await scoreWorkspaceHarness(t, leaf, editor), c = controls(h);
  await h.view.whenIdle(); c.open();
  for (const [pitch, expected] of [[['F', 1, 4], ['head', 'tail']], [['G', -1, 4], ['solo']]] as const) {
    c.set('pitch', JSON.stringify(pitch));
    c.action('select').click(); await h.view.whenIdle();
    assert.deepEqual(c.selected(), expected);
  }
  async function selectRange() {
    c.set('pitch-mode', 'sounding');
    c.setBound('minimum', 'E4'); c.setBound('maximum', 'F♭4');
    c.action('select').click(); await h.view.whenIdle();
    assert.deepEqual(c.selected(), ['head', 'tail', 'solo']);
  }
  await selectRange();
  h.view.element.querySelector<HTMLButtonElement>('[data-pitch-view=concert]')!.click(); await h.view.whenIdle();
  assert.equal(c.panel(), null);
  c.open(); await selectRange();
  h.view.element.querySelector<HTMLButtonElement>('[data-layout-id=part-one]')!.click(); await h.view.whenIdle();
  c.open(); await selectRange();
  assert.deepEqual(h.calls, []);
  assert.equal(editor.snapshot().revision, 1);
});

test('sounding search refreshes a new native boundary even with identical engraved XML', async t => {
  const initial = rangeBoundaryScore(), editor = await createScoreEditor(initial);
  const h = await scoreWorkspaceHarness(t, initial, editor), c = controls(h);
  await h.view.whenIdle();
  h.view.element.querySelector<HTMLButtonElement>('[data-pitch-view=concert]')!.click(); await h.view.whenIdle();
  c.open(); c.set('pitch-mode', 'sounding'); c.setBound('minimum', 'B♭3'); c.setBound('maximum', 'Bb3');
  const before = scoreWorkspaceState(editor, undefined, 'concert');
  assert.ok(before.document.soundingPitchOverrides?.edge);
  assert.equal(c.action('select').disabled, true);

  await editor.apply([{ type: 'set-pitch', noteId: 'edge', pitch: { step: 'C', octave: 4 } }], 0);
  const after = scoreWorkspaceState(editor, undefined, 'concert');
  assert.equal(after.document.xml, before.document.xml);
  assert.equal(after.document.rangeStatusOverrides, before.document.rangeStatusOverrides);
  assert.equal(after.document.soundingPitchOverrides?.edge, undefined);
  h.view.update(after); await h.view.whenIdle();
  assert.equal(c.bound('minimum').value, 'B♭3');
  assert.equal(c.bound('maximum').value, 'Bb3');
  c.action('next').click(); await h.view.whenIdle();
  assert.deepEqual(c.selected(), ['edge']);
  assert.equal(c.focusedNote(), 'edge');
  assert.deepEqual(h.calls, []);
  assert.equal(editor.snapshot().revision, 1);
});

test('invalid bounds and IME composition protect the selection; valid zero and open ends use existing actions', async t => {
  const doc = score(), h = await scoreWorkspaceHarness(t, doc), c = controls(h), root = h.dom.window.document;
  await h.view.whenIdle(); await h.clickNote('head'); await h.clickNote('solo', { ctrlKey: true });
  c.open(); c.set('pitch-mode', 'sounding');
  c.setBound('minimum', 'D4'); c.setBound('maximum', 'C4');
  assert.equal(c.bound('minimum').getAttribute('aria-invalid'), 'true');
  assert.equal(c.bound('maximum').getAttribute('aria-invalid'), 'true');
  const error = () => c.panel().querySelector('[role=alert]')!.textContent;
  assert.equal(error(), 'Enter a lowest note at or below the highest note.');
  for (const name of ['previous', 'next', 'select', 'filter']) {
    assert.equal(c.action(name).disabled, true); c.action(name).click();
  }
  assert.deepEqual(c.selected(), ['head', 'tail', 'solo']);

  c.setBound('maximum', 'no pitch');
  root.documentElement.lang = 'zh-CN'; h.view.translate();
  assert.equal(error(), '请输入音名和八度，如 E4 或 D♭3。');
  assert.equal(c.bound('minimum').value, 'D4');
  assert.equal(c.bound('maximum').value, 'no pitch');
  c.setBound('maximum', '');
  assert.equal(c.action('select').textContent, '选择匹配（2 项）');
  const low = c.bound('minimum'); low.focus();
  low.dispatchEvent(new h.dom.window.CompositionEvent('compositionstart', { bubbles: true }));
  c.setBound('minimum', 'D', true);
  assert.equal(error(), '');
  assert.equal(c.action('filter').disabled, true);
  assert.equal(c.key(low, 'Escape'), true);
  assert.ok(c.panel());
  low.value = 'D(+0.5)4';
  low.dispatchEvent(new h.dom.window.CompositionEvent('compositionend', { bubbles: true }));
  assert.equal(c.action('filter').textContent, '筛选选区（0 项）');
  assert.equal(c.action('filter').disabled, false);
  c.action('filter').click(); await h.view.whenIdle();
  assert.deepEqual(c.selected(), []);

  c.setBound('minimum', 'G9');
  assert.equal(c.action('select').disabled, true);
  assert.equal(c.status(), '没有匹配的音符或休止符');
  c.setBound('minimum', ''); c.setBound('maximum', 'C4');
  c.action('select').click(); await h.view.whenIdle();
  assert.deepEqual(c.selected(), ['head', 'tail']);
  c.setBound('maximum', ''); c.set('kind', 'rest');
  c.action('select').click(); await h.view.whenIdle();
  assert.deepEqual(c.selected(), ['rest']);
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.editor.snapshot(), doc);
  assert.equal(h.snapshot().canUndo, false);
  assert.equal(h.snapshot().canRedo, false);
});

test('sounding range keeps separate project appearances and omits cropped notes', async t => {
  const leaf = score(), project = projectFromLeaf(leaf), first = project.occurrences[0]!;
  project.occurrences.push({ ...first, id: 'cropped', laneId: first.laneId ?? first.id, at: '4', sourceStart: '0', sourceEnd: '3' });
  const editor = await createScoreOwnerEditor(project);
  const h = await scoreWorkspaceHarness(t, leaf, undefined, { workspace: scoreWorkspaceState(editor), actions: {
    async sourceView(id) { return scoreWorkspaceState(editor, id); },
    async edit() { throw new Error('Unexpected edit'); },
    async history() { throw new Error('Unexpected history'); },
  } });
  const c = controls(h); await h.view.whenIdle(); c.open();
  c.set('pitch-mode', 'sounding'); c.setBound('minimum', 'C4'); c.setBound('maximum', 'C4');
  assert.equal(c.action('select').textContent, 'Select matches (2)');
  c.action('select').click(); await h.view.whenIdle();
  assert.equal(c.selected().length, 4);
  c.action('next').click(); await h.view.whenIdle();
  const visit = c.focusedNote();
  c.action('next').click(); await h.view.whenIdle();
  assert.notEqual(c.focusedNote(), visit);
  c.setBound('minimum', 'D4'); c.setBound('maximum', 'D4');
  assert.equal(c.status(), 'Matches: 1');
  c.action('select').click(); await h.view.whenIdle();
  assert.equal(c.selected().length, 1);
  const picker = h.view.element.querySelector<HTMLSelectElement>('[name=score-source]')!;
  picker.value = project.sources[0]!.id;
  picker.dispatchEvent(new h.dom.window.Event('change', { bubbles: true })); await h.view.whenIdle();
  assert.equal(c.panel(), null);
  c.open(); c.set('pitch-mode', 'sounding'); c.setBound('minimum', 'C4'); c.setBound('maximum', 'C4');
  c.set('value', 'eighth'); c.action('next').click(); await h.view.whenIdle();
  assert.equal(c.focusedNote(), 'tail');
  assert.deepEqual(c.selected(), ['head', 'tail']);
  assert.equal(editor.snapshot().revision, 0);
});
