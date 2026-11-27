import assert from 'node:assert/strict';
import test from 'node:test';
import { projectScoreNotes } from '../../../src/score/note-performance.js';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

test('the drum selector enters hits, changes instrument on selection and alternates with rests', async t => {
  const initial = createScoreDocument({title:'Drums',parts:[{id:'D',presetId:'drum-kit'}],measures:1,meter:{beats:4,beatType:4}});
  const h = await scoreWorkspaceHarness(t,initial), score = inspectScoreDocument(initial);
  const select = (name:string) => h.view.element.querySelector<HTMLSelectElement>('select[name="' + name + '"]')!;
  const change = (name:string,value:string) => { const field = select(name); field.value=value; field.dispatchEvent(new h.dom.window.Event('change',{bubbles:true})); };
  const snare = score.parts[0]!.percussion!.find(i=>i.key===38)!.id, hat = score.parts[0]!.percussion!.find(i=>i.key===42)!.id;
  await h.view.whenIdle();
  await h.clickNote(score.notes[0]!.id);
  h.control('Note input').click();
  h.view.element.querySelector<HTMLButtonElement>('button[aria-label="Quarter"]')!.click();
  change('percussion-instrument',snare);
  await h.key('Enter');
  let written = inspectScoreDocument(h.editor.snapshot()).notes;
  assert.deepEqual(written.filter(n=>n.percussion).map(n=>[n.at,n.percussion?.instrumentId,n.percussion?.displayStep]),[['0',snare,'C']]);
  h.control('Insert rest').click(); await h.view.whenIdle();
  change('percussion-instrument',hat);
  await h.key('Enter');
  written = inspectScoreDocument(h.editor.snapshot()).notes;
  assert.deepEqual(written.filter(n=>n.kind==='unpitched').map(n=>[n.at,n.percussion?.instrumentId,n.percussion?.notehead]),[['0',snare,'normal'],['2',hat,'x']]);
  h.control('Note input').click();
  await h.clickNote(written.find(n=>n.at==='0')!.id);
  change('percussion-instrument',hat); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes[0]!.percussion?.instrumentId,hat);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes[0]!.percussion?.instrumentId,snare);
});

test('changing a mixed selection or a tied display field preserves each member’s other percussion fields', async t => {
  const xml = '<score-partwise><part-list><score-part id="P"><part-name>Kit</part-name>' +
    ['a','b'].map(id=>'<score-instrument id="'+id+'"><instrument-name>'+id+'</instrument-name></score-instrument>').join('') +
    ['a','b'].map((id,i)=>'<midi-instrument id="'+id+'"><midi-channel>10</midi-channel><midi-unpitched>'+(i?24:82)+'</midi-unpitched></midi-instrument>').join('') +
    '</score-part></part-list><part id="P"><measure><attributes><divisions>1</divisions></attributes>' +
    [['first','a','x','start'],['tail','a','diamond','stop'],['next','b','normal','']].map(([id,drum,head,tie]) =>
      '<note id="'+id+'"><unpitched><display-step>G</display-step><display-octave>5</display-octave></unpitched><duration>1</duration>'+(tie?'<tie type="'+tie+'"/>':'')+'<instrument id="'+drum+'"/><notehead>'+head+'</notehead></note>').join('')+'</measure></part></score-partwise>';
  const h = await scoreWorkspaceHarness(t,importScoreDocument(xml)); await h.view.whenIdle();
  const change = async (name:string,value:string) => { const field=h.view.element.querySelector<HTMLSelectElement>('select[name="percussion-'+name+'"]')!;field.value=value;field.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));await h.view.whenIdle(); };
  await h.clickNote('first'); await change('step','B');
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.map(n=>[n.percussion?.displayStep,n.percussion?.notehead]),[['B','x'],['B','diamond'],['G','normal']]);
  await h.clickNote('first'); await h.clickNote('next',{ctrlKey:true}); await change('notehead','triangle');
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.map(n=>[n.percussion?.instrumentId,n.percussion?.displayStep,n.percussion?.notehead]),[['a','B','triangle'],['a','B','triangle'],['b','G','triangle']]);
  assert.deepEqual((await projectScoreNotes(h.editor.snapshot())).notes.map(n=>n.pitch),[81,23]);
});

test('drum choices use the key at the cursor, including first-beat declarations and repeated passes', async t => {
  for (const conditional of [false,true]) {
    const raw = '<score-partwise><part-list><score-part id="P"><part-name>Kit</part-name><score-instrument id="plate"><instrument-name>Plate</instrument-name></score-instrument><midi-instrument id="plate"><midi-channel>10</midi-channel>'+(conditional?'<midi-unpitched>82</midi-unpitched>':'')+'</midi-instrument></score-part></part-list><part id="P"><measure><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><barline location="left"><repeat direction="forward"/></barline><sound'+(conditional?' time-only="2"':'')+'><midi-instrument id="plate"><midi-unpitched>69</midi-unpitched></midi-instrument></sound><note id="r"><rest/><duration>4</duration></note><barline location="right"><repeat direction="backward"/></barline></measure></part></score-partwise>';
    const h = await scoreWorkspaceHarness(t,importScoreDocument(raw)); await h.view.whenIdle();
    await h.clickNote('r'); h.control('Note input').click();
    const option = h.view.element.querySelector<HTMLSelectElement>('select[name="percussion-instrument"]')!.selectedOptions[0];
    assert.equal(option?.textContent,conditional?'Plate · MIDI 81 / 68':'Plate · MIDI 68');
    h.view.element.querySelector<HTMLButtonElement>('button[aria-label="Quarter"]')!.click(); await h.key('Enter');
    assert.deepEqual((await projectScoreNotes(h.editor.snapshot())).notes.map(n=>[n.start.toFraction(),n.pitch]),[[ '0',conditional?81:68],['4',68]]);
  }
});

test('the split gesture reports the actual mapping change and keeps the original drum selected', async t => {
  const kit = createScoreDocument({title:'Drums',parts:[{id:'D',presetId:'drum-kit'}],measures:1,meter:{beats:4,beatType:4}});
  const index = inspectScoreDocument(kit), drum = index.parts[0]!.percussion!.find(item => item.key === 36)!;
  const original = importScoreDocument(kit.xml.replace('</attributes>','</attributes><sound><midi-instrument id="'+drum.id+'"><midi-unpitched>69</midi-unpitched></midi-instrument><offset>4</offset></sound>')
    .replace('<rest measure="yes"/>','<unpitched><display-step>F</display-step><display-octave>4</display-octave></unpitched>')
    .replace('</duration><voice>','</duration><instrument id="'+drum.id+'"/><voice>'));
  const h = await scoreWorkspaceHarness(t,original); await h.view.whenIdle();
  const id = index.notes[0]!.id; await h.clickNote(id);
  const beat = h.view.element.querySelector<HTMLInputElement>('[name="cursor-beat"]')!;
  beat.value = '3'; beat.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
  h.control('Split notation').click(); await h.view.whenIdle();
  assert.match(h.view.element.querySelector('[role="alert"]')!.textContent ?? '',/measure 1, offset 1.*1\/10\/36.*1\/10\/68/);
  assert.deepEqual(h.editor.snapshot(),original);
  assert.deepEqual([...h.view.selection()],[id]);
  assert.equal(h.editor.canUndo,false);
});
