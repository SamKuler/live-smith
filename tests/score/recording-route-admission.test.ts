import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as yieldImmediate } from 'node:timers/promises';
import { createHostAbortController } from '../../src/runtime/host.js';
import { parseMidi } from 'midi-file';
import { appendElement, child, childElements, parseMusicXml, serializeMusicXml } from '../../src/score/xml.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { importMidiScore } from '../../src/score/midi.js';
import { applyLeafScoreEdits } from '../../src/score/leaf-transaction.js';
import { projectNotation } from '../../src/score/project-notation.js';
import { appendScoreSource, projectFromLeaf, type ScoreOwnerDocument } from '../../src/score/project.js';
import type { ScoreDocument, ScoreEdit } from '../../src/score/types.js';
import { endTrack, event, midiBytes } from '../attachments/support/midi-test-helpers.js';
import { declaration, channelEvents, gridCapture, copyToFl, addIndependentPart, transfer, transferScore } from './support/recording-routes.js';

const collapsed = /MIDI tick grid collapses a positive note duration/;
type MidiTick = [number, number, 'noteOn' | 'noteOff', number, number];
async function midiTicks(document: ScoreOwnerDocument, layoutId?: string) {
  const file = parseMidi(await exportScoreMidi(document,layoutId ? {layoutId} : {}));
  const notes = file.tracks.flatMap(track => {
    let tick = 0;
    return track.flatMap<MidiTick>(event => {
      tick += event.deltaTime;
      return event.type === 'noteOn' || event.type === 'noteOff' ? [[event.channel + 1,event.noteNumber,event.type,tick,event.velocity]] : [];
    });
  });
  return {division:file.header.ticksPerBeat,notes};
}

test('a remote exact CC makes the complete file lose the copied release while the named part still has two ticks', async () => {
  const {owner, head} = await gridCapture(0.000035,true,true);
  const editor = await createScoreEditor(owner), bytes = await exportScoreMidi(owner);
  assert.deepEqual(await midiTicks(owner),{division:18000,notes:[[1,60,'noteOn',0,83],[1,60,'noteOff',1,29]]});
  assert.equal((await midiTicks(owner,'winds')).division,32760);
  await assert.rejects(() => editor.apply([copyToFl(head,'17/32')],0),collapsed);
  assert.deepEqual(editor.snapshot(),owner); assert.deepEqual(await exportScoreMidi(editor.snapshot()),bytes);
  assert.equal(editor.canUndo,false); assert.equal(editor.canRedo,false);
  const resolved = await editor.apply([copyToFl(head,'1/2')],0);
  assert.deepEqual((await midiTicks(resolved.document)).notes.slice(-2),[[2,60,'noteOn',9000,83],[2,60,'noteOff',9001,29]]);

  const standalone = await gridCapture(0.000035,false,true), independent = await createScoreEditor(standalone.owner);
  const copied = await independent.apply([copyToFl(standalone.head,'17/32')],0);
  assert.deepEqual((await midiTicks(copied.document)).notes.slice(-2),[[2,60,'noteOn',17404,83],[2,60,'noteOff',17405,29]]);
});

test('the complete file admits the two recorded endpoints when an isolated part grid would merge them', async () => {
  const {owner,head} = await gridCapture(0.000028,true,false), editor = await createScoreEditor(owner);
  const changed = await editor.apply([copyToFl(head,'1/16')],0);
  assert.deepEqual(await midiTicks(changed.document),{division:18000,notes:[
    [1,60,'noteOn',0,83],[1,60,'noteOff',1,29],[2,60,'noteOn',1125,83],[2,60,'noteOff',1126,29],
  ]});
  const solo = {...changed.document,layouts:[{id:'winds',name:'Winds',partIds:[head.partId]}]};
  await assert.rejects(() => exportScoreMidi(solo,{layoutId:'winds'}),collapsed);
  const after = await exportScoreMidi(changed.document);
  await editor.undo(1); assert.deepEqual(await exportScoreMidi(editor.snapshot()),await exportScoreMidi(owner));
  await editor.redo(2); assert.deepEqual(await exportScoreMidi(editor.snapshot()),after);
});

test('a saved Winds output keeps its own positive note durations when the full score admits the copy', async () => {
  const {owner,head} = await gridCapture(0.000028,true,true), editor = await createScoreEditor(owner);
  const full = await exportScoreMidi(owner), winds = await exportScoreMidi(owner,{layoutId:'winds'});
  assert.deepEqual(await midiTicks(owner,'winds'),{division:32760,notes:[[1,60,'noteOn',0,83],[1,60,'noteOff',1,29]]});
  await assert.rejects(() => editor.apply([copyToFl(head,'1/16')],0),collapsed);
  assert.deepEqual(editor.snapshot(),owner); assert.equal(editor.canUndo,false); assert.equal(editor.canRedo,false);
  assert.deepEqual(await exportScoreMidi(editor.snapshot()),full);
  assert.deepEqual(await exportScoreMidi(editor.snapshot(),{layoutId:'winds'}),winds);
  const valid = await editor.apply([copyToFl(head,'1/2')],0);
  assert.deepEqual((await midiTicks(valid.document)).notes.slice(-2),[[2,60,'noteOn',9000,83],[2,60,'noteOff',9001,29]]);
  assert.deepEqual((await midiTicks(valid.document,'winds')).notes.slice(-2),[[2,60,'noteOn',16380,83],[2,60,'noteOff',16381,29]]);
});

