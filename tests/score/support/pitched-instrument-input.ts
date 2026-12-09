import { importClipScore } from '../../../src/score/clip-source.js';
import { inspectScoreDocument } from '../../../src/score/document.js';
import { appendOrderedNoteChild } from '../../../src/score/score-xml-structure.js';
import { appendElement, child, childElements, parseMusicXml, serializeMusicXml } from '../../../src/score/xml.js';
import { parseMidi } from 'midi-file';
import { exportScoreMidi } from '../../../src/score/midi-export.js';
import type { ScoreOwnerDocument } from '../../../src/score/project.js';

export const routedPitchedXml = `<score-partwise version="4.0">
  <part-list>
    <score-part id="P"><part-name>Woodwinds</part-name>
      <score-instrument id="Cl"><instrument-name>Woodwind</instrument-name></score-instrument>
      <score-instrument id="Fl"><instrument-name>Woodwind</instrument-name></score-instrument>
      <midi-instrument id="Cl"><midi-channel>1</midi-channel><midi-program>72</midi-program></midi-instrument>
      <midi-instrument id="Fl"><midi-channel>2</midi-channel><midi-bank>130</midi-bank><midi-program>74</midi-program></midi-instrument>
    </score-part>
    <score-part id="Q"><part-name>Piano</part-name><score-instrument id="Keys"><instrument-name>Piano</instrument-name></score-instrument>
      <midi-instrument id="Keys"><midi-channel>4</midi-channel><midi-program>1</midi-program></midi-instrument>
    </score-part>
  </part-list>
  <part id="P">
    <measure number="1">
      <attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves>
        <clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>
      <note id="cl-one"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><instrument id="Cl"/><voice>1</voice><type>quarter</type><staff>1</staff></note>
      <note id="fl-chord"><chord/><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><instrument id="Fl"/><voice>1</voice><type>quarter</type><staff>1</staff></note>
      <direction id="fl-program"><direction-type><words>Flute program</words></direction-type><sound><midi-instrument id="Fl"><midi-program>75</midi-program></midi-instrument></sound></direction>
      <note id="gap"><rest/><duration>3</duration><voice>1</voice><type>half</type><dot/><staff>1</staff></note>
      <backup><duration>4</duration></backup>
      <note id="other-voice"><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration><instrument id="Fl"/><voice>2</voice><type>quarter</type><staff>1</staff></note>
      <note><rest/><duration>3</duration><voice>2</voice><type>half</type><dot/><staff>1</staff></note>
      <backup><duration>4</duration></backup>
      <note id="lower-gap"><rest measure="yes"/><duration>4</duration><voice>3</voice><staff>2</staff></note>
    </measure>
    <measure number="2">
      <note id="fl-two"><pitch><step>F</step><octave>4</octave></pitch><duration>1</duration><instrument id="Fl"/><voice>1</voice><type>quarter</type><staff>1</staff></note>
      <note><rest/><duration>3</duration><voice>1</voice><type>half</type><dot/><staff>1</staff></note>
      <backup><duration>4</duration></backup>
      <note id="cl-two"><pitch><step>A</step><octave>4</octave></pitch><duration>1</duration><instrument id="Cl"/><voice>2</voice><type>quarter</type><staff>1</staff></note>
      <note><rest/><duration>3</duration><voice>2</voice><type>half</type><dot/><staff>1</staff></note>
      <backup><duration>4</duration></backup>
      <note><rest measure="yes"/><duration>4</duration><voice>3</voice><staff>2</staff></note>
    </measure>
  </part>
  <part id="Q">
    <measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes><note id="piano-gap"><rest measure="yes"/><duration>4</duration><voice>1</voice></note></measure>
    <measure number="2"><note><rest measure="yes"/><duration>4</duration><voice>1</voice></note></measure>
  </part>
</score-partwise>`;

const tuning = ['E2','A2','D3','G3','B3','E4'].map((pitch, index) =>
    '<staff-tuning line="' + (index + 1) + '"><tuning-step>' + pitch[0] + '</tuning-step><tuning-octave>' + pitch[1] + '</tuning-octave></staff-tuning>');
const tab = '<clef number="2"><sign>TAB</sign><line>5</line></clef>' +
    '<staff-details number="2"><staff-lines>6</staff-lines>' + tuning.join('') + '</staff-details>';
export const routedTabXml = routedPitchedXml.replace('<clef number="2"><sign>F</sign><line>4</line></clef>', tab);

export async function routedPitchedMidi(document: ScoreOwnerDocument) {
  const midi = parseMidi(await exportScoreMidi(document)), ticks = midi.header.ticksPerBeat!;
  const notes: [number, number, number][] = [], stops: [number, number, number][] = [];
  const notesWithPorts: [number, number, number, number][] = [];
  const controls: [number, number, string, number][] = [];
  for (const track of midi.tracks) {
    let tick = 0, port = 0;
    for (const event of track) {
      tick += event.deltaTime;
      const beat = tick / ticks;
      if (event.type === 'portPrefix') port = event.port;
      if (event.type === 'noteOn') {
        notes.push([beat, event.channel, event.noteNumber]);
        notesWithPorts.push([beat, port, event.channel, event.noteNumber]);
      }
      if (event.type === 'noteOff') stops.push([beat, event.channel, event.noteNumber]);
      if (event.type === 'programChange') controls.push([beat, event.channel, 'program', event.programNumber]);
      if (event.type === 'controller' && (event.controllerType === 0 || event.controllerType === 32))
        controls.push([beat, event.channel, 'cc' + event.controllerType, event.value]);
    }
  }
  const byBeatAndChannel = (a: [number, number, ...unknown[]], b: [number, number, ...unknown[]]) => a[0] - b[0] || a[1] - b[1];
  return { notes: notes.sort(byBeatAndChannel), notesWithPorts: notesWithPorts.sort((a,b) => a[0]-b[0] || a[2]-b[2]), stops: stops.sort(byBeatAndChannel), controls: controls.sort(byBeatAndChannel) };
}

export async function routedClipPitchedScore(includeOboe = false) {
  const {document} = await importClipScore([{pitch:60,startTime:0,duration:1,velocity:83}],{title:'Clip',sourceEndBeat:4,grid:'1/16'});
  const xml = parseMusicXml(document.xml), part = childElements(child(xml.documentElement!,'part-list')!,'score-part')[0]!;
  const instruments = [['Cl',72],['Fl',74],...(includeOboe ? [['Ob',69] as const] : [])] as const;
  for (const [id] of instruments) {
    const definition = appendElement(part,'score-instrument'); definition.setAttribute('id',id); appendElement(definition,'instrument-name',id);
  }
  for (const [id,program] of instruments) {
    const midi = appendElement(part,'midi-instrument'); midi.setAttribute('id',id); appendElement(midi,'midi-program',String(program));
  }
  const recorded = inspectScoreDocument(document).notes.find(note=>note.kind==='pitched')!;
  const reference = appendOrderedNoteChild(xml.getElementById(recorded.id)!,'instrument'); reference.setAttribute('id','Cl');
  return {...document,xml:serializeMusicXml(xml)};
}
