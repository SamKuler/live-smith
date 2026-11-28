import { createScoreOwnerEditor } from '../../../src/score/editor.js';
import { projectFromLeaf } from '../../../src/score/project.js';
import { scoreWorkspaceState } from '../../../src/score/workspace-state.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { scoreWorkspaceHarness } from './support/workspace.js';
import { changeScoreShortcut, DEFAULT_SCORE_SHORTCUTS, scoreShortcutCommand, validateScoreShortcutConfig } from '../../../src/score/shortcuts.js';

const score=()=>importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>'+['a','b','c','d'].map((id,i)=>`<note id="${id}"><pitch><step>${i%2?'D':'C'}</step><octave>4</octave></pitch><duration>1</duration><voice>alto</voice></note>`).join('')+'</measure></part></score-partwise>');
function open(h:Awaited<ReturnType<typeof scoreWorkspaceHarness>>) {const menu=h.view.element.querySelector<HTMLElement>('[role=menu][aria-label=Edit]')!;(menu.previousElementSibling as HTMLButtonElement).click();h.control('Swap voices…').click();}

test('a passage form uses the written continuous selection, submits its exact rectangle once, and restores focus and Undo',async t=>{
  const initial=score(),h=await scoreWorkspaceHarness(t,initial);await h.view.whenIdle();await h.clickNote('a');await h.clickNote('c',{shiftKey:true});open(h);
  const form=h.view.element.querySelector<HTMLElement>('.score-voice-exchange')!,input=form.querySelector<HTMLInputElement>('[name=swap-voices-first]')!;
  assert.equal(h.dom.window.document.activeElement,input);
  const second=form.querySelector<HTMLInputElement>('[name=swap-voices-second]')!;second.value='tenor';second.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));
  const apply=h.control('Swap voices');assert.equal(apply.disabled,false);apply.focus();apply.click();await h.view.whenIdle();
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls)),[{revision:0,edits:[{type:'swap-voices',voices:['alto','tenor'],range:{start:{partId:'P',measureIndex:0,offset:'0'},end:{partId:'P',measureIndex:0,offset:'3'},staves:[{partId:'P',staff:1}]}}]}]);
  assert.deepEqual(inspectScoreDocument(h.snapshot().document).notes.map(n=>n.voice),['tenor','tenor','tenor','alto']);
  assert.equal(form.isConnected,false);assert.equal((h.dom.window.document.activeElement as HTMLElement).dataset.noteId,'a');
  h.control('Undo').click();await h.view.whenIdle();assert.equal(h.snapshot().document.xml,initial.xml);
});

test('a discontiguous selection requires an explicit continuous passage and an empty selection stays disabled',async t=>{
  const h=await scoreWorkspaceHarness(t,score());await h.view.whenIdle();assert.equal(h.control('Swap voices…').disabled,true);
  await h.clickNote('a');await h.clickNote('d',{ctrlKey:true});open(h);
  const confirm=h.view.element.querySelector<HTMLInputElement>('[name=swap-voices-continuous]')!;
  assert.ok(confirm);assert.equal(h.control('Swap voices').disabled,true);h.control('Swap voices').click();await h.view.whenIdle();assert.equal(h.calls.length,0);
  confirm.click();assert.equal(h.control('Swap voices').disabled,false);h.control('Swap voices').click();await h.view.whenIdle();
  assert.deepEqual(inspectScoreDocument(h.snapshot().document).notes.map(n=>n.voice),['2','2','2','2']);
});