test('recording checks use the actual saved voices even when two layouts share the same part list', async () => {
  const {owner,head} = await gridCapture(0.000028,true,false);
  const filtered = (voice:string) => ({id:'v'+voice,name:'Voice '+voice,partIds:[head.partId],
    partSelections:[{partId:head.partId,staves:[{staff:1,voices:[voice]}]}]});
  owner.layouts = [filtered('1')];
  const editor = await createScoreEditor(owner), edit = copyToFl(head,'1/16');
  const before = await exportScoreMidi(owner,{layoutId:'v1'});
  const result = await editor.apply([edit],0);
  assert.deepEqual(await exportScoreMidi(result.document,{layoutId:'v1'}),before);
  assert.equal((await midiTicks(result.document)).notes.length,4);
  owner.layouts.push(filtered('2'));
  const both = await createScoreEditor(owner);
  await assert.rejects(both.apply([edit],0),collapsed);
  assert.deepEqual(both.snapshot(),owner);
  assert.equal(both.canUndo,false);
});

test('a pre-existing independent spatial limitation preserves the available named part and its own time grid', async () => {
  const {owner,head} = await gridCapture(0.000035,true,true,true), editor = await createScoreEditor(owner);
  await assert.rejects(() => exportScoreMidi(owner),/spatial elevation/);
  const changed = await editor.apply([copyToFl(head,'17/32')],0);
  assert.deepEqual(await midiTicks(changed.document,'winds'),{division:32760,notes:[
    [1,60,'noteOn',0,83],[1,60,'noteOff',1,29],[2,60,'noteOn',17404,83],[2,60,'noteOff',17405,29],
  ]});
  await assert.rejects(() => exportScoreMidi(changed.document),/spatial elevation/);
});

async function addOtherClip(owner: ScoreDocument, duration: number) {
  const clip = (await importClipScore([{pitch:67,startTime:0,duration,velocity:94,releaseVelocity:38}],
    {title:'Gallery',sourceEndBeat:4,grid:'1/16'})).document;
  const xml = parseMusicXml(owner.xml), part = appendElement(child(xml.documentElement!,'part-list')!, 'score-part');
  part.setAttribute('id','R'); appendElement(part,'part-name','Gallery');
  const body = xml.importNode(child(parseMusicXml(clip.xml).documentElement!,'part')!,true); body.setAttribute('id','R');
  for (const node of Array.from(body.getElementsByTagName('*'))) if (node.hasAttribute('id')) node.setAttribute('id','r-'+node.getAttribute('id'));
  xml.documentElement!.appendChild(body); owner.xml = serializeMusicXml(xml);
  owner.groups.push({...clip.groups[0]!,id:'gallery'});
  owner.bindings.push(...clip.bindings.map(b => ({noteId:'r-'+b.noteId,source:{...b.source,groupId:'gallery'}})));
  owner.defaults.push({partId:'R',groupId:'gallery'});
}

test('an exact SMF copy changes the full time grid and would collapse an untouched Clip on a different channel', async () => {
  const {document} = await importMidiScore(midiBytes({division:18000,tracks:[[
    ...event(0,0x90,60,83),...event(18000,0x80,60,29),...endTrack(54000),
  ]]}),{title:'Winds',grid:'1/16'});
  const {xml,notes} = declaration(document,{clChannel:1,flChannel:2});
  const owner = {...document,xml:serializeMusicXml(xml)}; await addOtherClip(owner,0.00002);
  const head = notes.find(note => note.kind === 'pitched')!, editor = await createScoreEditor(owner);
  const initial = await midiTicks(owner);
  assert.equal(initial.division,32760);
  assert.deepEqual(initial.notes.filter(n => n[1] === 67),[[3,67,'noteOn',0,94],[3,67,'noteOff',1,38]]);
  await assert.rejects(() => editor.apply([copyToFl(head,'17/32')],0),collapsed);
  assert.deepEqual(editor.snapshot(),owner); assert.equal(editor.canUndo,false);
  const clean = await editor.apply([copyToFl(head,'1')],0);
  const changed = await midiTicks(clean.document);
  assert.deepEqual(changed.notes.filter(n => n[1] === 67),initial.notes.filter(n => n[1] === 67));
  assert.deepEqual(changed.notes.filter(n => n[0] === 2),[[2,60,'noteOn',32760,83],[2,60,'noteOff',65520,29]]);
});

test('two identical file diagnostics from different recording identities cannot authorize a new lost endpoint', async () => {
  const {owner,head} = await gridCapture(0.000035,true,true);
  await addOtherClip(owner,0.00002);
  const editor = await createScoreEditor(owner);
  await assert.rejects(() => exportScoreMidi(owner),collapsed);
  const original = await exportScoreMidi(owner,{layoutId:'winds'});
  await assert.rejects(() => editor.apply([copyToFl(head,'17/32')],0),collapsed);
  assert.deepEqual(editor.snapshot(),owner); assert.equal(editor.canUndo,false);
  assert.deepEqual(await exportScoreMidi(editor.snapshot(),{layoutId:'winds'}),original);
  const valid = await editor.apply([copyToFl(head,'1/2')],0);
  const ticks = await midiTicks(valid.document,'winds');
  assert.deepEqual(ticks.notes.slice(-2),[[2,60,'noteOn',16380,83],[2,60,'noteOff',16381,29]]);
  await assert.rejects(() => exportScoreMidi(valid.document),collapsed);
});

