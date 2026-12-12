import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { parseScoreOwnerEdits } from '../../src/score/commands.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { exportScoreOwnerXml, importPortableScore, projectFromLeaf } from '../../src/score/project.js';

const opening = { partId: 'Fl', staff: 1, measureIndex: 0, offset: '0' };
const change = { type: 'set-instrument-change', position: { ...opening, offset: '1' }, presetId: 'clarinet-bb', label: 'Cl.' } as const;
function winds() {
  const chord = ['C','E','G'].map((step,i) =>
    `<note id="n${i}">${i ? '<chord/>' : ''}<pitch><step>${step}</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>half</type></note>`).join('');
  return importScoreDocument(`<score-partwise version="4.0">
    <part-list><score-part id="Fl"><part-name>Winds</part-name>
      <score-instrument id="Inst"><instrument-name>Flute</instrument-name></score-instrument>
      <midi-instrument id="Inst"><midi-channel>1</midi-channel><midi-program>74</midi-program></midi-instrument>
    </score-part></part-list>
    <part id="Fl"><measure number="1">
      <attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <note id="opening"><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>
      ${chord}<note id="rest"><rest/><duration>1</duration><voice>1</voice><type>quarter</type></note>
    </measure></part>
  </score-partwise>`);
}

test('voice distribution follows occurrence aliases and whole-part layouts, retaining written and sounding identities', async () => {
  const project = projectFromLeaf(winds());
  const editor = await createScoreOwnerEditor(project);
  const partId = inspectScoreDocument(editor.documentView()).parts[0]!.id;
  const sourceId = project.sources[0]!.id;
  await editor.apply([{type:'set-layout',layout:{id:'winds',name:'Winds',partIds:[partId]}}],0);
  await editor.apply([change],1,{sourceId});
  const scope = {layoutId:'winds', pitchView:'concert'} as const;
  const visible = () => inspectScoreDocument(editor.documentView(undefined, scope.pitchView, scope.layoutId)).notes.filter(n => n.kind === 'pitched' && n.at === '1');
  const before = visible(), midi = await exportScoreMidi(editor.snapshot(), scope);
  const split = await editor.apply([{type:'split-voices',noteIds:[before[1]!.id],voices:['top','middle','low']}],2,scope);
  assert.deepEqual(new Set(split.selection),new Set(before.map(n => n.id)));
  assert.deepEqual(visible().map(n => [n.midiPitch,n.voice]).sort(),[[60,'low'],[64,'middle'],[67,'top']]);
  const reopened = await createScoreOwnerEditor(importPortableScore(importScoreDocument(exportScoreOwnerXml(split.document))));
  assert.deepEqual(reopened.staffRoleAt(change.position,{sourceId}).instrumentChange,{presetId:change.presetId,label:change.label});
  const native = inspectScoreDocument(reopened.documentView(sourceId,'written')).notes.filter(n=>n.kind==='pitched' && n.at==='1');
  assert.deepEqual(native.map(n=>[n.id,n.voice]).sort(),[['n0','low'],['n1','middle'],['n2','top']]);
  const merged = await editor.apply([{type:'merge-voices',noteIds:split.selection!}],3,scope);
  assert.deepEqual(visible().map(n => [n.id,n.midiPitch,n.voice]),before.map(n=>[n.id,n.midiPitch,n.voice]));
  assert.deepEqual(await exportScoreMidi(merged.document,scope), midi);
  await editor.undo(4);
  assert.deepEqual(editor.snapshot(),{...split.document,revision:5});
});

test('staff and voice filters, partial visits and repeated instances cannot change hidden material', async () => {
  const doc = winds();
  const layout = { id: 'single', name: 'First voice', partIds: ['Fl'], partSelections: [{partId:'Fl',staves:[{staff:1,voices:['1']}]}] };
  const editor = await createScoreEditor({...doc,layouts:[layout]});
  await assert.rejects(editor.apply([change],0,{layoutId:layout.id}), {code:'invalid-edit'});
  await assert.rejects(editor.apply([{type:'split-voices', noteIds:['n0']}],0,{layoutId:layout.id}), {code:'invalid-edit'});
  assert.equal(editor.canUndo,false);
  for (const repeat of [true,false]) {
    const project = projectFromLeaf(doc), occurrence = project.occurrences[0]!;
    if (repeat) project.occurrences.push({...occurrence,id:'again',at:'4'});
    else Object.assign(occurrence,{sourceStart:'1',sourceEnd:'3'});
    const owner = await createScoreOwnerEditor(project);
    const head = inspectScoreDocument(owner.documentView()).notes.find(n=>n.midiPitch===64)!;
    await assert.rejects(owner.apply([{type:'split-voices',noteIds:[head.id]}],0),{code:'invalid-edit'});
    await assert.rejects(owner.apply([change],0),{code:'invalid-edit'});
    assert.equal(owner.canUndo,false);
    await owner.apply([{type:'split-voices',noteIds:['n0']}],0,{sourceId:occurrence.sourceId});
    assert.deepEqual(inspectScoreDocument(owner.documentView()).notes.filter(n=>n.midiPitch===64).map(n=>n.voice),repeat?['2','2']:['2']);
  }
});

