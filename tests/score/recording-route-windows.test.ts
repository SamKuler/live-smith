import assert from 'node:assert/strict';
import test from 'node:test';
import { cloneJsonValue } from '../../src/model/json-clone.js';
import { appendElement, child, childElements, parseMusicXml, serializeMusicXml } from '../../src/score/xml.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { projectNotation } from '../../src/score/project-notation.js';
import { projectFromLeaf } from '../../src/score/project.js';
import { endTrack, event, meta, midiBytes } from '../attachments/support/midi-test-helpers.js';
import { type ChannelEvent, channelEvents, gridCapture, copyToFl, addIndependentPart, transfer, transferScore, bindGalleryRecording } from './support/recording-routes.js';

async function compatibleControlProject(at: number, restriction: 'local' | 'patch' | 'cleared' | 'none', start=0, fine=false, unvisited=false) {
  const {owner,head}=await gridCapture(1,false,false);
  addIndependentPart(owner,'Gallery',2,74);
  const xml=parseMusicXml(owner.xml), note=xml.getElementById('Gallery-g')!, bar=note.parentNode as typeof note;
  child(note,'duration')!.textContent='1'; child(note,'type')!.textContent='quarter';
  if (fine) appendElement(bar,'sound').setAttribute('fine','yes');
  if (at>1) appendElement(appendElement(bar,'forward'),'duration',String(at-1));
  if (restriction!=='none') {
    const sound=appendElement(bar,'sound');
    if (unvisited) sound.setAttribute('time-only','2');
    if (restriction==='local') sound.setAttribute('pizzicato','yes');
    else {
      const patch = (sound: typeof note, elevation:string) => {
        const instrument=appendElement(sound,'midi-instrument'); instrument.setAttribute('id','Gallery-inst');
        appendElement(instrument,'midi-program','74'); appendElement(instrument,'elevation',elevation);
      };
      patch(sound,'30');
      if (restriction==='cleared') patch(appendElement(bar,'sound'),'0');
    }
  }
  owner.xml=serializeMusicXml(xml);
  const project=projectFromLeaf(owner,{currentSourceId:'source-winds'}), o=project.occurrences[0]!;
  Object.assign(o,{sourceStart:String(start),sourceEnd:String(start+2)});
  project.layouts=[{id:'winds',name:'Winds',partIds:[projectNotation(project).displayId(o.id,head.partId)!]}];
  return {project,head,work:{sourceId:o.sourceId}};
}

for (const [label,at,fine,unvisited,reject] of [
  ['before the window end',1,false,false,true],
  ['at the excluded end',2,false,false,false],
  ['after the window',3,false,false,false],
  ['on a skipped visit',1,false,true,false],
  ['beyond Fine',2,true,false,false],
] as const) test('a local instruction ' + label + ' retains its own playback position',async () => {
  const {project,head,work}=await compatibleControlProject(at,'local',0,fine,unvisited), editor=await createScoreOwnerEditor(project);
  const reference=await compatibleControlProject(at,'none',0,fine), clean=await createScoreOwnerEditor(reference.project);
  const offset=fine?'1/2':'1';
  const expected=(await clean.apply([copyToFl(reference.head,offset)],reference.project.revision,reference.work)).document;
  const expectedWinds=await exportScoreMidi(expected,{layoutId:'winds'});
  const before=editor.snapshot(), oldWinds=await exportScoreMidi(before,{layoutId:'winds'});
  const edit=() => editor.apply([copyToFl(head,offset)],before.revision,work);
  if (reject) {
    await assert.rejects(edit,/pizzicato/); assert.deepEqual(editor.snapshot(),before);
    assert.deepEqual(await exportScoreMidi(editor.snapshot(),{layoutId:'winds'}),oldWinds);
    assert.equal(editor.canUndo,false); assert.equal(editor.canRedo,false);
  } else {
    const actual=(await edit()).document;
    assert.deepEqual(await exportScoreMidi(actual,{layoutId:'winds'}),expectedWinds);
    assert.deepEqual(await exportScoreMidi(await editor.undo(actual.revision),{layoutId:'winds'}),oldWinds);
    assert.deepEqual(await exportScoreMidi(await editor.redo(actual.revision+1),{layoutId:'winds'}),expectedWinds);
  }
});