test('a previously unavailable full file retains the actual named ensemble grid for the changed source', async () => {
  const {owner,head} = await gridCapture(0.000028,true,false);
  owner.layouts = [{id:'ensemble',name:'Ensemble',partIds:['P1','Q']}];
  addIndependentPart(owner,'Gallery',8,12,true);
  const editor = await createScoreEditor(owner);
  await assert.rejects(() => exportScoreMidi(owner),/spatial elevation/);
  assert.equal((await midiTicks(owner,'ensemble')).division,18000);
  const result = await editor.apply([copyToFl(head,'1/16')],0);
  assert.deepEqual((await midiTicks(result.document,'ensemble')).notes.slice(-2),[[2,60,'noteOn',1125,83],[2,60,'noteOff',1126,29]]);
  await assert.rejects(() => exportScoreMidi(result.document),/spatial elevation/);
});

test('unchanged programs conflicting on a separate physical channel leave the recorded part editable', async () => {
  const {owner,head} = await gridCapture(1,false,true);
  addIndependentPart(owner,'A',7,12); addIndependentPart(owner,'B',7,14);
  const editor = await createScoreEditor(owner);
  await assert.rejects(() => exportScoreMidi(owner),/conflicting shared MIDI channel state.*channel 7/);
  const result = await editor.apply([copyToFl(head,'2')],0);
  assert.deepEqual((await channelEvents(result.document,'winds')).filter(e => e[2] === 1),[
    [0,0,1,'programChange',73],[2,0,1,'noteOn',60,83],[3,0,1,'noteOff',60,29],
  ]);
  await assert.rejects(() => exportScoreMidi(result.document),/conflicting shared MIDI channel state.*channel 7/);

  const rename = {type:'set-part-name',partId:'A',name:'North gallery'} as const;
  const batch = await createScoreEditor(owner), sequential = await createScoreEditor(owner);
  const both = await batch.apply([copyToFl(head,'2'),rename],0);
  await sequential.apply([rename],0);
  const separate = await sequential.apply([copyToFl(head,'2')],1);
  assert.equal(both.document.revision,1); assert.equal(separate.document.revision,2);
  assert.equal(both.document.bindings.length,2);
  const bytes = await exportScoreMidi(result.document,{layoutId:'winds'});
  for (const candidate of [both.document,separate.document]) {
    assert.equal(inspectScoreDocument(candidate).parts.find(p => p.id === 'A')?.name,'North gallery');
    assert.deepEqual(await exportScoreMidi(candidate,{layoutId:'winds'}),bytes);
    await assert.rejects(() => exportScoreMidi(candidate),/North gallery.*conflicting shared MIDI channel state.*channel 7/);
  }
});

function addDevicePart(owner: ScoreDocument, devices: readonly [number, number], change?: number) {
  addIndependentPart(owner,'Gallery',7,12);
  const xml = parseMusicXml(owner.xml), list = child(xml.documentElement!,'part-list')!;
  const part = childElements(list,'score-part').find(p => p.getAttribute('id') === 'Gallery')!;
  const first = child(part,'midi-instrument')!;
  const second = appendElement(part,'score-instrument'); second.setAttribute('id','Solo');
  appendElement(second,'instrument-name','Solo'); part.insertBefore(second,first);
  for (const [index,id] of ['Gallery-inst','Solo'].entries()) {
    const device = appendElement(part,'midi-device'); device.setAttribute('id',id); device.setAttribute('port',String(devices[index]));
    if (index === 0) part.insertBefore(device,first);
    else {
      const instrument = appendElement(part,'midi-instrument'); instrument.setAttribute('id',id);
      appendElement(instrument,'midi-channel','2'); appendElement(instrument,'midi-program','15');
    }
  }
  if (change !== undefined) {
    const note = xml.getElementById('Gallery-g')!, measure = note.parentNode as typeof note;
    const sound = appendElement(measure,'sound'), patch = appendElement(sound,'midi-instrument');
    patch.setAttribute('id','Gallery-inst'); appendElement(patch,'midi-channel',String(change));
    measure.insertBefore(sound,note);
  }
  owner.xml = serializeMusicXml(xml);
}

for (const [label,ports,change,shared] of [
  ['independent devices',[7,8],undefined,false],
  ['different devices for the captured channel and port',[1,8],9,false],
  ['a timed channel on the captured device',[1,8],2,true],
  ['an instrument on the captured device and channel',[7,1],undefined,true],
] as const) test('recorded copy with a multi-port part and ' + label, async () => {
  const {owner,head} = await gridCapture(1,false,true);
  addDevicePart(owner,ports,change);
  const editor = await createScoreEditor(owner), original = await exportScoreMidi(owner,{layoutId:'winds'});
  await assert.rejects(() => exportScoreMidi(owner),/one explicit MIDI device port/);
  const edit = copyToFl(head,'2');
  if (shared) {
    await assert.rejects(() => editor.apply([edit],0),/one explicit MIDI device port/);
    assert.deepEqual(editor.snapshot(),owner); assert.equal(editor.canUndo,false);
    assert.deepEqual(await exportScoreMidi(editor.snapshot(),{layoutId:'winds'}),original);
  } else {
    const result = await editor.apply([edit],0);
    assert.equal(result.document.revision,1); assert.equal(result.document.bindings.length,2);
    assert.deepEqual(await channelEvents(result.document,'winds'),[
      [0,0,0,'programChange',71],[0,0,1,'programChange',73],
      [0,0,0,'noteOn',60,83],[1,0,0,'noteOff',60,29],[2,0,1,'noteOn',60,83],[3,0,1,'noteOff',60,29],
    ]);
    await assert.rejects(() => exportScoreMidi(result.document),/one explicit MIDI device port/);
  }
});

