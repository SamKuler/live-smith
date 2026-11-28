import assert from 'node:assert/strict';
import test from 'node:test';
import { isScorePassagePreview } from '../../src/ui/client/wire-contracts/passage-preview.js';
import { parseScoreClipboard } from '../../src/score/clipboard-validation.js';
import { clipboardSourceDocument } from '../../src/score/clipboard-source.js';
import { importScoreDocument } from '../../src/score/document.js';
import { captureScorePassage } from '../../src/score/clipboard-fragment.js';
import { scorePassagePreview } from '../../src/score/passage-preview.js';
import { passagePreviewXml } from './support/passage-preview.js';

test('preview shares the earliest selected rest, exact fractions, transposition, drums and complete ties', () => {
  const source = importScoreDocument(passagePreviewXml);
  const before = JSON.stringify(source);
  const saved = captureScorePassage(source, ['r','a','h'], 'a').text;
  const preview = scorePassagePreview(saved);
  assert.deepEqual(preview, {
    durationBeats: 3.5,
    parts: [{id:'part-1',name:'Clarinet'},{id:'part-2',name:'Kit'}],
    events: [
      {id:'event-1',partId:'part-1',voice:'a',staff:1,kind:'rest',startTime:0,duration:1},
      {id:'event-2',partId:'part-1',voice:'a',staff:1,kind:'pitched',startTime:1,duration:2.5,pitch:58},
      {id:'event-3',partId:'part-2',voice:'1',staff:1,kind:'unpitched',startTime:1,duration:1,pitch:42,instrument:'Hi-hat'},
    ],
  });
  assert.equal(JSON.stringify(source),before);
  assert.deepEqual(scorePassagePreview(saved),preview);
});

test('rests, fractional pitches, unmapped drums and out of range pitches remain represented', () => {
  const from = (body:string, attributes='') => {
    const source=importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Source</part-name></score-part></part-list><part id="P"><measure><attributes><divisions>3</divisions>'+attributes+'</attributes>'+body+'</measure></part></score-partwise>');
    return scorePassagePreview(captureScorePassage(source,['a'],'a').text);
  };
  const rest=from('<note id="a"><rest/><duration>1</duration><voice>2</voice></note>');
  assert.equal(rest.durationBeats,1/3); assert.equal(rest.events[0]?.kind,'rest');
  assert.equal(rest.events[0]?.pitch,undefined);
  const micro=from('<note id="a"><pitch><step>C</step><alter>0.5</alter><octave>4</octave></pitch><duration>1</duration></note>');
  assert.equal(micro.events[0]?.pitch,60.5);
  const high=from('<note id="a"><pitch><step>B</step><octave>9</octave></pitch><duration>1</duration></note>','<transpose><chromatic>12</chromatic></transpose>');
  assert.equal(high.events[0]?.pitch,143);
  const drum=from('<note id="a"><unpitched><display-step>G</display-step><display-octave>5</display-octave></unpitched><duration>1</duration></note>');
  assert.equal(drum.events[0]?.kind,'unpitched'); assert.equal(drum.events[0]?.pitch,undefined);
});


test('drum labels and keys survive independently and accepted long names fit the preview wire',()=>{
  const cases=[
    {name:'Hi-hat',key:false}, {name:'',key:true}, {name:'Ta'.repeat(2050),key:true},
    {name:'A'.repeat(4094)+'😀tail',key:true},
  ];
  for(const item of cases){
    const xml=passagePreviewXml.replace('Hi-hat',item.name).replace('<midi-unpitched>43</midi-unpitched>',item.key?'<midi-unpitched>43</midi-unpitched>':'');
    const captured=captureScorePassage(importScoreDocument(xml),['h'],'h').text;
    const result=scorePassagePreview(captured),event=result.events[0]!;
    assert.equal(event.pitch,item.key?42:undefined);
    if(!item.name)assert.equal(event.instrument,undefined);
    else if(item.name.length<=4096)assert.equal(event.instrument,item.name);
    else {assert.ok(event.instrument?.endsWith('…'));assert.ok(event.instrument!.length<=4096);assert.ok(item.name.startsWith(event.instrument!.slice(0,-1)));}
    assert.equal(isScorePassagePreview(result),true);
    assert.equal(clipboardSourceDocument(parseScoreClipboard(captured)).document.getElementsByTagName('instrument-name')[0]!.textContent ?? '',item.name);
  }
});
