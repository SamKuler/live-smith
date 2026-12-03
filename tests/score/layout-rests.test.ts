import { indexMusicXml } from '../../src/score/index.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { importScoreFile } from '../../src/score/files.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { DEFAULT_SCORE_PAGE } from '../../src/score/layouts.js';
import { layoutXml } from '../../src/score/layout-xml.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { projectFromLeaf, exportScoreOwnerXml, importPortableScore, scoreLayoutView } from '../../src/score/project.js';
import { childElements, parseMusicXml } from '../../src/score/xml.js';
import type { ScoreLayout } from '../../src/score/types.js';
import { prepareScoreEngraving } from '../../src/ui/client/score/binding.js';

const auto: ScoreLayout<never> = {id:'full-score',name:'Score',multiMeasureRests:{splitBefore:[]}};
const duo = () => createScoreDocument({title:'Duo',parts:[{id:'A',name:'Cello',presetId: 'bass-staff'},{id:'B',name:'Viola',presetId: 'treble-staff'}],measures:7,meter:{beats:4,beatType:4}});
function counts(xml:string) {
  return childElements(parseMusicXml(xml,true).documentElement!,'part').map(part => childElements(part,'measure').flatMap((measure,i) =>
    Array.from(measure.getElementsByTagName('multiple-rest')).map(mark=>[i,Number(mark.textContent)])));
}
test('layout rests use aligned silence after part filtering and preserve the canonical music through portable round trips', async () => {
  const doc=duo(), root=parseMusicXml(doc.xml,true);
  const measures=childElements(root.getElementsByTagName('part')[1]!,'measure');
  const rest=measures[3]!.getElementsByTagName('rest')[0]!;
  const unpitched=root.createElement('unpitched'); rest.parentNode!.replaceChild(unpitched,rest);
  (unpitched.parentNode as typeof unpitched).setAttribute('print-object','no');
  const original=importScoreDocument(root.toString());
  const editor=await createScoreOwnerEditor(original);
  const part={...auto,id:'cello',name:'Cello',partIds:['A'],multiMeasureRests:{splitBefore:[{partId:'A',measureIndex:4}]}};
  await editor.apply([auto,part].map(layout=>({type:'set-layout',layout})),0);
  const score=editor.snapshot();
  assert.equal(score.version===3?null:score.xml,original.xml);
  assert.deepEqual(counts(scoreLayoutView(score).xml),[[[0,3],[4,3]],[[0,3],[4,3]]]);
  assert.deepEqual(counts(scoreLayoutView(score,'cello').xml),[[[0,4],[4,3]]]);
  for (const layout of [auto,part]) {
    const exported=exportScoreOwnerXml(score,layout.id), opened=importPortableScore(importScoreDocument(exported));
    assert.ok(opened.version!==3);
    assert.deepEqual(counts(opened.xml),layout===part?[[]]:[[],[]]);
    assert.deepEqual(counts(scoreLayoutView(opened,layout.id).xml),counts(exported));
    const expected=inspectScoreDocument(original).notes.filter(note=>!layout.partIds || layout.partIds.includes(note.partId));
    assert.deepEqual(inspectScoreDocument(opened).notes,expected);
  }
  assert.deepEqual((await editor.undo(1)).layouts,undefined);
  assert.deepEqual((await editor.redo(2)).layouts,score.layouts);
});

test('an external multiple-rest cannot hide another visible player or a direction inside its range', () => {
  const raw=duo().xml, doc=parseMusicXml(raw,true), parts=childElements(doc.documentElement!,'part');
  const attrs=parts[0]!.getElementsByTagName('attributes')[0]!, style=doc.createElement('measure-style'), count=doc.createElement('multiple-rest');
  count.textContent='5'; style.appendChild(count); attrs.appendChild(style);
  const middle=childElements(parts[1]!,'measure')[2]!, direction=doc.createElement('direction');
  const type=doc.createElement('direction-type'), words=doc.createElement('words'); words.textContent='Solo'; type.appendChild(words); direction.appendChild(type); middle.insertBefore(direction,middle.firstChild);
  const drawing=prepareScoreEngraving(doc.toString());
  assert.deepEqual(counts(drawing.xml),[[],[]]); assert.ok(drawing.index.annotations.some(annotation=>annotation.kind==='words'));
  middle.removeChild(direction);
  assert.deepEqual(counts(prepareScoreEngraving(doc.toString()).xml),[[[0,5]],[[0,5]]]);
});

