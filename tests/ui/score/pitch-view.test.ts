import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../../src/score/editor.js';
import { appendScoreSource, exportScoreOwnerXml, scoreOwnerStructure } from '../../../src/score/project.js';
import { scoreWorkspaceState } from '../../../src/score/workspace-state.js';
import { mixedPitchBoundaryProject } from '../../app/score/support/transposing-score.js';
import { boundaryRange, rangeBoundaryScore } from '../../score/support/instrument-range.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

function clarinet() {
  return importScoreDocument(`<score-partwise version="4.0"><part-list><score-part id="cl"><part-name>Clarinet</part-name></score-part></part-list>
    <part id="cl"><measure number="1"><attributes><divisions>1</divisions><key><fifths>2</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time>
    <clef><sign>G</sign><line>2</line></clef><transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes>
    <note id="c"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>
    <note id="d"><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>
    <note id="rest"><rest/><duration>2</duration><voice>1</voice><type>half</type></note></measure></part></score-partwise>`);
}
type Harness = Awaited<ReturnType<typeof scoreWorkspaceHarness>>;
function change(h: Harness, name: string, value: string) {
  const field = h.view.element.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)!;
  field.value = value;
  field.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
}
const field = (h: Harness, name: string) => h.view.element.querySelector<HTMLInputElement>(`[name="${name}"]`)!.value;
function mode(h: Harness, value: 'written' | 'concert') {
  const item = h.view.element.querySelector<HTMLButtonElement>(`[role=menuitemradio][data-pitch-view="${value}"]`);
  assert.ok(item, `Score menu offers ${value} pitch`); item.click();
}

test('the parts form uses sounding pitches and a range warning follows note edits, pitch views and history', async t => {
  const h = await scoreWorkspaceHarness(t, clarinet());
  const hint = () => h.view.element.querySelector<HTMLOutputElement>('.score-range-hint')!;
  const apply = () => h.view.element.querySelector<HTMLButtonElement>('[data-score-action=apply-parts]')!.click();
  const input = (name:string,value:string) => {
    const control = h.view.element.querySelector<HTMLInputElement>('[name=part-range-' + name + ']')!;
    control.value = value; control.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));
  };
  await h.view.whenIdle(); await h.clickNote('c');
  assert.equal(hint().hidden,true);
  h.control('Parts…').click();
  h.view.element.querySelector<HTMLElement>('details.score-instrument-range summary')!.click();
  input('playable-low','C4'); input('playable-high','G3'); apply();
  assert.equal(h.calls.length,0);
  input('playable-high','D4'); input('comfortable-low','C4'); input('comfortable-high','C4'); apply();
  await h.view.whenIdle(); await h.clickNote('c');
  assert.equal(hint().textContent,'Outside the set reference range');
  await h.clickNote('d'); assert.equal(hint().hidden,true);
  const menu = h.control('Show range warnings'); menu.click(); await h.view.whenIdle();
  assert.equal(h.decoration().showRangeWarnings,true); assert.equal(h.editor.snapshot().revision,1);
  mode(h,'concert'); await h.view.whenIdle();
  await h.clickNote('c'); assert.equal(hint().textContent,'Outside the set reference range');
  change(h,'pitch','D'); await h.view.whenIdle();
  change(h,'octave','4'); await h.view.whenIdle();
  assert.equal(hint().textContent,'Outside the set comfortable range');
  change(h,'octave','5'); await h.view.whenIdle();
  assert.equal(hint().textContent,'Outside the set reference range');
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(n => n.id === 'c')!.midiPitch,73);
  menu.click(); await h.view.whenIdle(); assert.equal(menu.getAttribute('aria-checked'),'false');
  h.control('Parts…').click(); h.control('Clear range').click(); apply(); await h.view.whenIdle();
  await h.clickNote('c'); assert.equal(hint().hidden,true);
  h.control('Undo').click(); await h.view.whenIdle(); await h.clickNote('c'); assert.equal(hint().hidden,false);
  h.control('Redo').click(); await h.view.whenIdle(); await h.clickNote('c'); assert.equal(hint().hidden,true);
});

