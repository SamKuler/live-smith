import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { createScoreOwnerEditor } from '../../../src/score/editor.js';
import { importMidiScore } from '../../../src/score/midi.js';
import { projectFromLeaf } from '../../../src/score/project.js';
import { scoreWorkspaceState } from '../../../src/score/workspace-state.js';
import type { ScoreOwnerEdit } from '../../../src/score/types.js';
import { midiBytes, noteTrack } from '../../attachments/support/midi-test-helpers.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

test('chord text shares structure, commits once on Enter, cancels, and keeps invalid or IME drafts local', async t => {
  const h = await scoreWorkspaceHarness(t); await h.view.whenIdle();
  await h.clickNote(inspectScoreDocument(h.editor.snapshot()).notes[0]!.id);
  h.control('Add annotation…').click();
  const category = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-type]')!;
  category.value = 'harmony'; category.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  const input = () => h.view.element.querySelector<HTMLInputElement>('[name=annotation-symbol]')!;
  const edit = (value: string) => { input().value = value; input().dispatchEvent(new h.dom.window.Event('input', { bubbles: true })); };
  const key = (key: string, composing = false) => input().dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key, isComposing: composing, bubbles: true, cancelable: true }));
  edit('F#7(b9)/A#');
  assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=annotation-root]')!.value, 'F');
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=annotation-alter]')!.value, '1');
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=annotation-degree-value]')!.value, '9');
  key('Enter', true); await h.view.whenIdle(); assert.equal(h.calls.length, 0);
  const pending = Promise.withResolvers<void>(); h.setGate(pending.promise);
  key('Enter'); input().dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  pending.resolve(); await h.view.whenIdle(); h.setGate(); assert.equal(h.calls.length, 1); assert.equal(input().disabled, false);
  const mark = inspectScoreDocument(h.editor.snapshot()).annotations.find(value => value.kind === 'harmony')!;
  assert.ok(mark.kind === 'harmony'); assert.equal(mark.chords[0]!.symbol, 'F#7(b9)/A#'); assert.equal(input().value, 'F#7(b9)/A#');
  const before = h.editor.snapshot();
  edit('C7bad'); assert.equal(input().getAttribute('aria-invalid'), 'true');
  assert.match(h.view.element.querySelector('.score-harmony-status')!.textContent!, /Enter a chord/);
  key('Enter'); await h.view.whenIdle(); assert.equal(h.calls.length, 1); assert.deepEqual(h.editor.snapshot(), before);
  h.dom.window.document.documentElement.lang = 'zh-CN'; h.view.translate(); assert.match(h.view.element.querySelector('.score-harmony-status')!.textContent!, /请输入/);
  edit('Cadd9'); key('Escape'); await h.view.whenIdle(); assert.equal(h.calls.length, 1); assert.deepEqual(h.editor.snapshot(), before);
  h.control('Undo').click(); await h.view.whenIdle(); assert.ok(!inspectScoreDocument(h.editor.snapshot()).annotations.some(value => value.id === mark.id));
  h.control('Redo').click(); await h.view.whenIdle(); assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).annotations, inspectScoreDocument(before).annotations);
});

test('advanced double accidental changes remain editable and are reflected in chord text', async t => {
  const h = await scoreWorkspaceHarness(t); await h.view.whenIdle();
  await h.clickNote(inspectScoreDocument(h.editor.snapshot()).notes[0]!.id); h.control('Add annotation…').click();
  const category = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-type]')!; category.value = 'harmony'; category.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  const symbol = h.view.element.querySelector<HTMLInputElement>('[name=annotation-symbol]')!; symbol.value = 'Cm7'; symbol.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  const alter = h.view.element.querySelector<HTMLInputElement>('[name=annotation-alter]')!; alter.value = '2'; alter.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  assert.equal(symbol.value, 'C##m7'); assert.equal(symbol.validity.valid, true);
  h.control('Apply annotation').click(); await h.view.whenIdle();
  const mark = inspectScoreDocument(h.editor.snapshot()).annotations.find(value => value.kind === 'harmony')!;
  assert.ok(mark.kind === 'harmony'); assert.equal(mark.chords[0]!.root!.alter, 2); assert.equal(mark.chords[0]!.symbol, 'C##m7');
});

