import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument } from '../../../src/score/document.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

test('edit menu applies a secondary break to the selected events in one revision and Undo restores the grand staff',async t=>{
  const score=importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>P</part-name></score-part></part-list><part id="P"><measure><attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>'+['a','b','c','d'].map((id,i)=>'<note id="'+id+'"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>keys-A</voice><type>16th</type><staff>'+ (i % 2 + 1) +'</staff></note>').join('')+'</measure></part></score-partwise>');
  const h=await scoreWorkspaceHarness(t,score);
  await h.view.whenIdle();
  await h.clickNote('a'); await h.clickNote('d',{shiftKey:true});
  const menus = [...h.view.element.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]')];
  menus.find(button => button.textContent === 'Edit')!.click();
  menus.find(button => button.textContent === 'Notes')!.click();
  const beaming = h.control('Beaming…');
  assert.equal(beaming.closest('[hidden]'), null);
  beaming.click();
  const mode=h.view.element.querySelector<HTMLSelectElement>('[name="beam-action"]')!;
  assert.equal(h.dom.window.document.activeElement,mode);
  mode.value='split-secondary'; mode.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
  const boundary=h.view.element.querySelector<HTMLSelectElement>('[name="beam-boundary"]')!;
  boundary.value='c'; h.control('Apply beaming').click(); await h.view.whenIdle();
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls)),[{edits:[{type:'set-beaming',noteIds:['a','b','c','d'],change:{kind:'split-secondary',beforeNoteId:'c'}}],revision:0}]);
  assert.equal(h.snapshot().document.revision,1);
  h.control('Undo').click(); await h.view.whenIdle(); assert.equal(h.snapshot().document.xml,score.xml);
});

test('a cross-bar secondary break addresses the selected measure even with repeated printed numbers', async t => {
  const bar = (prefix: string) => '<measure number="7"><attributes><divisions>4</divisions>' +
    '<time><beats>1</beats><beat-type>4</beat-type></time></attributes>' + Array.from({length:4}, (_,i) =>
    `<note id="${prefix}${i}"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>16th</type></note>`
  ).join('') + '</measure>';
  const score = importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Flute</part-name></score-part></part-list>' +
    '<part id="P">' + bar('a') + bar('b') + '</part></score-partwise>');
  const h = await scoreWorkspaceHarness(t, score, undefined, {locale:'zh-CN'});
  await h.view.whenIdle();
  await h.clickNote('a0'); await h.clickNote('b3',{shiftKey:true});
  const open = () => h.control('Beaming…').click();
  open();
  h.control('Apply beaming').click(); await h.view.whenIdle();
  assert.equal(h.snapshot().document.revision, 1);
  open();
  const mode = h.view.element.querySelector<HTMLSelectElement>('[name="beam-action"]')!;
  mode.value = 'split-secondary';
  mode.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
  const boundary = h.view.element.querySelector<HTMLSelectElement>('[name="beam-boundary"]')!;
  const choices = [...boundary.options];
  assert.equal(choices.length, 7);
  assert.equal(new Set(choices.map(o=>o.label)).size, choices.length);
  boundary.value = 'b0';
  h.control('Apply beaming').click(); await h.view.whenIdle();
  const command = h.calls.at(-1)!.edits[0]!;
  assert.deepEqual(command.type === 'set-beaming' && JSON.parse(JSON.stringify(command.change)),{kind:'split-secondary', beforeNoteId:'b0'});
  const changed = h.snapshot().document;
  const xml = new h.dom.window.DOMParser().parseFromString(changed.xml,'text/xml');
  assert.deepEqual(['a3','b0'].map(id=>[...xml.getElementById(id)!.querySelectorAll('beam')].map(n=>n.textContent)),
    [['continue','end'],['continue','begin']]);
  h.control('Undo').click(); await h.view.whenIdle();
  const previous = new h.dom.window.DOMParser().parseFromString(h.snapshot().document.xml,'text/xml');
  assert.equal(previous.getElementById('b0')!.querySelector('beam[number="2"]')!.textContent, 'continue');
});