test('the selected range hint follows the native attack through a view switch and an edit on the rounded boundary', async t => {
  const editor = await createScoreEditor(rangeBoundaryScore());
  await editor.apply([{type:'set-part-range',partId:'P',range:boundaryRange}],0);
  const h = await scoreWorkspaceHarness(t,editor.snapshot(),editor), hint = () => h.view.element.querySelector<HTMLOutputElement>('.score-range-hint')!;
  await h.view.whenIdle(); await h.clickNote('edge');
  assert.equal(hint().textContent,'Outside the set reference range');
  mode(h,'concert'); await h.view.whenIdle();
  assert.deepEqual([...h.view.selection()],['edge']);
  assert.deepEqual([field(h,'pitch'),field(h,'accidental'),field(h,'octave')],['B','-1','3']);
  assert.equal(hint().textContent,'Outside the set reference range');
  await h.clickNote('peer'); assert.equal(hint().hidden,true);
  await h.clickNote('edge');
  await editor.apply([{type:'set-pitch',noteId:'edge',pitch:{step:'C',octave:4}}],1);
  h.view.update(h.snapshot()); await h.view.whenIdle();
  assert.deepEqual([...h.view.selection()],['edge']); assert.equal(hint().hidden,true);
  h.control('Undo').click(); await h.view.whenIdle();
  await h.clickNote('edge'); assert.equal(hint().textContent,'Outside the set reference range');
});

test('the visible pitch governs selection, find, edits and cursor history across pitch views', async t => {
  const h = await scoreWorkspaceHarness(t, clarinet());
  await h.view.whenIdle(); await h.clickNote('c'); mode(h, 'concert'); await h.view.whenIdle();
  assert.equal(h.view.pitchView, 'concert');
  assert.deepEqual([field(h, 'pitch'), field(h, 'accidental'), field(h, 'octave')], ['B','-1','3']);
  assert.deepEqual([...h.view.selection()], ['c']);
  await h.key('f', { ctrlKey: true });
  const find = h.view.element.querySelector<HTMLSelectElement>('[name=score-find-pitch]')!;
  assert.ok([...find.options].some(option => option.textContent === 'B♭3'));
  change(h, 'score-find-pitch', JSON.stringify(['B',-1,3]));
  h.view.element.querySelector<HTMLButtonElement>('[data-score-find-action=next]')!.click(); await h.view.whenIdle();
  assert.deepEqual([...h.view.selection()], ['c']);
  mode(h, 'written'); await h.view.whenIdle();
  assert.equal(h.view.element.querySelector('[role=search]'), null);
  assert.equal(field(h, 'pitch'), 'C'); assert.equal(h.editor.snapshot().revision, 0);
  await h.clickNote('rest'); await h.key('n'); change(h,'note-value','quarter');
  await h.key('g'); const inserted = [...h.view.selection()];
  await h.key('Escape'); h.control('Undo').click(); await h.view.whenIdle();
  assert.deepEqual([...h.view.selection()], ['rest']);
  mode(h, 'concert'); await h.view.whenIdle();
  h.control('Redo').click(); await h.view.whenIdle(); assert.deepEqual([...h.view.selection()], inserted);
  await h.clickNote('c'); change(h, 'pitch','C'); await h.view.whenIdle();
  change(h, 'accidental','0'); await h.view.whenIdle(); change(h, 'octave','4'); await h.view.whenIdle();
  const edited = inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.id === 'c')!;
  assert.deepEqual([edited.pitch?.step, edited.pitch?.octave, edited.midiPitch], ['D',4,60]);
});

test('the opening mode initializes only the full score and readonly navigation remembers independent source and layout modes', async t => {
  const leaf = clarinet(), concertLeaf = importScoreDocument((await createScoreEditor(leaf)).documentView(undefined, 'concert').xml);
  const project = appendScoreSource(leaf, concertLeaf), owner = await createScoreOwnerEditor(project);
  const [first, second] = project.sources.map(item => item.id) as [string,string];
  const part = inspectScoreDocument(owner.documentView()).parts[0]!.id;
  await owner.apply([{type:'set-layout',layout:{id:first,name:'Clarinet solo',partIds:[part]}}],0);
  const base = {...scoreWorkspaceState(owner), openingPitchView:'concert' as const};
  const h = await scoreWorkspaceHarness(t, leaf, undefined, {workspace:base,actions:{
    async sourceView(id, _revision, pitchView, layoutId){return scoreWorkspaceState(owner,id,pitchView,layoutId);},
    async edit(){assert.fail('view navigation wrote music');}, async history(){assert.fail('view navigation changed history');},
  }});
  await h.view.whenIdle(); assert.equal(h.view.pitchView,'concert');
  mode(h,'written'); await h.view.whenIdle(); h.view.update(h.dom.window.JSON.parse(JSON.stringify(base))); await h.view.whenIdle();
  assert.equal(h.view.pitchView, 'written'); h.view.setReadOnly(true);
  const layout = (id:string) => h.view.element.querySelector<HTMLButtonElement>(`[data-layout-id="${id}"]`)!.click();
  layout(first); await h.view.whenIdle(); assert.equal(h.view.layoutId, first,h.view.element.querySelector('.score-error')?.textContent ?? ''); mode(h,'concert'); await h.view.whenIdle();
  assert.equal(h.view.pitchViewForLayout(first),'concert');
  change(h,'score-source',first); await h.view.whenIdle(); assert.equal(h.view.pitchView,'written');
  mode(h,'concert'); await h.view.whenIdle(); change(h,'score-source',second); await h.view.whenIdle();
  assert.equal(h.view.pitchView,'concert'); assert.equal(h.view.pitchViewForLayout(),'written');
  change(h,'score-source',first); await h.view.whenIdle(); assert.equal(h.view.pitchView,'concert');
  mode(h,'written'); await h.view.whenIdle(); layout(first); await h.view.whenIdle();
  assert.equal(h.view.pitchView,'concert'); assert.equal(h.control('Note input').disabled,true);
  assert.equal(owner.snapshot().revision,1);
});

