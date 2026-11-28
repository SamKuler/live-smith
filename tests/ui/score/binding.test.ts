import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument } from '../../../src/score/document.js';
import { createScoreEditor } from '../../../src/score/editor.js';
import { indexMusicXml } from '../../../src/score/index.js';
import { exportScoreMidi } from '../../../src/score/midi-export.js';
import { parseMusicXml } from '../../../src/score/xml.js';
import { prepareScoreEngraving } from '../../../src/ui/client/score/binding.js';

const score = (content: string) => importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Solo</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>${content}</measure></part></score-partwise>`);

test('engraving anchors leave canonical measure elements and indexed notes consistent', async () => {
  const original = score('<note id="held"><pitch><step>C</step><octave>4</octave></pitch><duration>16</duration><voice>1</voice><type>whole</type></note>');
  const editor = await createScoreEditor(original);
  await editor.apply([{ type:'set-clef', partId:'P', staff:1, measureIndex:0, offset:'1/3', clef:'G3' }, { type:'set-clef', partId:'P', staff:1, measureIndex:0, offset:'5/3', clef:'F2' }], 0);
  const document = editor.snapshot(), prepared = prepareScoreEngraving(document.xml), canonical = prepared.canonical;
  const elements = canonical.measures.flatMap(measure => Array.from(measure.element.getElementsByTagName('note')));
  assert.deepEqual(elements.map(note => note.getAttribute('id')).sort(), [...canonical.notes.keys()].sort());
  for (const element of elements) assert.equal(canonical.notes.get(element.getAttribute('id')!)!.element, element);
  assert.deepEqual(indexMusicXml(canonical.measures[0]!.element.ownerDocument!).view.notes, canonical.view.notes);
  const engraving = indexMusicXml(parseMusicXml(prepared.xml));
  assert.equal(engraving.notes.size, canonical.notes.size + 2);
  assert.deepEqual(engraving.view.notes.filter(note => canonical.notes.has(note.id)), canonical.view.notes);
  assert.deepEqual(await exportScoreMidi({ ...document, xml: prepared.xml }), await exportScoreMidi(original));
});

test('a clef authored inside an imported chord keeps its leader and members in engraving XML', async () => {
  const original = score('<note id="root"><pitch><step>D</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>quarter</type></note><attributes><divisions>4</divisions></attributes><note id="third"><chord/><pitch><step>F</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>quarter</type></note><forward><duration>12</duration></forward>');
  const editor = await createScoreEditor(original), result = await editor.apply([{ type:'set-clef', partId:'P', staff:1, measureIndex:0, offset:'1', clef:'G3' }], 0);
  const prepared = prepareScoreEngraving(result.document.xml), after = indexMusicXml(parseMusicXml(prepared.xml));
  assert.deepEqual(after.view.notes.filter(note => prepared.canonical.notes.has(note.id)), prepared.index.notes);
  assert.deepEqual(['root','third'].map(id => [after.notes.get(id)!.chordLeaderId, after.notes.get(id)!.view.at]), [['root','0'],['root','0']]);
  assert.deepEqual(after.view.declarations, prepared.renderIndex.declarations);
  assert.deepEqual(await exportScoreMidi({ ...result.document, xml: prepared.xml }), await exportScoreMidi(original));
});
