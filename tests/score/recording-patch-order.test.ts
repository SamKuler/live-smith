import assert from 'node:assert/strict';
import test from 'node:test';
import { createHostAbortController } from '../../src/runtime/host.js';
import { MidiChannelState } from '../../src/score/midi-channel-state.js';
import type { PlaybackEvent } from '../../src/score/source-playback.js';
import { appendElement, child, parseMusicXml, serializeMusicXml } from '../../src/score/xml.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { importMidiScore } from '../../src/score/midi.js';
import { parseMidiPerformance } from '../../src/score/midi-performance.js';
import { projectFromLeaf } from '../../src/score/project.js';
import type { ScoreDocument } from '../../src/score/types.js';
import { endTrack, event, meta, midiBytes } from '../attachments/support/midi-test-helpers.js';
import { type ChannelEvent, channelEvents, gridCapture, copyToFl, addIndependentPart, bindGalleryRecording } from './support/recording-routes.js';

function bankedAttacks(events: ChannelEvent[]) {
  const states = new Map<string,{bankHigh:number; bankLow:number; active:number; program:number}>();
  const attacks: number[][] = [];
  for (const [beat,port,channel,kind,number,value] of events) {
    const key = port+':'+channel, state = states.get(key) ?? {bankHigh:0,bankLow:0,active:0,program:0};
    if (kind === 'controller' && number === 0) state.bankHigh = value!;
    if (kind === 'controller' && number === 32) state.bankLow = value!;
    const pending = state.bankHigh*128 + state.bankLow;
    if (kind === 'programChange') { state.active = pending; state.program = number; }
    if (kind === 'noteOn' && number === 67) attacks.push([beat,port,channel,number,value!,state.active,state.program,pending]);
    states.set(key,state);
  }
  return attacks;
}

interface BankedCaptureCase {
  label: string;
  changes: Record<string,string>[];
  startBank?: number;
  first?: Record<string,string> | null;
  sameDevice?: boolean;
  channel?: number;
  laterBank?: boolean;
  segno?: boolean;
  destinationBank?: number;
  omitDeclaredProgram?: boolean;
  active: number;
  program: number;
  pending: number;
}
const bankedCaptureCases: BankedCaptureCase[] = [
  {label:'one bank and program instruction',changes:[{'midi-bank':'129','midi-program':'40'}],active:128,program:39,pending:128},
  {label:'a repeated initial bank',first:{'midi-bank':'1','midi-program':'39'},changes:[{'midi-bank':'129','midi-program':'40'}],active:128,program:39,pending:128},
  {label:'the same device',sameDevice:true,changes:[{'midi-bank':'129','midi-program':'40'}],active:128,program:39,pending:128},
  {label:'a pending bank after the previous program',changes:[{'midi-bank':'129'}],active:0,program:38,pending:128},
  {label:'separate bank and program instructions',changes:[{'midi-bank':'129'},{'midi-program':'40'}],active:128,program:39,pending:128},
  {label:'a selected bank and a subsequent pending bank',laterBank:true,changes:[{'midi-bank':'130','midi-program':'40'},{'midi-bank':'259'}],active:129,program:39,pending:258},
  {label:'a program using its declared bank before a pending bank',startBank:131,changes:[{'midi-bank':'259'}],active:130,program:38,pending:258},
  {label:'a bank-only instruction after the initial declaration',startBank:131,first:null,changes:[{'midi-bank':'259'}],active:130,program:38,pending:258},
  {label:'bank selections with no program messages',startBank:131,first:null,omitDeclaredProgram:true,changes:[{'midi-bank':'259'}],active:0,program:0,pending:258},
  {label:'bank and program on a changed MIDI channel',channel:4,laterBank:true,changes:[{'midi-channel':'4','midi-bank':'130','midi-program':'40'},{'midi-bank':'259'}],active:129,program:39,pending:258},
  {label:'a Segno return after a pending bank selection',segno:true,laterBank:true,changes:[{'midi-bank':'130','midi-program':'40'},{'midi-bank':'259'}],active:129,program:39,pending:258},
  {label:'a destination with a newer pending recorded bank',destinationBank:385,changes:[{'midi-bank':'130','midi-program':'40'}],active:129,program:39,pending:385},
  {label:'a later bank on the same recorded device',sameDevice:true,destinationBank:385,changes:[{'midi-bank':'130','midi-program':'40'}],active:129,program:39,pending:385},
];