test('a late concert query cannot replace a newer decision, external revision, or keyboard focus', async t => {
  const leaf=clarinet(), owner=await createScoreEditor(leaf), base=scoreWorkspaceState(owner);
  const gates: (()=>void)[]=[];
  const h=await scoreWorkspaceHarness(t, leaf, owner, {workspace:base,actions:{
    async sourceView(id,_revision,pitchView) {
      const result=scoreWorkspaceState(owner,id,pitchView);
      await new Promise<void>(resolve=>gates.push(resolve)); return result;
    }, async edit(){assert.fail();}, async history(){assert.fail();},
  }});
  await h.view.whenIdle(); await h.clickNote('c'); mode(h,'concert');
  const waiting = h.view.whenIdle();
  mode(h,'written'); await waiting; assert.equal(h.view.pitchView,'written');
  gates.shift()!();
  mode(h,'concert');
  const external=h.dom.window.document.createElement('input'); h.dom.window.document.body.append(external); external.focus();
  await owner.apply([{type:'set-pitch',noteId:'c',pitch:{step:'D',octave:4}}],0);
  h.view.update(scoreWorkspaceState(owner)); assert.equal(gates.length,2);
  gates.pop()!(); await h.view.whenIdle(); gates.shift()!();
  assert.deepEqual([h.view.pitchView,field(h,'pitch'),field(h,'octave')],['concert','C','4']);
  assert.equal(h.dom.window.document.activeElement,external);
});


function clarinetAndHorn() {
  return importScoreDocument(clarinet().xml
    .replace('</part-list>','<score-part id="horn"><part-name>Horn</part-name></score-part></part-list>')
    .replace('</score-partwise>','<part id="horn"><measure number="1"><attributes><divisions>1</divisions><key><fifths>1</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><transpose><diatonic>-4</diatonic><chromatic>-7</chromatic></transpose></attributes><note id="hr"><rest/><duration>4</duration><voice>1</voice><type>whole</type></note></measure></part></score-partwise>'));
}

for (const view of ['written', 'concert'] as const) {
  test(`${view} interval fields and drag preview agree with the resulting horn part`, async t => {
    const h = await scoreWorkspaceHarness(t, clarinetAndHorn());
    await h.view.whenIdle(); mode(h, view); await h.view.whenIdle(); await h.clickNote('d');
    const transform = h.interactions().transform!;
    const ticket = transform.begin('d', 'copy')!;
    const targetPitch = {step: view === 'written' ? 'E' as const : 'D' as const, octave:4};
    const drop = {partId:'horn', staff:1, measureIndex:0, offset:'0', pitchIntent:'written' as const, writtenPitch:targetPitch};
    const preview = transform.preview(ticket,drop)!.notes[0]!;
    assert.deepEqual([preview.pitch?.step, preview.pitch?.octave, preview.soundingPitch], [targetPitch.step,4,view === 'written' ? 57 : 62]);
    transform.commit(ticket,drop); await h.view.whenIdle();
    const result = () => inspectScoreDocument(h.editor.snapshot()).notes.find(n=>n.partId==='horn' && n.pitch);
    assert.equal(result()?.midiPitch, preview.soundingPitch);
    h.control('Undo').click(); await h.view.whenIdle(); await h.clickNote('d');
    h.control('Copy to…').click();
    change(h,'transform-part-0','horn'); change(h,'transform-beat','1');
    change(h,'transform-pitch-basis','written'); change(h,'transform-chromatic','2'); change(h,'transform-diatonic','1');
    h.view.element.querySelector<HTMLButtonElement>('.score-transform-properties [data-label=Apply]')!.click(); await h.view.whenIdle();
    assert.deepEqual([result()?.pitch?.step, result()?.pitch?.octave, result()?.midiPitch], [view==='written'?'E':'A',4,preview.soundingPitch]);
  });
}

