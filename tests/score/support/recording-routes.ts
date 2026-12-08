import assert from 'node:assert/strict';
import { parseMidi } from 'midi-file';
import { appendElement, child, childElements, parseMusicXml, serializeMusicXml } from '../../../src/score/xml.js';
import { appendOrderedNoteChild } from '../../../src/score/score-xml-structure.js';
import { importClipScore } from '../../../src/score/clip-source.js';
import { inspectScoreDocument } from '../../../src/score/document.js';
import { createScoreEditor } from '../../../src/score/editor.js';
import { exportScoreMidi } from '../../../src/score/midi-export.js';
import { parseMidiPerformance } from '../../../src/score/midi-performance.js';
import { importMidiScore } from '../../../src/score/midi.js';
import { type ScoreOwnerDocument } from '../../../src/score/project.js';
import type { ScoreDocument, ScoreEdit } from '../../../src/score/types.js';
import { endTrack, event, midiBytes } from '../../attachments/support/midi-test-helpers.js';

export function declaration(document: ScoreDocument, options: { port?: number; clChannel?: number; flChannel?: number; flProgram?: number } = {}) {
  const xml = parseMusicXml(document.xml);
  const part = childElements(child(xml.documentElement!, 'part-list')!, 'score-part')[0]!;
  for (const id of ['Cl','Fl']) {
    const instrument = appendElement(part, 'score-instrument'); instrument.setAttribute('id', id);
    appendElement(instrument,'instrument-name',id);
  }
  if (options.port) appendElement(part,'midi-device').setAttribute('port',String(options.port + 1));
  for (const [id, channel, program] of [['Cl',options.clChannel,72],['Fl',options.flChannel,options.flProgram ?? 74]] as const) {
    const route = appendElement(part,'midi-instrument'); route.setAttribute('id',id);
    if (channel !== undefined) appendElement(route,'midi-channel',String(channel));
    appendElement(route,'midi-program',String(program));
  }
  const notes = inspectScoreDocument(document).notes;
  const attack = xml.getElementById(notes.find(note => note.kind === 'pitched')!.id)!;
  appendOrderedNoteChild(attack,'instrument').setAttribute('id','Cl');
  return { xml, partId:part.getAttribute('id')!, notes };
}

export type ChannelEvent = [number, number, number, 'noteOn' | 'noteOff' | 'controller' | 'programChange', number, number?];

export async function channelEvents(doc: ScoreOwnerDocument, layoutId?: string) {
  const smf = parseMidi(await exportScoreMidi(doc,layoutId ? {layoutId} : {}));
  return smf.tracks.flatMap(track => {
    let beat=0, port=0;
    return track.flatMap<ChannelEvent>(event => {
      beat += event.deltaTime / smf.header.ticksPerBeat!;
      if (event.type === 'portPrefix') port = event.port;
      if (event.type === 'noteOn' || event.type === 'noteOff') return [[beat,port,event.channel,event.type,event.noteNumber,event.velocity]];
      if (event.type === 'controller') return [[beat,port,event.channel,event.type,event.controllerType,event.value]];
      if (event.type === 'programChange') return [[beat,port,event.channel,event.type,event.programNumber]];
      return [];
    });
  });
}

export function remapRecordedNote(attack: ReturnType<typeof inspectScoreDocument>['notes'][number], mode: 'copy' | 'move'):
  Extract<ScoreEdit, {type:'transform-events'}> {
  const from = {partId:attack.partId,voice:attack.voice,staff:attack.staff};
  return {type:'transform-events',mode,noteIds:[attack.id],anchorNoteId:attack.id,
    target:{partId:attack.partId,measureIndex:0,offset:'2'},lanes:[{from,to:{...from,instrumentId:'Fl'}}]};
}