for (const scenario of bankedCaptureCases) test('a fixed recording restores its patch for '+scenario.label, async () => {
  const {owner,head} = await gridCapture(1,false,false);
  addIndependentPart(owner,'Gallery',7,39);
  const xml = parseMusicXml(owner.xml), note = xml.getElementById('Gallery-g')!, bar = note.parentNode as typeof note;
  const declaration = Array.from(xml.getElementsByTagName('midi-instrument')).find(n => n.getAttribute('id') === 'Gallery-inst')!;
  const bank = appendElement(declaration,'midi-bank',String(scenario.startBank ?? 1));
  declaration.insertBefore(bank,child(declaration,'midi-program')!);
  if (scenario.omitDeclaredProgram) declaration.removeChild(child(declaration,'midi-program')!);
  child(child(bar,'attributes')!,'divisions')!.textContent = '2';
  child(note,'duration')!.textContent = '2'; child(note,'type')!.textContent = 'quarter';
  const patch = (fields: Record<string,string>) => {
    const element = appendElement(appendElement(bar,'sound'),'midi-instrument');
    element.setAttribute('id','Gallery-inst');
    for (const [name,value] of Object.entries(fields)) appendElement(element,name,value);
  };
  if (scenario.first !== null) patch(scenario.first ?? {'midi-program':'39'});
  appendElement(appendElement(bar,'forward'),'duration','2');
  for (const [index,fields] of scenario.changes.entries()) {
    if (index && scenario.laterBank) appendElement(appendElement(bar,'forward'),'duration','1');
    patch(fields);
  }
  if (scenario.segno) appendElement(bar,'sound').setAttribute('segno','S');
  appendElement(appendElement(bar,'forward'),'duration',scenario.laterBank ? '1' : '2');
  const second = note.cloneNode(true) as typeof note;
  second.setAttribute('id','gallery-return'); bar.appendChild(second);
  if (scenario.segno) appendElement(bar,'sound').setAttribute('dalsegno','S');
  owner.xml = serializeMusicXml(xml);
  const port = scenario.sameDevice ? 6 : 8, channel = (scenario.channel ?? 7)-1;
  await bindGalleryRecording(owner,midiBytes({division:4,tracks:[[
    ...meta(0,0x21,[6]),...event(0,0x96,67,90),...event(4,0x86,67,30),
    ...meta(scenario.destinationBank === undefined ? 8 : 7,0x21,[port]),
    ...(scenario.destinationBank === undefined ? [] : [...event(0,0xb6,0,scenario.destinationBank >> 7),...event(0,0xb6,32,scenario.destinationBank & 127)]),
    ...event(scenario.destinationBank === undefined ? 0 : 1,0x96,67,82),...event(4,0x86,67,28),...endTrack(0),
  ]]}),['Gallery-g','gallery-return']);
  owner.layouts = [{id:'gallery',name:'Gallery',partIds:['Gallery']}];
  const editor = await createScoreOwnerEditor(owner), before = editor.snapshot();
  const firstBank = (scenario.startBank ?? 1)-1;
  const expected = [[0,6,6,67,90,scenario.omitDeclaredProgram ? 0 : firstBank,scenario.omitDeclaredProgram ? 0 : 38,firstBank],
    [3,port,channel,67,82,scenario.active,scenario.program,scenario.pending]];
  if (scenario.segno) expected.push([4.5,port,channel,67,82,scenario.active,scenario.program,scenario.pending]);
  const galleryEvents = await channelEvents(before,'gallery');
  assert.deepEqual(bankedAttacks(galleryEvents),expected);
  if (scenario.omitDeclaredProgram) assert.deepEqual(galleryEvents.filter(event => event[3] === 'programChange'),[]);
  const gallery = await exportScoreMidi(before,{layoutId:'gallery'});
  const next = (await editor.apply([copyToFl(head,'3')],before.revision)).document;
  assert.equal(next.revision,before.revision+1);
  assert.deepEqual(bankedAttacks(await channelEvents(next)),expected);
  assert.deepEqual(await exportScoreMidi(next,{layoutId:'gallery'}),gallery);
  assert.equal(next.version,2);
  const crop = projectFromLeaf(next,{currentSourceId:'capture'});
  Object.assign(crop.occurrences[0]!,{sourceStart:'7/2',sourceEnd:'4'});
  assert.deepEqual(bankedAttacks(await channelEvents(crop)),[[0,port,channel,67,82,scenario.active,scenario.program,scenario.pending]]);
  assert.deepEqual(await exportScoreMidi(await editor.undo(next.revision),{layoutId:'gallery'}),gallery);
  assert.deepEqual(await exportScoreMidi(await editor.redo(next.revision+1),{layoutId:'gallery'}),gallery);
});