test('an in-flight mutation owns its pitch representation while a status broadcast precedes its receipt', async t => {
  const h = await scoreWorkspaceHarness(t, clarinet()); await h.view.whenIdle(); mode(h, 'concert'); await h.view.whenIdle();
  await h.clickNote('c'); h.pushBeforeReply();
  const gate=Promise.withResolvers<void>(); h.setReplyGate(gate.promise);
  change(h,'accidental','0');
  assert.equal(h.view.element.querySelector<HTMLButtonElement>('[data-pitch-view=written]')!.disabled, true);
  mode(h,'written'); gate.resolve(); await h.view.whenIdle();
  assert.equal(h.view.pitchView,'concert');
  assert.deepEqual([...h.view.selection()],['c']);
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(n=>n.id==='c')!.midiPitch,59);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(field(h,'accidental'),'-1');
});

test('a failed projection keeps the last valid mode and selection, while an untagged concert leaf opens at native pitch', async t => {
  const editor = await createScoreEditor(clarinet());
  const leaf = importScoreDocument(editor.documentView(undefined, 'concert').xml);
  const source = await createScoreEditor(leaf);
  const {pitchView: _mode, ...document} = source.documentView();
  const h = await scoreWorkspaceHarness(t, leaf, source, {workspace:{...scoreWorkspaceState(source),document},actions:{
    async sourceView() { throw new h.dom.window.Error('Projection unavailable'); },
    async edit() { assert.fail(); }, async history() { assert.fail(); },
  }});
  await h.view.whenIdle(); assert.equal(h.view.pitchView,'concert'); await h.clickNote('c');
  mode(h,'written'); await h.view.whenIdle();
  assert.equal(h.view.pitchView,'concert'); assert.equal(h.view.pitchViewForLayout(),'concert');
  assert.equal(field(h,'pitch'),'B'); assert.deepEqual([...h.view.selection()],['c']);
  assert.equal(h.view.element.querySelector('[role=alert]')!.textContent, 'Projection unavailable');
});


test('a concert source edits its local note and keeps the project and other source identities separate', async t => {
  const leaf = clarinet(), project = appendScoreSource(leaf, leaf), editor = await createScoreOwnerEditor(project);
  const [source, other] = project.sources.map(item => item.id) as [string, string];
  let selectedSource: () => string | undefined;
  const snapshot = () => scoreWorkspaceState(editor);
  const h = await scoreWorkspaceHarness(t, leaf, undefined, {workspace:snapshot(), actions:{
    async sourceView(id,_revision,pitchView) { return scoreWorkspaceState(editor,id,pitchView); },
    async edit(edits,revision,pitchView) {
      assert.equal(selectedSource(),source); assert.equal(pitchView,'concert');
      const result = await editor.apply(JSON.parse(JSON.stringify(edits)), revision, {sourceId:source, pitchView});
      h.view.update(snapshot());
      return {...scoreWorkspaceState(editor,source,pitchView), edit:{selection:result.selection!}};
    },
    async history(direction,revision) {
      await editor[direction](revision); h.view.update(snapshot()); return scoreWorkspaceState(editor,source);
    },
  }});
  selectedSource = () => h.view.sourceId;
  await h.view.whenIdle(); change(h,'score-source',source); await h.view.whenIdle();
  mode(h,'concert'); await h.view.whenIdle(); await h.clickNote('d');
  await h.key('ArrowUp');
  assert.equal(inspectScoreDocument(editor.leaf(source)).notes.find(n=>n.id==='d')!.midiPitch,61);
  assert.equal(inspectScoreDocument(editor.leaf(other)).notes.find(n=>n.id==='d')!.midiPitch,60);
  assert.deepEqual([...h.view.selection()],['d']);
  h.control('Undo').click(); await h.view.whenIdle(); assert.equal(field(h,'pitch'),'C');
  mode(h,'written'); await h.view.whenIdle(); h.control('Redo').click(); await h.view.whenIdle();
  assert.deepEqual([...h.view.selection()],['d']); assert.equal(field(h,'pitch'),'D'); assert.equal(field(h,'accidental'),'1');
});

