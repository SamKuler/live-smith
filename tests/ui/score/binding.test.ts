import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { JSDOM, VirtualConsole } from 'jsdom';
import type { VexFlowMeasure } from 'opensheetmusicdisplay';
import { captureScorePassage } from '../../../src/score/clipboard-fragment.js';
import { importScoreDocument } from '../../../src/score/document.js';
import { createScoreEditor } from '../../../src/score/editor.js';
import { indexMusicXml } from '../../../src/score/index.js';
import { layoutXml } from '../../../src/score/layout-xml.js';
import { exportScoreMidi } from '../../../src/score/midi-export.js';
import { parseMusicXml } from '../../../src/score/xml.js';
import { prepareScoreEngraving } from '../../../src/ui/client/score/binding.js';
import { installNotationDom } from '../tools/support/notation-dom.js';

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

test('instrument changes keep their setup for re-entry and engrave only actual clef changes', async () => {
  const note = '<note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>quarter</type></note>';
  const editor = await createScoreEditor(score(note.repeat(4)));
  const position = { partId: 'P', staff: 1, measureIndex: 0 };
  const result = await editor.apply([
    { type: 'set-instrument-change', position: { ...position, offset: '1' }, presetId: 'clarinet-bb' },
    { type: 'set-instrument-change', position: { ...position, offset: '2' }, presetId: 'cello' },
  ], 0);
  const prepared = prepareScoreEngraving(result.document.xml), engraved = indexMusicXml(parseMusicXml(prepared.xml));
  const clefs = (index: typeof prepared.index) => index.declarations.flatMap(d => d.kind === 'clef' ? [[d.offset, d.value?.clef]] : []);
  assert.deepEqual(clefs(prepared.index), [['0', 'treble'], ['1', 'treble'], ['2', 'bass']]);
  assert.deepEqual(clefs(engraved.view), [['0', 'treble'], ['2', 'bass']]);
  assert.deepEqual(clefs(prepared.renderIndex), clefs(engraved.view));
});