test('a stale form and a cancelled form leave the score unchanged',async t=>{
  const h=await scoreWorkspaceHarness(t,score());await h.view.whenIdle();await h.clickNote('a');open(h);
  const apply=h.control('Swap voices');
  await h.editor.apply([{type:'set-pitch',noteId:'b',pitch:{step:'E',octave:4}}],0);await h.view.update(h.snapshot());await h.view.whenIdle();
  apply.click();await h.view.whenIdle();assert.equal(h.calls.length,0);assert.equal(h.snapshot().document.revision,1);
  await h.clickNote('a');open(h);apply.click();await h.view.whenIdle();assert.equal(h.calls.length,0);const form=h.view.element.querySelector('.score-voice-exchange')!;
  form.dispatchEvent(new h.dom.window.KeyboardEvent('keydown',{key:'Escape',keyCode:229,bubbles:true}));assert.equal(form.isConnected,true);
  form.dispatchEvent(new h.dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await h.view.whenIdle();assert.equal(form.isConnected,false);assert.equal(h.calls.length,0);
});

test('the new unbound command preserves saved Shift V and accepts an explicit unused binding',async t=>{
  const h=await scoreWorkspaceHarness(t,score());await h.view.whenIdle();
  const key=(name:string)=>new h.dom.window.KeyboardEvent('keydown',{key:name,shiftKey:true});
  const old={version:1 as const,overrides:{noteInput:[{key:'V',shift:true as const}]}};
  assert.ok('config' in validateScoreShortcutConfig(old));
  assert.equal(scoreShortcutCommand(key('V'),old),'noteInput');
  const {next}=changeScoreShortcut(old,'swapVoices',{key:'S',shift:true});assert.ok('config' in validateScoreShortcutConfig(next));
  assert.equal(scoreShortcutCommand(key('S'),next),'swapVoices');
  assert.equal(scoreShortcutCommand(key('V'),DEFAULT_SCORE_SHORTCUTS),undefined);
});

test('Chinese command search opens voice exchange and a partial relation shows its actionable localized boundary',async t=>{
  const initial=importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P"><measure><attributes><divisions>2</divisions></attributes><note id="a"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>eighth</type><beam>begin</beam></note><note id="b"><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>eighth</type><beam>end</beam></note></measure></part></score-partwise>');
  const h=await scoreWorkspaceHarness(t,initial,undefined,{locale:'zh-CN'});await h.view.whenIdle();await h.clickNote('a');
  const menu=h.view.element.querySelector<HTMLElement>('[role=menu][aria-label="帮助"]')!;(menu.previousElementSibling as HTMLButtonElement).click();h.control('Find command…').click();
  const search=h.view.element.querySelector<HTMLInputElement>('[role=combobox]')!;search.value='交换声部';search.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));search.dispatchEvent(new h.dom.window.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
  const form=h.view.element.querySelector<HTMLElement>('.score-voice-exchange')!;assert.ok(form);assert.equal(h.dom.window.document.activeElement,form.querySelector('[name=swap-voices-first]'));
  assert.equal(h.control('Swap voices').disabled,true);assert.match(form.querySelector('output')!.textContent!,/完整符杠组/);
  const end=form.querySelector<HTMLInputElement>('[name=swap-voices-end-offset]')!;end.value='1';end.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));assert.equal(h.control('Swap voices').disabled,false);
  h.control('Swap voices').click();await h.view.whenIdle();assert.equal(h.snapshot().document.revision,1);assert.deepEqual(inspectScoreDocument(h.snapshot().document).notes.map(n=>n.voice),['2','2']);
});

for(const mode of ['repeat','crop'] as const)test(`${mode} view rejects hidden source edits; choosing the source and confirming its passage updates every appearance`,async t=>{
  const leaf=score(),project=projectFromLeaf(leaf),sourceId=project.sources[0]!.id;
  if(mode==='repeat')project.occurrences.push({...project.occurrences[0]!,id:'again',at:'4'});
  else Object.assign(project.occurrences[0]!,{sourceStart:'1',sourceEnd:'2'});
  const owner=await createScoreOwnerEditor(project);let source:string|undefined;
  const h=await scoreWorkspaceHarness(t,leaf,undefined,{workspace:scoreWorkspaceState(owner),actions:{
    async sourceView(id,_revision,pitchView,layoutId){source=id;return h.dom.window.JSON.parse(JSON.stringify(scoreWorkspaceState(owner,id,pitchView,layoutId)));},
    async edit(edits,revision,pitchView){
      try{const result=await owner.apply(JSON.parse(JSON.stringify(edits)),revision,{...(source?{sourceId:source}:{}),...(pitchView?{pitchView}:{})});return h.dom.window.JSON.parse(JSON.stringify({...scoreWorkspaceState(owner,source),edit:{selection:result.selection??[],...(result.cursor?{cursor:result.cursor}:{})}}));}
      catch(reason){throw new h.dom.window.Error((reason as Error).message);}
    },
    async history(direction,revision){await owner[direction](revision);return h.dom.window.JSON.parse(JSON.stringify(scoreWorkspaceState(owner,source)));},
  }});
  await h.view.whenIdle();const visible=inspectScoreDocument(owner.documentView());await h.clickNote(visible.notes[0]!.id);open(h);h.control('Swap voices').click();await h.view.whenIdle();
  assert.deepEqual(owner.snapshot(),project);assert.equal(owner.canUndo,false);
  const picker=h.view.element.querySelector<HTMLSelectElement>('[name=score-source]')!;picker.value=sourceId;picker.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));await h.view.whenIdle();
  assert.equal(h.view.sourceId,sourceId);assert.equal(h.view.element.querySelector('.score-voice-exchange'),null);
  await h.clickNote('a');await h.clickNote('d',{shiftKey:true});open(h);h.control('Swap voices').click();await h.view.whenIdle();
  assert.equal(owner.snapshot().revision,1);assert.ok(inspectScoreDocument(owner.documentView()).notes.every(n=>n.voice==='2'));
  h.control('Undo').click();await h.view.whenIdle();assert.deepEqual(owner.snapshot(),{...project,revision:2});
});