for (const cleared of [false,true]) test('the window restores the program from the ' + (cleared ? 'corrected' : 'limited') + ' instrument state',async () => {
  const {project,head,work}=await compatibleControlProject(1,cleared?'cleared':'patch',2);
  const editor=await createScoreOwnerEditor(project), before=editor.snapshot();
  const bytes=await exportScoreMidi(before,{layoutId:'winds'}), edit=()=>editor.apply([copyToFl(head,'3')],before.revision,work);
  if (!cleared) {
    await assert.rejects(edit,/spatial elevation/);
    assert.deepEqual(editor.snapshot(),before); assert.deepEqual(await exportScoreMidi(editor.snapshot(),{layoutId:'winds'}),bytes);
  } else {
    const accepted=(await edit()).document;
    const events=await channelEvents(accepted,'winds');
    assert.ok(events.some(e => e[0]===1 && e[2]===1 && e[3]==='noteOn' && e[4]===60));
    assert.deepEqual(await exportScoreMidi(await editor.undo(accepted.revision),{layoutId:'winds'}),bytes);
  }
});

test('spelling out the sole instrument retains the default source destination in the same part',async () => {
  const {document,head,twin}=await transferScore(), owner=document, xml=parseMusicXml(owner.xml);
  const part=child(child(xml.documentElement!,'part-list')!,'score-part')!;
  for (const field of childElements(part)) if (field.getAttribute('id')==='Fl') part.removeChild(field);
  for (const n of [head,twin]) {
    const note=xml.getElementById(n.id)!;
    note.removeChild(child(note,'instrument')!);
  }
  owner.xml=serializeMusicXml(xml); owner.layouts=[{id:'winds',name:'Winds',partIds:[head.partId]}];
  const editor=await createScoreEditor(owner), before=editor.snapshot(), winds=await exportScoreMidi(before,{layoutId:'winds'});
  const next=(await editor.apply([transfer(head,'move',head.partId,'1','Cl'),transfer(twin,'move',head.partId,'1/16')],owner.revision)).document;
  assert.equal(inspectScoreDocument(next).notes.find(n=>n.id===head.id)!.instrumentId,'Cl');
  assert.equal((await channelEvents(next)).filter(e => e[3]==='noteOn' && e[4]===60 && e[2]===0).length,2);
  await assert.rejects(() => exportScoreMidi(next,{layoutId:'winds'}),/collapses a positive note duration/);
  assert.deepEqual(await exportScoreMidi(await editor.undo(next.revision),{layoutId:'winds'}),winds);
});

test('a later unrepresentable instrument patch leaves earlier notes and the initial program available',async () => {
  const {project,head,work}=await compatibleControlProject(3,'patch'), editor=await createScoreOwnerEditor(project);
  const before=editor.snapshot(), initial=await exportScoreMidi(before,{layoutId:'winds'});
  const result=(await editor.apply([copyToFl(head,'1')],before.revision,work)).document;
  assert.ok((await channelEvents(result,'winds')).some(e=>e[0]===1 && e[2]===1 && e[3]==='noteOn' && e[4]===60));
  await assert.rejects(() => exportScoreMidi(result),/spatial elevation/);
  assert.deepEqual(await exportScoreMidi(await editor.undo(result.revision),{layoutId:'winds'}),initial);
});

