import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { scoreWorkspaceHarness as harness } from './support/workspace.js';
const note=(id:string,lyric='')=>`<note id="${id}"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type>${lyric}</note>`;
const vocalScore = (measures:string) => importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Choir</part-name></score-part></part-list><part id="P">'+measures+'</part></score-partwise>');
const score=()=>vocalScore('<measure number="1"><attributes><divisions>1</divisions></attributes>'+note('a','<lyric number="1"><text>old</text></lyric>')+note('b')+note('c')+'</measure>');
function checkReplacementPreview(h: Awaited<ReturnType<typeof harness>>, start: string, end: string) {
  h.control('Add annotation…').click();
  const category = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-type]')!;
  category.value = 'lyric'; category.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
  h.control('Enter lyrics in bulk…').click();
  const fields = h.view.element.querySelector('fieldset')!;
  fields.querySelector<HTMLInputElement>('[name=lyric-verse]')!.value = '1';
  const text = fields.querySelector('textarea')!;
  text.value = 'new _'; text.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));
  assert.ok(fields.querySelector('output')!.textContent!.endsWith(start));
  const preview = fields.querySelector('[aria-live]')!.textContent!;
  assert.ok(preview.includes(start+' new → '+end)); assert.ok(preview.includes(start+' · old'));
}
test('an imported equivalent meter preserves its readable beat and its own editing eligibility', async t => {
  const equivalent = '<interchangeable><time-relation>equals</time-relation><beats>3+2</beats><beat-type>8</beat-type></interchangeable>';
  const attacks = ['a','b','c','d','e'].map(id => note(id,id === 'b' ? '<lyric number="1"><text>old</text></lyric>' : '')
    .replace('<type>quarter</type>','<type>eighth</type>')).join('');
  for (const extra of ['',equivalent]) {
    const leaf = vocalScore('<measure number="11a"><attributes><divisions>2</divisions><time id="meter"><beats>2+3</beats><beat-type>8</beat-type>'+
      extra+'</time></attributes>'+attacks+'</measure>');
    const h = await harness(t,leaf), root = h.view.element;
    await h.view.whenIdle(); await h.clickNote('b');
    h.control('Scale rhythm…').click();
    const start = 'Measure 11a · Beat 2 (1/8)', end = 'Measure 11a · Beat 3 (1/8)';
    const rhythm = root.querySelector('.score-rhythm-scale output')!.textContent!;
    assert.ok(rhythm.includes('Start '+start)); assert.ok(rhythm.includes('voice 1, '+end));
    root.querySelector<HTMLButtonElement>('.score-rhythm-scale [data-label=Cancel]')!.click();
    checkReplacementPreview(h,start,end);
    h.control('Cancel annotation').click();
    root.querySelector<HTMLButtonElement>('[data-canvas] [data-declaration-id=meter]')!.click();
    const groups = root.querySelector<HTMLInputElement>('[name=declaration-beats]');
    if (extra) {
      assert.equal(groups, null);
      assert.ok(root.querySelector('.score-annotation-properties output')!.textContent.includes('(2+3)/8 = (3+2)/8'));
    } else {
      assert.equal(groups!.value, '2');
      assert.equal(h.control('Apply annotation').disabled, false);
    }
    assert.equal(h.editor.snapshot().xml,leaf.xml);
  }
});
test('lyric previews, host conflicts and rhythm collisions locate the same second-staff attack', async t => {
  const times = '<time number="1"><beats>3</beats><beat-type>4</beat-type></time><time number="2"><beats>6</beats><beat-type>8</beat-type></time>';
  const lower = ['a','b','c'].map(id => note(id,id==='b'?'<lyric number="1"><text>old</text></lyric>':'')
    .replace('<type>quarter</type>','<type>eighth</type><staff>2</staff>')).join('');
  const leaf = vocalScore('<measure number="A-10"><attributes><divisions>2</divisions>'+times+
    '<staves>2</staves></attributes><forward><duration>6</duration></forward></measure><measure number="">'+lower+'</measure>');
  const h = await harness(t,leaf);
  await h.view.whenIdle(); await h.clickNote('b');
  const start = 'Bar in score order 2 · Beat 2 (1/8)', end = 'Bar in score order 2 · Beat 3 (1/8)';
  checkReplacementPreview(h,start,end);
  await assert.rejects(h.editor.apply([{type:'flow-lyrics',target:{kind:'selection',noteIds:['b','c']},verses:[{verse:'1',text:'new _'}]}],0),
    (reason:Error) => reason.message.includes(start) && reason.message.includes('old'));
  h.control('Cancel annotation').click(); h.control('Scale rhythm…').click();
  const rhythm = h.view.element.querySelector('.score-rhythm-scale output')!.textContent!;
  assert.ok(rhythm.includes('Start '+start));
  assert.ok(rhythm.includes('voice 1, '+end));
});

