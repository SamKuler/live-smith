import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import test from 'node:test';
import { parseScoreOwnerEdits } from '../../src/score/commands.js';
import { createScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { captureScoreEnsemble, createScoreFromEnsemble } from '../../src/score/ensemble-template.js';
import { importScoreFile } from '../../src/score/files.js';
import { projectScoreLayout } from '../../src/score/layout-xml.js';
import { FULL_SCORE_LAYOUT_ID } from '../../src/score/layouts.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { compareScoreNotationVersions } from '../../src/score/notation-version-diff.js';
import { exportScoreExcerptView, exportScoreOwnerXml, importPortableScore, projectFromLeaf,
  publishedScoreView, scoreLayoutReads, scoreLayoutView } from '../../src/score/project.js';
import type { ScoreLayout } from '../../src/score/types.js';
import { isScoreNotationDiffRow } from '../../src/ui/client/wire-contracts/score-notation-diff.js';

const score = () => createScoreDocument({title:'Serenade', measures:3, meter:{beats:4,beatType:4},
  parts:[{id:'F',presetId:'flute'},{id:'P',presetId:'piano'}]});
const full = {id:FULL_SCORE_LAYOUT_ID, name:'Full score', frontMatter:{cover:true}} as const;
const keys = {id:'keys',name:'Piano',partIds:['P']};
const part = {...keys,frontMatter:{cover:true,blankPages:8}} satisfies ScoreLayout;
const set = (layout: ScoreLayout) => ({type:'set-layout',layout} as const);

test('front matter is optional, bounded and independent in history, projected views and excerpts', async () => {
  const initial = score(), editor = await createScoreEditor(initial);
  for (const frontMatter of [null,{}, {cover:false}, {cover:1}, {blankPages:0}, {blankPages:1.5}, {blankPages:9}, {cover:true,title:'Shadow'}])
    assert.throws(() => parseScoreOwnerEdits([{type:'set-layout',layout:{...keys,frontMatter}}]), {code:'invalid-edit'});
  await editor.apply([set(full),set(part)],0);
  const owner = editor.snapshot(), projected = publishedScoreView(owner);
  assert.equal(owner.xml,initial.xml);
  assert.equal(projected.xml,initial.xml);
  assert.deepEqual(projected.frontMatter,full.frontMatter);
  assert.deepEqual(editor.documentView(undefined,undefined,keys.id).frontMatter,part.frontMatter);
  assert.equal(projectScoreLayout(projected,[keys],keys.id).frontMatter,undefined);
  assert.equal(exportScoreExcerptView(owner,{first:0,last:1,partIds:['P']},{layoutId:keys.id}).frontMatter,undefined);
  await editor.apply([set(keys)],1);
  assert.equal(scoreLayoutView(editor.snapshot(),keys.id).frontMatter,undefined);
  assert.deepEqual(scoreLayoutReads(await editor.undo(2)).map(row=>row.layout),[full,part]);
  assert.deepEqual((await editor.redo(3)).layouts,[full,keys]);
});

test('full and extracted layouts retain their own front matter in MusicXML and MXL after project promotion', async () => {
  const editor = await createScoreEditor(score());
  const bass = {...part,partSelections:[{partId:'P',staves:[{staff:2}]}],breaks:[{partId:'P',measureIndex:1,kind:'page' as const}]};
  await editor.apply([set(full),set(bass)],0);
  const leaf = editor.snapshot(), project = projectFromLeaf(leaf);
  assert.equal(publishedScoreView(project,project.sources[0]!.id).frontMatter,undefined);
  for (const owner of [leaf,project]) for (const id of [FULL_SCORE_LAYOUT_ID,keys.id]) {
    const xml = Buffer.from(exportScoreOwnerXml(owner,id));
    for (const [filename,bytes] of [['score.musicxml',xml],['score.mxl',compressMusicXml(xml)]] as const) {
      const reopened = importPortableScore(importScoreFile(bytes,filename));
      if (id === FULL_SCORE_LAYOUT_ID) {
        assert.equal(reopened.version,owner.version);
        assert.deepEqual(reopened.layouts,owner.layouts);
      } else {
        assert.equal(reopened.version,2);
        assert.deepEqual(reopened.layouts?.map(l=>[l.id,l.frontMatter,l.partSelections]),[[keys.id,part.frontMatter,undefined]]);
        assert.equal(inspectScoreDocument(reopened).parts.length,1);
        assert.deepEqual(inspectScoreDocument(reopened).notes.map(n=>n.staff),[1,1,1]);
      }
      const view = scoreLayoutView(reopened,id);
      assert.deepEqual(view.frontMatter,id===keys.id ? part.frontMatter : full.frontMatter);
      assert.deepEqual(view.layout.breaks?.map(b=>b.measureIndex),id===keys.id ? [1] : undefined);
    }
  }
});

test('templates preserve page choices independently from the new title and notation comparison reports each changed setting', async () => {
  const editor = await createScoreEditor(score());
  await editor.apply([set(keys)],0);
  const before = editor.snapshot();
  await editor.apply([set(full),set(part)],1);
  const after = editor.snapshot();
  const diff = await compareScoreNotationVersions(before,after);
  assert.ok(diff.rows.every(isScoreNotationDiffRow));
  assert.deepEqual(diff.rows.map(row=>row.category==='layout' && row.kind==='modified' &&
    [row.field,row.before.value,row.after.value,row.after.target.layoutId]),
    [['cover',false,true,FULL_SCORE_LAYOUT_ID],['cover',false,true,keys.id],['blankPages',0,8,keys.id]]);
  const template = captureScoreEnsemble(after);
  const fresh = createScoreFromEnsemble(template,{title:'Finale',measures:1});
  assert.equal(inspectScoreDocument(fresh).title,'Finale');
  assert.deepEqual(fresh.layouts?.map(layout=>layout.frontMatter),[part.frontMatter,full.frontMatter]);
  assert.notEqual(fresh.layouts?.[0]?.id,keys.id);
  await editor.apply([set({...keys,frontMatter:{blankPages:1}})],2);
  assert.deepEqual(scoreLayoutView(editor.snapshot(),keys.id).frontMatter,{blankPages:1});
});
