import assert from 'node:assert/strict';
import test from 'node:test';
import { createScoreOwnerEditor } from '../../../src/score/editor.js';
import { importScoreDocument } from '../../../src/score/document.js';
import { projectFromLeaf } from '../../../src/score/project.js';
import { scoreWorkspaceState } from '../../../src/score/workspace-state.js';
import { scorePassagePreview, type PassagePreviewContent, type PassagePreviewMode } from '../../../src/score/passage-preview.js';
import { captureScorePassage } from '../../../src/score/clipboard-fragment.js';
import { passagePreviewXml } from '../../score/support/passage-preview.js';
import { scoreWorkspaceHarness } from './support/workspace.js';
import type { ScoreWorkspaceActions } from '../../../src/ui/client/score/workspace.js';

async function until(check:()=>boolean) {
  for(let i=0;i<200;i++){if(check())return;await new Promise(r=>setTimeout(r,5));}
  assert.fail('Passage UI did not settle');
}
const leaf=importScoreDocument(passagePreviewXml);
const preview=scorePassagePreview(captureScorePassage(leaf,['r','a','h'],'a').text);
const entry=(id:string)=>({id,label:'Same phrase',sourceName:id,sourceLabel:'Project · '+id,savedAt:'2026-11-28T00:00:00Z',eventCount:3,laneCount:2});
async function setup(t:test.TestContext, project=false) {
  const owner=project?projectFromLeaf(leaf):leaf,editor=await createScoreOwnerEditor(owner);
  let entries=[entry('a'),entry('b')], failList=false;
  const reads:{id:string;revision:number;mode:PassagePreviewMode;reply:ReturnType<typeof Promise.withResolvers<PassagePreviewContent>>}[]=[], lists:{query:string;offset:number}[]=[];
  const snapshot=()=>scoreWorkspaceState(editor);
  const actions:ScoreWorkspaceActions={
    async edit(edits,revision){await editor.apply(edits,revision);return snapshot();},
    async history(direction,revision){await editor[direction](revision);return snapshot();},
    async sourceView(id,_revision,pitchView,layoutId){return scoreWorkspaceState(editor,id,pitchView,layoutId);},
    passages:{
      async save(){}, async sources(){return [];},
      async list(query,offset,_revision,selectedId){lists.push({query,offset}); if(failList)throw Error('List read failed'); const all=entries.filter(e=>!query||e.label.includes(query)||e.sourceName.includes(query));return {entries:all.slice(offset,offset+1),total:all.length,offset,...(selectedId && entries.find(e=>e.id===selectedId)?{selected:entries.find(e=>e.id===selectedId)!}:{})};},
      preview(id,revision,mode){const reply=Promise.withResolvers<PassagePreviewContent>();reads.push({id,revision,mode,reply});return reply.promise;},
      async inspect(){throw Error('Paste was not requested');},async paste(){throw Error('Paste was not requested');},
    },
  };
  const h=await scoreWorkspaceHarness(t,leaf,undefined,{workspace:snapshot(),actions});
  await h.view.whenIdle();
  const open=async()=>{
    h.control('Insert passage from Library…').click();
    await until(()=>!!h.view.element.querySelector('[name="passage-results"] option'));
    return h.view.element.querySelector<HTMLSelectElement>('[name="passage-results"]')!;
  };
  const select=(result:HTMLSelectElement,id:string)=>{result.value=id;result.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));};
  const expand=async()=>{h.view.element.querySelector<HTMLElement>('.score-passage-preview summary')!.click();await until(()=>reads.length>0);};
  return {...h,reads,lists,editor,snapshot,open,select,expand,setListFailure:(value:boolean)=>{failList=value;},setEntries:(next:typeof entries)=>{entries=next;}};
}