test('each textless lyric extension in the Chinese picker opens the matching native endpoint', async t => {
  const kinds = [['start','延长线起点'],['continue','延长线中段'],['stop','延长线终点'],['untyped','歌词延长线']] as const;
  const body = kinds.map(([kind]) => note(kind,'<lyric number="1"><extend'+(kind==='untyped'?'':' type="'+kind+'"')+'/></lyric>')).join('');
  const leaf = vocalScore('<measure number="1"><attributes><divisions>1</divisions></attributes>'+body+'</measure>');
  const h = await harness(t,leaf,undefined,{locale:'zh-CN'});
  await h.view.whenIdle();
  for (const [kind,name] of kinds) {
    h.control('Select annotation…').click();
    const picker = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-selection]')!;
    const entry = [...picker.options].find(option => option.textContent!.includes(name))!;
    picker.value = entry.value; picker.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
    assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=annotation-extend]')!.value,kind);
  }
});
test('layout and annotation changes retire lyric and rhythm drafts and keep the hidden word recoverable', async t => {
  const leaf = importScoreDocument(score().xml.replace('</attributes>',
    '</attributes><direction><direction-type><words id="cue">Solo</words></direction-type></direction>'));
  leaf.layouts = [{id:'desk',name:'Desk',hiddenWords:[{annotationId:'cue'}]}];
  const h = await harness(t,leaf), box = h.view.element;
  const chooseLayout = async (id:string) => {
    box.querySelector<HTMLButtonElement>(`[data-layout-id="${id}"]`)!.click();
    await h.view.whenIdle();
  };
  await chooseLayout('desk');
  await h.clickNote('a');
  h.control('Add annotation…').click();
  const category = box.querySelector<HTMLSelectElement>('[name=annotation-type]')!;
  category.value = 'lyric'; category.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
  h.control('Enter lyrics in bulk…').click();
  const text = box.querySelector<HTMLTextAreaElement>('[name=lyric-text]')!;
  text.value = 'next'; text.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));
  const apply = h.control('Apply annotation');
  assert.equal(apply.disabled,false);
  await chooseLayout('full-score');
  apply.click(); await h.view.whenIdle();
  assert.equal(h.editor.snapshot().revision,0);
  assert.equal(box.querySelector('[name=lyric-text]'),null);
  await chooseLayout('desk');
  await h.clickNote('a');
  h.control('Scale rhythm…').click();
  const factor = box.querySelector<HTMLSelectElement>('[name=scale-rhythm-factor]')!;
  factor.value = 'half'; factor.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
  const scale = box.querySelector<HTMLButtonElement>('.score-rhythm-scale [data-label=Apply]')!;
  assert.equal(scale.disabled,false);
  h.control('Select annotation…').click();
  assert.equal(factor.isConnected,false);
  scale.click(); await h.view.whenIdle();
  assert.equal(h.editor.snapshot().revision,0);
  const select = box.querySelector<HTMLSelectElement>('[name=annotation-selection]')!;
  select.value = [...select.options].find(option => option.textContent!.startsWith('Hidden in this layout'))!.value;
  select.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
  box.querySelector<HTMLButtonElement>('[data-score-action=restore-layout-word]')!.click(); await h.view.whenIdle();
  assert.equal(h.editor.snapshot().layouts![0]!.hiddenWords,undefined);
  assert.deepEqual(h.calls.map(call => call.edits[0]!.type),['set-layout']);
});
test('an earlier clicked cross-staff continuation keeps its written staff after another note joins the selection',async t=>{
  const d=importScoreDocument(score().xml.replace('<divisions>1</divisions>','<divisions>1</divisions><staves>2</staves>')
    .replace('<type>quarter</type>','<tie type="start"/><type>quarter</type><staff>1</staff>')
    .replace(note('b'),note('b').replace('<type>quarter</type>','<tie type="stop"/><type>quarter</type><staff>2</staff>')));
  const h=await harness(t,d);await h.view.whenIdle();await h.clickNote('b');await h.clickNote('c',{ctrlKey:true});
  h.control('Add annotation…').click();const category=h.view.element.querySelector<HTMLSelectElement>('[name=annotation-type]')!;
  category.value='lyric';category.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));h.control('Enter lyrics in bulk…').click();
  const text=h.view.element.querySelector<HTMLTextAreaElement>('[name=lyric-text]')!;text.value='one two';text.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));
  assert.match(h.view.element.querySelector('.score-lyric-preview')!.textContent!,/one staff/);
  assert.equal(h.control('Apply annotation').disabled,true);
});

