import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../../src/score/editor.js';
import { projectFromLeaf } from '../../../src/score/project.js';
import { scoreWorkspaceState } from '../../../src/score/workspace-state.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

const note = (id: string, voice = '1', staff = 1) => `<note id="${id}"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>${voice}</voice><type>quarter</type><staff>${staff}</staff></note>`;
const attrs = '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>';
async function marked() {
  const leaf = importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Strings</part-name></score-part><score-part id="Q"><part-name>Keys</part-name></score-part></part-list>
    <part id="P"><measure number="pickup">${attrs}${['a','b','c','d'].map(id => note(id)).join('')}<backup><duration>4</duration></backup>${note('secondVoice','2')}${note('lower','2',2)}</measure>
    <measure number="8">${['e','f','g','h'].map(id => note(id)).join('')}</measure><measure number="9">${note('i')}${note('j')}</measure></part>
    <part id="Q"><measure number="pickup">${attrs}${note('other')}</measure></part></score-partwise>`);
  const editor = await createScoreEditor(leaf);
  await editor.apply([
    ...['a','e','i','secondVoice','lower','other'].map(noteId => ({type:'insert-annotation' as const, annotation:{kind:'note-mark' as const,noteId,mark:{type:'tremolo' as const,strokes:2}}})),
    ...[['b','c'],['g','h']].map(([a,b]) => ({type:'insert-annotation' as const, annotation:{kind:'paired-tremolo' as const,startNoteId:a!,endNoteId:b!,strokes:3}}))
  ], 0);
  return editor.snapshot();
}

type Harness = Awaited<ReturnType<typeof scoreWorkspaceHarness>>;
function controls(h: Harness) {
  const q = <T extends HTMLElement>(s: string) => h.view.element.querySelector<T>(s)!;
  const field = (s:string) => q<HTMLSelectElement>(`[name=score-symbol-find-${s}]`);
  const action = (s:string) => q<HTMLButtonElement>(`[data-score-symbol-find-action=${s}]`);
  return { field, action, open() {
    const find = q<HTMLButtonElement>('[data-score-action=find-symbols]');
    const menu = find.closest<HTMLElement>('[role=menu]')!;
    (menu.previousElementSibling as HTMLButtonElement).click();
    find.click(); assert.equal(h.dom.window.document.activeElement, field('kind'));
  }, set(s:string,v:string) { const e=field(s); e.value=v; assert.equal(e.value,v); e.dispatchEvent(new h.dom.window.Event('change',{bubbles:true})); },
  status:()=>q('[role=search] [role=status]').textContent,
  batch:()=>Array.from(h.decoration().annotationIds ?? []) };
}

test('find visible tremolos by part, staff, voice and inclusive bars, then change and delete one selection atomically', async t => {
  const leaf = await marked(), h = await scoreWorkspaceHarness(t, leaf), c = controls(h);
  await h.view.whenIdle(); c.open(); c.set('kind','paired'); c.set('part','P'); c.set('staff','1'); c.set('voice',JSON.stringify('1')); c.set('from','1'); c.set('to','2');
  assert.equal(c.status(),'Matches: 2');
  c.action('next').click(); await h.view.whenIdle();
  assert.equal(h.reveals.at(-1)?.measureIndex,0);
  assert.equal(h.dom.window.document.activeElement, h.view.element.querySelector('[data-canvas]'));
  c.action('previous').click(); await h.view.whenIdle();
  assert.equal(h.reveals.at(-1)?.measureIndex,1);
  c.action('select').click(); await h.view.whenIdle();
  const ids = c.batch(); assert.equal(ids.length,2);
  const strokeNodes = (xml:string) => [...new h.dom.window.DOMParser().parseFromString(xml,'application/xml').querySelectorAll('tremolo')];
  const pairs = (xml:string) => strokeNodes(xml).filter(el=>['start','stop'].includes(el.getAttribute('type')!)).map(el=>el.textContent);
  c.set('strokes','5'); c.action('apply').click(); await h.view.whenIdle();
  assert.deepEqual(pairs(h.editor.snapshot().xml),['5','5','5','5']);
  assert.deepEqual(c.batch(),ids); assert.equal(h.calls.length,1); assert.equal(h.calls[0]!.edits.length,2);
  const reopened = importScoreDocument(h.editor.snapshot().xml);
  assert.deepEqual(inspectScoreDocument(reopened).annotations.flatMap(a=>a.kind==='paired-tremolo' ? [a.strokes] : []),[5,5]);
  h.control('Undo').click(); await h.view.whenIdle(); assert.equal(h.editor.snapshot().xml,leaf.xml); assert.deepEqual(c.batch(),ids);
  h.control('Redo').click(); await h.view.whenIdle(); assert.deepEqual(pairs(h.editor.snapshot().xml),['5','5','5','5']); assert.deepEqual(c.batch(),ids);
  const edit = h.view.element.querySelector<HTMLElement>('[role=menu][aria-label=Edit]')!;
  (edit.previousElementSibling as HTMLButtonElement).click();
  edit.querySelector<HTMLButtonElement>('[data-score-command=delete]')!.click();
  await h.view.whenIdle(); assert.deepEqual(pairs(h.editor.snapshot().xml),[]); assert.equal(h.calls.length,2);
  assert.equal(strokeNodes(h.editor.snapshot().xml).length,6);
  h.control('Undo').click(); await h.view.whenIdle(); assert.deepEqual(pairs(h.editor.snapshot().xml),['5','5','5','5']); assert.deepEqual(c.batch(),ids);
  c.set('kind','single'); assert.equal(c.status(),'Matches: 2');
  c.action('select').click(); await h.view.whenIdle(); c.set('strokes','1'); c.action('apply').click(); await h.view.whenIdle();
  assert.deepEqual(strokeNodes(h.editor.snapshot().xml).filter(el=>el.textContent==='1').map(el=>el.closest('note')?.id),['a','e']);
  c.set('kind',''); c.action('select').click(); await h.view.whenIdle(); assert.equal(c.batch().length,4);
  assert.ok(c.action('apply').hidden || c.action('apply').disabled || c.action('apply').closest('[hidden]'));
  await h.key('Delete'); assert.equal(strokeNodes(h.editor.snapshot().xml).length,4);
  h.control('Undo').click(); await h.view.whenIdle(); assert.equal(c.batch().length,4);
});

test('range checks include the second endpoint and immutable imported rhythm still admits stroke changes', async t => {
  const xml = `<score-partwise><part-list><score-part id="P"><part-name>Strings</part-name></score-part></part-list><part id="P">
    <measure number="A">${attrs}${note('a').replace('</note>','<notations><ornaments><tremolo id="left" type="start">3</tremolo></ornaments></notations></note>')}</measure>
    <measure number="B">${note('b').replace('</note>','<notations><ornaments><tremolo id="right" type="stop">3</tremolo></ornaments></notations></note>')}</measure>
    </part></score-partwise>`;
  const h = await scoreWorkspaceHarness(t,importScoreDocument(xml)), c = controls(h);
  await h.view.whenIdle(); c.open(); c.set('to','1'); assert.equal(c.status(), 'No matching symbols');
  c.set('from','2'); c.set('to','2'); assert.equal(c.status(), 'No matching symbols');
  c.set('from','1'); c.action('next').click(); await h.view.whenIdle(); assert.deepEqual(c.batch(), ['left']);
  await h.key('Delete'); assert.equal(h.calls.length,0);
  c.set('strokes','1'); c.action('apply').click(); await h.view.whenIdle();
  assert.equal(h.calls.length,1);
  assert.equal(inspectScoreDocument(h.editor.snapshot()).annotations.find(a=>a.id==='left' && a.kind==='paired-tremolo' && a.strokes===1)?.id, 'left');
});

for (const locale of ['en','zh-CN'] as const) test(locale + ' empty voice removes only its mark', async t => {
  const ornament = (id: string) => `<notations><ornaments><tremolo id="${id}" type="single">2</tremolo></ornaments></notations>`;
  const notes = note('a', '').replace('</note>',ornament('empty-mark')+'</note>')
    + note('b', '1').replace('</note>',ornament('other-mark')+'</note>');
  const leaf = importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Strings</part-name></score-part></part-list><part id="P"><measure number="1">${attrs}${notes}</measure></part></score-partwise>`);
  const h = await scoreWorkspaceHarness(t,leaf,undefined,{locale}), c = controls(h);
  await h.view.whenIdle(); c.open();
  const voice = c.field('voice'); voice.selectedIndex = 1;
  voice.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
  c.action('select').click(); await h.view.whenIdle(); await h.key('Delete');
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).annotations.map(a => a.id), ['other-mark']);
  assert.equal(voice.selectedOptions[0]?.textContent, locale === 'zh-CN' ? '空声部' : 'Empty voice');
});