test('enclosed fractional alterations and simultaneous unisons keep distinct find and fallback note identities', async t => {
  const leaf = importScoreDocument(clarinet().xml.replace('</measure>', `<backup><duration>4</duration></backup>
    <note id="parallel"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>2</voice><type>quarter</type></note>
    <note id="half"><pitch><step>D</step><alter>0.5</alter><octave>4</octave></pitch><duration>1</duration><voice>2</voice><type>quarter</type></note></measure>`));
  const h = await scoreWorkspaceHarness(t, leaf);
  h.setUnresolved(['parallel','half']);
  await h.view.whenIdle(); mode(h,'concert'); await h.view.whenIdle();
  const fallback = h.view.element.querySelector<HTMLSelectElement>('[name=note-selection]')!;
  assert.match(fallback.querySelector('option[value=parallel]')!.textContent!, /B♭3/);
  assert.match(fallback.querySelector('option[value=half]')!.textContent!, /C\(\+0\.5\)4/);
  change(h,'note-selection','half'); await h.view.whenIdle();
  assert.deepEqual([...h.view.selection()], ['half']); assert.equal(field(h,'accidental'),'0.5');
  await h.key('f', {ctrlKey:true}); change(h,'score-find-pitch',JSON.stringify(['B',-1,3]));
  h.view.element.querySelector<HTMLButtonElement>('[data-score-find-action=select]')!.click(); await h.view.whenIdle();
  assert.deepEqual([...h.view.selection()].sort(), ['c','parallel']);
});

test('the full score owns its opening choice before its private query completes', async t => {
  const leaf = clarinet(), project = appendScoreSource(leaf, leaf);
  const owner = await createScoreOwnerEditor(project), gate = Promise.withResolvers<void>();
  const h = await scoreWorkspaceHarness(t, leaf, undefined, { workspace: {...scoreWorkspaceState(owner),openingPitchView:'concert'}, actions: {
    async sourceView(id, _revision, pitchView) {
      if (!id) await gate.promise;
      return scoreWorkspaceState(owner, id, pitchView);
    },
    async edit() { assert.fail(); }, async history() { assert.fail(); },
  }});
  assert.equal(h.view.pitchViewForLayout(), 'concert');
  change(h, 'score-source', project.sources[0]!.id); await h.view.whenIdle();
  assert.equal(h.view.pitchView, 'written'); assert.equal(h.view.pitchViewForLayout(), 'concert');
  change(h, 'score-source', ''); gate.resolve(); await h.view.whenIdle();
  assert.equal(h.view.pitchView, 'concert');
});

test('octave nudges preserve source and concert spelling in selected notes and note entry', async t => {
  const h = await scoreWorkspaceHarness(t, clarinet());
  await h.view.whenIdle(); mode(h, 'concert'); await h.view.whenIdle(); await h.clickNote('c');
  await h.key('ArrowUp', {shiftKey:true});
  assert.deepEqual([field(h,'pitch'),field(h,'accidental'),field(h,'octave')], ['B','-1','4']);
  const note = inspectScoreDocument(h.editor.snapshot()).notes.find(n => n.id === 'c')!;
  assert.deepEqual([note.pitch?.step,note.pitch?.alter ?? 0,note.pitch?.octave,note.midiPitch],['C',0,5,70]);
  await h.key('n'); await h.key('ArrowDown', {shiftKey:true});
  assert.deepEqual([field(h,'pitch'),field(h,'accidental'),field(h,'octave')], ['B','-1','3']);
});

test('semitone nudges preserve fractional sound and keep an exact editable accidental in both keyboard modes', async t => {
  const doc = importScoreDocument(clarinet().xml.replace('<diatonic>-1</diatonic><chromatic>-2</chromatic>', '<diatonic>0</diatonic><chromatic>0.5</chromatic>'));
  const h = await scoreWorkspaceHarness(t, doc);
  await h.view.whenIdle(); mode(h,'concert'); await h.view.whenIdle(); await h.clickNote('c');
  await h.key('ArrowUp');
  const sound = () => inspectScoreDocument(h.editor.snapshot()).notes.find(n => n.id === 'c')!.midiPitch;
  assert.equal(sound(),61.5);
  await h.key('n'); await h.key('ArrowDown');
  assert.deepEqual([field(h,'pitch'),field(h,'accidental'),field(h,'octave')], ['C','0.5','4']);
  await h.key('Enter'); assert.equal(inspectScoreDocument(h.editor.snapshot()).notes[0]?.midiPitch,60.5);
});