const attrs='<attributes><divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>';
const rest='<note><rest/><duration>8</duration><voice>1</voice></note>';
const quiet=(bars:string[])=>importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Solo</part-name></score-part></part-list><part id="P">'+bars.map((bar,i)=>'<measure number="'+(i+1)+'">'+(i===0?attrs:'')+bar+'</measure>').join('')+'</part></score-partwise>').xml;
const mark=(type:string)=>'<direction><direction-type><wedge type="'+type+'"/></direction-type></direction>';
test('complete silence uses exact voice coverage, spans, cue/grace events, pickups and ordinary rest chains',()=>{
  const chain='<note><rest/><duration>3</duration></note><note><rest/><duration>5</duration></note>';
  const danger=[
    '<note><cue/><pitch><step>G</step><octave>4</octave></pitch><duration>8</duration></note>',
    '<note><grace/><pitch><step>G</step><octave>4</octave></pitch></note>'+rest,
    rest.replace('<rest/>','<rest><display-step>G</display-step><display-octave>4</display-octave></rest>'),
    rest.replace('</note>','<notations><fermata/></notations></note>'),
    rest.replace('8','7'),rest+'<backup><duration>8</duration></backup>'+rest.replace('8','6').replace('<voice>1','<voice>2'),
    '<barline location="left"><repeat direction="forward"/></barline>'+rest,
  ];
  for(const bar of danger) assert.deepEqual(counts(layoutXml(quiet([rest,chain,bar,rest,chain]),auto)),[[[0,2],[3,2]]]);
  assert.deepEqual(counts(layoutXml(quiet([rest,rest,rest,rest,rest]).replace('<measure number="3">','<measure number="3" implicit="yes">'),auto)),[[[0,2],[3,2]]]);
  const span=quiet([rest,rest,mark('crescendo')+rest,rest,rest,rest,mark('stop')+rest,rest,rest]);
  assert.deepEqual(counts(layoutXml(span,auto)),[[[0,2],[7,2]]]);
  const offset='<direction><direction-type><words>Solo</words></direction-type><offset>16</offset></direction>';
  assert.deepEqual(counts(layoutXml(quiet([rest,rest,offset+rest,rest,rest,rest,rest]),auto)),[[[0,2],[5,2]]]);
});
test('full and standalone parts restore native styles and generated attributes, keeping independent page settings after external rest edits',()=>{
  const xml=quiet([rest,rest,rest,rest,rest,rest]).replace('</time>','</time><measure-style number="1"><multiple-rest use-symbols="yes">2</multiple-rest></measure-style>');
  for (const full of [true,false]) {
    const layout={...auto,...(full?{}:{id:'solo',partIds:['P']}),page:DEFAULT_SCORE_PAGE,multiMeasureRests:{splitBefore:[{target:{kind:'native' as const,partId:'P',at:'12'}}]}};
    const source=importScoreDocument(xml), exported=exportScoreOwnerXml({...source,layouts:[layout]},layout.id);
    assert.deepEqual(counts(exported),[[[0,3],[3,3]]]);
    const reopened=importPortableScore(importScoreDocument(exported));assert.ok(reopened.version!==3);
    const body=parseMusicXml(reopened.xml);
    assert.equal(body.getElementsByTagName('attributes').length,1);
    assert.equal(body.getElementsByTagName('multiple-rest')[0]!.getAttribute('use-symbols'),'yes');
    assert.deepEqual(counts(reopened.xml),[[[0,2]]]);assert.deepEqual(reopened.layouts,[layout]);
    const external=parseMusicXml(exported);external.getElementsByTagName('multiple-rest')[0]!.textContent='4';
    const changed=importPortableScore(importScoreDocument(external.toString()));assert.ok(changed.version!==3);
    assert.deepEqual(counts(changed.xml),[[[0,4],[3,3]]]);assert.equal(changed.layouts![0]!.multiMeasureRests,undefined);
    assert.deepEqual(changed.layouts![0]!.page,layout.page);
  }
});
test('V2 performance and V3 occurrence sources survive folded MusicXML and MXL round trips',async()=>{
  const clip=await importClipScore([{pitch:60,startTime:0,duration:1,velocity:87},{pitch:67,startTime:24,duration:1,velocity:91}],{title:'Flute',sourceEndBeat:28});
  const leaf=structuredClone(clip.document), partId=inspectScoreDocument(leaf).parts[0]!.id;
  leaf.layouts=[{...auto,multiMeasureRests:{splitBefore:[{target:{kind:'native',partId,at:'12'}}]}}];
  const project=projectFromLeaf(leaf);
  assert.deepEqual(project.layouts![0]!.multiMeasureRests!.splitBefore[0]!.target,{kind:'occurrence',occurrenceId:project.occurrences[0]!.id,partId,at:'12'});
  for (const owner of [leaf,project]) {
    const xml=exportScoreOwnerXml(owner);
    assert.ok(counts(xml)[0]!.length>0);
    for (const imported of [importScoreDocument(xml),importScoreFile(compressMusicXml(new TextEncoder().encode(xml)),'solo.mxl')]) {
      const opened=importPortableScore(imported);
      assert.equal(opened.version,owner.version);
      if (opened.version===2) {assert.deepEqual(opened.groups,leaf.groups);assert.equal(opened.xml,leaf.xml);}
      if (opened.version===3) {assert.deepEqual(opened.sources.map(s=>s.document),project.sources.map(s=>s.document)); assert.deepEqual(opened.occurrences,project.occurrences);}
      assert.deepEqual(await exportScoreMidi(opened),await exportScoreMidi(owner));
    }
  }
});