for (const [label,first,second,repeatProgram,allowed] of [
  ['valid throughout',0,undefined,false,true],
  ['limited throughout',30,undefined,false,false],
  ['cleared without resending the program',30,0,false,true],
  ['cleared with an explicit program',30,0,true,true],
  ['limited after the last program',0,30,false,false],
] as const) test('window restores the same MIDI program with its effective instrument state: '+label,async () => {
  const {project,head,work}=await compatibleControlProject(1,'none');
  Object.assign(project.occurrences[0]!,{sourceStart:'5/2',sourceEnd:'4'});
  const source=project.sources[0]!.document, xml=parseMusicXml(source.xml);
  const bar=xml.getElementById('Gallery-g')!.parentNode as ReturnType<typeof appendElement>;
  const patch=(value:number,program:boolean) => {
    const item=appendElement(appendElement(bar,'sound'),'midi-instrument');
    item.setAttribute('id','Gallery-inst');
    if (program) appendElement(item,'midi-program','74');
    appendElement(item,'elevation',String(value));
  };
  patch(first,true);
  if (second!==undefined) {
    appendElement(appendElement(bar,'forward'),'duration','1');
    patch(second,repeatProgram);
  }
  source.xml=serializeMusicXml(xml);
  const editor=await createScoreOwnerEditor(project), before=editor.snapshot(), winds=await exportScoreMidi(before,{layoutId:'winds'});
  const edit=()=>editor.apply([copyToFl(head,'3')],before.revision,work);
  if (!allowed) {
    await assert.rejects(edit,/spatial elevation/);
    assert.deepEqual(editor.snapshot(),before); assert.equal(editor.canUndo,false); assert.equal(editor.canRedo,false);
    assert.deepEqual(await exportScoreMidi(editor.snapshot(),{layoutId:'winds'}),winds);
    return;
  }
  const next=(await edit()).document, file=await exportScoreMidi(next,{layoutId:'winds'});
  const reference=await compatibleControlProject(1,'none');
  Object.assign(reference.project.occurrences[0]!,{sourceStart:'5/2',sourceEnd:'4'});
  const clean=await createScoreOwnerEditor(reference.project);
  const expected=(await clean.apply([copyToFl(reference.head,'3')],0,reference.work)).document;
  assert.deepEqual(file,await exportScoreMidi(expected,{layoutId:'winds'}));
  assert.deepEqual((await channelEvents(next,'winds')).filter(e=>e[3]==='noteOn' || e[3]==='noteOff'),
    [[0.5,0,1,'noteOn',60,83],[1.5,0,1,'noteOff',60,29]]);
  assert.deepEqual(await exportScoreMidi(await editor.undo(next.revision),{layoutId:'winds'}),winds);
  assert.deepEqual(await exportScoreMidi(await editor.redo(next.revision+1),{layoutId:'winds'}),file);
});

for (const pass of [1,2]) test('a restored controller uses the field clear from the actual repeat pass '+pass,async () => {
  const {project,head,work}=await compatibleControlProject(1,'none');
  const o=project.occurrences[0]!;
  Object.assign(o,{sourceStart:'13/2',sourceEnd:'8'});
  const source=project.sources[0]!.document, xml=parseMusicXml(source.xml);
  const bar=xml.getElementById('Gallery-g')!.parentNode as ReturnType<typeof appendElement>;
  const item=(sound: typeof bar) => {
    const value=appendElement(sound,'midi-instrument');
    value.setAttribute('id','Gallery-inst');
    return value;
  };
  const active=item(appendElement(bar,'sound'));
  appendElement(active,'volume','78.74'); appendElement(active,'elevation','30');
  appendElement(appendElement(bar,'forward'),'duration','1');
  const clear=appendElement(bar,'sound'); clear.setAttribute('time-only',String(pass));
  appendElement(item(clear),'elevation','0');
  appendElement(appendElement(bar,'forward'),'duration','2');
  const right=appendElement(bar,'barline'); right.setAttribute('location','right');
  appendElement(right,'repeat').setAttribute('direction','backward');
  source.xml=serializeMusicXml(xml);
  const editor=await createScoreOwnerEditor(project), before=editor.snapshot();
  const apply=()=>editor.apply([copyToFl(head,'3')],before.revision,work);
  const original=await exportScoreMidi(before,{layoutId:'winds'});
  if (pass===1) {
    await assert.rejects(apply,/spatial elevation/);
    assert.deepEqual(editor.snapshot(),before); assert.equal(editor.canUndo,false);
  } else {
    const next=(await apply()).document;
    assert.deepEqual((await channelEvents(next,'winds')).filter(e=>e[3]==='noteOn' || e[3]==='noteOff'),
      [[0.5,0,1,'noteOn',60,83],[1.5,0,1,'noteOff',60,29]]);
    assert.deepEqual(await exportScoreMidi(await editor.undo(next.revision),{layoutId:'winds'}),original);
  }
});