test('restoring a draft copies only its full-score, layout, and source pitch choices', async t => {
  const leaf = clarinet(), project = appendScoreSource(leaf, leaf), editor = await createScoreOwnerEditor(project);
  const source = project.sources[0]!.id;
  const part = inspectScoreDocument(editor.documentView()).parts[0]!.id;
  await editor.apply([{type:'set-layout', layout:{id:'solo', name:'Clarinet', partIds:[part]}}], 0);
  const input = {workspace:{...scoreWorkspaceState(editor),openingPitchView:'concert' as const}, actions:{
    async sourceView(id: string | undefined, _revision: number, pitch?: 'written'|'concert', layout?:string) { return scoreWorkspaceState(editor,id,pitch,layout); },
    async edit(){assert.fail();}, async history(){assert.fail();},
  }};
  const chooseSolo = (h: Harness) => h.view.element.querySelector<HTMLButtonElement>('[data-layout-id=solo]')!.click();
  const original = await scoreWorkspaceHarness(t,leaf,undefined,input); await original.view.whenIdle();
  mode(original,'written'); chooseSolo(original); await original.view.whenIdle();
  mode(original,'concert'); await original.view.whenIdle(); change(original,'score-source',source); await original.view.whenIdle();
  mode(original,'concert'); await original.view.whenIdle(); await original.clickNote('c');
  const restored = await scoreWorkspaceHarness(t,leaf,undefined,{...input, pitchPreferences:original.view.pitchPreferences});
  await restored.view.whenIdle();
  assert.equal(restored.view.pitchView,'written'); assert.deepEqual([...restored.view.selection()],[]);
  chooseSolo(restored); await restored.view.whenIdle(); assert.equal(restored.view.pitchView,'concert');
  change(restored,'score-source',source); await restored.view.whenIdle(); assert.equal(restored.view.pitchView,'concert');
  mode(restored,'written'); await restored.view.whenIdle(); assert.equal(original.view.pitchView,'concert');
  const fresh = await scoreWorkspaceHarness(t,leaf,undefined,input); await fresh.view.whenIdle();
  assert.equal(fresh.view.pitchView,'concert'); assert.equal(fresh.view.pitchViewForLayout('solo'),undefined);
});

test('a failed opening projection returns export and reload preferences to the available full score', async t => {
  const leaf = clarinet(), editor = await createScoreEditor(leaf);
  const h = await scoreWorkspaceHarness(t, leaf, editor, {workspace:{...scoreWorkspaceState(editor),openingPitchView:'concert'},actions:{
    async sourceView() { throw new Error('Projection unavailable'); },
    async edit(){assert.fail();}, async history(){assert.fail();},
  }});
  await h.view.whenIdle();
  assert.equal(h.view.pitchView, 'written'); assert.equal(h.view.pitchViewForLayout(),'written');
  assert.equal(h.view.pitchPreferences.layouts.get('full-score'), 'written');
});


test('a written named part edits and exports its own scope when another part permits only concert pitch', async t => {
  const leaf = clarinet(), edge = mixedPitchBoundaryProject().sources[1]!.document;
  const project = appendScoreSource(leaf, edge), part = scoreOwnerStructure(project).parts[0]!.id;
  project.layouts = [{id:'solo', name:'Clarinet', partIds:[part]}];
  const editor = await createScoreOwnerEditor(project);
  const reads: Array<[string | undefined, string | undefined, number]> = [];
  const h = await scoreWorkspaceHarness(t, leaf, undefined, {workspace:scoreWorkspaceState(editor), actions:{
    async sourceView(id,revision,mode,layoutId) {
      reads.push([layoutId,mode,revision]);
      return scoreWorkspaceState(editor,id,mode,layoutId);
    },
    async edit(edits,revision,mode) {
      assert.equal(mode,'written');
      const result = await editor.apply(JSON.parse(JSON.stringify(edits)), revision, {pitchView:mode});
      h.view.update(scoreWorkspaceState(editor));
      return {...scoreWorkspaceState(editor),edit:{selection:result.selection!}};
    },
    async history(direction,revision) { await editor[direction](revision); return scoreWorkspaceState(editor); },
  }});
  const layout = (id: string) => h.view.element.querySelector<HTMLButtonElement>(`[data-layout-id="${id}"]`)!.click();
  await h.view.whenIdle();
  assert.equal(h.view.pitchView,'concert');
  assert.throws(() => editor.documentView(undefined,'written'));
  layout('solo'); await h.view.whenIdle();
  assert.deepEqual(reads[0], ['solo',undefined,0]);
  assert.deepEqual(h.view.visibleParts().map(value=>value.id).join(','), part);
  assert.equal(h.view.pitchView,'written');
  const first = inspectScoreDocument(editor.documentView()).notes.find(n => n.partId===part && n.kind==='pitched')!;
  await h.clickNote(first.id); assert.equal(field(h,'pitch'),'C');
  await h.key('ArrowUp');
  const source = () => inspectScoreDocument(editor.leaf(project.sources[0]!.id)).notes.find(n=>n.id==='c')!;
  assert.equal(source().midiPitch,59);
  assert.deepEqual([...h.view.selection()],[first.id]);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(source().midiPitch,58); assert.deepEqual([...h.view.selection()],[first.id]);
  const exported = inspectScoreDocument({xml:exportScoreOwnerXml(editor.snapshot(),'solo',h.view.pitchViewForLayout('solo'))});
  assert.equal(exported.parts.length,1); assert.equal(exported.notes.find(n=>n.id===first.id)?.pitch?.step,'C');
  layout('full-score'); await h.view.whenIdle();
  assert.equal(h.view.pitchView,'concert'); assert.equal(h.view.visibleParts().length,2);
  assert.deepEqual(reads,[['solo',undefined,0],['solo','written',1],['solo','written',2]]);
});


