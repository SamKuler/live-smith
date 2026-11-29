import assert from 'node:assert/strict';
import test from 'node:test';
import { isPassageNotationPreview, isScorePassagePreview } from '../../../src/ui/client/wire-contracts/passage-preview.js';
import { isMaterialLibraryRequest } from '../../../src/app/session/material-library-contracts.js';
import { isMaterialLibraryResponse } from '../../../src/ui/client/wire-contracts/material-library.js';
import { scorePassagePreview } from '../../../src/score/passage-preview.js';
import { captureScorePassage } from '../../../src/score/clipboard-fragment.js';
import { importScoreDocument } from '../../../src/score/document.js';
import { passagePreviewXml } from '../../score/support/passage-preview.js';

test('bounded passage wire data accepts the domain projection and rejects private fields or broken references',()=>{
  const preview=scorePassagePreview(captureScorePassage(importScoreDocument(passagePreviewXml),['r','a','h'],'a').text);
  const id=`material_${'a'.repeat(64)}_snapshot`;
  assert.equal(isScorePassagePreview(preview),true);
  assert.equal(isMaterialLibraryResponse({sessionId:'chat',id,passagePreview:preview}),true);
  assert.equal(isMaterialLibraryRequest({sessionId:'chat',id,action:'passage-preview'}),true);
  assert.equal(isMaterialLibraryRequest({sessionId:'chat',id,action:'passage-preview',target:{}}),false);
  for (const bad of [
    {...preview,events:preview.events.map((n,i)=>i===1?{...n,kind:['pitched']}:n)},
    {...preview,xml:'private'}, {...preview,parts:[...preview.parts,preview.parts[0]]},
    {...preview,events:[...preview.events,preview.events[0]]},
    {...preview,events:preview.events.map((n,i)=>i===1?{...n,partId:'absent'}:n)},
    {...preview,events:preview.events.map((n,i)=>i===1?{...n,duration:Infinity}:n)},
    {...preview,events:preview.events.map((n,i)=>i===1?{...n,startTime:-1}:n)},
    {...preview,events:preview.events.map((n,i)=>i===1?{...n,route:'private'}:n)},
    {...preview,events:preview.events.map((n,i)=>i===1?{...n,duration:300001}:n)},
    {...preview,events:preview.events.map((n,i)=>i===2?{...n,pitch:42.5}:n)},
  ]) assert.equal(isScorePassagePreview(bad),false);
});


test('preview string bounds count Unicode code points and reject names beyond their declared limits',()=>{
  const base=scorePassagePreview(captureScorePassage(importScoreDocument(passagePreviewXml),['a'],'a').text);
  const name='A'.repeat(4095)+'🎻',voice='A'.repeat(127)+'🎻';
  const preview={...base,parts:base.parts.map(part=>({...part,name})),events:base.events.map(event=>({...event,voice}))};
  assert.equal(isScorePassagePreview(preview),true);
  assert.equal(isScorePassagePreview({...preview,parts:preview.parts.map(part=>({...part,name:part.name+'x'}))}),false);
  assert.equal(isScorePassagePreview({...preview,events:preview.events.map(event=>({...event,voice:event.voice+'x'}))}),false);
});

test('notation requests distinguish display XML from numeric events and enforce the UTF-8 limit',()=>{
  const id=`material_${'a'.repeat(64)}_snapshot`, req={sessionId:'chat',id,action:'passage-preview',view:'notation'};
  assert.ok(isMaterialLibraryRequest(req));assert.equal(isMaterialLibraryRequest({...req,view:'source'}),false);
  const xml=captureScorePassage(importScoreDocument(passagePreviewXml),['h'],'h').notation()!;
  const body={view:'notation',xml};assert.ok(isPassageNotationPreview(body));assert.ok(!isScorePassagePreview(body));
  assert.ok(!isPassageNotationPreview({...body,original:'private'}));assert.ok(!isPassageNotationPreview({...body,xml:'谱'.repeat(45000)}));
});