function sharedTremolos() {
  const mark = (id: string, type: string) => `<tremolo id="${id}" type="${type}">2</tremolo>`;
  const marks = [mark('left','start'), mark('left-stop','stop') + mark('right','start'), mark('right-stop','stop')];
  const notes = marks.map((contents, i) => note(String.fromCharCode(97+i))
    .replace('<type>quarter</type>', '<type>half</type><time-modification><actual-notes>2</actual-notes><normal-notes>1</normal-notes></time-modification>')
    .replace('</note>', `<notations><ornaments>${contents}</ornaments></notations></note>`)).join('');
  return importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Strings</part-name></score-part></part-list><part id="P"><measure number="1">${attrs}${notes}</measure></part></score-partwise>`);
}

for (const scope of ['leaf','repeated source']) test(scope + ' keeps shared tremolo rhythm until the last selected owner is deleted', async t => {
  const leaf = sharedTremolos();
  const project = projectFromLeaf(leaf), original = project.occurrences[0]!;
  project.occurrences.push({...original, id:'repeat', laneId:original.laneId ?? original.id, at:'4'});
  const editor = await createScoreOwnerEditor(scope === 'leaf' ? leaf : project);
  const sourceId = scope === 'leaf' ? undefined : project.sources[0]!.id;
  const h = await scoreWorkspaceHarness(t, leaf, undefined, {workspace:scoreWorkspaceState(editor),actions:{
    async edit(edits, revision) {
      await editor.apply(JSON.parse(JSON.stringify(edits)),revision);
      return scoreWorkspaceState(editor);
    },
    async history(direction,revision) { await editor[direction](revision); return scoreWorkspaceState(editor); },
  }});
  const c = controls(h);
  const rhythm = () => {
    const xml = new h.dom.window.DOMParser().parseFromString(editor.documentView(sourceId).xml, 'application/xml');
    return [...xml.querySelectorAll('note')].map(n => [n.querySelector('type')?.textContent, n.querySelector('actual-notes')?.textContent, n.querySelector('normal-notes')?.textContent]);
  };
  const pairs = () => inspectScoreDocument(editor.documentView(sourceId)).annotations.map(a=>a.id);
  const ordinary = ['quarter',undefined,undefined], shared = ['half','2','1'];
  await h.view.whenIdle(); c.open(); c.action('next').click(); await h.view.whenIdle(); await h.key('Delete');
  assert.deepEqual(pairs(),['right']); assert.deepEqual(rhythm(),[ordinary,shared,shared]);
  const originalRevision = leaf.revision;
  assert.equal(editor.snapshot().revision,originalRevision+1);
  h.control('Undo').click(); await h.view.whenIdle(); assert.deepEqual(pairs(),['left','right']);
  c.action('select').click(); await h.view.whenIdle();
  assert.equal(c.batch().length,scope === 'leaf' ? 2 : 4);
  await h.key('Delete'); assert.deepEqual(pairs(),[]); assert.deepEqual(rhythm(),[ordinary,ordinary,ordinary]);
  assert.equal(editor.snapshot().revision,originalRevision+3);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.deepEqual(rhythm(),[shared,shared,shared]); assert.deepEqual(pairs(),['left','right']);
});

test('deleting the note shared by two tremolos restores each affected rhythmic position once', async t => {
  const leaf = sharedTremolos(), h = await scoreWorkspaceHarness(t, leaf);
  await h.view.whenIdle(); await h.clickNote('b'); await h.key('Delete');
  const { xml, revision } = h.editor.snapshot();
  assert.equal(revision, leaf.revision + 1);
  const score = new h.dom.window.DOMParser().parseFromString(xml,'application/xml');
  assert.equal(score.querySelectorAll('tremolo, time-modification').length,0);
  assert.deepEqual([...score.querySelectorAll('note > type')].map(n => n.textContent), ['quarter','quarter','quarter']);
  assert.ok(score.querySelector('note[id=b] > rest'));
  h.control('Undo').click(); await h.view.whenIdle(); assert.equal(h.editor.snapshot().xml,leaf.xml);
});

test('ambiguous IDs and orphan endpoints stay out of editable matches', async t => {
  const mark = (id: string, kind: string) => `<notations><ornaments><tremolo id="${id}" type="${kind}">2</tremolo></ornaments></notations>`;
  const notes = [['a','shared','single'],['b','shared','single'],['c','orphan','start'],['d','valid','single']].map(
    ([id,markId,type]) => note(id!).replace('</note>', mark(markId!,type!) + '</note>'),
  ).join('');
  const leaf=importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Strings</part-name></score-part></part-list><part id="P"><measure number="1">${attrs}${notes}</measure></part></score-partwise>`);
  const h=await scoreWorkspaceHarness(t,leaf), c=controls(h);
  await h.view.whenIdle(); c.open();
  assert.equal(c.status(),'Matches: 1'); c.action('select').click(); await h.view.whenIdle(); assert.deepEqual(c.batch(),['valid']);
  await h.key('Delete'); assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).annotations.map(a=>a.id).sort(), ['orphan','shared','shared']);
});