for (const [label,away,limited,returnToShared,allowed] of [
  ['shared address is valid',false,false,false,true],
  ['shared address is limited',false,true,false,false],
  ['other address is valid',true,false,false,true],
  ['other address is limited',true,true,false,true],
  ['limited instrument returns to the shared address',true,true,true,false],
  ['limited instrument returns with a channel change alone',true,true,'channel',false],
] as const) test('the restored program keeps its physical destination when '+label,async () => {
  const {project,head,work}=await compatibleControlProject(1,'none');
  const o=project.occurrences[0]!;
  Object.assign(o,{sourceStart:'5/2',sourceEnd:'4'});
  const source=project.sources[0]!.document, xml=parseMusicXml(source.xml);
  const bar=xml.getElementById('Gallery-g')!.parentNode as ReturnType<typeof appendElement>;
  const patch=(fields:Record<string,string>) => {
    const item=appendElement(appendElement(bar,'sound'),'midi-instrument'); item.setAttribute('id','Gallery-inst');
    for (const [field,value] of Object.entries(fields)) appendElement(item,field,value);
  };
  patch({'midi-program':'74'});
  appendElement(appendElement(bar,'forward'),'duration','1');
  patch({'midi-channel':away?'7':'2','midi-program':away && returnToShared!=='channel'?'39':'74'});
  patch({elevation:limited?'30':'0'});
  if (returnToShared) patch(returnToShared==='channel' ? {'midi-channel':'2'} : {'midi-channel':'2','midi-program':'74'});
  source.xml=serializeMusicXml(xml);
  const reference=cloneJsonValue(project);
  reference.sources[0]!.document.xml=source.xml.replace('<elevation>30</elevation>','<elevation>0</elevation>');
  const baseline=await createScoreOwnerEditor(reference);
  const ordinary=(await baseline.apply([copyToFl(head,'3')],0,work)).document;
  const solo=await exportScoreMidi(ordinary,{layoutId:'winds'});
  assert.ok((await channelEvents(ordinary)).some(e=>e[0]===0 && e[1]===0 && e[2]===1 && e[3]==='programChange' && e[4]===73));
  const editor=await createScoreOwnerEditor(project), before=editor.snapshot(), original=await exportScoreMidi(before,{layoutId:'winds'});
  const edit=()=>editor.apply([copyToFl(head,'3')],0,work);
  if (allowed) {
    const next=(await edit()).document;
    assert.deepEqual(await exportScoreMidi(next,{layoutId:'winds'}),solo);
    assert.deepEqual(await exportScoreMidi(await editor.undo(next.revision),{layoutId:'winds'}),original);
    assert.deepEqual(await exportScoreMidi(await editor.redo(next.revision+1),{layoutId:'winds'}),solo);
  } else {
    await assert.rejects(edit,/spatial elevation/);
    assert.deepEqual(editor.snapshot(),before); assert.equal(editor.canRedo,false); assert.equal(editor.canUndo,false);
    assert.deepEqual(await exportScoreMidi(editor.snapshot(),{layoutId:'winds'}),original);
  }
});