test('a configured exchange shortcut observes canvas focus, text editing, IME and note-input boundaries',async t=>{
  const h=await scoreWorkspaceHarness(t,score());await h.view.whenIdle();await h.clickNote('a');
  h.view.updateShortcutPreferences({revision:1,config:{version:1,overrides:{swapVoices:[{key:'S',shift:true}]}}});
  const canvas=h.view.element.querySelector<HTMLElement>('[data-canvas]')!,outside=h.dom.window.document.createElement('input');h.dom.window.document.body.append(outside);
  const press=(target:HTMLElement,extra:KeyboardEventInit={})=>target.dispatchEvent(new h.dom.window.KeyboardEvent('keydown',{key:'S',shiftKey:true,bubbles:true,...extra}));
  outside.focus();press(canvas);assert.equal(h.view.element.querySelector('.score-voice-exchange'),null);
  canvas.focus();press(canvas,{isComposing:true});assert.equal(h.view.element.querySelector('.score-voice-exchange'),null);
  h.control('Note input').click();press(canvas);assert.equal(h.view.element.querySelector('.score-voice-exchange'),null);h.control('Note input').click();
  canvas.focus();press(canvas);assert.ok(h.view.element.querySelector('.score-voice-exchange'));assert.equal(h.calls.length,0);
  const field=h.view.element.querySelector<HTMLInputElement>('[name=swap-voices-first]')!;field.focus();press(field);assert.equal(h.calls.length,0);
});


test('clearing an endpoint measure keeps the form open and prevents any implicit first-measure edit',async t=>{
  const h=await scoreWorkspaceHarness(t,score());await h.view.whenIdle();await h.clickNote('a');open(h);
  const field=h.view.element.querySelector<HTMLSelectElement>('[name=swap-voices-start-measure]')!;field.value='';field.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
  assert.equal(h.control('Swap voices').disabled,true);h.control('Swap voices').click();await h.view.whenIdle();assert.equal(h.calls.length,0);assert.equal(h.snapshot().document.revision,0);
  field.value='0';field.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));assert.equal(h.control('Swap voices').disabled,false);h.control('Swap voices').click();await h.view.whenIdle();assert.equal(h.snapshot().document.revision,1);
});

test('grace-rest preview failures stay local to the ticket and a corrected complete range commits once',async t=>{
  const initial=importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P"><measure><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note id="g"><grace steal-time-following="25"/><pitch><step>B</step><octave>4</octave></pitch><voice>1</voice><type>eighth</type><staff>1</staff></note><note id="r"><rest/><duration>4</duration><voice>1</voice><staff>1</staff></note></measure></part></score-partwise>');
  const h=await scoreWorkspaceHarness(t,initial);await h.view.whenIdle();await h.clickNote('r');open(h);
  const fill=(name:string,value:string)=>{const field=h.view.element.querySelector<HTMLInputElement>('[name=swap-voices-'+name+']')!;field.value=value;field.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));field.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));};
  for(let attempt=0;attempt<2;attempt++) {
    fill('start-offset','1');fill('end-offset','2');assert.equal(h.control('Swap voices').disabled,true);assert.equal(h.calls.length,0);assert.deepEqual(h.snapshot().document.xml,initial.xml);
    fill('start-offset','0');fill('end-offset','4');assert.equal(h.control('Swap voices').disabled,false);
  }
  h.control('Swap voices').click();await h.view.whenIdle();assert.equal(h.calls.length,1);assert.deepEqual(inspectScoreDocument(h.snapshot().document).notes.map(n=>[n.id,n.voice,n.duration]),[['g','2','0'],['r','2','4']]);
  h.control('Undo').click();await h.view.whenIdle();assert.equal(h.snapshot().document.xml,initial.xml);
});