test('project occurrence hits edit one source and keep the visible layout and occurrence selection', async t => {
  const leaf = await marked(), project = projectFromLeaf(leaf), original = project.occurrences[0]!;
  project.occurrences.push({...original,id:'repeat',laneId:original.laneId ?? original.id,at:'12'});
  const editor = await createScoreOwnerEditor(project), source = project.sources[0]!.id;
  const part = inspectScoreDocument(editor.documentView()).parts[0]!;
  await editor.apply([{type:'set-layout',layout:{id:'strings',name:'Strings',partIds:[part.id]}}],editor.snapshot().revision);
  let sourceId: string | undefined;
  const h = await scoreWorkspaceHarness(t,leaf,undefined,{workspace:scoreWorkspaceState(editor),actions:{
    async sourceView(id,_revision,pitchView,layoutId) {
      sourceId=id; return scoreWorkspaceState(editor,id,pitchView,layoutId);
    },
    async edit(edits,revision,pitchView) {
      const result=await editor.apply(JSON.parse(JSON.stringify(edits)),revision,{...(pitchView?{pitchView}:{}),...(sourceId?{sourceId}:{})});
      return {...scoreWorkspaceState(editor,sourceId),edit:{selection:result.selection ?? [],...(result.annotationSelection?{annotationSelection:result.annotationSelection}:{})}};
    },
    async history(direction,revision) { await editor[direction](revision); return scoreWorkspaceState(editor); },
  }});
  const c = controls(h);
  await h.view.whenIdle(); c.open(); c.set('kind','paired'); assert.equal(c.status(),'Matches: 4');
  h.view.element.querySelector<HTMLButtonElement>('[data-layout-id=strings]')!.click(); await h.view.whenIdle();
  assert.equal(h.view.element.querySelector('[role=search]'),null); c.open(); c.set('kind','paired');
  assert.deepEqual(Array.from(c.field('part').options,o=>o.value),['',part.id]);
  assert.equal(c.status(),'Matches: 4');
  c.action('select').click(); await h.view.whenIdle();
  const ids=c.batch(); assert.equal(new Set(ids).size,4);
  const before = editor.snapshot().revision;
  c.set('strokes','6'); c.action('apply').click(); await h.view.whenIdle();
  assert.equal(editor.snapshot().revision,before+1);
  assert.deepEqual(inspectScoreDocument(editor.documentView(source)).annotations.flatMap(a=>a.kind==='paired-tremolo' ? [a.strokes] : []),[6,6]);
  assert.deepEqual(c.batch(),ids); assert.equal(h.view.layoutId,'strings');
  c.set('to','1'); c.action('select').click(); await h.view.whenIdle(); assert.equal(c.batch().length,1);
  await h.key('Delete'); assert.equal(c.status(),'No matching symbols'); c.set('to',''); assert.equal(c.status(),'Matches: 2');
  h.control('Undo').click(); await h.view.whenIdle(); assert.equal(c.batch().length,1); assert.equal(h.view.layoutId,'strings');
  const picker = h.view.element.querySelector<HTMLSelectElement>('[name=score-source]')!;
  picker.value=source; picker.dispatchEvent(new h.dom.window.Event('change',{bubbles:true})); await h.view.whenIdle();
  c.open(); c.set('kind','paired'); assert.equal(c.status(),'Matches: 2');
  c.action('select').click(); await h.view.whenIdle();
  const sourceIds=c.batch(); assert.ok(sourceIds.every(id=>!ids.includes(id)));
  c.set('strokes','4'); c.action('apply').click(); await h.view.whenIdle();
  assert.deepEqual(inspectScoreDocument(editor.documentView(source)).annotations.flatMap(a=>a.kind==='paired-tremolo' ? [a.strokes] : []),[4,4]);
  assert.deepEqual(c.batch(),sourceIds);
});