async function returningRecording(owner: ScoreDocument, part: string, startTick: number,
  source: {port:number; bank?:number; program:number; pending:number; changeTick:number},
  controls: {before?: number[]; after?: number[]; tail?:number[]; otherTracks?: number[][]} = {}) {
  addIndependentPart(owner,part,7,source.program+1);
  const xml = parseMusicXml(owner.xml), first = xml.getElementById(part+'-g')!, bar = first.parentNode as typeof first;
  const midi = Array.from(xml.getElementsByTagName('midi-instrument')).find(n => n.getAttribute('id') === part+'-inst')!;
  if (source.bank !== undefined) midi.insertBefore(appendElement(midi,'midi-bank',String(source.bank+1)),child(midi,'midi-program')!);
  child(child(bar,'attributes')!,'divisions')!.textContent = '4';
  child(first,'duration')!.textContent = '4'; child(first,'type')!.textContent = 'quarter';
  appendElement(appendElement(bar,'forward'),'duration',String(source.changeTick-4));
  const change = appendElement(appendElement(bar,'sound'),'midi-instrument');
  change.setAttribute('id',part+'-inst'); appendElement(change,'midi-bank',String(source.pending+1));
  appendElement(change,'volume','50');
  appendElement(appendElement(bar,'forward'),'duration',String(startTick-source.changeTick));
  const second = first.cloneNode(true) as typeof first;
  second.setAttribute('id',part+'-return'); child(second,'duration')!.textContent = '1'; child(second,'type')!.textContent = '16th';
  bar.appendChild(second); owner.xml = serializeMusicXml(xml);
  const notes = [...meta(0,0x21,[source.port]),...event(0,0x96,67,90),...event(4,0x86,67,30),
    ...meta(startTick-4,0x21,[8]),...(controls.before ?? []),...event(0,0x96,67,82),...(controls.after ?? []),
    ...event(1,0x86,67,28),...(controls.tail ?? []),...endTrack(0)];
  await bindGalleryRecording(owner,midiBytes({format:1,division:4,tracks:[notes,...(controls.otherTracks ?? [])]}),
    [part+'-g',part+'-return'],part);
}
const gallerySource = {port:6, bank:130, program:38, pending:258, changeTick:8};
const balconySource = {port:9, bank:131, program:45, pending:387, changeTick:6};
const galleryLayout = {id:'gallery',name:'Gallery',partIds:['Gallery']};

