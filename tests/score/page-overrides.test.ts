import test from 'node:test';
import assert from 'node:assert/strict';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { captureScoreEnsemble, createScoreFromEnsemble } from '../../src/score/ensemble-template.js';
import { parseScoreOwnerEdits } from '../../src/score/commands.js';
import { importScoreFile } from '../../src/score/files.js';
import { projectScoreLayout } from '../../src/score/layout-xml.js';
import { DEFAULT_SCORE_PAGE, FULL_SCORE_LAYOUT_ID, isScorePageOverrides } from '../../src/score/layouts.js';
import { child, parseMusicXml, serializeMusicXml } from '../../src/score/xml.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { exportScoreExcerptView, exportScoreOwnerXml, importPortableScore, importPortableScoreWithView, projectFromLeaf,
  publishedScoreView, scoreLayoutView } from '../../src/score/project.js';
import type { ScoreLayout, ScorePageOverride } from '../../src/score/types.js';

const score = () => createScoreDocument({title:'Study', measures:4, meter:{beats:4,beatType:4},
  parts:[{id:'F',presetId:'flute'},{id:'P',presetId:'piano'}]});
const smallStaff = () => importScoreDocument('<score-partwise><defaults><scaling><millimeters>4</millimeters><tenths>40</tenths></scaling></defaults>' +
    '<part-list><score-part id="F"><part-name>Flute</part-name></score-part></part-list><part id="F"><measure number="1">' +
    '<attributes><divisions>1</divisions></attributes><note><rest/><duration>4</duration></note></measure></part></score-partwise>');
const sheet = (pageNumber:number):ScorePageOverride => ({pageNumber,paper:'letter',orientation:'landscape',
  margins:{left:25,top:10,right:12,bottom:15}});
const full = {id:FULL_SCORE_LAYOUT_ID, name:'Score',frontMatter:{cover:true,blankPages:1},
  pageOverrides:[sheet(3),{...sheet(1),paper:'a3'}]} satisfies ScoreLayout;
const solo = {id:'solo',name:'Flute',partIds:['F'],pageOverrides:[sheet(2)],page:DEFAULT_SCORE_PAGE};
const set = (layout:ScoreLayout) => ({type:'set-layout' as const,layout});

test('physical pages stay in their own layout through history, extracted parts and portable projects', async () => {
  const initial=score(),editor=await createScoreEditor(initial);
  await editor.apply([set(full),set(solo)],0);
  const leaf = editor.snapshot(), sorted=[...full.pageOverrides].reverse();
  assert.equal(leaf.xml,initial.xml);
  assert.deepEqual(editor.documentView().pageOverrides,sorted);
  assert.deepEqual(editor.documentView(undefined,undefined,solo.id).pageOverrides,solo.pageOverrides);
  const project=projectFromLeaf(leaf);
  assert.equal(publishedScoreView(project,project.sources[0]!.id).pageOverrides,undefined);
  for (const owner of [leaf,project]) {
    const published=publishedScoreView(owner);
    assert.deepEqual(published.pageOverrides,sorted);
    assert.equal(projectScoreLayout(published,undefined).pageOverrides,undefined);
    assert.equal(exportScoreExcerptView(owner,{first:0,last:1,partIds:[inspectScoreDocument(importScoreDocument(published.xml)).parts[0]!.id]},{}).pageOverrides,undefined);
    for (const id of [full.id,solo.id]) {
      const xml=Buffer.from(exportScoreOwnerXml(owner,id));
      for(const [name,bytes] of [['work.musicxml',xml],['work.mxl',compressMusicXml(xml)]] as const) {
        const reopened=importPortableScore(importScoreFile(bytes,name));
        assert.deepEqual(scoreLayoutView(reopened,id).pageOverrides,id===solo.id ? solo.pageOverrides : sorted);
      }
    }
  }
  const next=createScoreFromEnsemble(captureScoreEnsemble(leaf),{title:'Next',measures:2});
  assert.deepEqual(next.layouts?.find(l=>l.id===full.id)?.pageOverrides,sorted);
  await editor.apply([set({id:full.id,name:full.name})],1);
  assert.equal(editor.documentView().pageOverrides,undefined);
  await editor.undo(2);
  assert.deepEqual(editor.documentView().pageOverrides,sorted);
  await editor.redo(3);
  assert.equal(editor.documentView().pageOverrides,undefined);
});