test('removing the first of two failing device declarations exposes a different owner and rejects the batch', async () => {
  const {owner,head} = await gridCapture(1,false,true);
  addDevicePart(owner,[7,8]);
  const xml = parseMusicXml(owner.xml), list = child(xml.documentElement!,'part-list')!;
  const first = childElements(list,'score-part').find(part => part.getAttribute('id') === 'Gallery')!;
  const body = childElements(xml.documentElement!,'part').find(part => part.getAttribute('id') === 'Gallery')!;
  for (const source of [first,body]) {
    const second = source.cloneNode(true) as typeof source;
    for (const element of [second,...Array.from(second.getElementsByTagName('*'))]) {
      if (element.hasAttribute('id')) element.setAttribute('id',element.getAttribute('id') + '-2');
    }
    source.parentNode!.appendChild(second);
  }
  owner.xml = serializeMusicXml(xml);
  const editor = await createScoreEditor(owner), bytes = await exportScoreMidi(owner,{layoutId:'winds'});
  await assert.rejects(() => editor.apply([copyToFl(head,'2'),{type:'delete-part',partId:'Gallery'}],0),/one explicit MIDI device port/);
  assert.deepEqual(editor.snapshot(),owner); assert.equal(editor.canUndo,false);
  assert.deepEqual(await exportScoreMidi(editor.snapshot(),{layoutId:'winds'}),bytes);
});

for (const entry of ['leaf','source','projected'] as const) for (const mode of ['move','copy'] as const)
  test(entry + ' protects a saved former part after ' + mode + ' and preserves both history branches', async () => {
    const {document,head,twin} = await transferScore();
    const owner = entry === 'leaf' ? document : projectFromLeaf(document,{currentSourceId:'winds-source'});
    const project = owner.version === 3 ? projectNotation(owner) : undefined;
    const occurrence = owner.version === 3 ? owner.occurrences[0]!.id : '';
    const display = (id: string) => project!.displayId(occurrence,id)!;
    const visible = entry === 'projected' ? display : (id: string) => id;
    const editor = await createScoreOwnerEditor(owner);
    const saved = await editor.apply([{type:'set-layout',layout:{id:'winds',name:'Winds',partIds:[project ? display(head.partId) : head.partId]}}],owner.revision);
    const future = await editor.apply([{type:'set-document-info',changes:{title:'Coda'}}],saved.document.revision);
    const initial = await editor.undo(future.document.revision);
    const bytes = (doc: ScoreOwnerDocument) => Promise.all([exportScoreMidi(doc),exportScoreMidi(doc,{layoutId:'winds'})]);
    const original = await bytes(initial);
    const edits: ScoreEdit[] = [transfer(head,mode,'Gallery','2','Gallery-inst',visible)];
    if (mode === 'copy') edits.push({type:'delete-note',noteId:visible(head.id)});
    edits.push(transfer(twin,'move',head.partId,'1/16','Cl',visible));
    const work = entry === 'source' ? {sourceId:'winds-source'} : {};
    await assert.rejects(() => editor.apply(edits,initial.revision,work),/collapses a positive note duration/);
    if (initial.version !== 3) assert.throws(() => applyLeafScoreEdits(initial,edits),/collapses a positive note duration/);
    assert.deepEqual(editor.snapshot(),initial);
    assert.strictEqual(editor.canUndo,true); assert.strictEqual(editor.canRedo,true);
    assert.deepEqual(await bytes(editor.snapshot()),original);
    assert.deepEqual(await editor.redo(initial.revision),{...future.document,revision:initial.revision + 1});
    const returned = await editor.undo(initial.revision + 1);
    edits[edits.length-1] = transfer(twin,'move',head.partId,'1/4','Cl',visible);
    const next = (await editor.apply(edits,returned.revision,work)).document;
    const files = await bytes(next);
    for (const file of files) assert.ok(parseMidi(file).tracks.some(track => track.some(point => point.type === 'noteOff' && point.velocity === 29)));
    const undone = await editor.undo(next.revision);
    assert.deepEqual(await bytes(undone),original);
    const redone = await editor.redo(undone.revision);
    assert.deepEqual(await bytes(redone),files);
  });

test('a capture which returns to its original instrument leaves the ordinary timing edit available', async () => {
  const {document,head,twin} = await transferScore();
  const editor = await createScoreEditor(document);
  const first = await editor.apply([{type:'set-layout',layout:{id:'winds',name:'Winds',partIds:[head.partId]}}],document.revision);
  const intermediate = {...head,partId:'Gallery',voice:'2'};
  const result = await editor.apply([transfer(head,'move','Gallery','2','Gallery-inst'),
    transfer(intermediate,'move',head.partId,'1','Cl'),transfer(twin,'move',head.partId,'1/16','Cl')],first.document.revision);
  const pitches = inspectScoreDocument(result.document).notes.filter(n => n.id === head.id || n.id === twin.id);
  assert.ok(pitches.every(n => n.partId === head.partId && n.instrumentId === 'Cl'));
  assert.equal(result.document.bindings.length,2);
  await assert.rejects(() => exportScoreMidi(result.document,{layoutId:'winds'}),/collapses a positive note duration/);
  assert.equal(parseMidi(await exportScoreMidi(result.document)).header.ticksPerBeat,18000);
});