test('moving and rewriting a harmony reads the destination instrument pitch context in one transaction', async t => {
  const score = importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Doubling</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes><harmony id="h"><root><root-step>C</root-step></root><kind>major</kind><bass><bass-step>E</bass-step></bass></harmony><note id="n"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type></note></measure><measure number="2"><attributes><transpose><diatonic>0</diatonic><chromatic>0</chromatic></transpose></attributes><note id="next"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type></note></measure></part></score-partwise>');
  const h = await scoreWorkspaceHarness(t, score); await h.view.whenIdle(); h.control('Select annotation…').click(); await h.view.whenIdle();
  const view = inspectScoreDocument(h.editor.snapshot()), picker = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-selection]')!;
  picker.value = String([...view.declarations, ...view.annotations, ...view.directions].findIndex(value => value.id === 'h')); picker.dispatchEvent(new h.dom.window.Event('change', { bubbles: true })); await h.view.whenIdle();
  for (const [name, value] of [['annotation-position-measure', '2'], ['annotation-symbol', 'C/E']]) {
    const control = h.view.element.querySelector<HTMLInputElement | HTMLSelectElement>(`[name=${name}]`)!; control.value = value!; control.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  }
  h.control('Apply annotation').click(); await h.view.whenIdle();
  assert.equal(h.calls.length, 1);
  const mark = inspectScoreDocument(h.editor.snapshot()).annotations.find(a => a.id === 'h')!; assert.ok(mark.kind === 'harmony');
  assert.equal(mark.position.measureIndex, 1); assert.equal(mark.chords[0]!.symbol, 'C/E');
  h.control('Undo').click(); await h.view.whenIdle(); assert.equal(h.editor.snapshot().xml, score.xml);
});

test('retyping the printed chord commits a different parsed meaning and recognizes a canonical no-op', async t => {
  const source = importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Study</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes><harmony id="h"><root><root-step>C</root-step></root><kind text="7">minor</kind></harmony><note id="n"><rest measure="yes"/><duration>4</duration><voice>1</voice></note></measure></part></score-partwise>');
  const h = await scoreWorkspaceHarness(t, source); await h.view.whenIdle(); h.control('Select annotation…').click(); await h.view.whenIdle();
  const view = inspectScoreDocument(h.editor.snapshot()), picker = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-selection]')!;
  picker.value = String([...view.declarations, ...view.annotations, ...view.directions].findIndex(value => value.id === 'h')); picker.dispatchEvent(new h.dom.window.Event('change', { bubbles: true })); await h.view.whenIdle();
  const type = () => { const field = h.view.element.querySelector<HTMLInputElement>('[name=annotation-symbol]')!; field.value = ''; field.dispatchEvent(new h.dom.window.Event('input', { bubbles: true })); field.value = 'C7'; field.dispatchEvent(new h.dom.window.Event('input', { bubbles: true })); return field; };
  const field = type(); assert.equal(h.control('Apply annotation').disabled, false);
  field.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); await h.view.whenIdle();
  assert.equal(h.calls.length, 1); const mark = inspectScoreDocument(h.editor.snapshot()).annotations.find(a => a.id === 'h')!; assert.ok(mark.kind === 'harmony'); assert.equal(mark.chords[0]!.kind, 'dominant');
  type(); assert.equal(h.control('Apply annotation').disabled, true); h.control('Apply annotation').click(); await h.view.whenIdle(); assert.equal(h.calls.length, 1);
});

