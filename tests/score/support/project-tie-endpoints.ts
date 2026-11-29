import { importScoreDocument } from '../../../src/score/document.js';
import { createScoreOwnerEditor } from '../../../src/score/editor.js';
import { exportScoreOwnerXml, projectFromLeaf } from '../../../src/score/project.js';

export const projectTieReadbackXml = `<score-partwise version="4.0"><part-list>
<score-part id="P"><part-name>Clarinet</part-name><score-instrument id="clarinet"><instrument-name>Clarinet</instrument-name></score-instrument><midi-instrument id="clarinet"><midi-channel>1</midi-channel><midi-program>72</midi-program></midi-instrument></score-part>
<score-part id="Q"><part-name>Other</part-name><score-instrument id="other"><instrument-name>Other</instrument-name></score-instrument><midi-instrument id="other"><midi-channel>2</midi-channel><midi-program>1</midi-program></midi-instrument></score-part>
</part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef><transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes>
<note id="held"><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>half</type></note>
<note id="next"><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration><tie type="start"/><voice>1</voice><type>quarter</type><notations><tied id="native-start" type="start"/></notations></note>
<note id="last"><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration><tie type="stop"/><voice>1</voice><type>quarter</type><notations><tied id="native-stop" type="stop"/></notations></note>
</measure></part><part id="Q"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>F</sign><line>4</line></clef></attributes>
<note id="other-held"><pitch><step>C</step><octave>3</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type></note>
</measure></part></score-partwise>`;

/** A short cue staff shares its bar clock with a longer conductor staff. */
export function projectTieEndpoints(mode: 'both' | 'start' | 'stop' | 'neither' | 'mismatched') {
  const cue = (id: string, edge: 'start' | 'stop', marked: boolean) =>
    `<note id="${id}"><cue/><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration>${marked
      ? `<notations><tied id="native-${edge}" type="${edge}"${edge === 'stop' && mode === 'mismatched' ? ' number="2"' : ''}/></notations>` : ''}</note>`;
  const leaf = importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Solo</part-name></score-part><score-part id="Q"><part-name>Conductor</part-name></score-part></part-list>
    <part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes>${cue('a','start',mode !== 'stop' && mode !== 'neither')}</measure><measure number="2">${cue('b','stop',mode !== 'start' && mode !== 'neither')}</measure></part>
    <part id="Q"><measure number="1"><attributes><divisions>1</divisions></attributes><note id="r"><rest/><duration>2</duration></note></measure><measure number="2"><note id="s"><rest/><duration>1</duration></note></measure></part></score-partwise>`);
  const project = projectFromLeaf(leaf);
  project.sources[0]!.id = 'source';
  project.occurrences = [{id:'occ',sourceId:'source'}];
  return project;
}

export async function rebarTieProjectXml() {
  const leaf = importScoreDocument(`<score-partwise version="4.0"><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P">
    <measure number="1"><attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
    <note id="held"><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>half</type></note></measure>
    <measure number="2"><note id="a"><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><tie type="start"/><voice>1</voice><type>quarter</type><notations><tied id="native-start" type="start"/></notations></note>
    <note id="b"><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><tie type="stop"/><voice>1</voice><type>quarter</type><notations><tied id="native-stop" type="stop"/></notations></note></measure></part></score-partwise>`);
  const editor = await createScoreOwnerEditor(projectFromLeaf(leaf));
  await editor.apply([{ type: 'set-project-meter', at: '0', groups: [{ beats: 1, beatType: 4 }] }], 0);
  return exportScoreOwnerXml(editor.snapshot());
}