export async function gridCapture(duration: number, clock: boolean, solo: boolean, spatial = false) {
  const {document} = await importClipScore([{pitch:60,startTime:0,duration,velocity:83,releaseVelocity:29}],
    {title:'Capture',sourceEndBeat:4,grid:'1/16'});
  const {xml,notes,partId} = declaration(document,{clChannel:1,flChannel:2});
  const part = appendElement(child(xml.documentElement!,'part-list')!, 'score-part');
  part.setAttribute('id','Q'); appendElement(part,'part-name','Clock');
  if (spatial) {
    const def = appendElement(part,'score-instrument'); def.setAttribute('id','Q-inst'); appendElement(def,'instrument-name','Clock');
    const instrument = appendElement(part,'midi-instrument'); instrument.setAttribute('id','Q-inst');
    appendElement(instrument,'midi-channel','7'); appendElement(instrument,'elevation','30');
  }
  const body = appendElement(xml.documentElement!,'part'); body.setAttribute('id','Q');
  const measure = appendElement(body,'measure'); measure.setAttribute('number','1');
  appendElement(appendElement(measure,'attributes'),'divisions','1');
  const rest = appendElement(measure,'note'); rest.setAttribute('id','q-rest'); appendElement(rest,'rest');
  appendElement(rest,'duration','4'); appendElement(rest,'voice','1'); appendElement(rest,'type','whole');
  const owner = document; owner.xml = serializeMusicXml(xml);
  if (clock) {
    const performance = parseMidiPerformance(midiBytes({division:18000,tracks:[[...event(1,0xb6,11,55),...endTrack(0)]]}));
    owner.groups.push({kind:'midi',id:'clock',performance,parts:[{partId:'Q',trackId:performance.tracks[0]!.id,channel:7}],endpointResiduals:[]});
  }
  if (solo) owner.layouts = [{name:'Winds',id:'winds',partIds:[partId]}];
  return {owner, head:notes.find(n => n.kind === 'pitched')!};
}
export function copyToFl(head: ReturnType<typeof inspectScoreDocument>['notes'][number], offset: string) {
  const move = remapRecordedNote(head,'copy');
  move.target = {partId:head.partId,measureIndex:0,offset}; move.lanes![0]!.to.voice='2';
  return move;
}

export function addIndependentPart(owner: ScoreDocument, id: string, channel: number, program: number, spatial = false) {
  const xml = parseMusicXml(owner.xml), part = appendElement(child(xml.documentElement!,'part-list')!,'score-part');
  part.setAttribute('id',id); appendElement(part,'part-name',id);
  const instrument = appendElement(part,'score-instrument'); instrument.setAttribute('id',id+'-inst'); appendElement(instrument,'instrument-name',id);
  const midi = appendElement(part,'midi-instrument'); midi.setAttribute('id',id+'-inst');
  appendElement(midi,'midi-channel',String(channel)); appendElement(midi,'midi-program',String(program));
  if (spatial) appendElement(midi,'elevation','30');
  const body = appendElement(xml.documentElement!,'part'); body.setAttribute('id',id);
  const measure = appendElement(body,'measure'); measure.setAttribute('number','1');
  appendElement(appendElement(measure,'attributes'),'divisions','1');
  const note = appendElement(measure,'note'); note.setAttribute('id',id+'-g');
  const pitch = appendElement(note,'pitch'); appendElement(pitch,'step','G'); appendElement(pitch,'octave','4');
  appendElement(note,'duration','4'); appendElement(note,'instrument').setAttribute('id',id+'-inst');
  appendElement(note,'voice','1'); appendElement(note,'type','whole');
  owner.xml = serializeMusicXml(xml);
}

export function transfer(head: ReturnType<typeof inspectScoreDocument>['notes'][number], mode: 'move' | 'copy', partId: string,
  offset: string, instrumentId?: string, visible = (id: string) => id): Extract<ScoreEdit,{type:'transform-events'}> {
  return {type:'transform-events',mode,noteIds:[visible(head.id)],anchorNoteId:visible(head.id),
    target:{partId:visible(partId),measureIndex:0,offset},lanes:[{
      from:{partId:visible(head.partId),staff:head.staff,voice:head.voice},
      to:{partId:visible(partId),staff:1,voice:'2',...(instrumentId ? {instrumentId:visible(instrumentId)} : {})},
    }]};
}

export async function transferScore() {
  const {owner,head} = await gridCapture(0.000028,true,false);
  addIndependentPart(owner,'Gallery',3,12);
  const seed = await createScoreEditor(owner);
  const document = (await seed.apply([transfer(head,'copy',head.partId,'1/2','Cl')],0)).document;
  const twin = inspectScoreDocument(document).notes.find(n => n.partId === head.partId && n.kind === 'pitched' && n.voice === '2')!;
  return {document,head,twin};
}

export async function bindGalleryRecording(source: ScoreDocument, bytes: Uint8Array, noteIds = ['Gallery-g'], partId = 'Gallery') {
  const captured = (await importMidiScore(bytes,{title:'Gallery recording',grid:'1/16'})).document;
  const group = captured.groups[0]!;
  assert.ok(group.kind === 'midi');
  source.groups.push({...group,id:partId.toLowerCase()+'-recording',parts:group.parts.map(part => ({...part,partId}))});
  source.defaults.push({partId,groupId:partId.toLowerCase()+'-recording'});
  for (const [index,noteId] of noteIds.entries())
    source.bindings.push({noteId,source:{groupId:partId.toLowerCase()+'-recording',sourceId:captured.bindings[index]!.source.sourceId}});
}
