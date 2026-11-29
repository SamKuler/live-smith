import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createScoreArtifactToolset } from '../../../src/app/score/artifact-tools.js';
import { saveScoreArtifact } from '../../../src/storage/score-artifacts.js';
import { createScoreWindowState } from '../../../src/app/score/window-state.js';
import { appendScoreSource } from '../../../src/score/project.js';
import { projectNotation } from '../../../src/score/project-notation.js';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { createSession } from '../../../src/storage/sessions.js';
import { createScoreDraft } from '../../../src/storage/score-drafts.js';
import { listLibraryMaterials, readLibraryPassage, saveLibraryPassage } from '../../../src/storage/material-library.js';
import { parseScoreClipboard } from '../../../src/score/clipboard-validation.js';
import { createHostAbortController } from '../../../src/runtime/host.js';
import type { ScoreClipboardInspection } from '../../../src/score/clipboard-inspect.js';
import type { ScoreWorkspaceActions } from '../../../src/ui/client/score/workspace.js';
import { scoreWorkspaceHarness } from './support/workspace.js';
import { fragmentTuningProject } from '../../score/support/fragment-tuning.js';

async function until(check: () => boolean) {
  for (let i=0;i<200;i++) { if (check()) return; await new Promise(resolve=>setTimeout(resolve,5)); }
  assert.fail('The score UI did not reach the expected state.');
}