test('read-only and superseding revisions retire pending navigation and stroke drafts', async t => {
  const leaf=await marked(), h=await scoreWorkspaceHarness(t,leaf), c=controls(h);
  await h.view.whenIdle(); c.open(); c.set('kind','single');
  const gate=Promise.withResolvers<void>(), start=Promise.withResolvers<void>();
  h.setUnfoldGate(gate.promise,start.resolve); c.action('select').click(); await start.promise;
  h.view.setReadOnly(true); gate.resolve(); await h.view.whenIdle();
  assert.equal(h.view.element.querySelector('[role=search]'),null); assert.deepEqual(h.reveals,[]);
  await h.key('Delete'); assert.equal(h.calls.length,0);
  h.view.setReadOnly(false); c.open(); c.set('kind','paired'); c.action('select').click(); await h.view.whenIdle();
  c.set('strokes','4');
  await h.editor.apply([{type:'set-pitch',noteId:'a',pitch:{step:'D',octave:4}}],h.editor.snapshot().revision);
  h.view.update(h.snapshot()); await h.view.whenIdle();
  assert.equal(c.field('strokes').value,'3'); assert.equal(c.action('apply').disabled,true);
});

test('late batch receipts cannot select a retired object or restore an earlier revision', async t => {
  const leaf = await marked(), editor = await createScoreEditor(leaf);
  const reply = Promise.withResolvers<void>(), committed = Promise.withResolvers<void>();
  const snapshot = () => scoreWorkspaceState(editor);
  const h = await scoreWorkspaceHarness(t,leaf,editor,{workspace:snapshot(),actions:{
    async edit(edits,revision) {
      const result = await editor.apply(JSON.parse(JSON.stringify(edits)),revision);
      const saved = {...snapshot(),edit:{selection:result.selection ?? [],...(result.annotationSelection ? {annotationSelection:result.annotationSelection} : {})}};
      h.view.update(snapshot()); committed.resolve();
      await reply.promise; return saved;
    },
    async history(direction,revision) { await editor[direction](revision); return snapshot(); },
  }});
  const c=controls(h);
  await h.view.whenIdle(); c.open(); c.set('kind','paired'); c.action('select').click(); await h.view.whenIdle();
  const [first,last]=c.batch();
  c.set('strokes','5'); c.action('apply').click(); await committed.promise;
  await editor.apply([{type:'delete-annotation',annotationId:last!}],editor.snapshot().revision);
  h.view.update(snapshot()); reply.resolve(); await h.view.whenIdle();
  assert.equal(editor.snapshot().revision,leaf.revision+2);
  assert.equal(c.status(),'Matches: 1 / Match 1');
  assert.deepEqual(c.batch(),[first]);
  assert.equal(h.view.element.querySelector<HTMLElement>('.score-error')?.hidden,false);
});