async function tailControlScore(secondPort: number, pass: number, repeat = false) {
  const {owner,head} = await gridCapture(1,false,true);
  addDevicePart(owner,[1,secondPort]);
  const xml = parseMusicXml(owner.xml), headElement = xml.getElementById('Gallery-g')!;
  const bar = headElement.parentNode as typeof headElement;
  child(headElement,'duration')!.textContent='1'; child(headElement,'type')!.textContent='quarter';
  const definitions = childElements(xml.getElementById('Gallery-inst')!.parentNode as typeof headElement,'midi-instrument');
  child(definitions.find(d => d.getAttribute('id') === 'Solo')!,'midi-channel')!.textContent='8';
  appendElement(appendElement(bar,'forward'),'duration','1');
  const sound=appendElement(bar,'sound'); sound.setAttribute('time-only',String(pass));
  const patch=appendElement(sound,'midi-instrument'); patch.setAttribute('id','Gallery-inst');
  appendElement(patch,'midi-channel','2'); appendElement(patch,'midi-program','12');
  appendElement(appendElement(bar,'forward'),'duration','2');
  if (repeat) {
    const boundary=appendElement(bar,'barline'); boundary.setAttribute('location','right');
    appendElement(boundary,'repeat').setAttribute('direction','backward');
  }
  owner.xml=serializeMusicXml(xml);
  return {owner,head};
}

for (const device of [1,8]) for (const pass of [1,2])
  test('a trailing program sends on its actual visit with device ' + device + ' and time-only ' + pass, async () => {
    const {owner,head} = await tailControlScore(device,pass);
    const editor=await createScoreEditor(owner);
    const select = (doc: ScoreOwnerDocument) => exportScoreMidi(doc,{layoutId:'winds'});
    const initial=await select(owner);
    if (device===1) {
      const remote={...owner,layouts:[{id:'gallery',name:'Gallery',partIds:['Gallery']}]};
      assert.equal((await channelEvents(remote,'gallery')).some(e => e[0]===2 && e[2]===1 && e[3]==='programChange'),pass===1);
    } else await assert.rejects(() => exportScoreMidi(owner),/one explicit MIDI device port/);
    if (pass===1) {
      await assert.rejects(() => editor.apply([copyToFl(head,'2')],0),/shared MIDI channel|explicit MIDI device port/);
      assert.deepEqual(editor.snapshot(),owner); assert.deepEqual(await select(editor.snapshot()),initial);
      assert.equal(editor.canUndo,false); assert.equal(editor.canRedo,false);
    } else {
      const next=(await editor.apply([copyToFl(head,'2')],0)).document;
      assert.equal(next.bindings.length,2);
      const bytes=await select(next);
      assert.deepEqual((await channelEvents(next,'winds')).filter(point => point[3]==='noteOff').map(point => point.slice(-2)),[[60,29],[60,29]]);
      assert.deepEqual(await select(await editor.undo(next.revision)),initial);
      assert.deepEqual(await select(await editor.redo(next.revision+1)),bytes);
    }
  });

test('a repeat which reaches the second pass sends a trailing control on the recorded device', async () => {
  const reference=await tailControlScore(1,2,true);
  const remote={...reference.owner,layouts:[{id:'gallery',name:'Gallery',partIds:['Gallery']}]};
  assert.ok((await channelEvents(remote,'gallery')).some(point => point[0]===6 && point[2]===1 && point[3]==='programChange'));
  const {owner,head}=await tailControlScore(8,2,true), editor=await createScoreEditor(owner);
  const original=editor.snapshot();
  await assert.rejects(() => editor.apply([copyToFl(head,'2')],0),/explicit MIDI device port/);
  assert.deepEqual(editor.snapshot(),original);
});

for (const end of ['2','3']) test('repeated project windows ending at ' + end + ' admit only the physical controls they include',async () => {
  const {owner,head}=await tailControlScore(8,1);
  delete owner.layouts;
  const project=projectFromLeaf(owner,{currentSourceId:'winds-source'}), first=project.occurrences[0]!;
  Object.assign(first,{sourceStart:'0',sourceEnd:end,playLength:String(Number(end)*2),repeatFrom:'0'});
  const winds=projectNotation(project).displayId(first.id,head.partId)!;
  const editor=await createScoreOwnerEditor(project);
  const initial=(await editor.apply([{type:'set-layout',layout:{id:'winds',name:'Winds',partIds:[winds]}}],project.revision)).document;
  const baseline=await exportScoreMidi(initial,{layoutId:'winds'});
  const copy=() => editor.apply([copyToFl(head,'1')],initial.revision,{sourceId:'winds-source'});
  if (end==='3') {
    await assert.rejects(copy,/one explicit MIDI device port/);
    assert.deepEqual(editor.snapshot(),initial); assert.deepEqual(await exportScoreMidi(editor.snapshot(),{layoutId:'winds'}),baseline);
  } else {
    const next=(await copy()).document, file=parseMidi(await exportScoreMidi(next,{layoutId:'winds'}));
    assert.equal(file.tracks.flatMap(track => track.filter(e => e.type==='noteOff' && e.velocity===29)).length,4);
    assert.deepEqual(await exportScoreMidi(await editor.undo(next.revision),{layoutId:'winds'}),baseline);
  }
});