const scopedScore=(body:string,extra='')=>importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part>'+(extra?'<score-part id="Q"><part-name>Violin</part-name></score-part>':'')+'</part-list><part id="P"><measure><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>'+body+'</measure></part>'+extra+'</score-partwise>');
const scopedNote='<note id="a"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><staff>1</staff></note>';

test('unknown staff ownership keeps Apply disabled until all applicable staves are explicitly selected',async t=>{
  const initial=scopedScore(scopedNote+'<direction id="solo"><direction-type><words>Solo</words></direction-type><voice>1</voice></direction><forward><duration>1</duration></forward>'),h=await scoreWorkspaceHarness(t,initial,undefined,{locale:'zh-CN'});
  await h.view.whenIdle();await h.clickNote('a');const menu=h.view.element.querySelector<HTMLElement>('[role=menu][aria-label="编辑"]')!;(menu.previousElementSibling as HTMLButtonElement).click();h.control('Swap voices…').click();
  const form=h.view.element.querySelector<HTMLElement>('.score-voice-exchange')!,end=form.querySelector<HTMLInputElement>('[name=swap-voices-end-offset]')!;end.value='2';end.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));
  assert.equal(h.control('Swap voices').disabled,true);assert.match(form.querySelector('output')!.textContent!,/全部谱表/);assert.equal(h.calls.length,0);assert.equal(h.snapshot().document.xml,initial.xml);
  form.querySelector<HTMLInputElement>('[name=swap-voices-staff-P-2]')!.click();assert.equal(h.control('Swap voices').disabled,false);h.control('Swap voices').click();await h.view.whenIdle();
  assert.equal(h.calls.length,1);assert.equal(inspectScoreDocument(h.snapshot().document).notes[0]!.voice,'2');h.control('Undo').click();await h.view.whenIdle();assert.equal(h.snapshot().document.xml,initial.xml);
});

test('the terminal endpoint preview explains the required following measure while preserving the ticket and score',async t=>{
  const initial=scopedScore('<direction><direction-type><pedal type="start"/></direction-type><voice>1</voice><staff>1</staff></direction>'+scopedNote.replace('<duration>1</duration>','<duration>4</duration>')+'<direction><direction-type><pedal type="stop"/></direction-type><voice>1</voice><staff>1</staff></direction>'),h=await scoreWorkspaceHarness(t,initial,undefined,{locale:'zh-CN'});
  await h.view.whenIdle();await h.clickNote('a');const menu=h.view.element.querySelector<HTMLElement>('[role=menu][aria-label="编辑"]')!;(menu.previousElementSibling as HTMLButtonElement).click();h.control('Swap voices…').click();
  const form=h.view.element.querySelector<HTMLElement>('.score-voice-exchange')!;assert.equal(h.control('Swap voices').disabled,true);assert.match(form.querySelector('output')!.textContent!,/最后书写位置.*后续小节/);assert.equal(h.calls.length,0);assert.equal(h.snapshot().document.xml,initial.xml);
  const end=form.querySelector<HTMLInputElement>('[name=swap-voices-end-offset]')!;end.value='5';end.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));assert.equal(h.control('Swap voices').disabled,true);end.value='4';end.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));assert.match(form.querySelector('output')!.textContent!,/后续小节/);
  h.control('Cancel').click();assert.equal(form.isConnected,false);assert.equal((h.dom.window.document.activeElement as HTMLElement).dataset.noteId,'a');assert.equal(h.snapshot().document.revision,0);
});

test('changing a preview from an independent part to an unsupported grace part revalidates its scope and restores the original',async t=>{
  const q='<part id="Q"><measure><attributes><divisions>1</divisions></attributes><note id="g"><grace steal-time-following="25"/><pitch><step>D</step><octave>4</octave></pitch><voice>1</voice><type>eighth</type></note><forward><duration>1</duration></forward></measure></part>';
  const initial=scopedScore(scopedNote,q),h=await scoreWorkspaceHarness(t,initial);await h.view.whenIdle();await h.clickNote('a');open(h);
  const form=h.view.element.querySelector<HTMLElement>('.score-voice-exchange')!,p=form.querySelector<HTMLInputElement>('[name=swap-voices-staff-P-1]')!,qStaff=form.querySelector<HTMLInputElement>('[name=swap-voices-staff-Q-1]')!;
  assert.equal(h.control('Swap voices').disabled,false);
  for(let i=0;i<2;i++){qStaff.click();p.click();assert.equal(h.control('Swap voices').disabled,true);assert.match(form.querySelector('output')!.textContent!,/grace/);p.click();qStaff.click();assert.equal(h.control('Swap voices').disabled,false);assert.equal(h.snapshot().document.xml,initial.xml);}
  h.control('Swap voices').click();await h.view.whenIdle();assert.equal(h.calls.length,1);assert.deepEqual(inspectScoreDocument(h.snapshot().document).notes.map(n=>[n.id,n.voice]),[['a','2'],['g','1']]);
});