test('a remapped delete targets the symbol selection and respects metadata focus and read-only state', async t => {
  const leaf = await marked(), h = await scoreWorkspaceHarness(t,leaf), c = controls(h);
  await h.view.whenIdle();
  h.view.updateShortcutPreferences({revision:1,config:{version:1,overrides:{delete:[{key:'H',shift:true}]}}});
  c.open(); c.set('kind','paired'); c.action('select').click(); await h.view.whenIdle();
  assert.equal(c.batch().length,2);
  await h.key('Delete'); assert.equal(h.editor.snapshot().xml,leaf.xml);
  h.control('Score information…').click();
  const field = h.view.element.querySelector<HTMLTextAreaElement>('[name=document-info-title]')!;
  assert.equal(h.dom.window.document.activeElement,field);
  field.dispatchEvent(new h.dom.window.KeyboardEvent('keydown',{key:'H',shiftKey:true,bubbles:true,cancelable:true}));
  assert.equal(h.editor.snapshot().xml,leaf.xml);
  field.dispatchEvent(new h.dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  assert.equal(field.isConnected,false);
  await h.key('H',{shiftKey:true});
  assert.equal(inspectScoreDocument(h.editor.snapshot()).annotations.filter(a=>a.kind==='paired-tremolo').length,0);
  h.control('Undo').click(); await h.view.whenIdle(); assert.equal(h.editor.snapshot().xml,leaf.xml);
  h.view.setReadOnly(true);
  await h.key('H',{shiftKey:true});
  assert.equal(h.editor.snapshot().xml,leaf.xml);
  assert.equal(h.control('Score information…').disabled,true);
});