function receiverAttacks(events: ChannelEvent[]) {
  return bankedAttacks(events.sort((a,b) => a[0]-b[0])).filter(point => point[1] === 8).map(point => point.slice(5));
}

for (const position of ['before','after'] as const) test('recorded Program '+position+' a simultaneous attack survives a window',async () => {
  const {owner,head} = await gridCapture(1,false,false);
  await returningRecording(owner,'Gallery',12,gallerySource,{[position]:event(0,0xc6,55)});
  owner.layouts = [galleryLayout];
  const editor = await createScoreOwnerEditor(owner);
  const next = (await editor.apply([copyToFl(head,'3')],editor.snapshot().revision)).document;
  const expected = position === 'before' ? [0,55,258] : [130,38,258];
  for (const layout of [undefined,'gallery']) {
    const events = await channelEvents(next,layout);
    assert.deepEqual(receiverAttacks(events),[expected]);
    const order = events.filter(point => point[0]===3 && point[1]===8 && ['noteOn','programChange'].includes(point[3]));
    assert.deepEqual(order.map(point => [point[3],point[4]]),position === 'before'
      ? [['programChange',55],['noteOn',67]] : [['programChange',38],['noteOn',67],['programChange',55]]);
  }
  assert.equal(next.version,2);
  const crop = projectFromLeaf(next,{currentSourceId:'recording'});
  Object.assign(crop.occurrences[0]!,{sourceStart:'25/8',sourceEnd:'13/4'});
  if (position === 'before') assert.deepEqual(receiverAttacks(await channelEvents(crop)),[expected]);
  else await assert.rejects(() => exportScoreMidi(crop),/program change while notes still sound/);
});

for (const order of ['Gallery first','Balcony first','recorded confirmation']) test('later attacks inherit earlier receiver sends with '+order,async () => {
  const {owner} = await gridCapture(1,false,false);
  await returningRecording(owner,'Gallery',12,gallerySource);
  const confirm = [...meta(0,0x21,[8]),...event(13,0xb6,0,1),...event(0,0xb6,32,2),...event(0,0xc6,38),
    ...event(0,0xb6,0,2),...event(0,0xb6,32,2),...endTrack(0)];
  await returningRecording(owner,'Balcony',14,balconySource,order==='recorded confirmation' ? {otherTracks:[confirm]} : {});
  if (order==='Balcony first') owner.groups.reverse();
  owner.layouts = [galleryLayout,{id:'balcony',name:'Balcony',partIds:['Balcony']},{id:'both',name:'Both',partIds:['Gallery','Balcony']}];
  for (const layout of [undefined,'both']) assert.deepEqual(receiverAttacks(await channelEvents(owner,layout)),[[130,38,258],[130,38,258]]);
  assert.deepEqual(receiverAttacks(await channelEvents(owner,'gallery')),[[130,38,258]]);
  assert.deepEqual(receiverAttacks(await channelEvents(owner,'balcony')),[order==='recorded confirmation' ? [130,38,258] : [131,45,387]]);
});

for (const remote of [8,9]) test('only selected sends on the receiver at port '+remote+' replace earlier source controls',async () => {
  const {owner} = await gridCapture(1,false,false);
  await returningRecording(owner,'Gallery',12,gallerySource);
  const performance = parseMidiPerformance(midiBytes({division:4,tracks:[[
    ...meta(0,0x21,[remote]),...event(11,0xc6,55),...event(0,0xb6,7,103),...endTrack(2)]]}));
  owner.groups.push({id:'controls',kind:'midi',performance,parts:[{partId:'Q',trackId:performance.tracks[0]!.id,channel:7}],endpointResiduals:[]});
  owner.layouts = [galleryLayout];
  for (const layout of [undefined,'gallery']) {
    const events = await channelEvents(owner,layout), included = !layout && remote===8;
    assert.deepEqual(receiverAttacks(events),[included ? [0,55,258] : [130,38,258]]);
    const volume = events.filter(e=>e[1]===8 && e[2]===6 && e[3]==='controller' && e[4]===7);
    assert.deepEqual(volume.map(e=>e[5]),[included ? 103 : 64]);
  }
});