test('an invalid sheet cannot partially replace an existing layout', async () => {
  const editor=await createScoreEditor(score());
  await editor.apply([set(solo)],0);
  const before=editor.snapshot();
  for(const patch of [{pageNumber:0},{pageNumber:1.5},{pageNumber:1e18},{paper:'postcard'},{staffSize:5},{margins:{top:3}}]) {
    const value=[{...sheet(1),...patch}];
    assert.equal(isScorePageOverrides(value),false);
    assert.throws(()=>parseScoreOwnerEdits([set({...solo,pageOverrides:value as ScorePageOverride[]})]),{code:'invalid-edit'});
  }
  for(const pages of [[sheet(2),{...sheet(2),orientation:'portrait' as const}],
    [sheet(1),{...sheet(4),margins:{top:18,bottom:8,left:200,right:80}}]]) {
    assert.equal(isScorePageOverrides(pages),false);
    await assert.rejects(editor.apply([set(full),set({...solo,pageOverrides:pages})],1),{code:'invalid-edit'});
    assert.deepEqual(editor.snapshot(),before);
  }
});

test('per-page margins use the inherited MusicXML staff size or its explicit layout replacement', async () => {
  const small=smallStaff();
  const editor=await createScoreEditor(small);
  const layout:ScoreLayout={id:full.id,name:full.name,pageOverrides:[{...sheet(1),paper:'a4',margins:{top:100,bottom:105,left:10,right:10}}]};
  await editor.apply([set(layout)],0);
  assert.deepEqual(editor.documentView().pageOverrides,layout.pageOverrides);
  await assert.rejects(editor.apply([set({...layout,page:DEFAULT_SCORE_PAGE})],1),{code:'invalid-edit'});
});

test('restoring a full-score page scale keeps named layouts that inherit the native staff height', async () => {
  const native = smallStaff();
  const editor = await createScoreEditor(native);
  const defaults = {id:full.id,name:full.name,page:{...DEFAULT_SCORE_PAGE,staffSize:10}};
  const part:ScoreLayout={id:'part',name:'Flute',partIds:['F'],pageOverrides:[
    {...sheet(1),paper:'a4',orientation:'portrait',margins:{top:145,bottom:147,left:10,right:10}},
  ]};
  await editor.apply([set(defaults),set(part)],0);
  const written = editor.snapshot();
  const reopened = importPortableScore(importScoreDocument(exportScoreOwnerXml(written)));
  assert.deepEqual(reopened.layouts,written.layouts);
  assert.deepEqual(scoreLayoutView(reopened,part.id).pageOverrides,part.pageOverrides);
});

test('after an external change to native scaling only incompatible sheets fall back to the imported defaults', async () => {
  const editor=await createScoreEditor(smallStaff());
  const tight:ScorePageOverride={...sheet(3),paper:'a4',orientation:'portrait',margins:{top:145,bottom:147,left:10,right:10}};
  await editor.apply([set({...full,page:{...DEFAULT_SCORE_PAGE,staffSize:4},pageOverrides:[sheet(1),tight]}),set(solo)],0);
  const xml=parseMusicXml(exportScoreOwnerXml(editor.snapshot()),true);
  child(child(child(xml.documentElement!,'defaults')!,'scaling')!,'millimeters')!.textContent='10';
  const imported=importPortableScoreWithView(importScoreDocument(serializeMusicXml(xml)));
  assert.equal(imported.warnings?.length,1);
  assert.equal(imported.document.version,2);
  const reopened=await createScoreEditor(imported.document);
  assert.deepEqual(reopened.documentView().pageOverrides,[sheet(1)]);
  assert.deepEqual(reopened.documentView(undefined,undefined,solo.id).pageOverrides,solo.pageOverrides);
});