test('text replaces imported accidental placement once while preserving the native inversion', async t => {
  const source = importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Study</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes><harmony id="h"><root><root-step>F</root-step><root-alter location="left">1</root-alter></root><kind text="7" use-symbols="no">dominant</kind><inversion text="⁶">1</inversion><bass><bass-step>A</bass-step><bass-alter location="left">1</bass-alter></bass></harmony><note id="n"><rest measure="yes"/><duration>4</duration><voice>1</voice></note></measure></part></score-partwise>');
  const h = await scoreWorkspaceHarness(t, source); await h.view.whenIdle(); h.control('Select annotation…').click(); await h.view.whenIdle();
  const view = inspectScoreDocument(h.editor.snapshot()), picker = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-selection]')!;
  picker.value = String([...view.declarations, ...view.annotations, ...view.directions].findIndex(value => value.id === 'h')); picker.dispatchEvent(new h.dom.window.Event('change', { bubbles: true })); await h.view.whenIdle();
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=annotation-symbol]')!.value, '#F7⁶/#A');
  let written = '';
  for (let pass = 0; pass < 3; pass++) {
    const field = h.view.element.querySelector<HTMLInputElement>('[name=annotation-symbol]')!; field.value = 'F#7/A#'; field.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
    assert.equal(h.view.element.querySelector('.score-harmony-status')!.textContent, 'F#7⁶/A#');
    assert.equal(h.control('Apply annotation').disabled, pass > 0);
    field.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); await h.view.whenIdle();
    assert.equal(h.calls.length, 1); assert.equal(h.editor.snapshot().revision, 1);
    if (pass === 0) written = h.editor.snapshot().xml; else assert.equal(h.editor.snapshot().xml, written);
    const mark = inspectScoreDocument(h.editor.snapshot()).annotations.find(a => a.id === 'h')!; assert.ok(mark.kind === 'harmony'); assert.equal(mark.chords[0]!.symbol, 'F#7⁶/A#');
  }
});

test('native harmony drafts preserve untouched spelling and keep absolute text input scoped to absolute roots', async t => {
  const doc = importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Study</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes><harmony id="native"><root><root-step text="Do">C</root-step></root><kind text="">major</kind><bass><bass-separator> over </bass-separator><bass-step text="Mi">E</bass-step></bass></harmony><harmony id="functional"><numeral><numeral-root text="V">5</numeral-root></numeral><kind text="">major</kind><inversion text="6">1</inversion></harmony><note id="n"><rest measure="yes"/><duration>4</duration><voice>1</voice></note></measure></part></score-partwise>');
  const h = await scoreWorkspaceHarness(t, doc); await h.view.whenIdle();
  async function selectMark(id: string) {
    h.control('Select annotation…').click(); await h.view.whenIdle();
    const view = inspectScoreDocument(h.editor.snapshot()), picker = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-selection]')!;
    picker.value = String([...view.declarations, ...view.annotations, ...view.directions].findIndex(mark => mark.id === id));
    picker.dispatchEvent(new h.dom.window.Event('change', { bubbles: true })); await h.view.whenIdle();
  }
  const symbol = () => h.view.element.querySelector<HTMLInputElement>('[name=annotation-symbol]')!;
  const status = () => h.view.element.querySelector('.score-harmony-status')!.textContent;
  await selectMark('functional');
  assert.deepEqual([symbol().value, status(), symbol().disabled], ['V6', 'V6', true]);
  await selectMark('native');
  assert.deepEqual([symbol().value, status()], ['Do over Mi', 'Do over Mi']);
  const root = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-root]')!;
  root.value = 'D'; root.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  assert.equal(symbol().value, 'D over Mi'); assert.equal(status(), symbol().value);
  const draft = symbol().value; h.control('Apply annotation').click(); await h.view.whenIdle();
  const saved = inspectScoreDocument(h.editor.snapshot()).annotations.find(mark => mark.id === 'native')!;
  assert.ok(saved.kind === 'harmony'); assert.equal(saved.chords[0]!.symbol, draft);
  assert.equal(h.calls.length, 1);
});