test('coincident split references share a column, survive insertion at their coordinate and prune with deleted parts',async()=>{
  const editor=await createScoreOwnerEditor(duo()), aa={partId:'A',measureIndex:3}, bb={partId:'B',measureIndex:3};
  const layout={...auto,multiMeasureRests:{splitBefore:[aa,bb]}};
  await editor.apply([{type:'set-layout',layout}],0);
  assert.deepEqual(counts(scoreLayoutView(editor.snapshot()).xml),[[[0,3],[3,4]],[[0,3],[3,4]]]);
  await editor.apply([{type:'insert-measures',partId:'A',staff:1,beforeMeasureIndex:1,count:1}],1);
  assert.deepEqual(editor.snapshot().layouts![0]!.multiMeasureRests,{splitBefore:['A','B'].map(partId=>({target:{kind:'native',partId,at:'16'}}))});
  await editor.apply([{type:'delete-part',partId:'B'}],2);
  assert.deepEqual(editor.snapshot().layouts![0]!.multiMeasureRests,{splitBefore:[{target:{kind:'native',partId:'A',at:'16'}}]});
  await assert.rejects(editor.apply([{type:'set-layout',layout:{...layout,id:'one',partIds:['A']}}],3));
});

test('spanning measure-repeat instructions retain every repeated bar and overlapping native counts stay open',()=>{
  const percent=(type:string)=>'<attributes><measure-style><measure-repeat type="'+type+'">1</measure-repeat></measure-style></attributes>';
  assert.deepEqual(counts(layoutXml(quiet([rest,rest,percent('start')+rest,rest,rest,rest,percent('stop')+rest,rest,rest]),auto)),[[[0,2],[7,2]]]);
  const native=(n:number)=>'<attributes><measure-style><multiple-rest>'+n+'</multiple-rest></measure-style></attributes>';
  assert.deepEqual(counts(prepareScoreEngraving(quiet([native(4)+rest,rest,native(3)+rest,rest,rest])).xml),[[]]);
});

for (const name of ['other-notation','tuplet']) test('preserve the full '+name+' span in automatic and imported rest ranges',()=>{
  const endpoint=(type:string)=>rest.replace('<rest/>','<pitch><step>C</step><octave>4</octave></pitch>').replace('</note>','<notations><'+name+' number="1" type="'+type+'"/></notations></note>');
  const token='<attributes><measure-style><multiple-rest>3</multiple-rest></measure-style></attributes>';
  const xml=quiet([endpoint('start'),token+rest,rest,rest,endpoint('stop')]);
  assert.deepEqual(counts(layoutXml(xml,auto)),[[]]);
  assert.deepEqual(prepareScoreEngraving(xml).restRanges,[]);
});

test('drawing keeps middle double bars and print instructions at their written offsets',()=>{
  const forward='<forward><duration>4</duration></forward>', middle='<barline location="middle"><bar-style>light-light</bar-style></barline><print new-system="yes"/>';
  const xml=quiet([rest,forward+middle+forward,rest]);
  for (const input of [xml,layoutXml(xml,auto)]) {
    const rendered=prepareScoreEngraving(input);
    const clock=indexMusicXml(parseMusicXml(rendered.xml));
    assert.deepEqual(clock.measures[1]!.entries.filter(e=>e.node.nodeName==='barline'||e.node.nodeName==='print').map(e=>[e.node.nodeName,e.before.toFraction()]),[['barline','2'],['print','2']]);
    assert.ok(clock.measures[1]!.span.equals(4));
  }
});

