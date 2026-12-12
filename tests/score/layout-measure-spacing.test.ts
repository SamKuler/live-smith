import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument } from '../../src/score/document.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { captureScoreEnsemble, createScoreFromEnsemble } from '../../src/score/ensemble-template.js';
import { importScoreFile } from '../../src/score/files.js';
import { FULL_SCORE_LAYOUT_ID, printScoreLayout } from '../../src/score/layouts.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { exportScoreOwnerXml, importPortableScore, projectFromLeaf, publishedScoreView, scoreLayoutView, type ScoreOwnerDocument } from '../../src/score/project.js';
import { projectNotation } from '../../src/score/project-notation.js';
import type { ScoreLayoutInput } from '../../src/score/types.js';

function score(parts = ['P'], repeat = false) {
  const declarations = parts.map(id=>`<score-part id="${id}"><part-name>${id}</part-name></score-part>`);
  const music = parts.map(id=>`<part id="${id}">` + ['C','D','E'].map((step,i)=>
    `<measure number="${i+1}">` +
    (i===0 ? '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>' : '') +
    (repeat && i===0 ? '<barline location="left"><repeat direction="forward"/></barline>' : '') +
    `<note id="${id}${i}"><pitch><step>${step}</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type></note>` +
    (repeat && i===1 ? '<barline location="right"><repeat direction="backward"/></barline>' : '') +
    '</measure>').join('') + '</part>');
  return importScoreDocument(`<score-partwise><part-list>${declarations.join('')}</part-list>${music.join('')}</score-partwise>`);
}
const full = {id:FULL_SCORE_LAYOUT_ID, name:'Score'};
const row = (measureIndex:number, percent:number, partId='P') => ({partId,measureIndex,percent});
const set = (layout:ScoreLayoutInput) => ({type:'set-layout' as const,layout});
const meter = (beats:number) => ({type:'set-time-signature' as const, partId:'P', scope:'score' as const,
  measureIndex:0, offset:'0', groups:[{beats,beatType:4}]});
const reopen = (owner:ScoreOwnerDocument) => importPortableScore(importScoreFile(
  compressMusicXml(new TextEncoder().encode(exportScoreOwnerXml(owner))), 'spacing.mxl'));

test('layout spacing validates native boundaries, keeps part choices independent and leaves playback untouched',async()=>{
  const source=score(['P','Q']), editor=await createScoreOwnerEditor(source);
  const layout={id:'parts',name:'Parts',measureSpacing:[row(0,75),row(1,100),row(0,300,'Q')]};
  for (const rows of [[row(0,74)],[row(0,301)],[row(1,150.5)],[row(3,150)],[row(1,120),row(1,150)]])
    await assert.rejects(editor.apply([set({...layout,measureSpacing:rows})],0),{code:'invalid-edit'});
  assert.deepEqual(editor.snapshot(),source);
  assert.equal(editor.canUndo,false);
  await editor.apply([set(layout),set(full)],0);
  const owner=editor.snapshot(), saved=editor.layouts[0]!;
  assert.deepEqual(editor.documentView(undefined,undefined,'parts').measureSpacing,layout.measureSpacing);
  assert.equal(editor.documentView().measureSpacing,undefined);
  assert.deepEqual(saved.positions.measureSpacing!.map(p=>p.measureIndex),[0,1,0]);
  assert.equal(editor.layouts[1]!.positions.measureSpacing,undefined);
  assert.deepEqual(await exportScoreMidi(owner,{layoutId:'parts'}),await exportScoreMidi(source));
  assert.deepEqual(reopen(owner).layouts,owner.layouts);
  const template=createScoreFromEnsemble(captureScoreEnsemble(owner),{title:'Next',measures:1});
  assert.ok(template.layouts!.every(l=>!l.measureSpacing));
  await assert.rejects(editor.apply([set({...saved.layout,id:'copy'})],1),{code:'invalid-edit'});
  await editor.apply([set({...saved.layout,partIds:['P']})],1);
  assert.deepEqual(printScoreLayout(editor.layouts[0]!).measureSpacing,layout.measureSpacing.slice(0,2));
  assert.deepEqual((await editor.undo(2)).layouts,owner.layouts);
  assert.deepEqual((await editor.redo(3)).layouts![0]!.measureSpacing,saved.layout.measureSpacing!.slice(0,2));
  await editor.apply([set({...layout,measureSpacing:[]})],4);
  assert.equal(editor.layouts[0]!.positions.measureSpacing,undefined);
  assert.equal(editor.layouts[0]!.layout.measureSpacing,undefined);
});

test('a spacing-only layout moves with inserted time and retires just the deleted measure',async()=>{
  const editor=await createScoreOwnerEditor(score());
  await editor.apply([set({...full,measureSpacing:[row(0,80),row(1,140),row(2,250)]})],0);
  await editor.apply([{type:'insert-measures',partId:'P',staff:1,beforeMeasureIndex:0,count:1}],1);
  const rows=()=>editor.layouts[0]!.layout.measureSpacing!.map(r=>[r.target.at,r.percent]);
  assert.deepEqual(rows(),[['4',80],['8',140],['12',250]]);
  await editor.apply([{type:'delete-events',noteIds:['P0'],insertion:{scope:'score'}}],2);
  assert.deepEqual(rows(),[['4',140],['8',250]]);
  assert.deepEqual(printScoreLayout(editor.layouts[0]!).measureSpacing,[row(1,140),row(2,250)]);
  await editor.undo(3);
  assert.deepEqual(rows(),[['4',80],['8',140],['12',250]]);
});