for (const [label,returnTick,allowed,grace] of [
  ['still on its second device',undefined,true,false],
  ['back on the shared device before entry',9,false,false],
  ['switching device at the first window tick',10,true,false],
  ['inside a grace-shifted window before the return port prefix',12,true,true],
] as const) test('a fixed SMF control restores its own port when the source is '+label,async () => {
  const {project,head,work}=await compatibleControlProject(1,'none'), o=project.occurrences[0]!;
  Object.assign(o,{sourceStart:grace?'7/2':'5/2',sourceEnd:grace?'5':'4'});
  const source=project.sources[0]!.document, xml=parseMusicXml(source.xml);
  const bar=xml.getElementById('Gallery-g')!.parentNode as ReturnType<typeof appendElement>;
  if (grace) {
    const graceNote=appendElement(bar,'note'); graceNote.setAttribute('id','gallery-grace');
    appendElement(graceNote,'grace').setAttribute('make-time','1');
    const pitch=appendElement(graceNote,'pitch'); appendElement(pitch,'step','F'); appendElement(pitch,'octave','4');
    appendElement(graceNote,'instrument').setAttribute('id','Gallery-inst'); appendElement(graceNote,'voice','1'); appendElement(graceNote,'type','eighth');
    bar.insertBefore(graceNote,xml.getElementById('Gallery-g')!);
  }
  const control=() => {
    const item=appendElement(appendElement(bar,'sound'),'midi-instrument');
    item.setAttribute('id','Gallery-inst'); return item;
  };
  appendElement(control(),'midi-program','74');
  appendElement(appendElement(bar,'forward'),'duration','1');
  appendElement(control(),'elevation','30');
  source.xml=serializeMusicXml(xml);
  await bindGalleryRecording(source,midiBytes({division:4,tracks:[[
    ...meta(0,0x21,[0]),...event(0,0x91,67,90),...event(4,0x81,67,30),...meta(2,0x21,[6]),
    ...(returnTick===undefined ? [] : meta(returnTick-6,0x21,[0])),...endTrack(16-(returnTick??6)),
  ]]}));
  const healthy=cloneJsonValue(project);
  healthy.sources[0]!.document.xml=source.xml.replace('<elevation>30</elevation>','<elevation>0</elevation>');
  const reference=await createScoreOwnerEditor(healthy), expected=(await reference.apply([copyToFl(head,'3')],0,work)).document;
  assert.ok((await channelEvents(expected)).some(e=>e[0]===0 && e[1]===0 && e[2]===1 && e[3]==='programChange' && e[4]===73));
  const editor=await createScoreOwnerEditor(project), before=editor.snapshot(), bytes=await exportScoreMidi(before,{layoutId:'winds'});
  const apply=()=>editor.apply([copyToFl(head,'3')],0,work);
  if (allowed) {
    const next=(await apply()).document;
    const winds=await exportScoreMidi(next,{layoutId:'winds'});
    assert.deepEqual(winds,await exportScoreMidi(expected,{layoutId:'winds'}));
    assert.deepEqual(await exportScoreMidi(await editor.undo(next.revision),{layoutId:'winds'}),bytes);
    assert.deepEqual(await exportScoreMidi(await editor.redo(next.revision+1),{layoutId:'winds'}),winds);
  } else {
    await assert.rejects(apply,/spatial elevation/);
    assert.deepEqual(editor.snapshot(),before); assert.equal(editor.canUndo,false); assert.equal(editor.canRedo,false);
    assert.deepEqual(await exportScoreMidi(before,{layoutId:'winds'}),bytes);
  }
});