test('the bulk range names the earliest actual attack with its printed measure number',async t=>{
  const body=[['10','a'],['11','b'],['12','c']].map(([number,id],i)=>'<measure number="'+number+'">'+(i?'':'<attributes><divisions>1</divisions></attributes>')+note(id!)+'</measure>').join('');
  const h=await harness(t,importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Choir</part-name></score-part></part-list><part id="P">'+body+'</part></score-partwise>'));
  await h.view.whenIdle();await h.clickNote('c'); await h.clickNote('a',{ctrlKey:true});
  h.control('Add annotation…').click();const category=h.view.element.querySelector<HTMLSelectElement>('[name=annotation-type]')!;
  category.value='lyric';category.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));h.control('Enter lyrics in bulk…').click();
  const root=h.view.element.querySelector<HTMLElement>('.score-lyric-flow')!;
  assert.match(root.querySelector('fieldset output')!.textContent!,/Measure 10 · Quarter beat 1$/);
  const text=root.querySelector('textarea')!;text.value='one two';text.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));
  assert.match(root.querySelector('[aria-live=polite]')!.textContent!,/Measure 10 · Quarter beat 1 one \/ Measure 12 · Quarter beat 1 two/);
});
test('bulk lyric input previews the selected attacks, preserves the draft on reload, and applies both rows in one transaction',async t=>{
  const h=await harness(t,score()); await h.view.whenIdle(); await h.clickNote('a'); await h.clickNote('c',{ctrlKey:true});
  const field=<T extends HTMLElement>(name:string)=>h.view.element.querySelector<T>('[name="'+name+'"]')!;
  function input(node:HTMLTextAreaElement|HTMLInputElement,value:string){node.value=value;node.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));}
  const open=()=>{h.control('Add annotation…').click();const cat=field<HTMLSelectElement>('annotation-type');cat.value='lyric';cat.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));h.control('Enter lyrics in bulk…').click();};
  open(); assert.equal(field<HTMLSelectElement>('lyric-range').value,'selection');
  input(field<HTMLInputElement>('lyric-verse'),'1'); const text=field<HTMLTextAreaElement>('lyric-text');
  const paste=new h.dom.window.Event('paste',{bubbles:true,cancelable:true});text.dispatchEvent(paste);assert.equal(paste.defaultPrevented,false);
  input(text,'one two'); h.control('Add verse').click();input(h.view.element.querySelectorAll<HTMLTextAreaElement>('[name=lyric-text]')[1]!,'山');
  h.control('Add verse').click();
  const remove = h.view.element.querySelectorAll<HTMLButtonElement>('button[aria-label="Remove verse"]')[2]!;
  remove.focus(); remove.click();
  assert.equal((h.dom.window.document.activeElement as HTMLTextAreaElement).value,'山');
  const preview=()=>h.view.element.querySelector<HTMLElement>('[aria-live=polite].score-lyric-preview')!.textContent!;
  assert.match(preview(),/Measure 1 · Quarter beat 3 two/);assert.match(preview(),/old/);
  const apply=()=>h.view.element.querySelector<HTMLButtonElement>('[data-score-action=apply-annotation]')!;
  assert.equal(apply().disabled,true);field<HTMLInputElement>('replace-lyrics').click();assert.equal(apply().disabled,false);
  await h.editor.apply([{type:'set-lyric',noteId:'a',verse:'1',text:'changed'}],0);await h.view.update(h.snapshot());
  assert.equal(apply().disabled,true);h.control('Reload annotation fields').click(); assert.equal(field<HTMLTextAreaElement>('lyric-text').value,'one two');
  assert.match(preview(),/changed/);assert.equal(field<HTMLInputElement>('replace-lyrics').checked,false);
  field<HTMLInputElement>('replace-lyrics').click();apply().focus();apply().click();await h.view.whenIdle();
  assert.equal(h.calls.length,1);assert.equal(h.calls[0]!.edits.length,1);assert.equal(h.calls[0]!.edits[0]!.type,'flow-lyrics');assert.equal(h.calls[0]!.revision,1);
  assert.deepEqual([...h.view.selection()].sort(),['a','c']);
  assert.equal(h.dom.window.document.activeElement,h.view.element.querySelector('[data-canvas]'));
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).annotations.filter(a=>a.kind==='lyric').map(l=>[l.noteId,l.verse,l.runs[0]?.text]),[['a','1','one'],['a','2','山'],['c','1','two']]);
  open();field<HTMLTextAreaElement>('lyric-text').dispatchEvent(new h.dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));assert.equal(field('lyric-text'),null);
  open();const old=apply();h.view.setReadOnly(true);old.click();await h.view.whenIdle();assert.equal(h.calls.length,1);
});