test('late part reads and cached named documents leave other layouts and the full score intact', async t => {
  const leaf = clarinet(), project = appendScoreSource(leaf, leaf);
  const [firstPart, secondPart] = scoreOwnerStructure(project).parts;
  project.layouts = [{id:'first',name:'First',partIds:[firstPart!.id]}, {id:'second',name:'Second',partIds:[secondPart!.id]}];
  const editor = await createScoreOwnerEditor(project), gate = Promise.withResolvers<void>();
  let delay = true;
  const h = await scoreWorkspaceHarness(t, leaf, undefined, {workspace:scoreWorkspaceState(editor), actions:{
    async sourceView(id, _revision, pitch, layout) {
      const result = scoreWorkspaceState(editor,id,pitch,layout);
      if (layout === 'first' && delay) await gate.promise;
      return result;
    },
    async edit(){assert.fail();}, async history(){assert.fail();},
  }});
  const layout = (id: string) => h.view.element.querySelector<HTMLButtonElement>(`[data-layout-id="${id}"]`)!.click();
  const parts = () => Array.from(h.view.visibleParts(), p => p.id);
  await h.view.whenIdle(); layout('first'); layout('second'); await h.view.whenIdle();
  assert.deepEqual(parts(), [secondPart!.id]);
  gate.resolve(); delay = false; await h.view.whenIdle();
  assert.deepEqual(parts(), [secondPart!.id]);
  layout('full-score'); await h.view.whenIdle();
  assert.deepEqual(parts(), [firstPart!.id, secondPart!.id]);
  layout('second'); await h.view.whenIdle(); mode(h, 'concert'); await h.view.whenIdle();
  layout('first'); await h.view.whenIdle();
  assert.deepEqual(parts(),[firstPart!.id]); assert.equal(h.view.pitchView,'written');
  layout('second'); await h.view.whenIdle();
  assert.deepEqual(parts(),[secondPart!.id]); assert.equal(h.view.pitchView,'concert');
});


test('the first read and immediate export of a concert-only part use the part default', async t => {
  const leaf = clarinet(), edge = mixedPitchBoundaryProject().sources[1]!.document;
  const project = appendScoreSource(leaf,edge);
  const hiddenWritten = scoreOwnerStructure(project).parts[1]!.id;
  project.layouts = [{id:'boundary',name:'Low wind',partIds:[hiddenWritten]}];
  const editor = await createScoreOwnerEditor(project), gate = Promise.withResolvers<void>();
  let read: {layout?:string; pitch?:string} = {};
  const h = await scoreWorkspaceHarness(t, leaf, undefined, {workspace:scoreWorkspaceState(editor),actions:{
    async sourceView(id,_revision,pitch,layout) {
      read = {...(layout ? {layout} : {}),...(pitch ? {pitch} : {})};
      await gate.promise; return scoreWorkspaceState(editor,id,pitch,layout);
    },
    async edit(){assert.fail();}, async history(){assert.fail();},
  }});
  await h.view.whenIdle(); h.view.element.querySelector<HTMLButtonElement>('[data-layout-id=boundary]')!.click();
  assert.deepEqual(read,{layout:'boundary'});
  const captured = h.view.pitchViewForLayout(h.view.layoutId);
  assert.equal(captured,undefined);
  const xml = exportScoreOwnerXml(editor.snapshot(), h.view.layoutId, captured);
  assert.equal(inspectScoreDocument({xml}).parts.length,1); assert.match(xml,/<concert-score/);
  gate.resolve(); await h.view.whenIdle(); assert.equal(h.view.pitchView,'concert');
  assert.equal(h.view.pitchViewForLayout('boundary'),'concert');
  mode(h,'written'); await h.view.whenIdle(); assert.equal(h.view.pitchView,'concert');
  assert.equal(h.view.pitchViewForLayout('boundary'),'concert');
});