for(const kind of ['damp','other-direction'] as const)test(`the real passage form preserves ${kind} ownership inside a composite native direction`,async t=>{
  const mark=kind==='damp'?'<damp/>':'<other-direction>Switch manual</other-direction>';
  const initial=scopedScore('<direction id="mark"><direction-type>'+mark+'</direction-type><direction-type><dynamics><p/></dynamics></direction-type><voice>1</voice></direction><direction><direction-type><dynamics><ff/></dynamics></direction-type></direction>'+scopedNote),h=await scoreWorkspaceHarness(t,initial);
  await h.view.whenIdle();await h.clickNote('a');open(h);assert.equal(h.control('Swap voices').disabled,false);h.control('Swap voices').click();await h.view.whenIdle();
  const xml=new h.dom.window.DOMParser().parseFromString(h.snapshot().document.xml,'application/xml');assert.equal(xml.querySelector('direction[id="mark"] voice')!.textContent,'2');assert.equal(inspectScoreDocument(h.snapshot().document).notes[0]!.voice,'2');assert.equal(h.calls.length,1);
  h.control('Undo').click();await h.view.whenIdle();assert.equal(h.snapshot().document.xml,initial.xml);
});

for(const span of [false,true])test(`a ${span?'silent pedal span':'dynamic'} without owner evidence blocks a partial staff form until the user selects all staves`,async t=>{
  const direction=(id:string,mark:string)=>'<direction id="'+id+'"><direction-type>'+mark+'</direction-type><voice>1</voice></direction>';
  const tail=span?direction('start','<pedal type="start" line="yes"/>')+'<forward><duration>1</duration></forward>'+direction('stop','<pedal type="stop" line="yes"/>')+'<forward><duration>1</duration></forward>':direction('start','<dynamics><ff/></dynamics>')+'<forward><duration>2</duration></forward>';
  const initial=scopedScore(scopedNote+tail),h=await scoreWorkspaceHarness(t,initial);await h.view.whenIdle();await h.clickNote('a');open(h);
  const form=h.view.element.querySelector<HTMLElement>('.score-voice-exchange')!,end=form.querySelector<HTMLInputElement>('[name=swap-voices-end-offset]')!;end.value='3';end.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));
  assert.equal(h.control('Swap voices').disabled,true);assert.match(form.querySelector('output')!.textContent!,/all staves/);assert.equal(h.calls.length,0);assert.equal(h.snapshot().document.xml,initial.xml);
  const lower=form.querySelector<HTMLInputElement>('[name=swap-voices-staff-P-2]')!;lower.click();assert.equal(h.control('Swap voices').disabled,false);lower.click();assert.equal(h.control('Swap voices').disabled,true);lower.click();h.control('Swap voices').click();await h.view.whenIdle();
  assert.equal(h.calls.length,1);const xml=new h.dom.window.DOMParser().parseFromString(h.snapshot().document.xml,'application/xml');assert.equal(xml.querySelector('direction[id="start"] voice')!.textContent,'2');if(span)assert.equal(xml.querySelector('direction[id="stop"] voice')!.textContent,'2');
  h.control('Undo').click();await h.view.whenIdle();assert.equal(h.snapshot().document.xml,initial.xml);
});

test('the exchange form requires both staves of a sounding drum tie before submitting',async t=>{
  const xml=readFileSync(new URL('../../score/support/shared-drum-tie.musicxml',import.meta.url),'utf8');
  const h=await scoreWorkspaceHarness(t,importScoreDocument(xml));await h.view.whenIdle();
  await h.clickNote('A0');open(h);
  const form=h.view.element.querySelector<HTMLElement>('.score-voice-exchange')!,apply=h.control('Swap voices');
  const end=form.querySelector<HTMLSelectElement>('[name=swap-voices-end-measure]')!;
  end.value='1';end.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
  assert.equal(apply.disabled,true);assert.match(form.querySelector('output')!.textContent!,/complete tie.*staff 1, 2/);
  apply.click();await h.view.whenIdle();assert.equal(h.calls.length,0);
  form.querySelector<HTMLInputElement>('[name=swap-voices-staff-P-2]')!.click();
  assert.equal(apply.disabled,false);apply.click();await h.view.whenIdle();
  assert.equal(h.calls.length,1);assert.deepEqual(inspectScoreDocument(h.snapshot().document).notes.map(n=>n.voice),['2','2']);
});