test('a copy from a temporary part retains the batch-start participant after both earlier heads are removed', async () => {
  const {document,head,twin}=await transferScore(), owner=document;
  addIndependentPart(owner,'Stage',4,17);
  owner.layouts=[{id:'winds',name:'Winds',partIds:[head.partId]}];
  const intermediate={...head,partId:'Gallery',voice:'2'};
  const edits: ScoreEdit[]=[transfer(head,'move','Gallery','2','Gallery-inst'),
    transfer(intermediate,'copy','Stage','3','Stage-inst'),{type:'delete-note',noteId:head.id},
    transfer(twin,'move',head.partId,'1/16','Cl')];
  const editor=await createScoreEditor(owner), before=editor.snapshot();
  const bytes=await exportScoreMidi(before,{layoutId:'winds'});
  await assert.rejects(() => editor.apply(edits,before.revision),/collapses a positive note duration/);
  assert.deepEqual(editor.snapshot(),before); assert.deepEqual(await exportScoreMidi(before,{layoutId:'winds'}),bytes);
  delete owner.layouts;
  const bare=await createScoreEditor(owner), accepted=(await bare.apply(edits,owner.revision)).document;
  const parts=new Map(inspectScoreDocument(accepted).notes.map(n => [n.id,n.partId]));
  assert.deepEqual(accepted.bindings.map(b => parts.get(b.noteId)).sort(),['P1','Stage']);
  assert.equal(parseMidi(await exportScoreMidi(accepted)).header.ticksPerBeat,18000);
});

test('deleting an independent capture in the same group does not attach its saved part to another transfer', async () => {
  const {document,head,twin}=await transferScore(), owner=document;
  addIndependentPart(owner,'Stage',4,17);
  const editor=await createScoreEditor(owner);
  const seed=await editor.apply([transfer(head,'copy','Gallery','2','Gallery-inst')],owner.revision);
  const remote=inspectScoreDocument(seed.document).notes.find(n => n.partId==='Gallery' && n.voice==='2' && n.kind==='pitched')!;
  const saved=await editor.apply([{type:'set-layout',layout:{id:'winds',name:'Winds',partIds:[head.partId]}}],seed.document.revision);
  const bytes=await exportScoreMidi(saved.document,{layoutId:'winds'});
  const result=await editor.apply([transfer(remote,'copy','Stage','3','Stage-inst'),{type:'delete-note',noteId:remote.id},
    {type:'delete-note',noteId:head.id},transfer(twin,'move',head.partId,'1/16','Cl')],saved.document.revision);
  assert.equal(result.document.bindings.length,2);
  assert.equal(parseMidi(await exportScoreMidi(result.document)).header.ticksPerBeat,18000);
  await assert.rejects(() => exportScoreMidi(result.document,{layoutId:'winds'}),/collapses a positive note duration/);
  assert.deepEqual(await exportScoreMidi(await editor.undo(result.document.revision),{layoutId:'winds'}),bytes);
});

test('a change committed while recording output is being prepared keeps the newer history', async () => {
  const {owner,head}=await gridCapture(1,false,true), editor=await createScoreEditor(owner);
  const original=editor.snapshot(), bytes=await exportScoreMidi(original);
  const admission=editor.apply([copyToFl(head,'2')],original.revision);
  const newer=await editor.apply([{type:'set-document-info',changes:{title:'New version'}}],original.revision);
  await assert.rejects(() => admission,/revision changed/);
  assert.deepEqual(editor.snapshot(),newer.document);
  assert.deepEqual(await exportScoreMidi(await editor.undo(newer.document.revision)),bytes);
  assert.equal(editor.canUndo,false); assert.equal(editor.canRedo,true);
});

test('a cropped project accepts a reassignment even when the unused leaf timing grid collapses it',async () => {
  const {document,head,twin}=await transferScore(), project=projectFromLeaf(document,{currentSourceId:'winds-source'});
  const o=project.occurrences[0]!;
  Object.assign(o,{sourceStart:'1/4',sourceEnd:'1',repeatFrom:'1/4',playLength:'3/2'});
  const winds=projectNotation(project).displayId(o.id,head.partId)!;
  project.layouts=[{id:'winds',name:'Winds',partIds:[winds]}];
  const source=project.sources[0]!.document;
  source.layouts=[{id:'leaf-winds',name:'Leaf Winds',partIds:[head.partId]}];
  const edits:ScoreEdit[]=[transfer(head,'copy','Gallery','2','Gallery-inst'),{type:'delete-note',noteId:head.id},
    transfer(twin,'move',head.partId,'1/16','Cl')];
  assert.throws(() => applyLeafScoreEdits(source,edits),/collapses a positive note duration/);
  const editor=await createScoreOwnerEditor(project),before=editor.snapshot(),initial=await exportScoreMidi(before,{layoutId:'winds'});
  const next=(await editor.apply(edits,project.revision,{sourceId:'winds-source'})).document;
  const full=parseMidi(await exportScoreMidi(next));
  assert.equal(full.tracks.flatMap(track => track.filter(e => e.type==='noteOn' && e.noteNumber===67)).length,2);
  const selection=parseMidi(await exportScoreMidi(next,{layoutId:'winds'}));
  assert.equal(selection.tracks.flatMap(track => track.filter(e => e.type==='noteOn')).length,0);
  assert.deepEqual(await exportScoreMidi(await editor.undo(next.revision),{layoutId:'winds'}),initial);
});