test('project browsing previews before a paste target and retires reverse page reads without moving focus',async t=>{
  const h=await setup(t,true), first=await h.open();
  assert.equal(first.selectedIndex,-1); assert.equal(h.reads.length,0);
  assert.equal(h.view.element.querySelector('[name="passage-source"]'),null);
  h.select(first,'a'); assert.equal(h.reads.length,0); await h.expand();
  const a=h.reads[0]!;
  h.control('Next page').click();await until(()=>first.options[0]?.value==='b');
  h.select(first,'b'); h.view.element.querySelector<HTMLElement>('.score-passage-preview summary')!.click();await until(()=>h.reads.length===2);
  const search=h.view.element.querySelector<HTMLInputElement>('[name="passage-query"]')!;search.focus();
  h.reads[1]!.reply.resolve(preview);await until(()=>!!h.view.element.querySelector('.piano-roll-note[data-pitch="42"]'));
  a.reply.reject(Error('A failed late'));await new Promise(r=>setTimeout(r,10));
  assert.equal(h.dom.window.document.activeElement,search); assert.equal(first.value,'b');
  const bounds=h.view.element.querySelector('.piano-roll-scale')!.textContent!.split(' · ')[0];
  const part=h.view.element.querySelector<HTMLSelectElement>('[name="passage-preview-part"]')!;
  part.value=preview.parts[1]!.id;part.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
  assert.deepEqual([...h.view.element.querySelectorAll('.piano-roll-note')].map(n=>n.getAttribute('data-pitch')),['42']);
  assert.equal(h.view.element.querySelector('.piano-roll-scale')!.textContent!.split(' · ')[0],bounds);
  assert.match(h.view.element.querySelector('.piano-roll-note')!.getAttribute('aria-label')!,/Kit.*Hi-hat.*beat 2/);
  assert.equal(h.editor.documentView().revision,0);
});

for(const reason of ['search','composition','cancel','revision','source','read-only','dispose','invalidation'] as const) {
  test(`passage preview retires on ${reason}`,async t=>{
    const h=await setup(t,reason==='source'),results=await h.open();
    h.select(results,'a');await h.expand();const read=h.reads[0]!;
    const search=h.view.element.querySelector<HTMLInputElement>('[name="passage-query"]')!;
    if(reason==='search'){search.value='missing';search.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));}
    if(reason==='composition'){
      search.dispatchEvent(new h.dom.window.CompositionEvent('compositionstart',{bubbles:true}));search.value='乐';search.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));
      const count=h.lists.length;await new Promise(r=>setTimeout(r,210));assert.equal(h.lists.length,count);
      search.dispatchEvent(new h.dom.window.CompositionEvent('compositionend',{bubbles:true}));
      await until(()=>h.lists.some(list=>list.query==='乐'));
    }
    if(reason==='cancel')h.view.element.querySelector<HTMLButtonElement>('.score-passage-properties [data-label="Cancel"]')!.click();
    if(reason==='revision'){await h.editor.apply([{type:'set-document-info',changes:{title:'Revised'}}],0);await h.view.update(h.snapshot());}
    if(reason==='source'){const select=h.view.element.querySelector<HTMLSelectElement>('[name="score-source"]')!;select.value=h.snapshot().sources![0]!.id;select.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));await h.view.whenIdle();}
    if(reason==='read-only')h.view.setReadOnly(true);
    if(reason==='dispose')h.view.dispose();
    if(reason==='invalidation'){h.setEntries([]);h.view.invalidatePassages();await until(()=>!results.options.length);}
    read.reply.resolve(preview);await new Promise(r=>setTimeout(r,15));
    assert.equal(h.view.element.querySelector('.piano-roll-note'),null);
    if(reason==='search')await until(()=>h.view.element.textContent?.includes('No passages found')===true);
  });
}

test('a failed passage read retries the same selection and all-rest previews have readable duration',async t=>{
  const h=await setup(t),results=await h.open();h.select(results,'a');await h.expand();
  h.reads[0]!.reply.reject(Error('Corrupt fragment'));
  await until(()=>!![...h.view.element.querySelectorAll('button')].find(b=>b.textContent==='Retry preview'&&!b.hidden));
  [...h.view.element.querySelectorAll<HTMLButtonElement>('button')].find(b=>b.textContent==='Retry preview'&&!b.hidden)!.click();
  await until(()=>h.reads.length===2);assert.equal(h.reads[1]!.id,'a');
  h.reads[1]!.reply.resolve({durationBeats:1/3,parts:[{id:'p',name:'Flute'}],events:[{id:'r',partId:'p',voice:'2',staff:1,kind:'rest',startTime:0,duration:1/3}]});
  await until(()=>h.view.element.textContent?.includes('Rests only')===true);
  assert.match(h.view.element.querySelector('.score-passage-events')!.textContent!,/Flute.*voice 2.*Rest.*beat 1.*0.3333333333333333/);
  assert.equal(h.view.element.querySelector('.piano-roll-note'),null);
  assert.equal(h.control('Insert passage').disabled,false);
});