for (const order of ['note track first','control track first']) test('independent simultaneous volume sends retain their owners with '+order,async () => {
  for (const volume of [64,103]) {
    const {owner} = await gridCapture(1,false,false);
    await returningRecording(owner,'Gallery',12,gallerySource);
    const performance = parseMidiPerformance(midiBytes({division:4,tracks:[[
      ...meta(0,0x21,[8]),...event(12,0xb6,7,volume),...endTrack(1)]]}));
    owner.groups.push({id:'controls',kind:'midi',performance,parts:[{partId:'Q',trackId:performance.tracks[0]!.id,channel:7}],endpointResiduals:[]});
    if (order==='control track first') owner.groups.reverse();
    owner.layouts = [galleryLayout];
    if (volume===103) await assert.rejects(() => exportScoreMidi(owner),/independent control state/);
    else assert.deepEqual(receiverAttacks(await channelEvents(owner)),[[130,38,258]]);
    assert.deepEqual(receiverAttacks(await channelEvents(owner,'gallery')),[[130,38,258]]);
  }
});

test('an allocated unison channel copies the recorded receiver sequence through a same-tick Program',async () => {
  const {owner} = await gridCapture(1,false,false);
  await returningRecording(owner,'Gallery',12,gallerySource,{after:event(0,0xc6,55)});
  const xml = parseMusicXml(owner.xml), recorded = xml.getElementById('Gallery-return')!;
  const unison = recorded.cloneNode(true) as typeof recorded;
  unison.setAttribute('id','written-unison');
  unison.insertBefore(appendElement(unison,'chord'),unison.firstChild); recorded.parentNode!.appendChild(unison);
  owner.xml = serializeMusicXml(xml);
  const events = await channelEvents(owner);
  const group = events.filter(event => event[0]===3 && event[1]===8);
  const channels = new Set(group.filter(event=>event[3]==='noteOn').map(event=>event[2]));
  assert.equal(channels.size,2); assert.ok(channels.has(6));
  for (const channel of channels) {
    assert.deepEqual(group.filter(e=>e[2]===channel && e[3]==='programChange').map(e=>e[4]),[38,55]);
  }
  assert.deepEqual(receiverAttacks(events.filter(e=>e[2]===6)),[[130,38,258]]);
});

function addControlTrack(owner: ScoreDocument, sends: number[]) {
  const performance = parseMidiPerformance(midiBytes({division:4,tracks:[[
    ...meta(0,0x21,[8]),...sends,...endTrack(2)]]}));
  owner.groups.push({id:'independent',kind:'midi',performance,parts:[{partId:'Q',trackId:performance.tracks[0]!.id,channel:7}],endpointResiduals:[]});
}

for (const [field,bank] of [[0,0],[32,128]] as const) for (const reverse of [false,true])
test('CC'+field+' on another track cannot change the inherited patch, reverse '+reverse, async () => {
  const {owner} = await gridCapture(1,false,false);
  await returningRecording(owner,'Gallery',12,{port:6,bank,program:38,pending:258,changeTick:8});
  addControlTrack(owner,event(12,0xb6,field,2));
  if (reverse) owner.groups.reverse();
  owner.layouts = [galleryLayout];
  await assert.rejects(exportScoreMidi(owner),/independent control state/);
  assert.deepEqual(receiverAttacks(await channelEvents(owner,'gallery')),[[bank,38,258]]);
  const control = owner.groups.find(group=>group.id==='independent')!;
  assert.ok(control.kind==='midi');
  const cc = control.performance.tracks[0]!.events.find(point=>point.kind==='channel')!;
  // Sending the same pending bank after the attack is unambiguous in either track order.
  cc.tick++;
  assert.deepEqual(receiverAttacks(await channelEvents(owner)),[[bank,38,258]]);
});

