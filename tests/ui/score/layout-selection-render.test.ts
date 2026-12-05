import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { JSDOM, VirtualConsole } from 'jsdom';
import type * as Osmd from 'opensheetmusicdisplay';
import { layoutXml } from '../../../src/score/layout-xml.js';
import { prepareScoreEngraving } from '../../../src/ui/client/score/binding.js';
import { installNotationDom } from '../tools/support/notation-dom.js';

test('OSMD engraves the extracted lower staff with its opening bass clef after a same-beat rewind',async t=>{
  const xml='<score-partwise><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1" implicit="yes">'+
    '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef></attributes>'+
    '<note id="upper"><pitch><step>C</step><octave>5</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type><staff>1</staff></note><backup><duration>1</duration></backup>'+
    '<attributes><clef id="bass" number="2"><sign>F</sign><line>4</line></clef></attributes>'+
    '<note id="lower"><pitch><step>C</step><octave>3</octave></pitch><duration>1</duration><voice>2</voice><type>quarter</type><staff>2</staff></note></measure></part></score-partwise>';
  const dom=new JSDOM('<body><div id="score"></div></body>',{runScripts:'outside-only',virtualConsole:new VirtualConsole()});
  t.after(()=>dom.window.close());
  installNotationDom(dom.window);
  dom.window.eval(readFileSync('node_modules/opensheetmusicdisplay/build/opensheetmusicdisplay.min.js','utf8'));
  const library=dom.window.opensheetmusicdisplay as typeof Osmd;
  const host=dom.window.document.getElementById('score')!;
  const osmd=new library.OpenSheetMusicDisplay(host,{autoResize:false,backend:'svg'});
  const clefs=async(source:string)=>{
    await osmd.load(prepareScoreEngraving(source).xml);
    osmd.render();
    assert.ok(host.querySelector('svg path'));
    return Array.from(osmd.Sheet.SourceMeasures[0]!.FirstInstructionsStaffEntries,entry=>{
      const clef=entry!.Instructions.find(i=>i instanceof library.ClefInstruction) as Osmd.ClefInstruction;
      return [clef.ClefType,clef.Line];
    });
  };
  const original=await clefs(xml);
  assert.deepEqual(original.map(c=>c[1]),[2,4]);
  const lower=layoutXml(xml,{id:'bass',name:'Bass',partSelections:[{partId:'P1',staves:[{staff:2}]}]});
  assert.deepEqual(await clefs(lower),[original[1]]);
  const dynamic='<score-partwise><part-list><score-part id="P1"><part-name>Organ</part-name></score-part></part-list><part id="P1">'+
    '<measure number="1"><attributes><divisions>1</divisions><time><beats>1</beats><beat-type>4</beat-type></time><staves>1</staves></attributes>'+
    '<note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note></measure>'+
    '<measure number="2"><attributes><staves>3</staves><clef number="3"><sign>F</sign><line>4</line></clef></attributes>'+
    '<note><pitch><step>D</step><octave>3</octave></pitch><duration>1</duration><voice>3</voice><type>quarter</type><staff>3</staff></note></measure></part></score-partwise>';
  const both=layoutXml(dynamic,{id:'outer',name:'Outer',partSelections:[{partId:'P1',staves:[{staff:1},{staff:3}]}]});
  await osmd.load(prepareScoreEngraving(both).xml);
  osmd.render();
  assert.ok(osmd.Sheet.SourceMeasures[1]!.VerticalSourceStaffEntryContainers.some(c=>c.StaffEntries[1]?.VoiceEntries.some(v=>v.Notes.some(n=>n.Pitch))));
});