test('a physical frame draft uses the effective tuning at its beat and keeps the same-string higher finger through a text edit', async t => {
  const score = importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Strings</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><staff-details><staff-lines>4</staff-lines><staff-tuning line="4"><tuning-step>A</tuning-step><tuning-octave>4</tuning-octave></staff-tuning><capo>2</capo></staff-details></attributes><note id="n"><pitch><step>A</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type></note></measure></part></score-partwise>');
  const h = await scoreWorkspaceHarness(t,score); await h.view.whenIdle();
  const change = (selector:string,value:string) => {const input = h.view.element.querySelector<HTMLInputElement|HTMLSelectElement>(selector)!;input.value = value;input.dispatchEvent(new h.dom.window.Event(input.name==='annotation-type'?'change':'input',{bubbles:true}));};
  await h.clickNote('n');h.control('Add annotation…').click();change('[name=annotation-type]','harmony');
  [...h.view.element.querySelectorAll('button')].find(button => button.textContent === 'Add diagram')!.click();assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=frame-strings]')!.value,'4');
  const cell = (string:number,fret:number)=>h.view.element.querySelector<HTMLButtonElement>(`.score-frame-grid [data-string="${string}"][data-fret="${fret}"]`)!;
  cell(1,0).click();assert.match(h.view.element.querySelector('.score-frame-editor > div:last-child output')!.textContent!,/B4/);
  cell(4,1).click();change('[name=frame-barre]','start');cell(2,1).click();change('[name=frame-barre]','stop');cell(4,3).click();change('[name=frame-finger]','3');
  change('[name=annotation-symbol]','Dm'); h.control('Apply annotation').click();await h.view.whenIdle();
  const mark=inspectScoreDocument(h.editor.snapshot()).annotations.find(mark=>mark.kind==='harmony')!;
  assert.equal(mark.chords[0]!.symbol,'Dm');assert.deepEqual(mark.frame?.notes,[{string:1,fret:0},{string:4,fret:1,barre:'start'},{string:2,fret:1,barre:'stop'},{string:4,fret:3,fingering:'3'}]);
  await h.clickNote('n');h.control('Velocity…').click();
  const release=()=>h.view.element.querySelector<HTMLInputElement>('[name="note-release-velocity"]')!;
  change('[name="note-release-velocity"]','127');const stale=release().form!, revision=h.editor.snapshot().revision;
  await h.clickAnnotation(mark.id);
  assert.equal(h.control('Velocity…').hidden,true);
  stale.requestSubmit();await h.view.whenIdle();assert.equal(h.editor.snapshot().revision,revision);
  await h.clickNote('n');h.control('Velocity…').click();
  change('[name="note-release-velocity"]','0');release().form!.requestSubmit();await h.view.whenIdle();
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls.at(-1)!.edits)),[{type:'set-note-release-velocity',noteId:'n',releaseVelocity:0}]);
  assert.deepEqual(h.editor.documentView().noteReleaseVelocities,{n:0});
});