for (const moves of [false,true]) test('a restored automatic Clip control '+(moves?'leaves':'keeps')+' its allocated physical channel',async () => {
  const {project,head,work}=await compatibleControlProject(1,'none'), o=project.occurrences[0]!;
  Object.assign(o,{sourceStart:'5/2',sourceEnd:'4'});
  const source=project.sources[0]!.document, xml=parseMusicXml(source.xml);
  for (const part of childElements(child(xml.documentElement!,'part-list')!,'score-part')) {
    for (const route of childElements(part,'midi-instrument')) if (route.getAttribute('id')==='Fl' || route.getAttribute('id')==='Gallery-inst')
      route.removeChild(child(route,'midi-channel')!);
  }
  const added=(await importClipScore([{pitch:67,startTime:0,duration:1,velocity:90,releaseVelocity:32}],
    {title:'Gallery',sourceEndBeat:4,grid:'1/16'})).document.groups[0]!;
  const shared=source.groups.find(g=>g.kind==='clip')!;
  assert.ok(added.kind==='clip' && shared.kind==='clip');
  shared.sources.push({...added.sources[0]!,id:'gallery-fixed'});
  shared.endpointResiduals.push({...added.endpointResiduals[0]!,sourceId:'gallery-fixed'});
  source.bindings.push({noteId:'Gallery-g',source:{groupId:shared.id,sourceId:'gallery-fixed'}});
  source.defaults.push({partId:'Gallery',groupId:shared.id});
  const bar=xml.getElementById('Gallery-g')!.parentNode as ReturnType<typeof appendElement>;
  const patch=() => {
    const item=appendElement(appendElement(bar,'sound'),'midi-instrument');
    item.setAttribute('id','Gallery-inst'); return item;
  };
  appendElement(patch(),'midi-program','74');
  appendElement(appendElement(bar,'forward'),'duration','1');
  if (moves) appendElement(patch(),'midi-channel','7');
  appendElement(patch(),'elevation','30');
  source.xml=serializeMusicXml(xml);
  const ref=cloneJsonValue(project);
  ref.sources[0]!.document.xml=source.xml.replace('<elevation>30</elevation>','<elevation>0</elevation>');
  const clean=await createScoreOwnerEditor(ref), expected=(await clean.apply([copyToFl(head,'3')],0,work)).document;
  const channel=(await channelEvents(expected)).find(e=>e[3]==='noteOn' && e[4]===60)![2];
  assert.ok((await channelEvents(expected)).some(e=>e[0]===0 && e[2]===channel && e[3]==='programChange' && e[4]===73));
  const editor=await createScoreOwnerEditor(project),before=editor.snapshot(), apply=()=>editor.apply([copyToFl(head,'3')],0,work);
  if (!moves) {
    await assert.rejects(apply,/spatial elevation/); assert.deepEqual(editor.snapshot(),before);
  } else {
    const next=(await apply()).document;
    assert.deepEqual(await exportScoreMidi(next,{layoutId:'winds'}),await exportScoreMidi(expected,{layoutId:'winds'}));
    assert.deepEqual(await editor.undo(next.revision),{...before,revision:next.revision+1});
  }
});

interface GalleryPortCase {
  name: string;
  fields?: Record<string,string>;
  pedal?: boolean;
  port?: number;
  start?: '0' | '5/2';
  elevation?: number;
  program?: number;
  send?: ['programChange',number] | ['controller',number,number];
  rejection?: RegExp;
}

const galleryPortCases: GalleryPortCase[] = [
  {name:'only the port prefix'},
  {name:'the instrument name',fields:{'midi-name':'Gallery'}},
  {name:'an empty instrument patch',fields:{}},
  {name:'a program on two active window tracks',fields:{'midi-program':'1'},send:['programChange',0],rejection:/share channel state at the window entry/},
  {name:'the instrument name with a valid state',fields:{'midi-name':'Gallery'},elevation:0},
  {name:'the instrument name on the original device',fields:{'midi-name':'Gallery'},port:6},
  {name:'the instrument name in the full window',fields:{'midi-name':'Gallery'},start:'0'},
  {name:'an explicit program in the full window',fields:{'midi-program':'1'},start:'0',send:['programChange',0],rejection:/spatial elevation/},
  {name:'a percussion key without an attack',fields:{'midi-unpitched':'68'}},
  {name:'a volume CC with the previous limitation',fields:{volume:'78.74'},start:'0',send:['controller',7,100],rejection:/spatial elevation/},
  {name:'a pedal CC with the previous limitation',pedal:true,start:'0',send:['controller',64,0],rejection:/spatial elevation/},
  {name:'a pedal CC on the original device',pedal:true,port:6,start:'0',send:['controller',64,0]},
  {name:'a new spatial limitation without a channel message',elevation:0,fields:{elevation:'30'},rejection:/spatial elevation/},
  {name:'a repeated spatial write on the new device',fields:{elevation:'30'},rejection:/spatial elevation/},
  {name:'a cleared spatial limitation',fields:{elevation:'0'}},
  {name:'a volume CC from the corrected instrument',fields:{elevation:'0',volume:'78.74'},start:'0',send:['controller',7,100]},
  {name:'a channel declaration that sends the current program',fields:{'midi-channel':'2'},start:'0',send:['programChange',0],rejection:/spatial elevation/},
  {name:'the name of an instrument with a different program',program:39,fields:{'midi-name':'Gallery'},elevation:0},
  {name:'a different program sent on the shared address',program:39,fields:{'midi-program':'39'},elevation:0,
    start:'0',send:['programChange',38],rejection:/conflicting shared MIDI channel state/},
];