async function replaceWithSmfCapture(owner: ScoreDocument, head: ReturnType<typeof inspectScoreDocument>['notes'][number]) {
  const captured=(await importMidiScore(midiBytes({division:480,tracks:[[
    ...event(0,0x90,60,83),...event(120,0x80,60,29),...endTrack(0),
  ]]}),{title:'Oboe',grid:'1/16'})).document;
  const group=captured.groups[0]!, binding=owner.bindings.find(b => b.noteId===head.id)!;
  const clip=owner.groups.find(g => g.id===binding.source.groupId)!;
  assert.ok(group.kind==='midi' && clip.kind==='clip');
  clip.sources=clip.sources.filter(source => source.id!==binding.source.sourceId);
  clip.endpointResiduals=clip.endpointResiduals.filter(point => point.sourceId!==binding.source.sourceId);
  owner.groups.push({...group,id:'woodwinds',parts:[{...group.parts[0]!,partId:head.partId},{...group.parts[0]!,partId:'Gallery',channel:3}]});
  binding.source={groupId:'woodwinds',sourceId:captured.bindings[0]!.source.sourceId};
  return binding;
}

test('a copied SMF binding with a finish-time ID preserves the saved output of its deleted original', async () => {
  const {document,head,twin}=await transferScore(), owner=document;
  const binding=await replaceWithSmfCapture(owner,head);
  owner.layouts=[{id:'winds',name:'Winds',partIds:[head.partId]}];
  const editor=await createScoreEditor(owner), before=editor.snapshot(), bytes=await exportScoreMidi(before,{layoutId:'winds'});
  const edits: ScoreEdit[]=[transfer(head,'copy','Gallery','2','Gallery-inst'),{type:'delete-note',noteId:head.id},
    transfer(twin,'move',head.partId,'1/16','Cl')];
  await assert.rejects(() => editor.apply(edits,before.revision),/collapses a positive note duration/);
  assert.deepEqual(editor.snapshot(),before);
  assert.deepEqual(await exportScoreMidi(editor.snapshot(),{layoutId:'winds'}),bytes);
  delete owner.layouts;
  const allowed=await createScoreEditor(owner), next=(await allowed.apply(edits,owner.revision)).document;
  const final=next, replacement=final.bindings.find(b => b.source.groupId==='woodwinds')!;
  assert.notEqual(replacement.source.sourceId,binding.source.sourceId);
  const native=inspectScoreDocument(next).notes.find(n => n.id===replacement.noteId)!;
  assert.deepEqual([native.partId,native.instrumentId],['Gallery','Gallery-inst']);
  const file=parseMidi(await exportScoreMidi(next));
  assert.equal(file.tracks.flatMap(t => t.filter(e => e.type==='noteOff' && e.velocity===29)).length,2);
});

test('Fine removes a later device change from admission when the capture still sounds before Fine', async () => {
  const {owner,head}=await tailControlScore(8,1);
  const xml=parseMusicXml(owner.xml), note=xml.getElementById('Gallery-g')!, bar=note.parentNode as typeof note;
  const fine=appendElement(bar,'sound'); fine.setAttribute('fine','yes');
  bar.insertBefore(fine,child(bar,'forward')!);
  owner.xml=serializeMusicXml(xml);
  const editor=await createScoreEditor(owner), before=editor.snapshot();
  const next=await editor.apply([copyToFl(head,'1/2')],before.revision);
  const part=parseMidi(await exportScoreMidi(next.document,{layoutId:'winds'}));
  assert.ok(part.tracks.flatMap(t => t).some(e => e.type==='noteOn' && e.noteNumber===60 && e.channel===1));
  assert.deepEqual((await editor.undo(next.document.revision)).xml,before.xml);
});

test('entry-state restoration can bring a prior program onto the captured address after the original control was cropped',async () => {
  const {owner,head}=await tailControlScore(8,1);
  delete owner.layouts;
  const project=projectFromLeaf(owner,{currentSourceId:'winds-source'}), first=project.occurrences[0]!;
  Object.assign(first,{sourceStart:'5/2',sourceEnd:'4'});
  const editor=await createScoreOwnerEditor(project), before=editor.snapshot();
  await assert.rejects(() => editor.apply([copyToFl(head,'3')],before.revision,{sourceId:'winds-source'}),/one explicit MIDI device port/);
  assert.deepEqual(editor.snapshot(),before);
});

for (const shared of [false,true]) test('an existing unsupported local instruction on a ' + (shared ? 'shared' : 'separate') + ' sounding route',async () => {
  const {owner,head}=await gridCapture(1,false,true);
  addIndependentPart(owner,'Gallery',shared ? 2 : 7,12);
  const xml=parseMusicXml(owner.xml), note=xml.getElementById('Gallery-g')!, bar=note.parentNode as typeof note;
  const sound=appendElement(bar,'sound'); sound.setAttribute('pizzicato','yes'); bar.insertBefore(sound,note);
  owner.xml=serializeMusicXml(xml);
  const editor=await createScoreEditor(owner), before=editor.snapshot(),bytes=await exportScoreMidi(before,{layoutId:'winds'});
  await assert.rejects(() => exportScoreMidi(before),/pizzicato/);
  if (shared) {
    await assert.rejects(() => editor.apply([copyToFl(head,'2')],0),/pizzicato|shared MIDI channel/);
    assert.deepEqual(editor.snapshot(),before);
  } else {
    const applied=await editor.apply([copyToFl(head,'2')],0);
    assert.equal(applied.document.bindings.length,2);
    assert.deepEqual(await exportScoreMidi(await editor.undo(applied.document.revision),{layoutId:'winds'}),bytes);
  }
});