test('microtones, out-of-range notes and unmapped drums remain readable without invented pitches',async t=>{
  const h=await setup(t),results=await h.open();h.select(results,'a');await h.expand();
  h.reads[0]!.reply.resolve({durationBeats:4,parts:[{id:'p',name:'Same'},{id:'q',name:'Same'}],events:[
    {id:'micro',partId:'p',voice:'1',staff:1,kind:'pitched',pitch:60.5,startTime:0,duration:1},
    {id:'high',partId:'p',voice:'1',staff:1,kind:'pitched',pitch:143,startTime:1,duration:2},
    {id:'drum',partId:'q',voice:'2',staff:1,kind:'unpitched',startTime:3,duration:1},
  ]});
  await until(()=>!!h.view.element.querySelector('.piano-roll-note'));
  const notes=[...h.view.element.querySelectorAll('.piano-roll-note')];
  assert.deepEqual(notes.map(note=>note.getAttribute('data-pitch')),['60.5']);
  assert.match(notes[0]!.getAttribute('aria-label')!,/1 · Same.*Sounding pitch 60.5.*beat 1/);
  const detail=h.view.element.querySelector('.score-passage-events')!;
  assert.match(detail.textContent!,/Sounding pitch 143.*beat 2.*length 2/);
  assert.match(detail.textContent!,/2 · Same.*voice 2.*Unpitched note.*MIDI key unavailable.*beat 4/);
  const parts=h.view.element.querySelector<HTMLSelectElement>('[name="passage-preview-part"]')!;
  parts.value='q';parts.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
  assert.equal(h.view.element.querySelector('.piano-roll-note'),null);
  assert.equal(h.view.element.querySelector('.score-passage-events')!.childElementCount,1);
});


test('a failed next page retries that page and keeps insertion disabled until a fresh selection',async t=>{
  const h=await setup(t),results=await h.open();h.select(results,'a');
  h.setListFailure(true);h.control('Next page').click();
  await until(()=>h.view.element.textContent?.includes('Passages are unavailable. Try again.')===true);
  assert.equal(h.control('Insert passage').disabled,true);
  h.setListFailure(false);h.control('Retry').click();
  await until(()=>results.options.length===1);
  assert.equal(results.options[0]!.value,'b');assert.equal(results.selectedIndex,-1);
  assert.equal(h.control('Insert passage').disabled,true);
  h.control('Previous page').click();await until(()=>results.options[0]?.value==='a');
});


test('a library notification during query debounce uses the new query at page one',async t=>{
  const h=await setup(t),results=await h.open();
  h.control('Next page').click();await until(()=>results.options[0]?.value==='b');
  const search=h.view.element.querySelector<HTMLInputElement>('[name="passage-query"]')!;
  search.value='b';search.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));h.view.invalidatePassages();
  await new Promise(r=>setTimeout(r,250));
  assert.deepEqual(h.lists,[{query:'',offset:0},{query:'',offset:1},{query:'b',offset:0}]);
  assert.deepEqual([...results.options].map(e=>e.value),['b']);
});

test('unrelated invalidation preserves exact selection, open preview, part, range and focus',async t=>{
  const h=await setup(t),results=await h.open();h.select(results,'a');await h.expand();h.reads[0]!.reply.resolve(preview);
  await until(()=>!!h.view.element.querySelector('.piano-roll-note'));
  const part=h.view.element.querySelector<HTMLSelectElement>('[name="passage-preview-part"]')!;
  part.value='part-2';part.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
  h.view.element.querySelector<HTMLButtonElement>('.piano-roll-zoom-in')!.click();
  const focused=h.view.element.querySelector<HTMLSelectElement>('[name="passage-preview-part"]')!;focused.focus();
  const roll=h.view.element.querySelector('.midi-piano-roll'),span=roll!.querySelector('.piano-roll-span')!.textContent;
  h.setEntries([entry('a')]);h.view.invalidatePassages();
  assert.equal(h.control('Insert passage').disabled,true);
  await until(()=>h.lists.length===2);await new Promise(r=>setTimeout(r,10));
  assert.equal(results.value,'a');assert.equal(h.control('Insert passage').disabled,false);
  assert.equal(h.view.element.querySelector('.midi-piano-roll'),roll);
  assert.equal(h.view.element.querySelector<HTMLDetailsElement>('.score-passage-preview')!.open,true);
  assert.equal(h.dom.window.document.activeElement,focused);assert.equal(focused.value,'part-2');
  assert.equal(roll!.querySelector('.piano-roll-span')!.textContent,span);
  assert.deepEqual([...roll!.querySelectorAll('.piano-roll-note')].map(n=>n.getAttribute('data-pitch')),['42']);
  assert.equal(h.reads.length,1);
  h.setEntries([]);h.view.invalidatePassages();await until(()=>!results.options.length);
  assert.equal(results.value,'');assert.equal(h.view.element.querySelector('.score-passage-preview'),null);
});