test('moving a harmony refreshes the selected physical finger reference at each destination without editing its frame', async t => {
  const tuning = (staff:number,step:string) => `<staff-details number="${staff}"><staff-lines>4</staff-lines><staff-tuning line="4"><tuning-step>${step}</tuning-step><tuning-octave>4</tuning-octave></staff-tuning></staff-details>`;
  const part = (id:string,first:string,second:string) => `<part id="${id}"><measure number="1"><attributes><divisions>1</divisions><staves>2</staves>${tuning(1,first)}${tuning(2,'D')}</attributes>${id==='P'?'<harmony id="h"><root><root-step>C</root-step></root><kind>major</kind><frame><frame-strings>4</frame-strings><frame-frets>3</frame-frets><frame-note><string>1</string><fret>1</fret><fingering>2</fingering></frame-note></frame><staff>1</staff></harmony>':''}<note><rest/><duration>4</duration><voice>1</voice><type>whole</type></note></measure><measure number="2"><attributes>${tuning(1,second)}</attributes><note><rest/><duration>2</duration><voice>1</voice><type>half</type></note><attributes>${tuning(1,'F')}</attributes><note><rest/><duration>2</duration><voice>1</voice><type>half</type></note></measure></part>`;
  const score=importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>One</part-name></score-part><score-part id="Q"><part-name>Two</part-name></score-part></part-list>'+part('P','A','C')+part('Q','G','E')+'</score-partwise>');
  const h = await scoreWorkspaceHarness(t,score);await h.view.whenIdle();
  h.control('Select annotation…').click();await h.view.whenIdle();
  const view = inspectScoreDocument(score), picker = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-selection]')!;
  picker.value=String([...view.declarations,...view.annotations,...view.directions].findIndex(node=>node.id==='h'));picker.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));await h.view.whenIdle();
  h.view.element.querySelector<HTMLButtonElement>('.score-frame-grid [data-string="1"][data-fret="1"]')!.click();
  const output=h.view.element.querySelector('.score-frame-editor > div:last-child output')!;
  const change=(name:string,value:string,expect:string) => {const control=h.view.element.querySelector<HTMLInputElement|HTMLSelectElement>('[name=annotation-position-'+name+']')!;
    control.value=value;control.dispatchEvent(new h.dom.window.Event(control.tagName==='SELECT'?'change':'input',{bubbles:true}));
    assert.equal(output.textContent,'String 1 · Fret 1 · '+expect);
  };
  assert.equal(output.textContent,'String 1 · Fret 1 · A♯4');
  change('measure','2','C♯4'); change('beat','3','F♯4'); change('staff','2','D♯4');
  change('beat','1','D♯4'); change('staff','1','C♯4'); change('part','Q','F4');
  h.control('Apply annotation').click();await h.view.whenIdle();
  const moved=inspectScoreDocument(h.editor.snapshot()).annotations.find(mark=>mark.kind==='harmony')!;
  assert.equal(moved.position.partId,'Q');assert.equal(moved.position.measureIndex,1);assert.deepEqual(moved.frame?.notes,[{string:1,fret:1,fingering:'2'}]);
});

test('Roman chord details use the draft position, preview, keyboard submission and cancel', async t => {
  const doc = importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Study</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes><note id="n"><rest/><duration>4</duration><voice>1</voice><type>whole</type></note></measure></part></score-partwise>');
  const h = await scoreWorkspaceHarness(t, doc); await h.view.whenIdle();
  const field = (name: string) => h.view.element.querySelector<HTMLInputElement | HTMLSelectElement>('[name=annotation-'+name+']')!;
  const set = (name: string, value: string) => { const node = field(name); node.value=value; node.dispatchEvent(new h.dom.window.Event(node.tagName === 'SELECT' ? 'change' : 'input', {bubbles:true})); };
  await h.clickNote('n'); h.control('Add annotation…').click(); set('type','harmony'); set('notation','numeral'); set('numeral','5'); set('inversion','1');
  assert.match(h.view.element.querySelector('.score-harmony-status')!.textContent!,/local key/i);
  set('key-source','local'); set('key-fifths','-1'); set('key-mode','harmonic minor');
  assert.equal(h.view.element.querySelector('.score-harmony-status')!.textContent,'V6');
  field('key-fifths').dispatchEvent(new h.dom.window.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})); await h.view.whenIdle();
  assert.equal(h.calls.length,1); const saved=h.editor.snapshot(), chord=inspectScoreDocument(saved).annotations.find(a=>a.kind==='harmony')!.chords[0]!;
  assert.deepEqual([chord.numeral,chord.inversion,chord.numeralKey,chord.symbol],['5',1,{fifths:-1,mode:'harmonic minor'},'V6']);
  set('numeral-text','Five'); h.control('Cancel annotation').click(); await h.view.whenIdle(); assert.deepEqual(h.editor.snapshot(),saved);
  h.control('Undo').click(); await h.view.whenIdle(); assert.equal(h.editor.snapshot().xml,doc.xml);
  h.control('Redo').click(); await h.view.whenIdle(); assert.equal(h.editor.snapshot().xml,saved.xml);
});