test('an original multi-track patch remains exportable when an independent note follows a definite reset', async () => {
  const controls = [...event(4,0xb0,0,2),...event(4,0xb0,0,0),...event(2,0xc0,0),...endTrack(6)];
  const melody = [...event(4,0xc0,38),...event(0,0x90,60,90),...event(2,0x80,60,30),...endTrack(10)];
  const {document} = await importMidiScore(midiBytes({format:1,division:4,tracks:[controls,melody]}),{title:'Winds',grid:'1/16'});
  const original = await channelEvents(document);
  addIndependentPart(document,'Gallery',1,1);
  const xml = parseMusicXml(document.xml), note = xml.getElementById('Gallery-g')!, bar = note.parentNode as typeof note;
  const route = Array.from(xml.getElementsByTagName('midi-instrument')).find(m=>m.getAttribute('id')==='Gallery-inst')!;
  route.removeChild(child(route,'midi-program')!);
  bar.removeChild(note);
  const offset = appendElement(appendElement(bar,'forward'),'duration','3');
  child(note,'duration')!.textContent = '1';
  child(note,'type')!.textContent = 'quarter';
  bar.appendChild(note);
  document.xml = serializeMusicXml(xml);
  const events = await channelEvents(document);
  assert.deepEqual(events.filter(e=>e[0]<3),original);
  assert.deepEqual(bankedAttacks(events.sort((a,b)=>a[0]-b[0])).map(e=>e.slice(5)),[[0,0,0]]);
  offset.textContent='2';
  document.xml = serializeMusicXml(xml);
  await assert.rejects(exportScoreMidi(document),/independent control state/);
});

test('a later Program cannot commit a bank made ambiguous by tick rounding on another track', async () => {
  const {owner} = await gridCapture(1,false,false);
  addIndependentPart(owner,'Gallery',7,1);
  const xml = parseMusicXml(owner.xml), note = xml.getElementById('Gallery-g')!;
  const bar = note.parentNode as typeof note, declaration = xml.getElementById('Gallery-inst')!.parentNode as typeof note;
  const port = appendElement(declaration,'midi-device');
  port.setAttribute('port','9');
  declaration.insertBefore(port,child(declaration,'midi-instrument')!);
  const division = 100000;
  child(child(bar,'attributes')!,'divisions')!.textContent = String(division);
  bar.removeChild(note);
  function changeAfter(duration: number, field: string, value: number) {
    appendElement(appendElement(bar,'forward'),'duration',String(duration));
    const patch = appendElement(appendElement(bar,'sound'),'midi-instrument');
    patch.setAttribute('id','Gallery-inst');
    appendElement(patch,field,String(value));
  }
  changeAfter(division+1,'midi-bank',129);
  changeAfter(division-1,'midi-program',39);
  child(note,'duration')!.textContent = String(division);
  child(note,'type')!.textContent = 'quarter';
  bar.appendChild(note);
  owner.xml = serializeMusicXml(xml);
  addControlTrack(owner,event(4,0xb6,0,2));
  await assert.rejects(exportScoreMidi(owner),/independent control state/);
  // One more Bank before the Program resolves either legal ordering of the rounded sends.
  const program = Array.from(bar.getElementsByTagName('midi-instrument')).at(-1)!;
  program.insertBefore(appendElement(program,'midi-bank','129'),program.firstChild);
  owner.xml = serializeMusicXml(xml);
  assert.deepEqual(receiverAttacks(await channelEvents(owner)),[[128,38,128]]);
});