test('portable rest baselines retain comments and processing instructions at their authored positions',()=>{
  const styles='<measure-style><multiple-rest use-symbols="yes">2</multiple-rest></measure-style>';
  const original=importScoreDocument(quiet([rest,rest,rest]).replace('</time>','</time><!-- before -->'+styles+'<!-- after --><?engraver step?>'));
  const reopen=importPortableScore(importScoreDocument(exportScoreOwnerXml({...original,layouts:[auto]})));
  assert.ok(reopen.version!==3);
  assert.equal(parseMusicXml(reopen.xml).getElementsByTagName('attributes')[0]!.toString(),parseMusicXml(original.xml).getElementsByTagName('attributes')[0]!.toString());
});

test('indented native staff rest styles, comments and processing instructions roundtrip through saved automatic layouts',async()=>{
  const grand=createScoreDocument({title:'Grand',parts:[{id:'P',name:'Piano',presetId: 'piano'}],measures:3,meter:{beats:4,beatType:4}});
  const native=(staff:number)=>'<measure-style number="'+staff+'"><multiple-rest use-symbols="yes">2</multiple-rest></measure-style>';
  for (const sequence of [
    [native(1),native(2)],['<!-- first staff -->',native(1),'<?engraver pen?>','<!-- between staff styles -->',native(2),'<!-- after styles -->'],
  ]) {
    const xml=grand.xml.replace('</attributes>','\n  '+sequence.join('\n  ')+'\n</attributes>');
    const source=importScoreDocument(xml);
    for (const id of ['full-score','piano']) {
      const layout=id==='full-score'?auto:{...auto,id,name:'Piano',partIds:['P']};
      const portable=exportScoreOwnerXml({...source,layouts:[layout]},id);
      assert.deepEqual(counts(portable),[[[0,3]]]);
      const opened=importPortableScore(importScoreDocument(portable));assert.ok(opened.version!==3);
      assert.deepEqual(opened.layouts,[layout]);
      const editor=await createScoreOwnerEditor(opened);
      const {multiMeasureRests:_rests,...unfolded}=layout;
      const result=await editor.apply([{type:'set-layout',layout:unfolded}],opened.revision);
      const output=scoreLayoutView(result.document,id).xml;
      const firstAttributes=(value:string)=>parseMusicXml(value,true).getElementsByTagName('attributes')[0]!.toString();
      assert.equal(firstAttributes(output),firstAttributes(xml));
    }
  }
});

for (const compressed of [false,true]) for (const named of [false,true]) test(
  'reformatted '+(named?'part':'full score')+' '+(compressed?'MXL':'MusicXML')+' restores authored rest styles and preserves external count edits',()=>{
    const original=importScoreDocument(quiet([rest,rest,rest,rest]).replace('</attributes>',
      '\n    <!-- before -->\n    <measure-style number="1"><multiple-rest use-symbols="yes">2</multiple-rest></measure-style>\n    <?engraver after?>\n</attributes>'));
    const layout=named?{...auto,id:'solo',name:'Solo',partIds:['P']}:auto;
    const wire=exportScoreOwnerXml({...original,layouts:[layout]},layout.id);
    assert.deepEqual(counts(wire),[[[0,4]]]);
    const reopen=(xml:string)=>{
      const bytes=new TextEncoder().encode(xml);
      const owner=importPortableScore(importScoreFile(compressed?compressMusicXml(bytes):bytes,compressed?'solo.mxl':'solo.musicxml'));
      assert.ok(owner.version!==3);return owner;
    };
    for(const whitespace of ['', '\n  ', '\n          ']) {
      const formatted=wire.replace(/>\s*</gu,'>'+whitespace+'<');
      const owner=reopen(formatted);
      assert.deepEqual(owner.layouts,[layout]);
      assert.deepEqual(counts(owner.xml),[[[0,2]]]);
      const body=parseMusicXml(owner.xml,true), token=body.getElementsByTagName('multiple-rest')[0]!;
      assert.equal(token.getAttribute('use-symbols'),'yes');
      const nodes=Array.from(body.getElementsByTagName('attributes')[0]!.childNodes).filter(node=>node.nodeType!==3);
      assert.deepEqual(nodes.slice(-3).map(node=>node.nodeName),['#comment','measure-style','engraver']);
      const edited=parseMusicXml(formatted,true);edited.getElementsByTagName('multiple-rest')[0]!.textContent='3';
      const external=reopen(edited.toString());
      const {multiMeasureRests:_settings,...externalLayout}=layout;
      assert.deepEqual(counts(external.xml),[[[0,3]]]);assert.deepEqual(external.layouts,[externalLayout]);
    }
  });
