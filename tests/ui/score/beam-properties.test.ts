import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument } from '../../../src/score/document.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

test('edit menu applies a secondary break to the selected events in one revision and Undo restores the grand staff',async t=>{
  const score=importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>P</part-name></score-part></part-list><part id="P"><measure><attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>'+['a','b','c','d'].map((id,i)=>'<note id="'+id+'"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>keys-A</voice><type>16th</type><staff>'+ (i % 2 + 1) +'</staff></note>').join('')+'</measure></part></score-partwise>');
  const h=await scoreWorkspaceHarness(t,score);
  await h.view.whenIdle();
  await h.clickNote('a'); await h.clickNote('d',{shiftKey:true});
  Array.from(h.view.element.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]')).find(b=>b.textContent?.startsWith('Edit '))!.click(); h.control('Beaming…').click();
  const mode=h.view.element.querySelector<HTMLSelectElement>('[name="beam-action"]')!;
  assert.equal(h.dom.window.document.activeElement,mode);
  mode.value='split-secondary'; mode.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
  const boundary=h.view.element.querySelector<HTMLSelectElement>('[name="beam-boundary"]')!;
  boundary.value='c'; h.control('Apply beaming').click(); await h.view.whenIdle();
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls)),[{edits:[{type:'set-beaming',noteIds:['a','b','c','d'],change:{kind:'split-secondary',beforeNoteId:'c'}}],revision:0}]);
  assert.equal(h.snapshot().document.revision,1);
  h.control('Undo').click(); await h.view.whenIdle(); assert.equal(h.snapshot().document.xml,score.xml);
});