test('a beat inside a rebarred measure retains its dormant percentage through MusicXML and MXL',async()=>{
  const editor=await createScoreOwnerEditor(score());
  await editor.apply([set({...full,measureSpacing:[row(1,125)]})],0);
  await editor.apply([meter(3)],1);
  const changed=editor.snapshot();
  for(const doc of [importPortableScore(importScoreDocument(exportScoreOwnerXml(changed))),reopen(changed)]) {
    const opened=await createScoreOwnerEditor(doc);
    assert.equal(opened.layouts[0]!.positions.measureSpacing![0]!.measureIndex,undefined);
    assert.equal(scoreLayoutView(doc).layout.measureSpacing,undefined);
    const saved=opened.layouts[0]!.layout;
    assert.deepEqual(saved.measureSpacing![0]!.target,{kind:'native',partId:'P',at:'4'});
    await opened.apply([set({...saved,measureSpacing:[{...saved.measureSpacing![0]!,percent:155}]})],doc.revision);
    await opened.apply([meter(4)],doc.revision+1);
    assert.deepEqual(scoreLayoutView(opened.snapshot()).layout.measureSpacing,[row(1,155)]);
  }
});

test('folded repeat passes use the larger percentage and cropped visits recover their own values',async()=>{
  const owner=projectFromLeaf(score(['P'],true)), occurrenceId=owner.occurrences[0]!.id;
  const part=projectNotation(owner).displayId(occurrenceId,'P')!, editor=await createScoreOwnerEditor(owner);
  const window=(sourceStart:string|null,sourceEnd:string|null)=>({type:'set-occurrence-window' as const,occurrenceId,sourceStart,sourceEnd});
  await editor.apply([window('0','20')],0);
  await editor.apply([set({...full,measureSpacing:[row(1,95,part),row(3,80,part)]})],1);
  await editor.apply([window(null,null)],2);
  assert.deepEqual(editor.layouts[0]!.positions.measureSpacing!.map(p=>p.measureIndex),[1,1]);
  assert.deepEqual(editor.documentView().measureSpacing,[row(1,95,part)]);
  assert.deepEqual(publishedScoreView(editor.snapshot()).measureSpacing,[row(1,95,part)]);
  const restored=reopen(editor.snapshot()), opened=await createScoreOwnerEditor(restored);
  await opened.apply([window('8','16')],restored.revision);
  assert.deepEqual(opened.layouts[0]!.positions.measureSpacing!.map(p=>p.measureIndex),[undefined,1]);
  assert.deepEqual(opened.documentView().measureSpacing,[row(1,80,part)]);
  await opened.apply([window('0','20')],restored.revision+1);
  assert.deepEqual(printScoreLayout(opened.layouts[0]!).measureSpacing,[row(1,95,part),row(3,80,part)]);
});

test('promoted native spacing follows its placement and every retained reference to an edited source',async()=>{
  const leaf=await createScoreOwnerEditor(score());
  await leaf.apply([set({...full,measureSpacing:[row(1,150)]})],0);
  const source=leaf.snapshot();
  assert.equal(source.version,2);
  const owner=projectFromLeaf(source,{currentSourceId:'music'});
  owner.occurrences.push({id:'repeat',sourceId:'music'});
  const editor=await createScoreOwnerEditor(owner), repeat=projectNotation(owner).displayId('repeat','P')!;
  const saved=editor.layouts[0]!.layout;
  await editor.apply([set({...saved,measureSpacing:[...saved.measureSpacing!,row(1,180,repeat)]})],1);
  await editor.apply([{type:'insert-measures',partId:'P',staff:1,beforeMeasureIndex:0,count:1}],2,{sourceId:'music'});
  const edited=editor.snapshot();
  assert.equal(edited.version,3);
  assert.equal(edited.sources[0]!.document.layouts![0]!.measureSpacing![0]!.target.at,'8');
  assert.deepEqual(editor.layouts[0]!.layout.measureSpacing!.map(r=>[r.target.kind,r.target.at,r.percent]),
    [['occurrence','8',150],['occurrence','8',180]]);
  await editor.apply([{type:'move-occurrence',occurrenceId:'repeat',at:'4'}],3);
  assert.deepEqual(editor.layouts[0]!.positions.measureSpacing!.map(p=>p.measureIndex),[2,3]);
  await editor.apply([{type:'remove-occurrence',occurrenceId:'repeat'}],4);
  assert.deepEqual(editor.layouts[0]!.layout.measureSpacing!.map(r=>r.percent),[150]);
});

test('spacing in trailing silence moves by both performed passes of an inserted written measure',async()=>{
  const owner=projectFromLeaf(score(['P'],true),{currentSourceId:'music',playback:{current:{sourceStart:'0',sourceEnd:'28'}}});
  const occurrenceId=owner.occurrences[0]!.id, partId=projectNotation(owner).displayId(occurrenceId,'P')!;
  const editor=await createScoreOwnerEditor(owner);
  await editor.apply([{type:'set-project-meter',at:'0',groups:[{beats:4,beatType:4}]}],0);
  await editor.apply([set({...full,measureSpacing:[row(6,150,partId)]})],1);
  const target=()=>editor.layouts[0]!.layout.measureSpacing![0]!.target;
  assert.deepEqual(target(),{kind:'visit-space',role:'trailing',occurrenceId,partId:'P',at:'24'});
  await editor.apply([{type:'insert-measures',partId:'P',staff:1,beforeMeasureIndex:1,count:1}],2,{sourceId:'music'});
  assert.equal(target().at,'32');
  assert.equal(printScoreLayout(editor.layouts[0]!).measureSpacing,undefined);
  await editor.apply([{type:'set-occurrence-window',occurrenceId,sourceStart:'0',sourceEnd:'36'}],3);
  assert.deepEqual(printScoreLayout(editor.layouts[0]!).measureSpacing,[row(8,150,partId)]);
});