for (const scenario of galleryPortCases) test('a fixed SMF port prefix followed by '+scenario.name,async () => {
  const {project,head,work} = await compatibleControlProject(1,'none');
  const start = scenario.start ?? '5/2', port = scenario.port ?? 0;
  const program = scenario.program ?? 1;
  Object.assign(project.occurrences[0]!,{sourceStart:start,sourceEnd:'4'});
  const source = project.sources[0]!.document, xml = parseMusicXml(source.xml);
  const bar = xml.getElementById('Gallery-g')!.parentNode as ReturnType<typeof appendElement>;
  for (const route of Array.from(xml.getElementsByTagName('midi-instrument'))) {
    if (route.getAttribute('id') === 'Fl') child(route,'midi-program')!.textContent = '1';
    if (route.getAttribute('id') === 'Gallery-inst') child(route,'midi-program')!.textContent = String(program);
  }
  const patch = (fields: Record<string,string>) => {
    const item = appendElement(appendElement(bar,'sound'),'midi-instrument');
    item.setAttribute('id','Gallery-inst');
    for (const [name,value] of Object.entries(fields)) appendElement(item,name,value);
  };
  patch({'midi-program':String(program)});
  appendElement(appendElement(bar,'forward'),'duration','1');
  patch({elevation:String(scenario.elevation ?? 30)});
  appendElement(appendElement(bar,'forward'),'duration','1');
  if (scenario.fields) patch(scenario.fields);
  if (scenario.pedal) appendElement(bar,'sound').setAttribute('damper-pedal','no');
  source.xml = serializeMusicXml(xml);
  await bindGalleryRecording(source,midiBytes({division:4,tracks:[[
    ...meta(0,0x21,[6]),...event(0,0x91,67,90),...event(4,0x81,67,30),...meta(8,0x21,[port]),...endTrack(4),
  ]]}));

  const healthy = cloneJsonValue(project), native = healthy.sources[0]!.document;
  native.xml = native.xml.replaceAll('<elevation>30</elevation>','<elevation>0</elevation>');
  const gallery = {...native,layouts:[{id:'gallery',name:'Gallery',partIds:['Gallery']}]};
  const beforeSwitch: ChannelEvent[] = [[0,6,1,'programChange',program-1],[0,6,1,'noteOn',67,90],
    [1,6,1,'noteOff',67,30],[1,6,1,'programChange',program-1]];
  assert.deepEqual(await channelEvents(gallery,'gallery'),
    scenario.send ? [...beforeSwitch,[3,port,1,...scenario.send]] : beforeSwitch);

  const editor = await createScoreOwnerEditor(project), before = editor.snapshot();
  const winds = await exportScoreMidi(before,{layoutId:'winds'});
  const apply = () => editor.apply([copyToFl(head,'3')],before.revision,work);
  if (scenario.rejection) {
    await assert.rejects(apply,scenario.rejection);
    assert.deepEqual(editor.snapshot(),before);
    assert.equal(editor.canUndo,false); assert.equal(editor.canRedo,false);
    assert.deepEqual(await exportScoreMidi(editor.snapshot(),{layoutId:'winds'}),winds);
  } else {
    const reference = await createScoreOwnerEditor(healthy);
    const expected = (await reference.apply([copyToFl(head,'3')],before.revision,work)).document;
    const next = (await apply()).document, bytes = await exportScoreMidi(next,{layoutId:'winds'});
    assert.equal(next.revision,before.revision+1);
    assert.deepEqual(bytes,await exportScoreMidi(expected,{layoutId:'winds'}));
    const attack = 3 - (start === '0' ? 0 : 2.5);
    assert.deepEqual((await channelEvents(next,'winds')).filter(e=>e[2]===1 && (e[3]==='noteOn' || e[3]==='noteOff')),
      [[attack,0,1,'noteOn',60,83],[attack+1,0,1,'noteOff',60,29]]);
    assert.deepEqual(await exportScoreMidi(await editor.undo(next.revision),{layoutId:'winds'}),winds);
    assert.deepEqual(await exportScoreMidi(await editor.redo(next.revision+1),{layoutId:'winds'}),bytes);
  }
});