for (const [file,admitted] of [['mixed-inherited-drum-tie',false],['mixed-captured-drum-tie',true]] as const)
  test('the exchange form reads native ownership for '+file,async t=>{
    const {importScoreFile}=await import('../../../src/score/files.js');
    const {importPortableScore}=await import('../../../src/score/project.js');
    const filename=file+'.musicxml',score=importPortableScore(importScoreFile(readFileSync(new URL('../../score/support/'+filename,import.meta.url)),filename));
    assert.ok(score.version===2);
    const h=await scoreWorkspaceHarness(t,score);await h.view.whenIdle();await h.clickNote('A0');open(h);
    const form=h.view.element.querySelector<HTMLElement>('.score-voice-exchange')!,end=form.querySelector<HTMLSelectElement>('[name=swap-voices-end-measure]')!;
    end.value='1';end.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
    const apply=h.control('Swap voices');assert.equal(apply.disabled,!admitted);
    apply.click();await h.view.whenIdle();assert.equal(h.calls.length,Number(admitted));assert.equal(h.snapshot().document.revision,Number(admitted));
  });

for(const scope of ['full-score','kit','source'] as const)
  test('the voice form accepts a complete native tie beside a meter-split recording in '+scope,async t=>{
    const {importScoreFile}=await import('../../../src/score/files.js'),{importPortableScore}=await import('../../../src/score/project.js');
    const file='meter-cut-captured-drum.musicxml';
    const project=importPortableScore(importScoreFile(readFileSync(new URL('../../score/support/'+file,import.meta.url)),file));assert.ok(project.version===3);
    const source=project.sources[0]!,editor=await createScoreOwnerEditor(project);
    let sourceId:string|undefined, requests=0;
    const h=await scoreWorkspaceHarness(t,source.document,undefined,{workspace:scoreWorkspaceState(editor),actions:{
      async sourceView(id,_revision,pitch,layout){sourceId=id;return h.dom.window.JSON.parse(JSON.stringify(scoreWorkspaceState(editor,id,pitch,layout)));},
      async edit(edits,revision,pitch){
        requests++;
        const result=await editor.apply(JSON.parse(JSON.stringify(edits)),revision,{...(sourceId?{sourceId}:{}),...(pitch?{pitchView:pitch}:{})});
        return h.dom.window.JSON.parse(JSON.stringify({...scoreWorkspaceState(editor,sourceId),edit:{selection:result.selection??[]}}));
      },
      async history(direction,revision){await editor[direction](revision);return scoreWorkspaceState(editor,sourceId);}
    }});await h.view.whenIdle();
    if(scope==='kit'){h.view.element.querySelector<HTMLButtonElement>('[data-layout-id="kit"]')!.click();await h.view.whenIdle();assert.equal(h.view.layoutId,'kit');}
    if(scope==='source'){
      const picker=h.view.element.querySelector<HTMLSelectElement>('[name=score-source]')!;
      picker.value=source.id;picker.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));await h.view.whenIdle();assert.equal(h.view.sourceId,source.id);
    }
    const view=scope==='kit'?editor.documentView(undefined,'written',scope):editor.documentView(sourceId);
    const head=inspectScoreDocument(view).notes.find(n=>n.id.endsWith('A0'))!;
    await h.clickNote(head.id);
    open(h);
    const form=h.view.element.querySelector<HTMLElement>('.score-voice-exchange')!,end=form.querySelector<HTMLSelectElement>('[name=swap-voices-end-measure]')!,off=form.querySelector<HTMLInputElement>('[name=swap-voices-end-offset]')!;
    end.value=scope==='source'?'0':'1';end.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
    off.value=scope==='source'?'2':'1';off.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));
    const submit=h.control('Swap voices');assert.equal(submit.disabled,false);
    const revision=editor.snapshot().revision;submit.click();await h.view.whenIdle();assert.equal(requests,1);assert.equal(editor.snapshot().revision,revision+1);
  });