for (const openDuringEdit of [false, true]) test(`a changed named part resolves its stale pitch preference when ${openDuringEdit ? 'refreshed in place' : 'opened again'}`, async t => {
  const leaf = clarinet(), edge = mixedPitchBoundaryProject().sources[1]!.document;
  const project = appendScoreSource(leaf, edge), [clarinetPart, windPart] = scoreOwnerStructure(project).parts;
  project.layouts = [{id:'solo', name:'Solo', partIds:[clarinetPart!.id]}];
  const editor = await createScoreOwnerEditor(project), reads: Array<[number, string | undefined]> = [];
  const retryStarted = Promise.withResolvers<void>(), allowReply = Promise.withResolvers<void>();
  const h = await scoreWorkspaceHarness(t, leaf, undefined, {workspace:scoreWorkspaceState(editor), actions:{
    async sourceView(id, rev, pitch, layout) {
      assert.equal(layout,'solo'); reads.push([rev,pitch]);
      if (openDuringEdit && rev === 1 && pitch === undefined) { retryStarted.resolve(); await allowReply.promise; }
      try { return scoreWorkspaceState(editor,id,pitch,layout); }
      catch (reason) { throw new h.dom.window.Error((reason as Error).message); }
    },
    async edit(){assert.fail();}, async history(){assert.fail();},
  }});
  const layout = (id: string) => h.view.element.querySelector<HTMLButtonElement>(`[data-layout-id="${id}"]`)!.click();
  await h.view.whenIdle(); layout('solo'); await h.view.whenIdle(); assert.equal(h.view.pitchView, 'written');
  if (!openDuringEdit) { layout('full-score'); await h.view.whenIdle(); }
  await editor.apply([{type:'set-layout', layout:{id:'solo', name:'Solo', partIds:[windPart!.id]}}], 0);
  let refreshed = false;
  const refresh = Promise.resolve(h.view.update(scoreWorkspaceState(editor))).then(() => { refreshed = true; });
  if (openDuringEdit) {
    await retryStarted.promise;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(refreshed,false);
    allowReply.resolve();
  }
  await refresh;
  if (!openDuringEdit) layout('solo');
  await h.view.whenIdle();
  assert.equal(h.view.layoutId,'solo'); assert.equal(h.view.pitchViewForLayout('solo'),'concert');
  assert.deepEqual(Array.from(h.view.visibleParts(), part => part.id), [windPart!.id]);
  assert.deepEqual(reads,[[0,undefined],[1,'written'],[1,undefined]]);
  const error = h.view.element.querySelector<HTMLElement>('[role=alert]')!;
  assert.equal(error.hidden,true);
  layout('full-score'); await h.view.whenIdle(); layout('solo'); await h.view.whenIdle();
  assert.equal(h.view.pitchView,'concert');
  mode(h,'written'); await h.view.whenIdle();
  assert.equal(h.view.layoutId,'solo'); assert.equal(h.view.pitchView,'concert');
  assert.equal(h.view.pitchViewForLayout('solo'),'concert');
  assert.deepEqual(reads, [[0,undefined],[1,'written'],[1,undefined],[1,'written']]);
  assert.equal(error.hidden,false); assert.match(error.textContent!,/concert-limit/);
});

test('a changed source recovers its native mode after edits make its remembered concert view unrepresentable', async t => {
  const leaf = clarinet(), project = appendScoreSource(leaf,leaf), source = project.sources[0]!.id;
  const editor = await createScoreOwnerEditor(project), reads: Array<[number,string | undefined]> = [];
  const h = await scoreWorkspaceHarness(t,leaf,undefined,{workspace:scoreWorkspaceState(editor),actions:{
    async sourceView(id,rev,pitch,layout) {
      assert.equal(id,source); assert.equal(layout,undefined); reads.push([rev,pitch]);
      return scoreWorkspaceState(editor,id,pitch);
    },
    async edit(){assert.fail();}, async history(){assert.fail();},
  }});
  await h.view.whenIdle(); change(h,'score-source',source); await h.view.whenIdle();
  mode(h,'concert'); await h.view.whenIdle();
  await editor.apply([{type:'set-pitch',noteId:'c',pitch:{step:'C',octave:0}}],0,{sourceId:source});
  await h.view.update(scoreWorkspaceState(editor));
  assert.equal(h.view.sourceId,source); assert.equal(h.view.pitchView,'written');
  await h.clickNote('c'); assert.equal(field(h,'octave'),'0');
  assert.deepEqual(reads,[[0,undefined],[0,'concert'],[1,'concert'],[1,undefined]]);
  assert.equal(h.view.element.querySelector<HTMLElement>('[role=alert]')!.hidden,true);
});