test('a reached control also addresses its instrument-specific device beside a part-wide device',async () => {
  const {owner,head}=await tailControlScore(8,1);
  const xml=parseMusicXml(owner.xml), declaration=xml.getElementById('Gallery-inst')!.parentNode as ReturnType<typeof appendElement>;
  const all=appendElement(declaration,'midi-device'); all.setAttribute('port','7');
  declaration.insertBefore(all,child(declaration,'midi-device')!);
  owner.xml=serializeMusicXml(xml);
  const editor=await createScoreEditor(owner), before=editor.snapshot();
  await assert.rejects(() => editor.apply([copyToFl(head,'2')],before.revision),/one explicit MIDI device port/);
  assert.deepEqual(editor.snapshot(),before);
});

test('cancelling recording admission keeps the prepared part save and both history stacks untouched',async () => {
  const {owner,head}=await gridCapture(1,false,true);
  const editor=await createScoreEditor(owner), before=editor.snapshot(), bytes=await exportScoreMidi(before);
  const controller=createHostAbortController();
  let prepared=0, saved=0;
  const result=editor.apply([copyToFl(head,'2'),{type:'add-part',partId:'Gallery',name:'Gallery',
    referenceStaff:1,referencePartId:head.partId,presetId:'treble-staff'}],before.revision,{
    signal:controller.signal,preparePartEdit:async () => { prepared++; return async () => { saved++; }; },
  });
  await yieldImmediate(); controller.abort();
  await assert.rejects(() => result,/abort|cancel/i);
  assert.equal(prepared,1); assert.equal(saved,0);
  assert.deepEqual(editor.snapshot(),before); assert.equal(editor.canUndo,false); assert.equal(editor.canRedo,false);
  assert.deepEqual(await exportScoreMidi(editor.snapshot()),bytes);
});

test('two project sources with identical failing native device declarations have distinct file limitations',async () => {
  const {owner,head}=await tailControlScore(8,2);
  delete owner.layouts;
  const project=appendScoreSource(projectFromLeaf(owner,{currentSourceId:'winds-source'}),owner,{placement:{at:4,shift:0}});
  const first=project.occurrences[0]!, winds=projectNotation(project).displayId(first.id,head.partId)!;
  project.layouts=[{id:'winds',name:'Winds',partIds:[winds]}];
  const editor=await createScoreOwnerEditor(project),before=editor.snapshot(), bytes=await exportScoreMidi(before,{layoutId:'winds'});
  await assert.rejects(() => editor.apply([copyToFl(head,'2'),{type:'delete-part',partId:'Gallery'}],before.revision,
    {sourceId:first.sourceId}),/one explicit MIDI device port/);
  assert.deepEqual(editor.snapshot(),before);
  assert.deepEqual(await exportScoreMidi(editor.snapshot(),{layoutId:'winds'}),bytes);
});

for (const kind of ['clip','midi'] as const) for (const mode of ['move','copy'] as const)
  test(kind + ' ' + mode + ' to a default part protects the former saved selection',async () => {
    const {document,head,twin}=await transferScore(), owner=document;
    if (kind==='midi') await replaceWithSmfCapture(owner,head);
    const xml=parseMusicXml(owner.xml);
    for (const part of childElements(child(xml.documentElement!,'part-list')!,'score-part'))
      for (const field of childElements(part)) if ((part.getAttribute('id')==='Gallery' || field.getAttribute('id')==='Fl') &&
      (field.localName==='midi-instrument' || field.localName==='score-instrument')) part.removeChild(field);
    for (const part of childElements(xml.documentElement!,'part')) for (const n of Array.from(part.getElementsByTagName('instrument')))
      n.parentNode!.removeChild(n);
    owner.xml=serializeMusicXml(xml); owner.layouts=[{id:'winds',name:'Winds',partIds:[head.partId]}];
    const editor=await createScoreEditor(owner), before=editor.snapshot();
    const oldWinds=await exportScoreMidi(before,{layoutId:'winds'}), oldFull=await exportScoreMidi(before);
    const changes: ScoreEdit[]=[transfer(head,mode,'Gallery','2')];
    if (mode==='copy') changes.push({type:'delete-note',noteId:head.id});
    const edits=(offset:string) => [...changes,transfer(twin,'move',head.partId,offset)];
    await assert.rejects(() => editor.apply(edits('1/16'),before.revision),/collapses a positive note duration/);
    assert.deepEqual(editor.snapshot(),before);
    assert.equal(editor.canUndo,false); assert.equal(editor.canRedo,false);
    assert.deepEqual(await exportScoreMidi(editor.snapshot()),oldFull);
    assert.deepEqual(await exportScoreMidi(editor.snapshot(),{layoutId:'winds'}),oldWinds);
    const near=(await editor.apply(edits('1/8'),before.revision)).document;
    assert.equal(near.bindings.length,2);
    const files=await channelEvents(near), attacks=files.filter(e => e[3]==='noteOn' && e[4]===60);
    assert.equal(attacks.length,2);
    assert.notEqual(attacks.find(e=>e[0]===2)![2],attacks.find(e=>e[0]===1/8)![2]);
    assert.equal(files.filter(e => e[3]==='noteOff' && e[5]===29).length,2);
    const accepted=await exportScoreMidi(near,{layoutId:'winds'});
    assert.deepEqual(await exportScoreMidi(await editor.undo(near.revision),{layoutId:'winds'}),oldWinds);
    assert.deepEqual(await exportScoreMidi(await editor.redo(near.revision+1),{layoutId:'winds'}),accepted);
  });
