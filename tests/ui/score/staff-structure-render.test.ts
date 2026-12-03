import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { JSDOM, VirtualConsole } from 'jsdom';
import type * as Osmd from 'opensheetmusicdisplay';
import { createScoreDocument, importScoreDocument } from '../../../src/score/document.js';
import { indexScoreView } from '../../../src/score/index.js';
import { childText } from '../../../src/score/xml.js';
import { createScoreEditor } from '../../../src/score/editor.js';
import { prepareScoreEngraving } from '../../../src/ui/client/score/binding.js';
import { installNotationDom } from '../tools/support/notation-dom.js';

test('inserting a staff between piano staves preserves their rendered opening clefs',async t => {
  const dom = new JSDOM('<body><div id="score"></div></body>',{runScripts:'outside-only',virtualConsole:new VirtualConsole()});
  t.after(()=>dom.window.close());
  installNotationDom(dom.window);
  dom.window.eval(readFileSync('node_modules/opensheetmusicdisplay/build/opensheetmusicdisplay.min.js','utf8'));
  const library = dom.window.opensheetmusicdisplay as typeof Osmd;
  const engine = new library.OpenSheetMusicDisplay(dom.window.document.getElementById('score')!,{autoResize:false});
  const xml = createScoreDocument({title:'Piano',parts:[{id:'P1',name:'Piano',presetId:'piano'}],measures:2,meter:{beats:4,beatType:4}});
  const read = async (source:string) => {
    await engine.load(prepareScoreEngraving(source).xml);
    return Array.from(engine.Sheet.SourceMeasures[0]!.FirstInstructionsStaffEntries, entry => {
      const clef = entry?.Instructions.find(i=>i instanceof library.ClefInstruction) as Osmd.ClefInstruction;
      return [clef.ClefType,clef.Line];
    });
  };
  const [treble,bass] = await read(xml.xml);
  assert.notDeepEqual(treble,bass);
  const result = await (await createScoreEditor(xml)).apply([{type:'add-staff',partId:'P1',referenceStaff:1,side:'below'}],0);
  assert.deepEqual(await read(result.document.xml),[treble,treble,bass]);

  const source = importScoreDocument('<score-partwise><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1">' +
    '<attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time><staves>2</staves><clef id="upper"><sign>G</sign><line>2</line></clef></attributes>'+
    '<note id="a"><rest/><duration>2</duration><voice>1</voice><type>half</type><staff>1</staff></note><backup><duration>2</duration></backup>'+
    '<attributes><clef id="lower" number="2"><sign>F</sign><line>4</line></clef></attributes>'+
    '<note id="b"><rest/><duration>1</duration><voice>2</voice><type>quarter</type><staff>2</staff></note><attributes><clef id="later" number="2"><sign>C</sign><line>3</line></clef></attributes>'+
    '<note id="c"><rest/><duration>1</duration><voice>2</voice><type>quarter</type><staff>2</staff></note></measure></part></score-partwise>');
  const merged = (await (await createScoreEditor(source)).apply([{type:'add-staff',partId:'P1',referenceStaff:1,side:'below'}],0)).document;
  assert.deepEqual(await read(merged.xml),[treble,treble,bass]);
  const index = indexScoreView(merged);
  assert.deepEqual(index.declarations.filter(d=>['upper','lower','later'].includes(d.view.id)).map(d=>[d.view.id,d.view.staff,d.view.offset,childText(d.element,'sign')]),
    [['upper',1,'0','G'],['lower',3,'0','F'],['later',3,'1','C']]);
  assert.deepEqual(['a','b','c'].map(id=>index.notes.get(id)!.view.at),['0','0','1']);
});