test('Edit menu locates a cropped note in its source, saves its native selection and pastes by search in another editor', async t => {
  const directory = await mkdtemp(join(tmpdir(),'score-passage-dom-'));
  const states: Awaited<ReturnType<typeof createScoreWindowState>>[] = [];
  t.after(async () => { for (const state of states) await state.close(); await rm(directory,{recursive:true,force:true}); });
  const project = fragmentTuningProject(), signal = createHostAbortController().signal;
  const blank = createScoreDocument({ title:'Target',parts:[{id:'P',name:'Guitar',presetId: 'guitar-tab'}],measures:1,meter:{beats:4,beatType:4} });
  async function mount(document: typeof blank | typeof project.owner) {
    const session = await createSession(directory,{title:'Test',projectKey:'set',scope:{kind:'selection',identity:'set',label:'Set'}});
    await createScoreDraft(directory,session.id,{id:'draft',document});
    const state = await createScoreWindowState({storageDirectory:directory,sessionId:session.id,projectKey:'set',source:{kind:'draft',id:'draft'}});
    states.push(state);
    let source: string | undefined, rpcError = '';
    const req = (method:string,revision:number,payload:Record<string,unknown>={}) => state.trustedOperate(method,JSON.parse(JSON.stringify({draftId:'draft',expectedRevision:revision,...(source?{sourceId:source}:{}),...payload}))).catch(error => {
      rpcError = method + ' ' + JSON.stringify(payload) + ': ' + error.message; throw error;
    });
    const actions:ScoreWorkspaceActions = {
      async sourceView(id,revision,pitchView,layoutId) {
        source=id; return (await req('source_view',revision,{...(pitchView?{pitchView}:{}),...(layoutId?{layoutId}:{})})).workspace;
      },
      async edit(edits,revision) { return (await req('edit',revision,{edits})).workspace; },
      async history(direction,revision) { return (await req('history',revision,{direction})).workspace; },
      passages:{
        async preview(id,revision) { return (await state.trustedOperate('passage_preview',{draftId:'draft',expectedRevision:revision,id})).passagePreview; },
        async sources({revision,...selection}) { return (await req('passage_sources',revision,selection)).passageSources!; },
        async save({revision,...selection},label) { await req('passage_save',revision,{...selection,label}); },
        async list(query,offset,revision,selectedId) { return (await req('passage_list',revision,{query,offset,selectedId})).passagePage!; },
        async inspect(id,target,revision,lanes,scope) { return (await req('passage_inspect',revision,{id,target,...scope,...(lanes?{lanes}:{})})).clipboard as ScoreClipboardInspection; },
        async paste(id,target,revision,lanes,scope) {
          const result=await req('passage_paste',revision,{id,target,...scope,...(lanes?{lanes}:{})});
          return {...result.workspace,edit:result.edit!};
        },
      },
    };
    const h = await scoreWorkspaceHarness(t,blank,undefined,{workspace:state.snapshot().workspace,actions});
    await h.view.whenIdle(); return {...h,state,error:()=>rpcError};
  }
  const guitar = project.owner.sources[0]!.document;
  guitar.xml = guitar.xml.replace('<part-list>', '<work><work-title>Lead guitar</work-title></work><part-list>');
  const bass = importScoreDocument('<score-partwise><work><work-title>Walking bass</work-title></work><part-list><score-part id="B"><part-name>Strings</part-name></score-part></part-list><part id="B"><measure><attributes><divisions>1</divisions></attributes><note id="low"><pitch><step>E</step><octave>3</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note></measure></part></score-partwise>');
  const combined = appendScoreSource(project.owner, bass);
  combined.title = 'Rehearsal suite';
  const projection = projectNotation(combined), second = combined.occurrences[1]!;
  const origin = await mount(combined);
  await origin.clickNote(project.displayId);
  await origin.clickNote(projection.displayId(second.id,'low')!,{ctrlKey:true});
  origin.control('Save selection to Library…').click();
  const choice = origin.view.element.querySelector<HTMLSelectElement>('[name=passage-source]')!;
  await until(()=>choice.options.length===3);
  assert.equal(choice.value,'');
  assert.equal(origin.control('Open source').disabled,true);
  choice.value=project.sourceId; choice.dispatchEvent(new origin.dom.window.Event('change',{bubbles:true}));
  origin.control('Open source').click();
  await until(()=>!!origin.view.element.querySelector('[name=passage-name]'));
  assert.equal(origin.view.sourceId,project.sourceId);
  assert.deepEqual([...origin.view.selection()],[project.localNoteId]);
  assert.equal((await listLibraryMaterials(directory,{offset:0,signal})).total,0);
  const name = origin.view.element.querySelector<HTMLInputElement>('[name=passage-name]')!;
  name.focus();
  name.dispatchEvent(new origin.dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  assert.equal(origin.dom.window.document.activeElement,origin.view.element.querySelector('[data-canvas]'));
  origin.control('Save selection to Library…').click();
  origin.view.element.querySelector<HTMLInputElement>('[name=passage-name]')!.value='Held guitar';
  origin.control('Save passage').click();
  await until(()=>!origin.view.element.querySelector('[name=passage-name]'));
  const saved = (await listLibraryMaterials(directory,{offset:0,signal})).entries[0]!;
  const fragment = parseScoreClipboard(await readLibraryPassage(directory,saved.id,signal));
  assert.equal(fragment.events[0]!.segments[0]!.duration,'2');

  const fromBass = await origin.state.trustedOperate('passage_save',{draftId:'draft',expectedRevision:0,sourceId:second.sourceId,
    noteIds:['low'],anchorNoteId:'low',label:saved.label});
  const other = await createSession(directory,{title:'Second session',projectKey:'set',scope:{kind:'selection',identity:'set',label:'Set'}});
  const otherScore = importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P"><measure><attributes><divisions>1</divisions></attributes><note id="a"><pitch><step>A</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice></note><note id="b"><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice></note></measure></part></score-partwise>');
  await createScoreDraft(directory,other.id,{id:'second',document:otherScore});
  const otherItem = await saveLibraryPassage(directory,{sessionId:other.id,projectKey:'set',owner:{kind:'draft',id:'second'},
    expectedRevision:0,noteIds:['a','b'],anchorNoteId:'a',label:saved.label,signal,assertCurrent(){}});
  const dest = await mount(blank);
  const first=inspectScoreDocument(blank).notes[0]!.id;
  await dest.clickNote(first); dest.control('Insert passage from Library…').click();
  const search = dest.view.element.querySelector<HTMLInputElement>('[name=passage-query]')!;
  search.value='missing'; search.dispatchEvent(new dest.dom.window.Event('input',{bubbles:true}));
  await until(()=>dest.view.element.querySelector('output[role=status]')?.textContent==='No passages found');
  search.value='held'; search.dispatchEvent(new dest.dom.window.Event('input',{bubbles:true}));
  let results = dest.view.element.querySelector<HTMLSelectElement>('[name=passage-results]')!;
  await until(()=>results.options.length===3);
  assert.equal(results.selectedIndex,-1);
  assert.equal(dest.control('Insert passage').disabled,true);
  results.focus();
  results.dispatchEvent(new dest.dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  assert.equal(dest.dom.window.document.activeElement,dest.view.element.querySelector('[data-canvas]'));
  dest.control('Insert passage from Library…').click();
  results = dest.view.element.querySelector<HTMLSelectElement>('[name=passage-results]')!;
  await until(()=>results.options.length===3);
  const alternative = [...results.options].find(option=>option.value===otherItem.id)!;
  assert.match(alternative.label,/Piano/);
  results.value=alternative.value; results.dispatchEvent(new dest.dom.window.Event('change',{bubbles:true}));
  const details = dest.view.element.querySelector<HTMLOutputElement>('output[role=status]')!;
  assert.match(details.textContent!,/Piano · Second session.*2 events · 1 voice/);
  const guitarRow = [...results.options].find(option=>option.label.includes('Lead guitar'));
  assert.ok(guitarRow);
  results.value=guitarRow.value; results.dispatchEvent(new dest.dom.window.Event('change',{bubbles:true}));
  assert.match(details.textContent!,/Lead guitar · Rehearsal suite · Test.*1 event · 1 voice/);
  const chosen = [...results.options].find(option=>option.label.includes('Walking bass'))!;
  assert.ok(chosen);
  results.value=chosen.value; results.dispatchEvent(new dest.dom.window.Event('change',{bubbles:true}));
  assert.match(details.textContent!,/Walking bass · Rehearsal suite · Test.*1 event · 1 voice/);
  dest.control('Insert passage').click();
  await dest.view.whenIdle();
  assert.equal(dest.state.snapshot().workspace.document.revision,1,
    dest.error() || dest.view.element.querySelector('[role=alert]')?.textContent || 'Passage paste did not update the destination');
  const notes=inspectScoreDocument(dest.state.snapshot().workspace.document).notes.filter(note=>note.kind==='pitched');
  assert.deepEqual(notes.map(note=>[note.pitch?.step,note.pitch?.octave,note.duration]),[['E',3,'1']]);
  const winds = createScoreDocument({title:'Winds',parts:[{id:'P',name:'Clarinet',presetId: 'treble-staff'}],measures:1,meter:{beats:4,beatType:4}});
  const cueDest = await mount(winds), mainId = inspectScoreDocument(winds).notes[0]!.id;
  await cueDest.clickNote(mainId);
  cueDest.control('Insert passage from Library…').click();
  const pick = cueDest.view.element.querySelector<HTMLSelectElement>('[name=passage-results]')!;
  await until(()=>pick.options.length===3);
  pick.value = chosen.value; pick.dispatchEvent(new cueDest.dom.window.Event('change',{bubbles:true}));
  const action = cueDest.view.element.querySelector<HTMLButtonElement>('.score-passage-properties [data-label="Paste as cue"]')!;
  action.focus(); action.click(); await cueDest.view.whenIdle();
  const cued = inspectScoreDocument(cueDest.state.snapshot().workspace.document);
  const copied = cued.notes.find(n=>n.kind==='pitched' && n.cue)!;
  assert.ok(copied,cueDest.error()); assert.ok(cued.notes.some(n=>n.id===mainId));
  assert.equal(cued.annotations.find(a=>a.kind==='words')?.text,'Strings');
  await until(()=>cueDest.dom.window.document.activeElement?.getAttribute('data-note-id')===copied.id);
  const reopened = await createScoreWindowState({storageDirectory:directory,sessionId:cueDest.state.snapshot().sessionId,projectKey:'set',source:{kind:'draft',id:'draft'}});
  states.push(reopened);
  const resized = await reopened.trustedOperate('edit',{draftId:'draft',expectedRevision:1,edits:[{type:'set-duration',noteIds:[copied.id],duration:{value:'half',dots:0}}]});
  assert.equal(inspectScoreDocument(resized.workspace.document).notes.find(n=>n.id===copied.id)?.duration,'2');
  const projectDestination = appendScoreSource(winds,winds);
  const nativeId = projectDestination.sources[1]!.id;
  const displayId = projectNotation(projectDestination).displayId(projectDestination.occurrences[1]!.id,mainId)!;
  const arranged = await mount(projectDestination);
  await arranged.clickNote(displayId); arranged.control('Insert passage from Library…').click();
  const found = arranged.view.element.querySelector<HTMLSelectElement>('[name=passage-results]')!;
  await until(()=>found.options.length===3);
  found.value=chosen.value; found.dispatchEvent(new arranged.dom.window.Event('change',{bubbles:true}));
  arranged.view.element.querySelector<HTMLButtonElement>('.score-passage-properties [data-label="Paste as cue"]')!.click();
  await arranged.view.whenIdle();
  const openSource = arranged.control('Open source');
  assert.equal(arranged.state.snapshot().workspace.document.revision,0); openSource.click();
  await until(()=>Boolean(arranged.view.element.querySelector('.score-transform-properties button[data-label="Paste as cue"]')));
  assert.equal(arranged.view.sourceId,nativeId);
  assert.equal(arranged.state.snapshot().workspace.document.revision,0);
  arranged.view.element.querySelector<HTMLButtonElement>('.score-transform-properties button[data-label="Paste as cue"]')!.click();
  await until(()=>arranged.state.snapshot().workspace.document.revision===1);
  const after = await arranged.state.trustedOperate('source_view',{draftId:'draft',sourceId:nativeId,expectedRevision:1});
  assert.ok(inspectScoreDocument(after.workspace.document).notes.some(n=>n.cue && n.kind==='pitched'));
  const otherSource = await arranged.state.trustedOperate('source_view',{draftId:'draft',sourceId:projectDestination.sources[0]!.id,expectedRevision:1});
  assert.equal(inspectScoreDocument(otherSource.workspace.document).notes.some(n=>n.cue),false);
  const sessionId = origin.state.snapshot().sessionId;
  const artifact = await saveScoreArtifact(directory,sessionId,{label:'Published v1',document:combined,source:{kind:'editor'}});
  const tools = createScoreArtifactToolset({storageDirectory:directory,sessionId,projectKey:'set',signal,actor:{kind:'model',profileId:'p',model:'composer'},assertLiveSetCurrent(){}});
  const model = (args:Record<string,unknown>) => tools.callTool({id:'model',name:'score_passage_library',arguments:JSON.stringify(args)});
  const version = await model({action:'save',artifactRef:artifact.id,expectedRevision:0,sourceId:second.sourceId,
    label:saved.label,noteIds:['low'],anchorNoteId:'low'});
  assert.equal(version.failed,undefined,version.content);
  const page = JSON.parse((await model({action:'list',query:'Walking bass'})).content);
  assert.deepEqual(page.entries.map((entry:{id:string})=>entry.id).sort(),[fromBass.favoriteId,JSON.parse(version.content).id].sort());
  assert.deepEqual([...new Set(page.entries.map((entry:{sourceLabel:string})=>entry.sourceLabel))],['Walking bass · Rehearsal suite · Test']);
});
