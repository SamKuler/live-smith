import assert from 'node:assert/strict';
import test from 'node:test';
import Fraction from 'fraction.js';
import { importScoreDocument } from '../../../src/score/document.js';
import { indexMusicXml } from '../../../src/score/index.js';
import { exportScoreMidi } from '../../../src/score/midi-export.js';
import { parseMusicXml, serializeMusicXml } from '../../../src/score/xml.js';
import { prepareScoreEngraving } from '../../../src/ui/client/score/binding.js';
import { harmonySpacingAnchors } from '../../../src/ui/client/score/harmony-anchors.js';
import { addScoreSpacingAnchors } from '../../../src/ui/client/score/spacing-anchors.js';

test('harmony and a later clef request preserve inherited divisions in either collector order', async () => {
  for (const [initial, later] of [[1, 3], [4, 6]] as const) {
    const score = importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Study</part-name></score-part></part-list><part id="P">
      <measure number="1"><attributes><divisions>${initial}</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><harmony id="h"><root><root-step>C</root-step></root><kind>major</kind><offset>${initial}</offset></harmony><note id="r"><rest measure="yes"/><duration>${initial * 4}</duration><voice>1</voice></note></measure>
      <measure number="2"><note id="tie-a"><pitch><step>C</step><octave>4</octave></pitch><duration>${initial}</duration><tie type="start"/><voice>1</voice><type>quarter</type><notations><tied type="start"/></notations></note><attributes><divisions>${later}</divisions></attributes><forward><duration>${later * 2 / 3}</duration></forward><attributes id="at-clef"><clef id="clef"><sign>F</sign><line>2</line></clef></attributes><backup><duration>${later * 2 / 3}</duration></backup><note id="tie-b"><pitch><step>C</step><octave>4</octave></pitch><duration>${later * 3}</duration><tie type="stop"/><voice>1</voice><type>half</type><dot/><notations><tied type="stop"/></notations></note></measure>
      <measure number="3"><note id="next"><pitch><step>D</step><octave>4</octave></pitch><duration>${later * 4}</duration><voice>1</voice><type>whole</type></note></measure></part></score-partwise>`);
    const results: string[] = [], midi = await exportScoreMidi(score);
    for (const reversed of [false, true]) {
      const document = parseMusicXml(score.xml), before = indexMusicXml(document);
      const clef = { measure: before.measures[1]!, staff: 1, offset: new Fraction(5, 3), after: new Fraction(5, 3), carrier: document.getElementById('at-clef')! };
      const harmony = harmonySpacingAnchors(before);
      addScoreSpacingAnchors(document, before, reversed ? [clef, ...harmony] : [...harmony, clef]);
      const after = indexMusicXml(document);
      assert.deepEqual(after.view.notes.filter(note => before.notes.has(note.id)), before.view.notes);
      const musicalAnnotations = (index: typeof before) => JSON.parse(JSON.stringify(index.view.annotations, (key, value: unknown) => key === 'xmlOrder' ? undefined : value));
      assert.deepEqual(musicalAnnotations(after), musicalAnnotations(before));
      assert.deepEqual(after.view.declarations, before.view.declarations);
      const xml = serializeMusicXml(document); results.push(xml);
      assert.deepEqual(await exportScoreMidi({ ...score, xml }), midi);
    }
    assert.equal(results[0], results[1]);
  }
});

test('harmony anchors preserve chord membership and remain outside every canonical DOM and index', async () => {
  const score = importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Study</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note id="root"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>quarter</type></note><note id="third"><chord/><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>quarter</type></note><harmony id="inside"><root><root-step>C</root-step></root><kind>major</kind><offset>2</offset></harmony><note id="fifth"><chord/><pitch><step>G</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>quarter</type></note><note id="rest"><rest/><duration>12</duration><voice>1</voice><type>half</type><dot/></note></measure></part></score-partwise>');
  const source = prepareScoreEngraving(score.xml), engraving = indexMusicXml(parseMusicXml(source.xml));
  const canonical = source.canonical;
  const elements = canonical.measures.flatMap(measure => Array.from(measure.element.getElementsByTagName('note')));
  assert.deepEqual(elements.map(note => note.getAttribute('id')).sort(), [...canonical.notes.keys()].sort());
  for (const element of elements) assert.equal(canonical.notes.get(element.getAttribute('id')!)!.element, element);
  assert.deepEqual(indexMusicXml(canonical.measures[0]!.element.ownerDocument!).view.notes, canonical.view.notes);
  assert.deepEqual(source.index.notes, canonical.view.notes);
  assert.deepEqual(source.renderIndex.notes.map(note => note.id).sort(), [...canonical.notes.keys()].sort());
  assert.equal(engraving.notes.size, canonical.notes.size + 1);
  assert.deepEqual(engraving.view.notes.filter(note => canonical.notes.has(note.id)), canonical.view.notes);
  assert.deepEqual(['root', 'third', 'fifth'].map(id => engraving.notes.get(id)!.chordLeaderId), ['root', 'root', 'root']);
  assert.deepEqual(await exportScoreMidi({ ...score, xml: source.xml }), await exportScoreMidi(score));
});
