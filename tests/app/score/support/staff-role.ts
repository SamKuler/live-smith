import { importScoreDocument } from '../../../../src/score/document.js';
import { projectFromLeaf } from '../../../../src/score/project.js';
import { projectNotation } from '../../../../src/score/project-notation.js';

export const staffRoleXml = `<score-partwise>
  <part-list><score-part id="P"><part-name>Guitar</part-name></score-part></part-list>
  <part id="P"><measure number="1">
    <attributes><divisions>2</divisions><staves>2</staves>
      <clef number="1"><sign>G</sign><line>2</line></clef>
      <clef number="2"><sign>F</sign><line>4</line></clef>
      <staff-details number="2"><staff-type>cue</staff-type></staff-details>
    </attributes>
    <note id="upper"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>half</type><staff>1</staff></note>
    <backup><duration>3</duration></backup>
    <note id="lower"><pitch><step>F</step><octave>3</octave></pitch><duration>2</duration><voice>2</voice><type>quarter</type><staff>2</staff></note>
    <note id="later"><pitch><step>G</step><octave>3</octave></pitch><duration>1</duration><voice>2</voice><type>eighth</type><staff>2</staff></note>
  </measure></part>
</score-partwise>`;

export const staffRolePosition = { partId: 'P', measureIndex: 0, offset: '1/2', staff: 2 };

export function staffRoleProject() {
  const sourceId = 'guitar';
  const owner = projectFromLeaf(importScoreDocument(staffRoleXml), { currentSourceId: sourceId });
  const occurrence = owner.occurrences[0]!;
  Object.assign(occurrence, { sourceStart: '1/2', sourceEnd: '2' });
  owner.occurrences.push({ ...occurrence, id: 'repeat', at: '2' });
  const projection = projectNotation(owner);
  const positions = owner.occurrences.map(({ id }) => ({ partId: projection.displayId(id, 'P')!, measureIndex: id === 'repeat' ? 1 : 0, offset: '0', staff: 2 }));
  const noteIds = owner.occurrences.map(({ id }) => projection.displayId(id, 'lower')!);
  owner.layouts = [{ id: 'guitar-layout', name: 'Guitar', partIds: [positions[0]!.partId] }];
  return { owner, sourceId, positions, noteIds };
}