for (const clear of [true,false]) test('a recorded attack inherits its program with the '+(clear?'cleared':'active')+' instrument state',async () => {
  const {project,head,work} = await compatibleControlProject(1,'none');
  Object.assign(project.occurrences[0]!,{sourceStart:'0',sourceEnd:'4'});
  const source = project.sources[0]!.document, xml = parseMusicXml(source.xml);
  const first = xml.getElementById('Gallery-g')!, bar = first.parentNode as typeof first;
  for (const route of Array.from(xml.getElementsByTagName('midi-instrument')))
    if (route.getAttribute('id') === 'Gallery-inst' || route.getAttribute('id') === 'Fl') child(route,'midi-program')!.textContent = '1';
  const change = () => {
    const patch = appendElement(appendElement(bar,'sound'),'midi-instrument');
    patch.setAttribute('id','Gallery-inst');
    return patch;
  };
  const initial = change();
  appendElement(initial,'midi-program','1'); appendElement(initial,'elevation','30');
  appendElement(appendElement(bar,'forward'),'duration','1');
  if (clear) appendElement(change(),'elevation','0');
  appendElement(appendElement(bar,'forward'),'duration','1');
  const second = first.cloneNode(true) as typeof first;
  second.setAttribute('id','Gallery-return'); bar.appendChild(second);
  source.xml = serializeMusicXml(xml);
  await bindGalleryRecording(source,midiBytes({division:4,tracks:[[
    ...meta(0,0x21,[6]),...event(0,0x91,67,90),...event(4,0x81,67,30),
    ...meta(8,0x21,[0]),...event(0,0x91,67,82),...event(4,0x81,67,28),...endTrack(0),
  ]]}),['Gallery-g','Gallery-return']);
  const healthy = cloneJsonValue(project), native = healthy.sources[0]!.document;
  native.xml = native.xml.replace('<elevation>30</elevation>','<elevation>0</elevation>');
  const gallery = {...native,layouts:[{id:'gallery',name:'Gallery',partIds:['Gallery']}]};
  assert.deepEqual((await channelEvents(gallery,'gallery')).filter(e=>e[0]===3 && e[1]===0),
    [[3,0,1,'programChange',0],[3,0,1,'noteOn',67,82]]);
  const editor = await createScoreOwnerEditor(project), before = editor.snapshot();
  const winds = await exportScoreMidi(before,{layoutId:'winds'});
  const apply = () => editor.apply([copyToFl(head,'3')],before.revision,work);
  if (clear) {
    const reference = await createScoreOwnerEditor(healthy);
    const expected = (await reference.apply([copyToFl(head,'3')],before.revision,work)).document;
    const next = (await apply()).document, bytes = await exportScoreMidi(next,{layoutId:'winds'});
    assert.deepEqual(bytes,await exportScoreMidi(expected,{layoutId:'winds'}));
    assert.deepEqual(await exportScoreMidi(await editor.undo(next.revision),{layoutId:'winds'}),winds);
    assert.deepEqual(await exportScoreMidi(await editor.redo(next.revision+1),{layoutId:'winds'}),bytes);
  } else {
    await assert.rejects(apply,/spatial elevation/);
    assert.deepEqual(editor.snapshot(),before); assert.equal(editor.canUndo,false); assert.equal(editor.canRedo,false);
    assert.deepEqual(await exportScoreMidi(editor.snapshot(),{layoutId:'winds'}),winds);
  }
});
