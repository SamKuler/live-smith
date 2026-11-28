import assert from 'node:assert/strict';
import test from 'node:test';
import Fraction from 'fraction.js';
import { importScoreDocument } from '../../../src/score/document.js';
import { indexMusicXml } from '../../../src/score/index.js';
import { exportScoreMidi } from '../../../src/score/midi-export.js';
import { parseMusicXml, serializeMusicXml } from '../../../src/score/xml.js';
import { clefSpacingAnchors } from '../../../src/ui/client/score/clef-anchors.js';
import { addScoreSpacingAnchors } from '../../../src/ui/client/score/spacing-anchors.js';

for(const together of [false,true]) test(`late spacing anchors restore the carrier clock${together?' and share one entry with a same-time clef':''}`,async()=>{
  const initial=importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Staff</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>12</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef id="initial"><sign>G</sign><line>2</line></clef></attributes>
    <harmony id="late"><root><root-step>C</root-step></root><kind>major</kind><offset>45</offset></harmony>
    ${together?'<forward><duration>45</duration></forward><attributes><clef id="change"><sign>F</sign><line>2</line></clef></attributes><backup><duration>45</duration></backup>':''}
    <direction><direction-type><words id="tempo">Andante</words></direction-type><offset>18</offset><voice>1</voice><sound tempo="90"/></direction>
    <note id="held"><pitch><step>C</step><octave>4</octave></pitch><duration>48</duration><voice>1</voice><type>whole</type></note></measure><measure number="2"><note id="next"><pitch><step>D</step><octave>4</octave></pitch><duration>48</duration><voice>1</voice><type>whole</type></note></measure></part></score-partwise>`);
  const document=parseMusicXml(initial.xml),before=indexMusicXml(document),measure=before.measures[0]!,carrier=document.getElementById('late')!;
  const anchor={measure,staff:1,offset:new Fraction(15,4),carrier,after:new Fraction(0)};
  addScoreSpacingAnchors(document,before,[...clefSpacingAnchors(before),anchor]);
  const after=indexMusicXml(document),ids=new Set(before.view.notes.map(n=>n.id));
  assert.deepEqual(after.view.notes.filter(n=>ids.has(n.id)),before.view.notes);
  assert.deepEqual(after.view.annotations,before.view.annotations);
  assert.deepEqual(after.view.declarations,before.view.declarations);
  const added=after.view.notes.filter(n=>!ids.has(n.id));assert.equal(added.length,1);
  assert.deepEqual([added[0]!.kind,added[0]!.at,added[0]!.duration,added[0]!.staff],['rest','15/4','1/4',1]);
  assert.notEqual(added[0]!.voice,'1');
  assert.equal(after.notes.get(added[0]!.id)!.element.getAttribute('print-object'),'no');
  assert.deepEqual(await exportScoreMidi({...initial,xml:serializeMusicXml(document)}),await exportScoreMidi(initial));
});

for (const [initialUnits, laterUnits] of [[1, 3], [4, 6]]) test(`combined collectors preserve inherited divisions ${initialUnits}→${laterUnits} in either input order`, async () => {
  const original = importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Solo</part-name></score-part></part-list><part id="P">
    <measure number="1"><attributes><divisions>${initialUnits}</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <harmony id="harmony"><root><root-step>C</root-step></root><kind>major</kind><offset>${initialUnits}</offset></harmony><note id="n1"><rest measure="yes"/><duration>${4*initialUnits!}</duration><voice>1</voice></note></measure>
    <measure number="2"><note id="n2"><pitch><step>C</step><octave>4</octave></pitch><duration>${initialUnits}</duration><voice>1</voice><type>quarter</type></note><attributes><divisions>${laterUnits}</divisions></attributes>
      <forward><duration>${2*laterUnits!/3}</duration></forward><attributes><clef id="change"><sign>F</sign><line>2</line></clef></attributes><backup><duration>${2*laterUnits!/3}</duration></backup>
      <note id="n3"><pitch><step>D</step><octave>4</octave></pitch><duration>${3*laterUnits!}</duration><voice>1</voice><type>half</type><dot/></note></measure>
    <measure number="3"><note id="n4"><pitch><step>E</step><octave>4</octave></pitch><duration>${4*laterUnits!}</duration><voice>1</voice><type>whole</type></note></measure></part></score-partwise>`);
  const midi = await exportScoreMidi(original), results: ReturnType<typeof indexMusicXml>['view'][] = [];
  for (const clefFirst of [true, false]) {
    const document = parseMusicXml(original.xml), before = indexMusicXml(document), measure = before.measures[0]!;
    const clefs = clefSpacingAnchors(before), harmony = { measure, staff: 1, offset: new Fraction(1), after: new Fraction(0), carrier: document.getElementById('harmony')! };
    addScoreSpacingAnchors(document, before, clefFirst ? [...clefs, harmony] : [harmony, ...clefs]);
    const after = indexMusicXml(document), notes = after.view.notes.filter(note => before.notes.has(note.id));
    assert.deepEqual(notes, before.view.notes);
    assert.deepEqual(after.view.declarations, before.view.declarations);
    assert.deepEqual(after.view.annotations, before.view.annotations);
    assert.deepEqual(await exportScoreMidi({ ...original, xml: serializeMusicXml(document) }), midi);
    results.push({ ...after.view, notes });
  }
  assert.deepEqual(results[0], results[1]);
});

test('a harmony carrier between chord members preserves the complete native chord', async () => {
  const original = importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Solo</part-name></score-part></part-list><part id="P"><measure number="1">
    <attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
    <note id="root"><pitch><step>D</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>quarter</type></note>
    <attributes><divisions>4</divisions></attributes><note id="third"><chord/><pitch><step>F</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>quarter</type></note>
    <harmony id="harmony"><root><root-step>D</root-step></root><kind>minor</kind><offset>2</offset></harmony>
    <note id="fifth"><chord/><pitch><step>A</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>quarter</type></note><forward><duration>12</duration></forward></measure></part></score-partwise>`);
  const document = parseMusicXml(original.xml), before = indexMusicXml(document), measure = before.measures[0]!;
  addScoreSpacingAnchors(document, before, [{ measure, staff: 1, offset: new Fraction(3,2), after: new Fraction(1), carrier: document.getElementById('harmony')! }]);
  const after = indexMusicXml(document);
  assert.deepEqual(after.view.notes.filter(note => before.notes.has(note.id)), before.view.notes);
  assert.deepEqual(['root','third','fifth'].map(id => after.notes.get(id)!.chordLeaderId), ['root','root','root']);
  assert.deepEqual(after.view.annotations, before.view.annotations);
  assert.deepEqual(await exportScoreMidi({ ...original, xml: serializeMusicXml(document) }), await exportScoreMidi(original));
});