test('switching harmony groups discards a Roman draft and edits only the selected native group', async t => {
  const stack='<harmony id="stack" arrangement="horizontal"><function>IV</function><kind text="">major</kind><numeral><numeral-root text="V">5</numeral-root></numeral><kind text="">major</kind><inversion text="6">1</inversion><numeral><numeral-root text="ii">2</numeral-root></numeral><kind text="">minor</kind><frame><frame-strings>4</frame-strings><frame-frets>4</frame-frets><frame-note><string>4</string><fret>2</fret></frame-note></frame></harmony>';
  const doc=importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Study</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><key><fifths>0</fifths><mode>major</mode></key></attributes>'+stack+'<note id="n"><rest/><duration>4</duration><voice>1</voice><type>whole</type></note></measure></part></score-partwise>');
  const h=await scoreWorkspaceHarness(t,doc); await h.view.whenIdle(); h.control('Select annotation…').click();await h.view.whenIdle();
  const field=(name:string)=>h.view.element.querySelector<HTMLInputElement|HTMLSelectElement>('[name=annotation-'+name+']')!;
  function set(name:string,value:string){const node=field(name);node.value=value;node.dispatchEvent(new h.dom.window.Event(node.tagName==='SELECT'?'change':'input',{bubbles:true}));}
  const v=inspectScoreDocument(doc);set('selection',String([...v.declarations,...v.annotations,...v.directions].findIndex(x=>x.id==='stack')));await h.view.whenIdle();
  assert(field('symbol').disabled);set('chord','1');set('numeral-text','draft');set('chord','2');
  assert.equal(field('numeral-text').value,'ii');assert(h.control('Apply annotation').disabled);
  set('numeral','3');h.control('Apply annotation').click();await h.view.whenIdle();
  assert.equal(h.calls.length,1); assert.equal(h.editor.snapshot().xml,doc.xml.replace('text="ii">2</numeral-root>','text="iii">3</numeral-root>'));
});

test('editing only the quality text loads a legally padded numeral by value and preserves its XML spelling', async t=>{
  const xml='<score-partwise version="4.0"><part-list><score-part id="P"><part-name>Study</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes><harmony id="h"><numeral><numeral-root text="V">+05</numeral-root></numeral><kind text="">major</kind><inversion text="6">1</inversion></harmony><note id="n"><rest/><duration>4</duration><voice>1</voice><type>whole</type></note></measure></part></score-partwise>';
  const doc=importScoreDocument(xml),h=await scoreWorkspaceHarness(t,doc);
  await h.view.whenIdle();await h.clickAnnotation('h');
  const field=(name:string)=>h.view.element.querySelector<HTMLInputElement|HTMLSelectElement>('[name=annotation-'+name+']')!;
  assert.equal(field('numeral').value,'5');assert.equal(h.view.element.querySelector('.score-harmony-status')!.textContent,'V6');
  field('kind-text').value='abc';field('kind-text').dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));
  h.control('Apply annotation').click();await h.view.whenIdle();
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls[0]!.edits)),[{type:'update-annotation',annotationId:'h',change:{kind:'harmony',chordIndex:0,kindText:'abc'}}]);
  assert.equal(h.editor.snapshot().xml,doc.xml.replace('<kind text="">','<kind text="abc">'));
});