test('a still valid selection moved outside its page remains an actual selectable option',async t=>{
  const h=await setup(t),results=await h.open();h.control('Next page').click();await until(()=>results.options[0]?.value==='b');
  h.select(results,'b');await h.expand();h.reads[0]!.reply.resolve(preview);await until(()=>!!h.view.element.querySelector('.piano-roll-note'));
  h.setEntries([entry('x'),entry('a'),entry('b')]);h.view.invalidatePassages();await until(()=>h.lists.length===3);await new Promise(r=>setTimeout(r,10));
  assert.equal(results.value,'b');assert.ok([...results.options].some(option=>option.value==='b'&&option.selected));
  assert.equal(h.control('Insert passage').disabled,false);assert.equal(h.reads.length,1);
});

test('switching back or cancelling while notation loads retires that read and keeps the exact paste selection',async t=>{
  const h=await setup(t),results=await h.open(); h.select(results,'a');await h.expand();
  h.reads[0]!.reply.resolve({...preview,notationAvailable:true});await until(()=>!!h.view.element.querySelector('[name="passage-preview-mode"]'));
  const mode=h.view.element.querySelector<HTMLSelectElement>('[name="passage-preview-mode"]')!;
  h.select(mode,'notation');await until(()=>h.reads.length===2);assert.equal(h.reads[1]!.mode,'notation');
  h.select(mode,'piano-roll'); mode.focus();h.reads[1]!.reply.resolve({view:'notation',xml:'<retired/>'});await new Promise(r=>setTimeout(r,0));
  assert.ok(h.view.element.querySelector('.piano-roll-note'));assert.equal(h.dom.window.document.activeElement,mode);
  assert.equal(results.value,'a');assert.equal(h.view.element.querySelector('.score-passage-content .score-canvas-scroll'),null);
  h.select(mode,'notation');await until(()=>h.reads.length===3);h.control('Cancel').click();h.reads[2]!.reply.reject(Error('late'));
  await new Promise(r=>setTimeout(r,0));assert.equal(h.view.element.querySelector('.score-passage-preview'),null);
  assert.equal(h.editor.documentView().revision,0);
});

test('a filtered pickup with an external time anchor uses its original roll and offers notation for independent parts',async t=>{
  const h=await setup(t),result=await h.open();h.select(result,'a');await h.expand();
  const ids=['part-1','part-2'];
  const xml='<score-partwise><part-list>'+ids.map(id=>`<score-part id="${id}"><part-name>${id}</part-name></score-part>`).join('')+'</part-list>'+
    ids.map((id,i)=>`<part id="${id}"><measure number="0" implicit="yes"><attributes><divisions>1</divisions></attributes><note id="a${i}"><pitch><step>C</step><octave>4</octave></pitch><duration>${i?4:1}</duration></note></measure><measure number="1"><note id="b${i}"><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration></note></measure></part>`).join('')+'</score-partwise>';
  h.reads[0]!.reply.resolve({...preview,notationAvailable:true});
  await until(()=>!!h.view.element.querySelector('[name="passage-preview-mode"]'));
  const part=h.view.element.querySelector<HTMLSelectElement>('[name="passage-preview-part"]')!, mode=h.view.element.querySelector<HTMLSelectElement>('[name="passage-preview-mode"]')!;
  h.select(part,'part-1');h.select(mode,'notation');await until(()=>h.reads.length===2);
  h.reads[1]!.reply.resolve({view:'notation',xml});await until(()=>mode.value==='piano-roll');
  assert.equal(mode.options[1]!.disabled,true);assert.equal(part.value,'part-1');
  assert.ok(h.view.element.querySelector('.piano-roll-note'));assert.equal(h.view.element.querySelector('.score-passage-content .score-canvas-scroll'),null);
  h.select(part,'');assert.equal(mode.options[1]!.disabled,false);
  assert.equal(h.editor.documentView().revision,0);assert.equal(result.value,'a');
});