test('a first key change stays at its barline in the full score and extracted staves', async t => {
  const dom = new JSDOM('<body><div id="score"></div></body>', { runScripts: 'outside-only', virtualConsole: new VirtualConsole() });
  t.after(() => dom.window.close());
  installNotationDom(dom.window);
  dom.window.eval(readFileSync(new URL(import.meta.resolve('opensheetmusicdisplay')), 'utf8'));
  const { OpenSheetMusicDisplay } = dom.window.opensheetmusicdisplay as typeof import('opensheetmusicdisplay');
  const host = dom.window.document.getElementById('score')!;
  Object.defineProperty(host, 'offsetWidth', { value: 960 });
  const osmd = new OpenSheetMusicDisplay(host, { autoResize: false, backend: 'svg' });
  async function drawnKeys(xml: string) {
    const prepared = prepareScoreEngraving(xml);
    assert.equal(prepared.canonical.measures[0]!.element.ownerDocument!.toString(), parseMusicXml(xml, true).toString());
    await osmd.load(prepared.xml);
    osmd.render();
    return Array.from(osmd.GraphicSheet.MeasureList, row => Array.from(row, measure => {
      const keys = (measure as VexFlowMeasure).getVFStave().getModifiers(undefined, 'keysignatures');
      return keys.flatMap(key => (key as unknown as { accList: { type: string }[] }).accList.map(a => a.type)).join('');
    }));
  }
  const note = (staff: number) => `<note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration>
    <voice>${staff}</voice><type>quarter</type><staff>${staff}</staff></note>`;
  const upper = note(1), both = upper + '<backup><duration>1</duration></backup>' + note(2);
  const bars = (first: string, music: string, key: string) => `<measure number="1"><attributes><divisions>1</divisions>
    ${first}</attributes>${music}</measure><measure number="2"><attributes>${key}</attributes>${music}</measure>`;
  const treble = '<clef><sign>G</sign><line>2</line></clef>', change = '<key><fifths>2</fifths></key>';
  const keys = '<key number="1"><fifths>-1</fifths></key><staves>2</staves>' + treble + '<clef number="2"><sign>F</sign><line>4</line></clef>';
  const { xml } = importScoreDocument(`<score-partwise><part-list><score-part id="W"><part-name>Wind</part-name></score-part>
    <score-part id="P"><part-name>Piano</part-name></score-part></part-list>
    <part id="W">${bars(treble, upper, change)}</part><part id="P">${bars(keys, both, change)}</part></score-partwise>`);
  assert.deepEqual(await drawnKeys(xml), [['', 'b', ''], ['##', 'n##', '##']]);
  const lower = layoutXml(xml, { id: 'lower', name: 'Lower', partIds: ['P'], partSelections: [{ partId: 'P', staves: [{ staff: 2 }] }] });
  assert.deepEqual(await drawnKeys(lower), [[''], ['##']]);
  const scoped = importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list>
    <part id="P">${bars(keys, both, '<key number="2"><fifths>2</fifths></key>')}</part></score-partwise>`);
  assert.deepEqual(await drawnKeys(scoped.xml), [['b', ''], ['', '##']]);
});

test('canonical voices and silent bars survive normalization and materialization on the engraving copy', () => {
  const doc = score('<note id="held"><pitch><step>C</step><octave>4</octave></pitch><duration>16</duration><voice>melody</voice><type>whole</type></note></measure><measure number="2"><forward><duration>16</duration></forward>');
  const prepared = prepareScoreEngraving(doc.xml), native = prepared.canonical.measures[0]!.element.ownerDocument!;
  assert.equal(native.toString(), parseMusicXml(doc.xml, true).toString());
  assert.deepEqual(indexMusicXml(native).view.notes, prepared.index.notes);
  assert.deepEqual(prepared.index.notes.map(n => [n.id, n.voice]), [['held', 'melody']]);
  const render = indexMusicXml(parseMusicXml(prepared.xml));
  assert.equal(render.notes.get('held')!.view.voice, '1');
  assert.equal(render.measures[1]!.element.getElementsByTagName('rest')[0]!.getAttribute('measure'), 'yes');
});

test('sliced graphical continuations keep the unsplit canonical note and measure documents', () => {
  const doc = importScoreDocument(readFileSync('tests/score/support/async-measures/tied-drag-target.musicxml', 'utf8'));
  const prepared = prepareScoreEngraving(doc.xml);
  const fragments = [...prepared.fragments.values()].filter(fragment => fragment.note.id === 'P1n1');
  assert.equal(fragments.length, 2);
  assert.deepEqual(fragments.map(fragment => fragment.note), [prepared.canonical.notes.get('P1n1')!.view, prepared.canonical.notes.get('P1n1')!.view]);
  assert.equal(prepared.canonical.measures[0]!.element.ownerDocument!.toString(), parseMusicXml(doc.xml, true).toString());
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

test('passage beam spacers occupy only silence in the native voice and preserve every real event position',()=>{
  const note=(id:string,staff:number,voice='line',pitch='C',size='',cue='')=>`<note id="${id}">${cue}<pitch><step>${pitch}</step><octave>4</octave></pitch><duration>1</duration><voice>${voice}</voice><type${size}>eighth</type><staff>${staff}</staff></note>`;
  const upper=['a','b','c','d'].map(id=>note(id,1)).join('');
  const lower=(voice:string)=>'<backup><duration>4</duration></backup>'+['x','y','z','w'].map(id=>note(id,2,voice,'G')).join('');
  const sparse=['a','d'], allLower=['x','y','z','w'];
  function check(music:string,ids:string[],rests:[number,string,string][]) {
    const native=importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Keys</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>2</divisions><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>'+music+'</measure></part></score-partwise>');
    const xml=captureScorePassage(native,ids,ids[0]!).notation()!;
    const prepared=prepareScoreEngraving(xml,false,true), rendered=indexMusicXml(parseMusicXml(prepared.xml,true));
    const written=prepared.canonical.notes;
    for(const [id,note] of written) {
      const result=rendered.notes.get(id)!.view;
      assert.deepEqual([result.at,result.duration,result.staff,prepared.voices.get(result.partId)!.get(Number(result.voice))],[note.view.at,note.view.duration,note.view.staff,note.view.voice]);
    }
    assert.deepEqual([...rendered.notes].filter(([id])=>!written.has(id)).map(([,n])=>[n.view.kind,n.view.staff,n.view.at,n.view.duration,n.element.getAttribute('print-object')]).sort(),
      rests.map(([staff,start,duration])=>['rest',staff,start,duration,'no']).sort());
  }
  check(upper+lower('second'),[...sparse,...allLower],[[1,'1/2','1']]);
  check(upper+lower('line'),[...sparse,...allLower],[]);
  check(upper+lower('line'),[...sparse,'x','w'],[[1,'1/2','1'],[2,'1/2','1']]);
  // Only the first half of the graphical gap is empty; the lower staff owns the second half.
  check(note('a',1)+'<forward><duration>1</duration></forward>'+note('x',2)+note('d',1),['a','x','d'],[[1,'1/2','1/2']]);
  // A cue-sized ordinary note and a measured cue use different temporary rendering voice IDs.
  check(note('a',1,'line','C',' size="cue"')+note('x',2,'line','G','','<cue/>')+note('c',1),['a','x','c'],[]);
});