test('changing one generated label, direction or clef cannot silently detach the instrument switch', async () => {
  const owner = await createScoreEditor(winds());
  const { document } = await owner.apply([change],0);
  const view = inspectScoreDocument(document);
  const words = view.annotations.find(a=>a.kind==='words')!;
  assert.ok(words.kind==='words');
  const clef = view.declarations.find(d=>d.kind==='clef' && d.offset==='1')!;
  for (const edit of [
    {type:'delete-annotation',annotationId:words.id},
    {type:'update-annotation',annotationId:words.id,change:{kind:'words',text:'Solo'}},
    {type:'delete-direction',directionId:words.directionId},
    {type:'update-direction',directionId:words.directionId,position:{...words.position,offset:'0'}},
    {type:'delete-declaration',declarationId:clef.id},
    {type:'set-clef',...change.position,clef:'bass'},
  ] as const) {
    await assert.rejects(owner.apply([edit],1), {code:'invalid-edit'});
    assert.deepEqual(owner.snapshot(), document);
  }
  await owner.apply([{...change,label:'Cl. solo'}],1);
  assert.equal(owner.staffRoleAt(change.position).instrumentChange?.label,'Cl. solo');
});

test('a mismatched field cannot slip into a batch of valid orchestration commands', () => {
  for (const command of [
    { type:'set-staff-role',position:opening,role:'regular',size:75 },
    { type:'set-staff-role',position:opening,role:'ossia',size:75.5 },
    { ...change,presetId:null },{...change,presetId:'drum-kit'}, {...change,label:' '},
    {type:'split-voices',noteIds:['n0'],voices:['a','a']},
    {type:'merge-voices',noteIds:['n0','n1'],voice:' '},
  ]) assert.throws(()=>parseScoreOwnerEdits([change,command]),{code:'invalid-edit'});
});

test('the recorded channel cannot replace an active score instrument with a different patch', async () => {
  const { importMidiScore } = await import('../../src/score/midi.js');
  const { midiBytes, event, endTrack } = await import('../attachments/support/midi-test-helpers.js');
  const { parseMidi } = await import('midi-file');
  async function score(channel: number, program: number, changeBank = false) {
    const track = [...event(0,0xc0,73),...event(0,0x90,62,80),...event(480,0x80,62,40),
      ...event(0,0x90,60,88),...event(240,0x80,60,55),...(changeBank ? event(0,0xb0 | channel,32,3) : []),...event(240,0xc0 | channel,program),
      ...event(0,0x90,64,75),...event(480,0x80,64,59),...endTrack(480)];
    const {document} = await importMidiScore(midiBytes({tracks:[track]}),{title:'Winds'});
    return createScoreEditor(document);
  }
  const edit = { ...change, position: { ...change.position, partId: 'P1' } };
  const conflict = await score(0,66);
  await assert.rejects(conflict.apply([edit],0), {code:'invalid-edit'});
  assert.equal(conflict.revision,0);
  assert.equal(conflict.canUndo,false);
  const otherBank = await score(0,71,true);
  await assert.rejects(otherBank.apply([edit],0), {code:'invalid-edit'});
  const other = await score(1,66);
  const accepted = await other.apply([edit],0);
  const midi = parseMidi(await exportScoreMidi(accepted.document));
  assert.deepEqual(midi.tracks.flatMap(t => t.flatMap(e=>e.type==='programChange'?[[e.channel,e.programNumber]]:[])), [[0,73],[0,71],[1,66]]);
  const same = await score(0,71);
  await same.apply([edit],0);
  const {groupId,trackId,events} = same.inspectMidiControls({kind:'program-change'});
  await assert.rejects(same.apply([{ type:'update-midi-control',groupId,trackId,eventId:events[1]!.eventId,tick:960,
    channel:1,control:{kind:'program-change',value:69}}],1), {code:'invalid-edit'});
  assert.equal(same.revision,1);
});
