import { writeMidi } from 'midi-file';
import { importClipScore } from '../../../src/score/clip-source.js';
import { createScoreOwnerEditor } from '../../../src/score/editor.js';
import { importMidiScore } from '../../../src/score/midi.js';
import { projectFromLeaf, type ScoreProjectV3 } from '../../../src/score/project.js';
import { snapshotScoreDocument } from '../../../src/score/snapshot.js';
import { appendElement, child, childElements, parseMusicXml, serializeMusicXml } from '../../../src/score/xml.js';
import type { Element } from '@xmldom/xmldom';

function drum(id: string, instrument: string, staff: number, edge: 'start' | 'stop', duration = 1) {
  return `<note id="${id}" dynamics="100"><unpitched><display-step>C</display-step><display-octave>4</display-octave></unpitched><duration>${duration}</duration><tie type="${edge}"/><instrument id="${instrument}"/><voice>1</voice><type>quarter</type><staff>${staff}</staff></note>`;
}

function instrument(id: string) {
  return `<score-instrument id="${id}"><instrument-name>${id}</instrument-name></score-instrument>`;
}

const midiInstrument = (id: string, explicitChannel: boolean) =>
  `<midi-instrument id="${id}">${explicitChannel ? '<midi-channel>10</midi-channel>' : ''}<midi-unpitched>39</midi-unpitched></midi-instrument>`;

async function capturedDrums(beats: 1 | 2) {
  const {document} = await importClipScore([{pitch:38, startTime:0, duration:2, velocity:74, muted:true, probability:0.2, releaseVelocity:41}],
    {title:'Kit', meter:{beats,beatType:4}, sourceEndBeat:2});
  const xml = parseMusicXml(document.xml), root = xml.documentElement!, part = child(root,'part')!;
  const declaration = child(child(root,'part-list')!, 'score-part')!;
  const add = (parent: Element, fragment: string) =>
    parent.appendChild(xml.importNode(parseMusicXml('<score-partwise>'+fragment+'</score-partwise>',true).documentElement!.firstChild!,true));
  add(declaration, instrument('A'));
  add(declaration, midiInstrument('A',true));
  const measures = childElements(part,'measure'), attributes = child(measures[0]!, 'attributes')!;
  child(attributes,'staves')!.textContent = '2';
  const divisions = Number(child(attributes,'divisions')!.textContent);
  for (const [i, measure] of measures.entries()) {
    const note = child(measure,'note')!;
    child(note,'voice')!.textContent = '2';
    child(note,'staff')!.textContent = '2';
    appendElement(appendElement(measure,'backup'),'duration',String(beats * divisions));
    if (i === 0) add(measure,drum('A0','A',1,'start',divisions));
    if (i === measures.length - 1) add(measure,drum('B1','A',1,'stop',divisions));
  }
  return snapshotScoreDocument({...document,xml:serializeMusicXml(xml)});
}

/** Two tied drum heads sound through an inherited MIDI channel or beside a recorded Clip. */
export async function recordedDrumTies(kind: 'inherited' | 'captured') {
  if (kind === 'captured') return capturedDrums(1);
  const bytes = Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480}, tracks:[[
    {type:'noteOn',channel:9,deltaTime:960,noteNumber:70,velocity:66},
    {type:'noteOff',channel:9,deltaTime:480,noteNumber:70,velocity:39},
    {type:'endOfTrack',deltaTime:0},
  ]]}));
  const {document} = await importMidiScore(bytes,{title:'Kit'}), id = document.bindings[0]!.noteId;
  const xml = `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Kit</part-name>
  ${instrument('A')}${instrument('B')}${midiInstrument('A',false)}${midiInstrument('B',false)}</score-part></part-list><part id="P1">
  <measure number="1"><attributes><divisions>1</divisions><time><beats>1</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>${drum('A0','A',1,'start')}</measure>
  <measure number="2">${drum('B1','B',2,'stop')}</measure>
  <measure number="3"><note id="${id}"><pitch><step>A</step><alter>1</alter><octave>4</octave></pitch><duration>1</duration><instrument id="A"/><voice>1</voice><type>quarter</type><staff>1</staff></note></measure>
  </part></score-partwise>`;
  return snapshotScoreDocument({...document,xml});
}

export async function meterCutDrumTies(): Promise<ScoreProjectV3> {
  const editor = await createScoreOwnerEditor(projectFromLeaf(await capturedDrums(2)));
  await editor.apply([{type:'set-project-meter', at:'0', groups:[{beats:1,beatType:4}]}],0);
  const part = child(parseMusicXml(editor.documentView().xml).documentElement!, 'part')!;
  const {document} = await editor.apply([{type:'set-layout',layout:{id:'kit',name:'Kit',partIds:[part.getAttribute('id')!]}}],1);
  if (document.version !== 3) throw new Error('Expected a score project.');
  return document;
}