for (const bank of [undefined,0]) test('restoring a Program with '+(bank===undefined?'implicit':'explicit')+' bank zero preserves newer destination selections',async () => {
  const {owner,head} = await gridCapture(1,false,false);
  const source = {port:6,program:38,pending:258,changeTick:8,...(bank===undefined ? {} : {bank})};
  await returningRecording(owner,'Gallery',12,source);
  addControlTrack(owner,[...event(11,0xb6,0,3),...event(0,0xb6,32,1)]);
  owner.layouts = [galleryLayout];
  const editor = await createScoreOwnerEditor(owner), before = editor.snapshot();
  const original = await exportScoreMidi(before);
  assert.deepEqual(receiverAttacks(await channelEvents(before)),[[0,38,385]]);
  const saved = (await editor.apply([copyToFl(head,'3')],before.revision)).document;
  assert.equal(saved.version,2);
  assert.deepEqual(receiverAttacks(await channelEvents(saved)),[[0,38,385]]);
  assert.deepEqual(receiverAttacks(await channelEvents(saved,'gallery')),[[0,38,258]]);
  const crop = projectFromLeaf(saved,{currentSourceId:'capture'});
  Object.assign(crop.occurrences[0]!,{sourceStart:'25/8',sourceEnd:'13/4'});
  assert.deepEqual(receiverAttacks(await channelEvents(crop)),[[0,38,385]]);
  const undo = await editor.undo(saved.revision), redo = await editor.redo(undo.revision);
  assert.deepEqual(await exportScoreMidi(undo),original);
  assert.deepEqual(await exportScoreMidi(redo),await exportScoreMidi(saved));
});

for (const reverse of [false,true]) test('an independent bank returns to its first value on the same beat, reverse '+reverse,async () => {
  const {owner} = await gridCapture(1,false,false);
  await returningRecording(owner,'Gallery',12,gallerySource);
  addControlTrack(owner,[...event(12,0xb6,0,1),...event(0,0xb6,0,2),...event(0,0xb6,0,1),...event(2,0xc6,55)]);
  if (reverse) owner.groups.reverse();
  owner.layouts=[galleryLayout];
  await assert.rejects(() => exportScoreMidi(owner),/independent control state/);
  assert.deepEqual(receiverAttacks(await channelEvents(owner,'gallery')),[[130,38,258]]);
});

test('cancellation interrupts physical receiver commits within a single dense beat',async t => {
  const {owner,head} = await gridCapture(1,false,false);
  const controllers = Array.from({length:4096},()=>event(0,0xb6,11,73)).flat();
  await returningRecording(owner,'Gallery',12,gallerySource,{tail:[...controllers,...event(1,0xb6,10,45)]});
  const editor = await createScoreOwnerEditor(owner), before = editor.snapshot(), bytes = await exportScoreMidi(before);
  const controller = createHostAbortController(), local = new Set<PlaybackEvent>();
  const original = MidiChannelState.prototype.write;
  let inherited = false, commits = 0, delivered = 0;
  const observation = t.mock.method(MidiChannelState.prototype,'write',function(this:MidiChannelState<PlaybackEvent>,
    event:Parameters<typeof original>[0], point:PlaybackEvent) {
    const value = original.call(this,event,point);
    if (point.beforeAttack && point.port===8) inherited=true;
    if (inherited && point.port===8 && event.kind==='channel' && event.status===0xb6 && event.data[0]===11 && event.data[1]===73) {
      if (local.has(point)) {
        if (++commits===1) queueMicrotask(()=>{delivered=commits; controller.abort();});
      } else local.add(point);
    }
    return value;
  });
  try {
    await assert.rejects(editor.apply([copyToFl(head,'3')],before.revision,{signal:controller.signal}),/abort|cancel/i);
  } finally { observation.mock.restore(); }
  assert.equal(local.size,4096); assert.ok(delivered>=1 && delivered<=256, 'commits before cancellation: '+delivered);
  assert.deepEqual(editor.snapshot(),before);
  assert.equal(editor.canUndo,false); assert.equal(editor.canRedo,false);
  assert.deepEqual(await exportScoreMidi(editor.snapshot()),bytes);
});