for (const scope of ['recorded source', 'project occurrence'] as const) {
  test(scope + ' harmony fields follow automatic spelling until the current draft explicitly edits it', async t => {
    const { document: leaf } = await importMidiScore(midiBytes({ tracks: [noteTrack()] }), { title: 'Study' });
    const group = '<numeral><numeral-root text="V">5</numeral-root><numeral-key><numeral-fifths>0</numeral-fifths><numeral-mode>major</numeral-mode></numeral-key></numeral><kind>major</kind><inversion text="6">1</inversion>';
    leaf.xml = leaf.xml.replace('<note ', '<harmony id="h">' + group + group + '</harmony><note ');
    const owner = await createScoreOwnerEditor(scope === 'recorded source' ? leaf : projectFromLeaf(leaf));
    const calls: (readonly ScoreOwnerEdit[])[] = [];
    const state = () => scoreWorkspaceState(owner);
    const h = await scoreWorkspaceHarness(t, leaf, undefined, { workspace: state(), actions: {
      async edit(edits, revision) { const wire = JSON.parse(JSON.stringify(edits)); calls.push(wire); await owner.apply(wire, revision); return state(); },
      async history(direction, revision) { await owner[direction](revision); return state(); },
    } });
    await h.view.whenIdle();
    const doc = () => { const value = owner.snapshot(); return value.version === 3 ? value.sources[0]!.document : value; };
    const id = inspectScoreDocument(owner.documentView()).annotations.find(a => a.kind === 'harmony')!.id;
    const field = (name: string) => h.view.element.querySelector<HTMLInputElement | HTMLSelectElement>('[name=annotation-' + name + ']')!;
    const set = (name: string, value: string) => { const node = field(name); node.value = value; node.dispatchEvent(new h.dom.window.Event(node.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); };
    const status = () => h.view.element.querySelector('.score-harmony-status')!.textContent;
    const spelling = () => [field('numeral-text').value, field('inversion-text').value];
    const apply = () => h.control('Apply annotation');
    await h.clickAnnotation(id);
    set('numeral-text', ''); set('numeral-text', 'V');
    set('inversion-text', ''); set('inversion-text', '6');
    const baseline = owner.snapshot();
    assert.ok(apply().disabled); apply().click(); await h.view.whenIdle(); assert.deepEqual(owner.snapshot(), baseline);

    set('kind', 'minor'); set('inversion', '2');
    assert.deepEqual(spelling(), ['V', '6']); assert.equal(status(), 'Vm6');
    set('chord', '1'); set('chord', '0'); set('kind', 'minor'); set('inversion', '2');
    assert.deepEqual(spelling(), ['v', '64']); assert.equal(status(), 'v64');
    set('inversion-text', '6'); set('numeral-text', 'V');
    h.control('Cancel annotation').click(); await h.view.whenIdle(); assert.deepEqual(owner.snapshot(), baseline);
    await h.clickAnnotation(id);
    set('kind', 'minor'); set('inversion', '2');
    assert.deepEqual(spelling(), ['v', '64']); assert.equal(status(), 'v64');
    set('numeral-text', ''); set('numeral-text', 'V'); set('inversion-text', ''); set('inversion-text', '6');
    assert.equal(status(), 'Vm6');
    apply().click(); await h.view.whenIdle();
    assert.deepEqual(calls, [[{ type: 'update-annotation', annotationId: id, change: {
      kind: 'harmony', chordIndex: 0, kindValue: 'minor', inversion: 2, numeral: { text: 'V' }, inversionText: '6',
    } }]]);
    const mark = inspectScoreDocument(doc()).annotations.find(a => a.kind === 'harmony')!;
    assert.deepEqual(mark.chords.map(c => [c.kind,c.numeralText,c.inversion,c.inversionText,c.symbol]), [
      ['minor','V',2,'6','Vm6'], ['major','V',1,'6','V6'],
    ]);
    set('numeral-text', 'draft'); set('inversion-text', 'draft');
    await owner.undo(owner.snapshot().revision); h.view.update(state()); await h.view.whenIdle();
    assert.ok(apply().disabled); assert.deepEqual(spelling(), ['draft', 'draft']);
    h.control('Reload annotation fields').click(); set('kind', 'minor'); set('inversion', '2');
    assert.deepEqual(spelling(), ['v', '64']); apply().click(); await h.view.whenIdle();
    assert.deepEqual(calls[1], [{ type: 'update-annotation', annotationId: id, change: {kind:'harmony', chordIndex:0, kindValue:'minor', inversion:2} }]);
    assert.equal(inspectScoreDocument(doc()).annotations.find(a=>a.kind==='harmony')!.chords[0]!.symbol, 'v64');
  });
}
